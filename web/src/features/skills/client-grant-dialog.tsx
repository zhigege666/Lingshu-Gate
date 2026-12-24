import { useCallback, useEffect, useRef, useState } from "react"
import { Alert, Button, Radio, Select } from "antd"
import { useConfirm } from "@/components/confirm-dialog"
import { FormDialog } from "@/components/form-dialog"
import { authorizationKindLabel, type AuthorizationRow, type Kind } from "@/features/external-connections/my-authorizations-model"
import { OAuthRequestError } from "@/features/external-connections/oauth-api"
import type { Locale, TFunction } from "@/i18n"
import {
  readSkillClients, readSkillSelection, saveSkillSelection, skillClientLabel, skillGrantChange, skillGrantPath, SKILL_GRANT_LIMIT,
  type PublishedSkill, type SkillSelection,
} from "./skill-grants"

export function SkillClientPicker({ clients, selected, disabled, zh, onSelect }: {
  clients: AuthorizationRow[]; selected: string | undefined; disabled: boolean; zh: boolean
  onSelect: (client: AuthorizationRow) => void
}) {
  const options = clients.map(row => ({ value: row.key, label: skillClientLabel(row, zh) }))
  function select(key: string) {
    const row = clients.find(item => item.key === key)
    if (row) onSelect(row)
  }
  return <div className="flex items-start gap-4">
    <span id="skill-client-label" className="shrink-0 pt-1 font-medium">{zh ? "业务客户端" : "Business client"}</span>
    <div className="min-w-0 flex-1">
      {clients.length <= 5
        ? <Radio.Group aria-labelledby="skill-client-label" orientation="vertical" className="gap-2" value={selected} disabled={disabled}
            onChange={event => select(event.target.value)}>
          {options.map(item => <Radio key={item.value} value={item.value} className="break-all">{item.label}</Radio>)}
        </Radio.Group>
        : <Select aria-labelledby="skill-client-label" className="w-full" showSearch={{ optionFilterProp: "label" }}
            placeholder={zh ? "搜索名称、方式或标识" : "Search name, type or identifier"}
            getPopupContainer={node => node.parentElement!} value={selected} options={options} disabled={disabled} onChange={select} />}
    </div>
  </div>
}

