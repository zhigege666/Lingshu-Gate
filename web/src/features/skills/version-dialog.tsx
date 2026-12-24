import { useCallback, useEffect, useRef, useState } from "react"
import { Button, Radio, Select, Tag } from "antd"
import { skillApi, type SkillDetail, type SkillFile, type SkillPreview } from "@/api/skills"
import { useConfirm } from "@/components/confirm-dialog"
import { FormDialog } from "@/components/form-dialog"
import { formatDateTime } from "@/lib/utils"
import type { Locale, TFunction } from "@/i18n"
import type { PublishedSkill } from "./skill-grants"

type Selection = { id: string; digest?: string }

export function SkillVersionDialog({ target, locale, t, onClose, onChanged }: {
  target: Selection; locale: Locale; t: TFunction; onClose: () => void; onChanged: (skill: PublishedSkill | null) => void
}) {
  const zh = locale === "zh-CN"
  const [detail, setDetail] = useState<SkillDetail | null>(null)
  const [digest, setDigest] = useState("")
  const [files, setFiles] = useState<SkillFile[]>([])
  const [preview, setPreview] = useState<SkillPreview | null>(null)
  const [error, setError] = useState("")
  const [reading, setReading] = useState(false)
  const [saving, setSaving] = useState(false)
  const generation = useRef(0)
  const lock = useRef(false)
  const { confirm, confirmDialog } = useConfirm(t, true)
  const version = detail?.versions.find(item => item.digest === digest)
  const load = useCallback(async (selected?: string, path = "SKILL.md", offset = 0, reload = false) => {
    const current = ++generation.current
    setReading(true)
    setError("")
    setPreview(null)
    if (reload) setDetail(null)
    if (path === "SKILL.md" && !offset) setFiles([])
    try {
      let next = selected
      if (reload) {
        const info = await skillApi.detail(target.id)
        if (generation.current !== current) return
        setDetail(info)
        next = info.versions.find(item => item.digest === selected)?.digest ?? info.versions[0]?.digest
      }
      if (!next) throw new Error("skill_version_not_found")
      setDigest(next)
      const data = await skillApi.file(target.id, next, path, offset)
      if (generation.current !== current) return
      if (data.files) setFiles(data.files)
      setPreview(data)
    } catch {
      if (generation.current === current) setError(zh ? "无法读取此版本，请刷新核对。" : "Unable to load this version. Refresh to check.")
    } finally {
      if (generation.current === current) setReading(false)
    }
  }, [target.id, zh])
  useEffect(() => {
    void load(target.digest, "SKILL.md", 0, true)
    return () => { generation.current++ }
  }, [target.digest, load])

  async function change(disable: boolean, trigger: HTMLElement) {
    if (!detail || !version || !preview || lock.current || error) return
    const label = disable ? zh ? "停用" : "Disable" : zh ? "发布" : "Publish"
    const info = disable
      ? zh ? "停用后将清除该 Skill 的所有客户端授权。再次发布时须重新授权。" : "Disabling removes all client grants for this skill. Republishing requires granting access again."
      : zh ? "已获授权的客户端会读取此版本。新客户端需要单独授权，发布不会自动授予访问权限。" : "Clients with access will receive this version. New clients need a separate grant."
    const current = generation.current
    lock.current = true
    try {
      const name = disable ? detail.name : detail.name + " · v" + version.version
      if (!(await confirm({ title: label + " " + name + (zh ? "？" : "?"), description: info, confirmText: label, destructive: disable, returnFocus: trigger }))) return
      if (current !== generation.current) return
      setSaving(true)
      const requested = disable ? null : digest
      const result = await skillApi.publish({ skill_id: detail.id, digest: requested, expected_revision: detail.revision })
      if (current !== generation.current) return
      if (result.id !== detail.id || result.active_digest !== requested || !Number.isInteger(result.revision)) {
        throw new Error("unexpected_publication")
      }
      onChanged(requested ? { id: result.id, name: detail.name, digest: requested, version: version.version, revision: result.revision } : null)
    } catch {
      if (current === generation.current) setError(zh ? "未能确认变更。请刷新核对当前发布版本后再操作。" : "Change not confirmed. Refresh to verify the published version before retrying.")
    } finally { lock.current = false; setSaving(false) }
  }

  const blocked = saving || reading || !preview || Boolean(error)
  const options = detail?.versions.map(item => ({ value: item.digest, label: "v" + item.version + (item.digest === detail.active_digest ? (zh ? " · 已发布" : " · Published") : "") })) ?? []
  return <><FormDialog open title={detail?.name ?? (zh ? "Skill 版本" : "Skill versions")} closeLabel={t("close")}
    className="sm:max-w-[920px]" bodyClassName="space-y-4" onClose={onClose} error={error} pending={saving}
    footer={<>
      {detail?.active_digest && <Button danger disabled={blocked} onClick={event => void change(true, event.currentTarget)}>{zh ? "停用 Skill" : "Disable skill"}</Button>}
      <Button disabled={saving} onClick={onClose}>{t("close")}</Button>
      {error ? <Button disabled={saving || reading} onClick={() => void load(digest, "SKILL.md", 0, true)}>{zh ? "刷新核对" : "Refresh"}</Button>
        : version && digest !== detail?.active_digest && <Button type="primary" loading={saving} disabled={blocked} onClick={event => void change(false, event.currentTarget)}>{zh ? "发布此版本" : "Publish version"}</Button>}
    </>}>
    {detail && <>
      <div className="flex items-start gap-4"><span className="w-20 shrink-0 pt-1" id="skill-version-label">{zh ? "版本" : "Version"}</span>
        <div className="min-w-0 flex-1 space-y-2">
          {options.length === 1 ? <Tag>{options[0].label}</Tag> : options.length <= 5
            ? <Radio.Group aria-labelledby="skill-version-label" value={digest} options={options} disabled={saving} onChange={e => void load(e.target.value)} />
            : <Select className="w-full" aria-labelledby="skill-version-label" getPopupContainer={node => node.parentElement!} value={digest} options={options} disabled={saving} onChange={value => void load(value)} />}
          {version && <>
            <p className="break-words">{version.description}</p>
            <p className="text-sm text-muted-foreground">{formatDateTime(version.created_at)} · {version.file_count} {zh ? "个文件" : "files"} · {version.size_bytes.toLocaleString()} B</p>
            <code className="block break-all text-xs text-muted-foreground">SHA-256 {version.digest}</code>
          </>}
        </div>
      </div>
      {!!files.length && <div className="flex items-center gap-4">
        <label htmlFor="skill-file" className="w-20 shrink-0">{zh ? "文件预览" : "File"}</label>
        <Select id="skill-file" showSearch optionFilterProp="label" className="min-w-0 flex-1" disabled={reading || saving}
          value={preview?.path} getPopupContainer={node => node.parentElement!} onChange={path => void load(digest, path)}
          options={files.map(file => ({ label: file.path, value: file.path }))} />
      </div>}
    </>}
    {reading && <div role="status">{t("loadingData")}</div>}
    {preview && <>
      {preview.encoding === "utf-8" ? <pre className="whitespace-pre-wrap break-words rounded-lg border bg-muted p-4 text-sm">{preview.text}</pre>
        : <p>{zh ? "二进制资源，控制台不解析文件内容。" : "The console does not render binary assets."}</p>}
      {preview.encoding === "utf-8" && (preview.offset > 0 || preview.next_offset !== null) && <div className="flex flex-wrap gap-2">
        <Button disabled={saving || !preview.offset} onClick={() => void load(digest, preview.path)}>{zh ? "返回开头" : "Back to start"}</Button>
        <Button disabled={saving || preview.next_offset === null} onClick={() => void load(digest, preview.path, preview.next_offset ?? 0)}>{zh ? "下一段" : "Next section"}</Button>
      </div>}
    </>}
  </FormDialog>{confirmDialog}</>
}
