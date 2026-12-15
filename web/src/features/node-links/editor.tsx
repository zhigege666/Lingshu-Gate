import { useId, useState } from "react"
import { Alert, Button, Checkbox, Input } from "antd"
import { useConfirm } from "@/components/confirm-dialog"
import { FormDialog } from "@/components/form-dialog"
import { useDraftCloseGuard } from "@/components/use-draft-close-guard"
import type { Locale, TFunction } from "@/i18n"
import type { LinkChange, LinkPolicy, LinkSnapshot, NodeCard, NodeProfile, Peer, Share } from "./api"
import { parseCard, peerIssue, profileIssues, publicCard } from "./model"
import { firstRoute, RouteEditor, RoutePolicy } from "./route-editor"
import { ShareEditor } from "./share-editor"

export type EditorTarget = { type: "local" } | { type: "peer"; peer?: Peer; suggestion?: NodeCard } | { type: "share"; peer: Peer }
type Draft =
  | { type: "local"; profile: NodeProfile; discoverable: boolean }
  | { type: "peer"; card: NodeCard | null; raw: string; policy: LinkPolicy }
  | { type: "share"; shares: Share[] }

function profile({ name, area, routes }: NodeProfile): NodeProfile {
  return { name: name.trim(), area: area.trim(), routes }
}

export function initialDraft(target: EditorTarget, snapshot: LinkSnapshot): Draft {
  if (target.type === "local") return {
    type: "local", profile: snapshot.local ? profile(snapshot.local) : { name: "", area: "", routes: [firstRoute()] },
    discoverable: snapshot.local ? snapshot.discoverable : false,
  }
  if (target.type === "share") return { type: "share", shares: target.peer.shares }
  const card = target.peer ?? target.suggestion
  return {
    type: "peer", raw: "", card: card ? publicCard(card) : null,
    policy: { enabled: target.peer?.enabled ?? true, allow_public: target.peer?.allow_public ?? false, allow_relay: target.peer?.allow_relay ?? false },
  }
}

export function draftChange(draft: Draft, target: EditorTarget, snapshot: LinkSnapshot, zh: boolean): { change?: LinkChange; issues: Record<string, string> } {
  const expected_revision = snapshot.revision
  if (target.type === "share" && draft.type === "share") {
    if (draft.shares.some(item => item.mode === "selected" && !item.tool_ids.length)) return { issues: { tools: zh ? "请指定工具" : "Choose tools" } }
    return { issues: {}, change: { action: "share", expected_revision, node_id: target.peer.node_id, shares: draft.shares } }
  }
  if (draft.type === "local" && target.type === "local") {
    const issues = profileIssues(draft.profile, zh)
    return Object.keys(issues).length ? { issues } : { issues, change: { action: "local", expected_revision, ...profile(draft.profile), discoverable: draft.discoverable } }
  }
  if (draft.type === "peer" && target.type === "peer" && draft.card) {
    const issues = profileIssues(draft.card, zh)
    const error = peerIssue(draft.card, snapshot, target.peer, zh)
    if (error) issues.card = error
    const card = { ...publicCard(draft.card), ...profile(draft.card) }
    return Object.keys(issues).length ? { issues } : { issues, change: { action: "peer", expected_revision, card, ...draft.policy } }
  }
  return { issues: { raw: zh ? "请粘贴完整的公开名片 JSON。" : "Paste the complete public card JSON." } }
}

