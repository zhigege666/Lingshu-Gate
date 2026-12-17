import { ListPagination, ListViewport, useListPage } from "@/components/list-pagination"
import type { BuildRecord, DeploymentRecord } from "@/api/builds"
import { ActionMenu, ActionMenuItem } from "@/components/action-menu"
import { Badge } from "@/components/ui/badge"
import { localizeStatus, type TFunction } from "@/i18n"
import { uploadCopy } from "@/components/uploads/upload-copy"
import type { UploadItem } from "@/components/uploads/upload-types"

export function UploadList({ uploads, builds, deployments, selectedId, busy, loading, failed, filtered, query = "", onSelect, onDraft, onCreateBuild, onDelete, t }: { uploads: UploadItem[]; builds: BuildRecord[]; deployments: DeploymentRecord[]; selectedId: string; busy: boolean; loading: boolean; failed: boolean; filtered: boolean; query?: string; onSelect: (uploadId: string) => void; onDraft: (uploadId: string) => void; onCreateBuild: (uploadId: string) => void; onDelete: (uploadId: string) => void; t: TFunction }) {
  const c = uploadCopy(t)
  const paging = useListPage(uploads, query, 20)
  return (
    <div className="upload-history-list flex min-h-0 min-w-0 flex-1 flex-col gap-3" aria-busy={loading}>
        {loading && <p role="status" className="text-sm text-muted-foreground">{c.loading}</p>}
        <ListPagination paging={paging} t={t} />
        <ListViewport viewport={paging.viewport} label={c.records}>
        {uploads.length === 0 ? !loading && !failed && <div className="text-sm text-muted-foreground">{filtered ? c.noMatches : c.empty}</div> : paging.items.map((upload) => (
          <div key={upload.id} className={`flex min-w-0 flex-wrap items-center gap-3 rounded-md border p-2 transition-colors ${selectedId === upload.id ? "border-primary bg-primary/5" : "hover:bg-accent/40"}`}>
            <button type="button" disabled={busy} className="min-w-0 flex-1 basis-48 rounded-sm p-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60" onClick={() => onSelect(upload.id)}>
              <div className="break-words font-medium">{upload.filename}</div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><span>{upload.detected_runtime}</span><Badge variant="outline">{localizeStatus(t, projectStatus(upload.id, upload.status, builds, deployments))}</Badge></div>
            </button>
            <div className="min-w-0 max-w-full">
              <ActionMenu inline label={t("actions")}>
                <ActionMenuItem onClick={() => onDraft(upload.id)} disabled={busy}>{t("draftManifest")}</ActionMenuItem>
                <ActionMenuItem onClick={() => onCreateBuild(upload.id)} disabled={busy}>{t("createBuild")}</ActionMenuItem>
                <ActionMenuItem destructive onClick={() => onDelete(upload.id)} disabled={busy}>{t("delete")}</ActionMenuItem>
              </ActionMenu>
            </div>
          </div>
        ))}
        </ListViewport>
    </div>
  )
}

function projectStatus(uploadId: string, uploadStatus: string, builds: BuildRecord[], deployments: DeploymentRecord[]) {
  const build = builds.find((item) => item.upload_id === uploadId)
  return deployments.find((item) => item.build_id === build?.id)?.status || build?.status || uploadStatus
}
