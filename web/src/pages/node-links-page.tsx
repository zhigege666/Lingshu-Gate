import { useContext, useEffect, useId, useRef, useState } from "react"
import { Alert, Button, Collapse, Input, Table, Tag } from "antd"
import { Check, Copy, IdCard, Network, Plus, Settings2 } from "lucide-react"
import { useConfirm } from "@/components/confirm-dialog"
import { EditorNavigationContext } from "@/components/editor-navigation-guard"
import { FilterRadio } from "@/components/filter-radio"
import { FormDialog } from "@/components/form-dialog"
import { usePageRefresh } from "@/components/page-refresh"
import { InlineEmpty, PageHeader, PageToolbar } from "@/components/page-shell"
import { applyChange, NodeLinkError, previewChange, readLinks, type LinkChange, type LinkSnapshot, type NodeCard } from "@/features/node-links/api"
import { LinkEditor, type EditorTarget } from "@/features/node-links/editor"
import { errorLabel, publicCard } from "@/features/node-links/model"
import { PeerTable, type PeerStatusFilter } from "@/features/node-links/peers"
import { ChangeReview, reviewDescription, reviewTitle } from "@/features/node-links/review"
import type { Locale, TFunction } from "@/i18n"
import "@/features/node-links/node-links.css"

export async function copyNodeText(text: string) {
  try { await navigator.clipboard.writeText(text); return true }
  catch { return false }
}

