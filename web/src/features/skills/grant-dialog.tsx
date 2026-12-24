import { useCallback, useEffect, useRef, useState } from "react"
import { Button, Checkbox, Input } from "antd"
import { FormDialog } from "@/components/form-dialog"
import { useConfirm } from "@/components/confirm-dialog"
import { useDraftCloseGuard } from "@/components/use-draft-close-guard"
import type { AuthorizationRow } from "@/features/external-connections/my-authorizations-model"
import {
  readSkillSelection, saveSkillSelection, selectedSkillIds, skillClientLabel, skillGrantPath, SKILL_GRANT_LIMIT, type SkillSelection,
} from "./skill-grants"
import type { Locale, TFunction } from "@/i18n"

function grantFailure(error: unknown) {
  return error instanceof Error && error.message === "skill_client_changed" ? "changed" : "unknown"
}

export function SkillGrantDialog({ target, locale, t, onClose }: {
  target: AuthorizationRow; locale: Locale; t: TFunction; onClose: () => void
}) {
  const zh = locale === "zh-CN"
  const path = skillGrantPath(target)
  const externalClientId = target.kind === "external" ? target.name : undefined
  const clientLabel = skillClientLabel(target, zh)
  const [options, setOptions] = useState<SkillSelection | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [query, setQuery] = useState("")
  const [busy, setBusy] = useState(true)
  const [failure, setFailure] = useState<"changed" | "unknown" | null>(null)
  const generation = useRef(0)
  const { confirm, confirmDialog } = useConfirm(t, true)
  const dirty = Boolean(options?.skills.some(item => item.selected !== selected.includes(item.id)))
  const close = useDraftCloseGuard({ dirty, pending: busy, locale, confirm, onClose })
  const load = useCallback(async () => {
    if (!path) return
    const current = ++generation.current
    setBusy(true)
    setFailure(null)
    try {
      const data = await readSkillSelection(path, externalClientId)
      if (current !== generation.current) return
      setOptions(data)
      setSelected(selectedSkillIds(data))
    } catch (error) {
      if (current === generation.current) setFailure(grantFailure(error))
    } finally { if (current === generation.current) setBusy(false) }
  }, [path, externalClientId])
  useEffect(() => { void load(); return () => { generation.current++ } }, [load])

  async function save(trigger: HTMLElement) {
    if (!path || !options || !dirty || busy || failure || selected.length > SKILL_GRANT_LIMIT) return
    const current = generation.current
    setBusy(true)
    try {
      const ok = await confirm({
        title: zh ? "更新此授权的 Skills？" : "Update skills for this authorization?",
        description: clientLabel + "\n" + selected.length + (zh ? " 个已选。客户端可以读取正文和所有附件，之后会跟随新发布的版本。取消勾选将立即阻止后续读取。" : " selected. This client can read all files and follow newly published versions. Deselecting blocks future reads immediately."),
        details: <ul className="max-h-52 overflow-y-auto break-words">{options.skills.filter(item => item.selected !== selected.includes(item.id)).map(item =>
          <li key={item.id}>{selected.includes(item.id) ? "+ " : "− "}{item.name} · v{item.version}</li>)}</ul>,
        returnFocus: trigger,
      })
      if (!ok || current !== generation.current) return
      await saveSkillSelection(path, options.selection_revision, selected, externalClientId)
      if (current === generation.current) onClose()
    } catch (error) {
      if (current === generation.current) setFailure(grantFailure(error))
    } finally { if (current === generation.current) setBusy(false) }
  }

  async function reload() {
    if (dirty && !(await confirm({ title: zh ? "重新读取已保存的选择？" : "Reload saved selections?",
      description: zh ? "当前未提交的选择会被替换。" : "Unsaved choices will be replaced.", destructive: true }))) return
    void load()
  }
  const visible = options?.skills.filter(item => (item.name + " " + item.description).toLowerCase().includes(query.trim().toLowerCase())) ?? []
  return <><FormDialog open title={"Skills · " + clientLabel} closeLabel={t("close")} pending={busy} dirty={dirty}
    description={zh ? "仅向这条授权提供已勾选的 Skill，仍受读取范围限制。修改后请刷新客户端或重新连接。" : "Only selected skills are shared with this authorization, subject to its read scopes. Refresh or reconnect after saving."}
    onClose={() => void close()} bodyClassName="space-y-3"
    error={failure === "changed" ? zh ? "外部授权已更换客户端。请关闭弹窗，刷新授权列表后重新选择。" : "The external client changed. Close this dialog, refresh the authorization list and select the client again."
      : failure ? zh ? "读取或保存未确认。请刷新核对已保存的选择后再操作。" : "Load or save not confirmed. Refresh to verify your choices." : null}
    footer={<><Button disabled={busy} onClick={() => void close()}>{t("cancel")}</Button>
      {failure === "changed" ? null : failure ? <Button onClick={() => void reload()}>{zh ? "刷新核对" : "Refresh"}</Button>
        : <Button type="primary" loading={busy} disabled={!dirty || selected.length > SKILL_GRANT_LIMIT} onClick={event => void save(event.currentTarget)}>{t("save")}</Button>}</>}>
    {busy && !options && <div role="status">{t("loadingData")}</div>}
    {options && <>
      <div className="flex items-center gap-3">
        <Input allowClear aria-label={zh ? "搜索已发布的 Skills" : "Search published skills"} value={query}
          placeholder={zh ? "搜索名称和描述" : "Search name and description"} onChange={event => setQuery(event.target.value)} />
        <span className="shrink-0" role="status">{zh ? "已选 " : "Selected "}{selected.length} / {SKILL_GRANT_LIMIT}</span>
      </div>
      {!options.skills.length ? <p>{zh ? "还没有已发布的 Skill。请先到「Skills」上传并发布。" : "Upload and publish a skill in Skills first."}</p>
        : !visible.length ? <p>{t("noMatchingRecords")}</p> : <div className="divide-y">
          {visible.map(item => <div key={item.id} className="py-3">
            <Checkbox checked={selected.includes(item.id)} disabled={busy || Boolean(failure) || (selected.length >= SKILL_GRANT_LIMIT && !selected.includes(item.id))}
              onChange={event => setSelected(previous => event.target.checked ? [...previous, item.id] : previous.filter(id => id !== item.id))}>
              <span className="break-all font-medium">{item.name} · v{item.version}</span>
              <span className="block break-words text-sm text-muted-foreground">{item.description}</span>
            </Checkbox>
          </div>)}
        </div>}
    </>}
  </FormDialog>{confirmDialog}</>
}