export function SkillClientGrantDialog({ skill, published, locale, t, onClose, onRefresh, onAuthorize, returnFocus }: {
  skill: PublishedSkill; published: boolean; locale: Locale; t: TFunction
  onClose: () => void; onRefresh: () => void; onAuthorize: () => void; returnFocus: HTMLElement | null
}) {
  const zh = locale === "zh-CN"
  const [clients, setClients] = useState<AuthorizationRow[]>([])
  const [failedSources, setFailedSources] = useState<Kind[]>([])
  const [client, setClient] = useState<AuthorizationRow | null>(null)
  const [selection, setSelection] = useState<SkillSelection | null>(null)
  const [reading, setReading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [failure, setFailure] = useState<"read" | "conflict" | "unknown" | null>(null)
  const generation = useRef(0)
  const lock = useRef(false)
  const language = useRef(zh)
  language.current = zh
  const { confirm, confirmDialog } = useConfirm(t, true)
  const change = selection && skillGrantChange(selection, skill)
  const stale = Boolean(selection && !change)
  const full = Boolean(change && change.next.length > SKILL_GRANT_LIMIT)
  const skillLabel = skill.name + " · v" + skill.version

  const load = useCallback(async () => {
    const current = ++generation.current
    setReading(true)
    setFailure(null)
    setSaved(false)
    setClient(null)
    setSelection(null)
    setClients([])
    setFailedSources([])
    try {
      const result = await readSkillClients(language.current)
      if (current !== generation.current) return
      setClients(result.clients)
      setFailedSources(result.failed)
    } catch {
      if (current === generation.current) setFailure("read")
    } finally {
      if (current === generation.current) setReading(false)
    }
  }, [])
  useEffect(() => { void load(); return () => { generation.current++ } }, [load])

  async function choose(row: AuthorizationRow) {
    const path = skillGrantPath(row)
    if (!path || lock.current) return
    const current = ++generation.current
    setClient(row)
    setSelection(null)
    setReading(true)
    setSaved(false)
    setFailure(null)
    try {
      const data = await readSkillSelection(path, row.kind === "external" ? row.name : undefined)
      if (current === generation.current) setSelection(data)
    } catch {
      if (current === generation.current) setFailure("read")
    } finally {
      if (current === generation.current) setReading(false)
    }
  }

  async function review(trigger: HTMLElement) {
    if (!client || !selection || !change || full || lock.current || reading || failure) return
    const path = skillGrantPath(client)
    if (!path) return
    const current = generation.current
    const revoke = change.granted
    lock.current = true
    try {
      const ok = await confirm({
        title: revoke ? zh ? "撤销此项读取权限？" : "Revoke access to this skill?" : zh ? "确认授权变更" : "Confirm access",
        description: skillClientLabel(client, zh),
        details: <div className="space-y-2 break-words">
          <p className="font-medium">{revoke ? zh ? "移除 1 项" : "Remove 1 skill" : zh ? "新增 1 项" : "Add 1 skill"} · {skillLabel}</p>
          <p>{revoke
            ? zh ? "此客户端将无法继续读取该 Skill。已发布的版本保持不变。" : "This client will lose access to the skill. Its published version stays unchanged."
            : zh ? "此客户端可以读取正文和全部附件，后续发布的版本也会生效。" : "This client can read all files and will receive future published versions."}</p>
          <p>{zh ? "保留此客户端的其他 Skills 和工具范围。" : "Other skills and tool scopes stay unchanged."}</p>
        </div>,
        confirmText: revoke ? zh ? "确认撤销" : "Revoke access" : zh ? "确认授权" : "Grant access",
        cancelText: zh ? "返回选择" : "Back to selection",
        destructive: revoke, returnFocus: trigger,
      })
      if (!ok || current !== generation.current) return
      setSaving(true)
      setSaved(false)
      const verified = await saveSkillSelection(path, selection.selection_revision, change.next, selection.external_client_id ?? undefined)
      if (current !== generation.current) return
      setSelection(verified)
      setSaved(true)
      onRefresh()
    } catch (error) {
      if (current !== generation.current) return
      setSelection(null)
      setFailure(error instanceof OAuthRequestError && error.status >= 400 && error.status < 500 ? "conflict" : "unknown")
    } finally {
      lock.current = false
      if (current === generation.current) setSaving(false)
    }
  }

  function refreshSelection() {
    // 外部授权可能已换绑，须重新读取客户端列表并由用户选择。
    if (client && "scopes" in client.source) void choose(client)
    else void load()
    onRefresh()
  }

  const errors = {
    read: zh ? "读取授权失败，请刷新核对。" : "Could not load access. Refresh to check.",
    conflict: zh ? "授权、权限或版本可能已变化。请刷新核对后重新确认。" : "Access or the version may have changed. Refresh and review before confirming again.",
    unknown: zh ? "未能核实保存结果。请重新读取此客户端的授权清单再操作。" : "Save not verified. Reload this client’s selection before making another change.",
  }
  return <><FormDialog open title={(zh ? "授权给客户端" : "Client access") + " · " + skillLabel}
    description={zh ? "选择一条具有读取权限的业务授权。仅在确认后修改此客户端的选择。" : "Choose a business authorization with read access. Changes require separate confirmation."}
    closeLabel={t("close")} onClose={onClose} pending={saving} bodyClassName="space-y-4"
    onCloseAutoFocus={event => {
      if (!returnFocus?.isConnected || returnFocus.matches(":disabled")) return
      event.preventDefault()
      returnFocus.focus()
    }}
    onEscapeKeyDown={event => { if (event.target instanceof Element && event.target.closest('[role="combobox"][aria-expanded="true"]')) event.preventDefault() }}
    error={failure ? errors[failure] : null}
    footer={<>
      <Button type="link" disabled={saving} onClick={onAuthorize}>{zh ? "查看客户端授权" : "View client authorizations"}</Button>
      <Button disabled={saving} onClick={onClose}>{published && !saved && !change?.granted && !failure ? zh ? "稍后授权" : "Grant later" : t("close")}</Button>
      {stale ? <Button onClick={() => { onClose(); onRefresh() }}>{zh ? "刷新 Skill 列表" : "Refresh skill list"}</Button>
        : failure ? <Button disabled={reading} onClick={refreshSelection}>{zh ? "刷新核对" : "Refresh to verify"}</Button>
        : change?.granted ? <Button danger loading={saving} onClick={event => void review(event.currentTarget)}>{zh ? "撤销此项" : "Revoke this skill"}</Button>
        : <Button type="primary" disabled={!change || full || reading} loading={saving} onClick={event => void review(event.currentTarget)}>{zh ? "核对变更" : "Review change"}</Button>}
    </>}>
    {published && <Alert type="success" showIcon title={zh ? "发布成功" : "Published successfully"} />}
    {failedSources.length > 0 && <Alert type="warning" showIcon
      title={failedSources.map(kind => authorizationKindLabel(kind, zh)).join(" · ") + (zh ? " 读取失败，客户端列表可能不完整。" : " failed to load. The client list may be incomplete.")}
      action={<Button disabled={reading || saving} onClick={() => void load()}>{t("retry")}</Button>} />}
    {clients.length > 0 && <SkillClientPicker clients={clients} selected={client?.key} disabled={saving} zh={zh} onSelect={row => void choose(row)} />}
    {reading && <p role="status">{t("loadingData")}</p>}
    {!clients.length && !reading && !failure && !failedSources.length && <p role="status">{zh
      ? "暂无可用客户端。请在「客户端授权」中创建或检查有效的业务授权及读取权限。"
      : "No eligible clients. Create or check a business authorization with read access under Client authorizations."}</p>}
    {stale && <Alert type="warning" showIcon title={zh ? "Skill 已更新或停用，请刷新列表后重新核对发布版本。" : "This skill changed or was disabled. Refresh the list and review its published version."} />}
    {full && <p role="alert">{zh ? "此客户端已选满 512 个 Skills。请先在「客户端授权」调整选择。" : "This client already has 512 skills. Adjust its selection under Client authorizations first."}</p>}
    {client && change && !full && <div role="status" className="space-y-1 break-words">
      {saved ? <>
        <p className="font-medium">{change.granted ? zh ? "已授权给 " : "Access granted to " : zh ? "已撤销此项授权 · " : "Access revoked for "}{client.name}</p>
        <p>{zh ? "已回读授权清单。已连接的客户端可能需要刷新或重新连接。" : "Access verified. Connected clients may need to refresh or reconnect."}</p>
      </> : <p>{change.granted ? zh ? "此客户端已获授权，会跟随发布版本。" : "This client already has access and follows published versions."
        : zh ? "此客户端尚未获授权。确认后即可读取正文和全部附件。" : "This client has no access yet. Granting access allows it to read all files."}</p>}
    </div>}
  </FormDialog>{confirmDialog}</>
}