export function LocalFingerprint({ id, zh }: { id: string; zh: boolean }) {
  const [status, setStatus] = useState<"copying" | "copied" | "manual" | null>(null)
  const label = zh ? "复制本机完整指纹" : "Copy full local fingerprint"
  useEffect(() => {
    if (status !== "copied") return
    const timer = window.setTimeout(() => setStatus(null), 1800)
    return () => window.clearTimeout(timer)
  }, [status])

  async function copy() {
    setStatus("copying")
    setStatus(await copyNodeText(id) ? "copied" : "manual")
  }

  return <>
    <button type="button" className="gate-code-chip node-fingerprint-chip" aria-label={label}
      title={`${label} · ${id}`} disabled={status === "copying"} onClick={() => void copy()}>
      {status === "copied" ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
      <span>{id.slice(0, 12)}…</span>
    </button>
    {status === "copied" && <span role="status">{zh ? "指纹已复制" : "Fingerprint copied"}</span>}
    {status === "manual" && <>
      <span role="alert">{zh ? "复制失败，请手动复制下方完整指纹。" : "Copy failed. Copy the full fingerprint below manually."}</span>
      <Input.TextArea readOnly aria-label={zh ? "本机完整指纹" : "Full local fingerprint"} value={id}
        rows={2} spellCheck={false} onFocus={event => event.currentTarget.select()} />
    </>}
  </>
}

function CopyCard({ card, zh, t, onClose, onReturn }: {
  card: NodeCard; zh: boolean; t: TFunction; onClose: () => void; onReturn: () => void
}) {
  const id = useId()
  const [copied, setCopied] = useState<boolean | null>(null)
  const body = JSON.stringify(publicCard(card), null, 2)
  async function copy() {
    const success = await copyNodeText(body)
    setCopied(success)
    if (!success) {
      const input = document.getElementById(id) as HTMLTextAreaElement | null
      input?.focus(); input?.select()
    }
  }
  return <FormDialog open title={zh ? "本机名片" : "Local card"} closeLabel={t("close")} onClose={onClose}
    onCloseAutoFocus={event => { event.preventDefault(); onReturn() }}
    footer={<>
      <Button onClick={onClose}>{t("close")}</Button>
      <Button type="primary" icon={<Copy aria-hidden size={16} />} onClick={() => void copy()}>{zh ? "复制名片" : "Copy card"}</Button>
    </>}>
    <div className="grid min-w-0 grid-cols-1 gap-3">
      <p>{zh ? "名片包含公钥和网络地址。请仅发送给可信管理员，并通过独立渠道核对下方完整指纹。" : "The card includes public keys and network addresses. Share only with a trusted administrator. Verify the full fingerprint through a separate channel."}</p>
      <code className="break-all">{card.node_id}</code>
      <div className="gate-form-row">
        <label className="gate-form-label" htmlFor={id}>{zh ? "名片内容" : "Card data"}</label>
        <Input.TextArea readOnly id={id} value={body} rows={9} spellCheck={false} />
      </div>
      {copied !== null && <p role="status">{copied ? (zh ? "名片已复制" : "Card copied") : (zh ? "自动复制不可用，请手动复制已选文字。" : "Clipboard unavailable. Copy the selected text manually.")}</p>}
    </div>
  </FormDialog>
}

export function peerStatusSummary(peers: LinkSnapshot["peers"], zh: boolean) {
  const counts: Record<PeerStatusFilter, number> = { all: peers.length, online: 0, offline: 0, pending: 0, disabled: 0 }
  for (const peer of peers) counts[peer.status]++
  const labels: Record<PeerStatusFilter, string> = {
    all: zh ? "全部" : "All", online: zh ? "在线" : "Online", offline: zh ? "离线" : "Offline",
    pending: zh ? "待同步" : "Pending", disabled: zh ? "已停用" : "Disabled",
  }
  const options = (Object.keys(labels) as PeerStatusFilter[]).map(value => ({ value, label: `${labels[value]} ${counts[value]}` }))
  return { counts, options }
}

export function NodeLinksPage({ locale, t }: { locale: Locale; t: TFunction }) {
  const zh = locale === "zh-CN"
  const { confirm, confirmDialog } = useConfirm(t, true)
  const [snapshot, setSnapshot] = useState<LinkSnapshot | null>(null)
  const [query, setQuery] = useState("")
  const [statusFilter, setStatusFilter] = useState<PeerStatusFilter>("all")
  const [modal, setModal] = useState<EditorTarget | { type: "copy" } | null>(null)
  const [loading, setLoading] = useState(true)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const generation = useRef(0), running = useRef(false)
  const trigger = useRef<HTMLElement | null>(null), page = useRef<HTMLDivElement>(null)
  const registerExit = useContext(EditorNavigationContext)
  useEffect(() => pending && !modal ? registerExit?.({ dirty: false, pending }) : undefined, [registerExit, pending, modal])

  async function load() {
    if (running.current || modal) return
    const request = ++generation.current
    setLoading(true); setError(""); setNotice("")
    try {
      const data = await readLinks()
      if (request === generation.current) setSnapshot(data)
    } catch (cause) {
      if (request === generation.current) {
        const code = cause instanceof NodeLinkError ? cause.code : "node_request_failed"
        if (code === "node_forbidden") setSnapshot(null)
        setError(errorLabel(code, zh))
      }
    } finally { if (request === generation.current) setLoading(false) }
  }
  useEffect(() => { void load(); return () => { generation.current++ } }, [])
  usePageRefresh(load, pending || loading || Boolean(modal))

  function open(target: NonNullable<typeof modal>) {
    trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setError(""); setNotice(""); setModal(target)
  }
  function restoreFocus() {
    const element = trigger.current
    if (element?.isConnected && !element.matches(":disabled")) element.focus()
    else page.current?.focus()
  }
  function close() { setError(""); setModal(null) }
  function resetFilters() { setQuery(""); setStatusFilter("all") }

  async function submit(change: LinkChange) {
    if (running.current || !snapshot || loading) return
    running.current = true
    const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const request = ++generation.current
    setPending(true); setError(""); setNotice("")
    try {
      // 预览与提交使用同一个变更快照。等待确认期间不读取新草稿，也不自动重放。
      const preview = await previewChange(change)
      if (request !== generation.current) return
      const approved = await confirm({
        title: reviewTitle(change, snapshot, zh), description: reviewDescription(change, zh), returnFocus,
        details: <ChangeReview change={change} snapshot={snapshot} zh={zh} />,
        confirmText: change.action === "remove" ? (zh ? "确认移除" : "Remove link") : change.action === "sync" ? (zh ? "立即同步" : "Sync now") : (zh ? "确认保存" : "Save changes"),
        destructive: change.action === "remove" || (change.action === "share" && !change.shares.length),
      })
      if (!approved || request !== generation.current) return
      const next = await applyChange(change, preview)
      if (request !== generation.current) return
      setSnapshot(next); setModal(null)
      if (change.action === "sync") {
        const peer = next.peers.find(item => item.node_id === change.node_id)
        if (peer?.error || peer?.status === "offline") setError(errorLabel(peer.error || "node_unavailable", zh))
        else setNotice(zh ? "已更新同步状态。" : "Sync status updated.")
      } else {
        if (change.action === "peer") resetFilters()
        setNotice(change.action === "peer" && change.enabled
          ? (zh ? "配置已保存。Gate 会自动同步，请稍后刷新查看状态。" : "Saved. Gate will sync automatically. Refresh shortly to see the result.")
          : (zh ? "配置已保存。" : "Configuration saved."))
      }
    } catch (cause) {
      if (request === generation.current) {
        const code = cause instanceof NodeLinkError ? cause.code : "node_request_failed"
        if (code === "node_forbidden") { setModal(null); setSnapshot(null) }
        setError(errorLabel(code, zh))
      }
    } finally {
      running.current = false
      if (request === generation.current) setPending(false)
    }
  }
  const busy = pending || loading
  const { counts, options } = peerStatusSummary(snapshot?.peers ?? [], zh)
  const issueCount = snapshot?.peers.filter(item => item.status === "offline" || Boolean(item.error)).length ?? 0
  return <div ref={page} tabIndex={-1} className="node-links-page" aria-busy={busy}>
    <PageHeader title={zh ? "节点互联" : "Node links"} closeLabel={t("close")} helpLabel={t("pageHelp")}
      stats={snapshot?.local ? [
        { label: zh ? "对端节点" : "Peers", value: counts.all },
        { label: zh ? "在线" : "Online", value: counts.online, tone: counts.online > 0 ? "success" : "default" },
        ...(issueCount > 0 ? [{ label: zh ? "异常" : "Issues", value: issueCount, tone: "danger" as const }] : []),
      ] : []}
      helpContent={<div className="space-y-2">
        <p>{zh ? "在每台 Gate 配置本机名片，双方互相添加并核对身份。添加节点不会自动共享工具。" : "Configure each Gate’s local card. Add and verify the other node on both sides. Linking alone does not share tools."}</p>
        <p>{zh ? "服务共享设置本机向对方提供的工具。同步会读取对方向本机提供的目录。对端收到的服务不能再次共享。" : "Sharing controls which local tools a peer can use. Sync reads tools offered by that peer. Imported tools cannot be shared again."}</p>
      </div>}
      toolbar={snapshot?.local && <PageToolbar query={query} onQueryChange={setQuery} placeholder={zh ? "搜索已添加节点、区域或地址" : "Search linked nodes, areas or addresses"} clearLabel={t("clearSearch")} resetFilters={{ label: t("resetFilters"), disabled: !query && statusFilter === "all", onReset: resetFilters }}>
        <FilterRadio hideLabel label={zh ? "连接状态" : "Connection status"} value={statusFilter} onChange={value => setStatusFilter(value as PeerStatusFilter)} options={options} />
      </PageToolbar>}
      actions={snapshot?.local && <Button type="primary" disabled={busy} icon={<Plus aria-hidden size={16} />} onClick={() => open({ type: "peer" })}>{zh ? "添加节点" : "Add node"}</Button>} />
    {error && !modal && <Alert showIcon type="error" title={error} action={<Button disabled={busy} onClick={() => void load()}>{t("retry")}</Button>} />}
    {notice && <Alert showIcon type="success" closable title={notice} onClose={() => setNotice("")} />}
    {loading && !snapshot && <p role="status" className="text-sm text-muted-foreground">{t("loadingData")}</p>}
    {snapshot && !snapshot.local && <div className="node-peers-card"><InlineEmpty title={zh ? "先配置这台 Gate 的身份和地址" : "Set up this Gate’s identity and addresses"}
      description={zh ? "保存后可复制本机名片，与其他 Gate 互相添加。" : "Save the local card, then exchange cards with another Gate."}
      action={<Button type="primary" disabled={busy} onClick={() => open({ type: "local" })}>{zh ? "配置本机" : "Configure local node"}</Button>} /></div>}
    {snapshot?.local && <>
      <section className="node-local-card" aria-label={zh ? "本机节点" : "Local node"}>
        <div className="node-local-identity">
          <span className="node-local-icon" aria-hidden="true"><Network size={18} /></span>
          <div className="node-local-meta">
            <div className="node-local-title">
              <span>{zh ? "本机" : "Local"} · {snapshot.local.name}</span>
              <Tag color="processing">{snapshot.local.area}</Tag>
              {snapshot.discoverable && <Tag color="success">{zh ? "已允许推荐名片" : "Suggestions enabled"}</Tag>}
            </div>
            <div className="node-local-sub">
              <span>{snapshot.local.routes.length} {zh ? "条线路" : snapshot.local.routes.length === 1 ? "route" : "routes"}</span>
              <span aria-hidden="true">·</span>
              <LocalFingerprint key={snapshot.local.node_id} id={snapshot.local.node_id} zh={zh} />
            </div>
          </div>
        </div>
        <div className="node-local-actions">
          <Button icon={<IdCard size={15} aria-hidden="true" />} disabled={busy} onClick={() => open({ type: "copy" })}>{zh ? "本机名片" : "Local card"}</Button>
          <Button icon={<Settings2 size={15} aria-hidden="true" />} disabled={busy} onClick={() => open({ type: "local" })}>{zh ? "配置本机" : "Configure local node"}</Button>
        </div>
      </section>
      <PeerTable peers={snapshot.peers} query={query} statusFilter={statusFilter} disabled={busy} zh={zh} onReset={resetFilters} onAction={(action, peer) => {
        if (action === "sync" || action === "remove") void submit({ action, node_id: peer.node_id, expected_revision: snapshot.revision })
        else open({ type: action, peer })
      }} />
      {!!snapshot.suggestions.length && <Collapse className="node-suggestions-panel" size="small" items={[{
        key: "suggestions", label: <span className="node-suggestions-label"><span>{zh ? "待核对的节点" : "Suggested peers"}</span><Tag color="warning">{snapshot.suggestions.length}</Tag></span>,
        children: <div className="space-y-3">
          <p className="text-sm text-muted-foreground">{zh ? "以下名片来自已添加的对端，核对并保存前不会连接。" : "These cards came from linked peers. Gate connects only after your review and approval."}</p>
          <Table<NodeCard> className="link-table" rowKey="node_id" size="small" dataSource={snapshot.suggestions}
            pagination={{ pageSize: 10, hideOnSinglePage: true, showSizeChanger: false }}
            columns={[
              { title: zh ? "节点 / 区域" : "Node / Area", render: (_, card) => <strong>{card.name} · {card.area}</strong> },
              { title: zh ? "身份指纹" : "Fingerprint", render: (_, card) => <code className="gate-code-chip">{card.node_id}</code> },
              { title: zh ? "操作" : "Actions", width: 162, render: (_, card) =>
                <Button size="small" type="primary" ghost disabled={busy} onClick={() => open({ type: "peer", suggestion: card })}>{zh ? "核对并添加" : "Review and add"}</Button> },
            ]} />
        </div>,
      }]} />}
    </>}
    {modal?.type === "copy" && snapshot?.local && <CopyCard card={snapshot.local} zh={zh} t={t} onClose={close} onReturn={restoreFocus} />}
    {modal && modal.type !== "copy" && snapshot && <LinkEditor target={modal} snapshot={snapshot} onClose={close} onReturn={restoreFocus}
      locale={locale} t={t} pending={pending} error={error} onSubmit={change => void submit(change)} />}
    {confirmDialog}
  </div>
}
