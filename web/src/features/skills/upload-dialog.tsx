import { useRef, useState } from "react"
import { Button } from "antd"
import { skillApi, UploadError, type UploadedVersion } from "@/api/skills"
import { useConfirm } from "@/components/confirm-dialog"
import { FormDialog } from "@/components/form-dialog"
import { useDraftCloseGuard } from "@/components/use-draft-close-guard"
import type { Locale, TFunction } from "@/i18n"

const issues: Record<string, [string, string]> = {
  file_uri: ["本机文件 URI", "Local file URI"],
  posix: ["绝对路径", "Absolute path"],
  windows_drive: ["盘符路径", "Drive path"],
  unc: ["网络共享路径", "Network share"],
  home: ["用户目录", "Home directory"],
  unsupported_text: ["不支持的文件编码或类型", "Unsupported encoding or file type"],
}

export function uploadProblem(error: unknown, zh: boolean) {
  const messages: Record<string, [string, string]> = {
    skill_path_validation_failed: ["请用包内相对路径替换本机路径。文本使用 UTF-8，图片放在 assets/ 下。", "Use package-relative paths and UTF-8 text. Keep images under assets/."],
    invalid_skill_metadata: ["请检查 SKILL.md 顶部的 YAML、name 和 description。", "Check the YAML header, name and description in SKILL.md."],
    invalid_skill_archive: ["请检查文件类型、路径和重名项，只保留一个 Skill 根目录及一个 SKILL.md。", "Check file types, paths and duplicates. Include one skill root and one SKILL.md."],
    skill_archive_too_large: ["超出文件数或大小限制，请精简后重试。", "Reduce the number or size of files and retry."],
  }
  if (error instanceof UploadError) {
    if (zh && error.code === "invalid_skill_metadata") return error.message
    return messages[error.code]?.[zh ? 0 : 1] ?? error.message
  }
  return zh ? "未能确认上传结果。请刷新列表核对，选中的文件仍然保留。" : "Upload not confirmed. Refresh the list to check. Your selection was kept."
}

export function scanReport(problem: UploadError) {
  // 仅导出包内定位信息，避免把错误原文或未知响应字段写入文件。
  const rows = problem.issues.map(({ file, line, code }) => ({ file, line, code }))
  return JSON.stringify({ truncated: problem.truncated, issues: rows }, null, 2)
}

function downloadReport(problem: UploadError) {
  const link = document.createElement("a")
  link.href = URL.createObjectURL(new Blob([scanReport(problem)], { type: "application/json" }))
  link.download = "lingshu-gate-skill-scan.json"
  try { link.click() } finally { setTimeout(() => URL.revokeObjectURL(link.href), 0) }
}

function ScanFindings({ problem, zh }: { problem: UploadError; zh: boolean }) {
  const count = problem.issues.length
  if (!count) return null
  const summary = problem.truncated
    ? (zh ? `问题超过 ${count} 项，报告仅含前 ${count} 项` : `More than ${count} issues. Report limited to the first ${count}.`)
    : (zh ? `发现 ${count} 项问题` : `${count} issue${count === 1 ? "" : "s"} found`)
  return <section className="space-y-2">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span role="status">{summary}{count > 20 && (zh ? "，下方显示前 20 项" : " Showing the first 20.")}</span>
      <Button size="small" onClick={() => downloadReport(problem)}>{zh ? "导出扫描报告" : "Export scan report"}</Button>
    </div>
    <ul className="space-y-1 break-all text-sm">
      {problem.issues.slice(0, 20).map((item, i) => <li key={i}><code>{item.file}{item.line ? ":" + item.line : ""}</code> · {issues[item.code]?.[zh ? 0 : 1] ?? item.code}</li>)}
    </ul>
  </section>
}

export function SkillUploadDialog({ locale, t, onClose, onUploaded }: {
  locale: Locale; t: TFunction; onClose: () => void; onUploaded: (item: UploadedVersion) => void
}) {
  const zh = locale === "zh-CN"
  const [files, setFiles] = useState<File[]>([])
  const [error, setError] = useState("")
  const [problem, setProblem] = useState<UploadError | null>(null)
  const [pending, setPending] = useState(false)
  const lock = useRef(false)
  const single = useRef<HTMLInputElement>(null)
  const directory = useRef<HTMLInputElement>(null)
  const { confirm, confirmDialog } = useConfirm(t, true)
  const close = useDraftCloseGuard({ dirty: files.length > 0, pending, locale, confirm, onClose })
  function select(input: HTMLInputElement) {
    const next = Array.from(input.files || [])
    if (!next.length) return
    input.value = ""
    setFiles(next)
    setProblem(null)
    setError("")
  }
  async function submit() {
    if (!files.length || lock.current) return
    lock.current = true
    setPending(true)
    setError("")
    setProblem(null)
    try {
      onUploaded(await skillApi.upload(files))
    } catch (cause) {
      setError(uploadProblem(cause, zh))
      if (cause instanceof UploadError) setProblem(cause)
    } finally {
      lock.current = false
      setPending(false)
    }
  }
  const root = files[0]?.webkitRelativePath?.split("/")[0] || files[0]?.name
  return <><FormDialog open title={zh ? "上传 Skill" : "Upload skill"} closeLabel={t("close")} pending={pending}
    dirty={files.length > 0} error={error} onClose={() => void close()} bodyClassName="space-y-4"
    description={zh ? "扫描通过后保存为未发布版本。同名内容相同的版本不会重复创建。" : "Validated uploads stay unpublished. Identical versions are reused."}
    footer={<><Button disabled={pending} onClick={() => void close()}>{t("cancel")}</Button>
      <Button type="primary" loading={pending} disabled={!files.length} onClick={() => void submit()}>{zh ? "扫描并保存" : "Scan and save"}</Button></>}>
    <div className="flex items-start gap-4">
      <span id="skill-source" className="shrink-0 pt-1 font-medium">{zh ? "本地文件" : "Local files"}</span>
      <div role="group" aria-labelledby="skill-source" className="min-w-0 space-y-2">
        <div className="flex flex-wrap gap-2">
          <input hidden type="file" accept=".zip,.md" ref={single} onChange={event => select(event.currentTarget)} />
          <input hidden type="file" multiple ref={node => { directory.current = node; node?.setAttribute("webkitdirectory", "") }} onChange={event => select(event.currentTarget)} />
          <Button disabled={pending} onClick={() => single.current?.click()}>{zh ? "选择 ZIP 或 SKILL.md" : "Choose ZIP or SKILL.md"}</Button>
          <Button disabled={pending} onClick={() => directory.current?.click()}>{zh ? "选择文件夹" : "Choose folder"}</Button>
        </div>
        {root && <div role="status" className="break-all">{root} · {files.length} {zh ? "个文件" : "files"}</div>}
        <p className="text-sm text-muted-foreground">{zh ? "ZIP 和单个文件最大 4 MiB，解压后共 16 MiB，最多 512 项。上传前移除密钥、本机配置及 __pycache__ 等缓存文件。" : "Max 4 MiB per ZIP or file, 16 MiB expanded, 512 entries. Remove secrets, machine settings, and cache files such as __pycache__ first."}</p>
      </div>
    </div>
    {problem && <ScanFindings problem={problem} zh={zh} />}
  </FormDialog>{confirmDialog}</>
}
