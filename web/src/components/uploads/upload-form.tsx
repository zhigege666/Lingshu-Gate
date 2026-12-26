import { createPortal } from "react-dom"
import { useEffect, useId, useRef } from "react"
import { UploadCloud } from "lucide-react"
import { FieldLabel } from "@/components/field-help"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import type { TFunction } from "@/i18n"

export function UploadForm({ busy, selectedFile, onFileChange, onUpload, t, actionContainer }: { busy: boolean; selectedFile: File | null; onFileChange: (file: File | null) => void; onUpload: () => void; t: TFunction; actionContainer?: HTMLElement | null }) {
  const input = useRef<HTMLInputElement>(null)
  const fieldId = useId()
  const zh = t("uploads") === "项目上传"
  useEffect(() => { if (!selectedFile && input.current) input.current.value = "" }, [selectedFile])
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle aria-label={t("uploadZip")}><label htmlFor={fieldId}><FieldLabel label={t("uploadZip")} help={t("uploadDesc")} helpId={`${fieldId}-help`} zh={zh} /></label></CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <label htmlFor={fieldId} className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-[var(--radius-panel)] border border-dashed border-primary/35 bg-muted/40 px-4 py-6 text-center transition-colors hover:border-primary/65 hover:bg-primary/[0.04]">
          <span className="flex size-10 items-center justify-center rounded-[var(--radius-control)] border border-primary/20 bg-primary/10 text-primary" aria-hidden="true"><UploadCloud className="size-5" /></span>
          <span className="text-sm font-medium text-foreground">{selectedFile ? selectedFile.name : (zh ? "点击选择项目 ZIP 压缩包" : "Select a project ZIP archive")}</span>
          <span className="font-mono text-xs text-muted-foreground">{selectedFile ? `${(selectedFile.size / 1024).toFixed(1)} KB` : ".zip"}</span>
        </label>
        <Input ref={input} id={fieldId} disabled={busy} aria-label={t("uploadZip")} aria-describedby={`${fieldId}-help`} type="file" accept=".zip,application/zip" onChange={(event) => onFileChange(event.target.files?.[0] || null)} />
        {actionContainer ? createPortal(<Button onClick={onUpload} disabled={busy || !selectedFile}>{t("uploadAndAnalyze")}</Button>, actionContainer) : <Button onClick={onUpload} disabled={busy || !selectedFile}>{t("uploadAndAnalyze")}</Button>}
      </CardContent>
    </Card>
  )
}