export function LinkEditor({ snapshot, target, locale, t, pending, error, onSubmit, onClose, onReturn }: {
  snapshot: LinkSnapshot; target: EditorTarget; locale: Locale; t: TFunction; pending: boolean
  error: string; onSubmit: (change: LinkChange) => void; onClose: () => void; onReturn: () => void
}) {
  const zh = locale === "zh-CN", id = useId()
  const [initial] = useState(() => initialDraft(target, snapshot))
  const [draft, setDraft] = useState(initial)
  const [attempted, setAttempted] = useState(false)
  const { confirm, confirmDialog } = useConfirm(t, true)
  const dirty = JSON.stringify(initial) !== JSON.stringify(draft)
  const close = useDraftCloseGuard({ dirty, pending, locale, confirm, onClose })
  const { change, issues } = draftChange(draft, target, snapshot, zh)
  const title = target.type === "local" ? (zh ? "配置本机" : "Configure local node")
    : target.type === "share" ? (zh ? "共享给 " : "Share with ") + target.peer.name
    : target.peer ? (zh ? "编辑节点线路" : "Edit node routes") : (zh ? "添加节点" : "Add node")
  const canSave = dirty || (target.type === "peer" && !target.peer)
  const submit = () => {
    if (pending || !canSave) return
    setAttempted(true)
    if (change) onSubmit(change)
    else requestAnimationFrame(() => document.getElementById(id)?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus())
  }
  return <>
    <FormDialog open title={title} closeLabel={t("close")} onClose={() => void close()} onCloseAutoFocus={event => { event.preventDefault(); onReturn() }}
      dirty={dirty} pending={pending} className="node-links-editor" error={error}
      footer={<>
        <Button disabled={pending} onClick={() => void close()}>{t("cancel")}</Button>
        <Button type="primary" disabled={!canSave || pending} loading={pending} onClick={submit}>{zh ? "预览变更" : "Preview changes"}</Button>
      </>}>
      <div id={id} className="grid min-w-0 grid-cols-1 gap-4">
        {target.type === "local" && draft.type === "local" && <>
          <p className="text-sm text-muted-foreground">{zh
            ? "设置其他 Gate 可以连接的地址。更新地址后，请将新名片发给已配对节点核对。"
            : "Set addresses that other Gates can reach. Send the updated card to your peers after changing an address."}</p>
          <RouteEditor profile={draft.profile} onChange={value => setDraft({ ...draft, profile: value })} issues={issues} attempted={attempted} disabled={pending} zh={zh} />
          <Checkbox checked={draft.discoverable} disabled={pending} onChange={event => setDraft({ ...draft, discoverable: event.target.checked })}>
            {zh ? "允许已配对节点将本机名片推荐给其他对端（含地址，仍需分别确认）"
              : "Allow paired nodes to suggest this card, including its addresses, to other peers. Each new link still requires approval on both sides."}
          </Checkbox>
        </>}
        {target.type === "peer" && draft.type === "peer" && <>
          {!draft.card && <div className="gate-form-row">
            <label className="gate-form-label" htmlFor={id + "-card"}>{zh ? "对端名片" : "Peer card"}</label>
            <div className="gate-form-control">
              <Input.TextArea id={id + "-card"} rows={6} value={draft.raw} autoComplete="off" spellCheck={false} disabled={pending} aria-required
                aria-describedby={(attempted || draft.raw) ? id + "-error " + id + "-help" : id + "-help"}
                aria-invalid={Boolean(attempted || draft.raw)} onChange={event => {
                  const raw = event.target.value, card = parseCard(raw)
                  // 完整解析后只保留可编辑的公开字段，无效输入始终留在当前草稿中。
                  setDraft({ ...draft, raw: card ? "" : raw, card })
                  if (card) {
                    setAttempted(false)
                    requestAnimationFrame(() => document.getElementById(id + "-fingerprint")?.focus())
                  }
                }} />
              {(attempted || draft.raw) && <p id={id + "-error"} role="alert" className="text-sm text-destructive">{issues.raw}</p>}
              <p className="gate-form-help" id={id + "-help"}>{zh
                ? "请从对端的“节点互联”复制本机名片。双方需要互相添加，只有对方主动共享的服务才能同步到这里。"
                : "Copy the card from the peer’s Node links page. Each side adds the other. Only services shared by the peer can sync here."}</p>
            </div>
          </div>}
          {draft.card && <>
            <div className="gate-form-row">
              <div className="gate-form-label">{zh ? "身份指纹" : "Fingerprint"}</div>
              <div className="gate-form-control">
                <code className="break-all" tabIndex={-1} id={id + "-fingerprint"}>{draft.card.node_id}</code>
                <Button size="small" className="justify-self-start" disabled={pending}
                  onClick={async () => {
                    if (dirty && !(await confirm({ title: zh ? "清空当前节点草稿？" : "Clear this node draft?", destructive: true }))) return
                    setDraft({ ...draft, raw: "", card: null, policy: initial.type === "peer" ? initial.policy : draft.policy })
                    setAttempted(false)
                    requestAnimationFrame(() => document.getElementById(id + "-card")?.focus())
                  }}>{zh ? "重新粘贴名片" : "Paste card again"}</Button>
              </div>
            </div>
            {issues.card ? <Alert type="error" title={issues.card} /> : !target.peer && <Alert type="warning" showIcon
              title={zh ? "请通过可信渠道与对端核对完整指纹和每个地址后再添加。" : "Verify the full fingerprint and each address with the peer over a trusted channel."} />}
            <RouteEditor profile={draft.card} onChange={next => setDraft({ ...draft, card: { ...draft.card!, ...next } })} issues={issues} attempted={attempted} disabled={pending} zh={zh} />
            <RoutePolicy policy={draft.policy} onChange={policy => setDraft({ ...draft, policy })} disabled={pending} zh={zh} />
            {draft.policy.enabled && draft.card.routes.every(route => (route.kind === "public" && !draft.policy.allow_public)
              || (route.kind === "relay" && !draft.policy.allow_relay)
              || (route.kind === "lan" && snapshot.local?.area !== draft.card?.area.trim())) && <Alert showIcon type="warning"
                title={zh ? "当前未允许任何线路，保存后将无法主动同步。" : "No routes are allowed. This node will be unable to start a sync."} />}
            {snapshot.local?.area !== draft.card.area.trim() && draft.card.routes.some(route => route.kind === "lan") && <p className="text-sm text-muted-foreground">{zh
              ? "网络区域与本机不同，将跳过局域网地址。如果通过组网的子网路由访问该地址，请将此线路改为组网。"
              : "This peer is in a different area. LAN routes will be skipped. For a subnet routed through your overlay, mark that address as Overlay."}</p>}
          </>}
        </>}
        {target.type === "share" && draft.type === "share" && <ShareEditor services={snapshot.services} saved={target.peer.shares} inactive={target.peer.inactive_shares}
          shares={draft.shares} onChange={shares => setDraft({ ...draft, shares })} attempted={attempted} disabled={pending} zh={zh} />}
      </div>
    </FormDialog>
    {confirmDialog}
  </>
}
