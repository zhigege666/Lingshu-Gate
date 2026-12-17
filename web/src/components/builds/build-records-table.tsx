import "./build-records-table.css"
import { RemainingList } from "@/components/list-pagination"
import { useMemo, useState } from "react"
import { RecordListToolbar } from "./record-list-toolbar"
import type { BuildRecord } from "@/api/builds"
import { ActionMenu, ActionMenuItem } from "@/components/action-menu"
import { formatDateTime, shortId } from "@/components/builds/build-utils"
import { StatusBadge } from "@/components/builds/status-badge"
import { ColGroup, SortHead, useColumnWidths, usePagedSorted } from "@/components/table-tools"
import { Card, CardContent } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import type { TFunction } from "@/i18n"
import { buildPageText } from "@/pages/builds-page-text"
import { TableEmptyRow } from "@/pages/page-utils"

const ACTIVE_BUILD_STATUSES = new Set(["queued", "running", "cancel_requested"])
const RETRYABLE_BUILD_STATUSES = new Set(["failed", "cancelled", "unsupported"])

function sortValue(build: BuildRecord, key: string): string | number | null | undefined {
  if (key === "id") return build.id
  if (key === "runtime") return build.runtime
  if (key === "status") return build.status
  if (key === "created_at") return build.created_at
  if (key === "updated_at") return build.updated_at
  return undefined
}

type BuildRecordsTableProps = {
  builds: BuildRecord[]
  busy: boolean
  selectedBuildId: string
  canRequestStop: (build: BuildRecord) => boolean
  onShowBuild: (build: BuildRecord) => void
  onLoadLogs: (build: BuildRecord) => void
  onRequestStop: (buildId: string) => void
  onDeploy: (buildId: string) => void
  onRetry: (build: BuildRecord) => void
  onDelete: (build: BuildRecord) => void
  t: TFunction
}

export function BuildRecordsTable({ builds, busy, selectedBuildId, canRequestStop, onShowBuild, onLoadLogs, onRequestStop, onDeploy, onRetry, onDelete, t }: BuildRecordsTableProps) {
  const [query, setQuery] = useState("")
  const [status, setStatus] = useState("")
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return builds.filter((row) => {
      if (status && row.status !== status) return false
      if (!needle) return true
      const managers = row.steps?.map(step => step.package_manager ? `${step.package_manager.name}@${step.package_manager.version}` : "").filter(Boolean).join(" ") || ""
      return `${row.id} ${row.upload_id} ${row.runtime} ${row.status} ${row.entrypoint || ""} ${managers}`.toLowerCase().includes(needle)
    })
  }, [builds, query, status])
  const { pageRows, page, setPage, total, sortKey, sortDir, toggleSort } = usePagedSorted(filtered, { filterKey: JSON.stringify([query, status]), pageSize: 10, initialSortKey: "created_at", getSortValue: sortValue })
  const { widths, startResize } = useColumnWidths("lingshu-gate-cols-builds", { id: 200, runtime: 110, status: 120, created_at: 170, updated_at: 170 })
  const tx = (key: string) => buildPageText(t, key)

  return <Card role="region" aria-label={t("buildRecords")}>
    <CardContent className="delivery-records-content">
      <RemainingList bottomGap={40}>
      <RecordListToolbar kind="build" query={query} onQueryChange={value => { setQuery(value); setPage(1) }}
        status={status} onStatusChange={value => { setStatus(value); setPage(1) }}
        statuses={Array.from(new Set(builds.map(row => row.status)))} page={page} total={total}
        filtered={Boolean(query.trim() || status)} onPage={setPage} t={t} />
      <div className="delivery-records-table build-records-table">
      <Table className="table-fixed" style={{ minWidth: `calc(${["id", "runtime", "status", "created_at", "updated_at"].reduce((total, key) => total + widths[key], 0)}px + var(--build-actions-width))` }}>
        <ColGroup order={["id", "runtime", "status", "created_at", "updated_at", "actions"]} widths={{ ...widths, actions: 0 }} />
        <TableHeader><TableRow>
          <SortHead label={t("id")} sortKey="id" activeKey={sortKey} dir={sortDir} onSort={toggleSort} onResizeStart={startResize("id")} />
          <SortHead label={t("runtimeType")} sortKey="runtime" activeKey={sortKey} dir={sortDir} onSort={toggleSort} onResizeStart={startResize("runtime")} />
          <SortHead label={t("status")} sortKey="status" activeKey={sortKey} dir={sortDir} onSort={toggleSort} onResizeStart={startResize("status")} />
          <SortHead label={t("createdAt")} sortKey="created_at" activeKey={sortKey} dir={sortDir} onSort={toggleSort} onResizeStart={startResize("created_at")} />
          <SortHead label={t("updatedAt")} sortKey="updated_at" activeKey={sortKey} dir={sortDir} onSort={toggleSort} onResizeStart={startResize("updated_at")} />
          <TableHead className="text-right">{t("actions")}</TableHead>
        </TableRow></TableHeader>
        <TableBody>{total === 0 ? <TableEmptyRow colSpan={6} title={t(query.trim() || status ? "noMatchingRecords" : "noData")} /> : pageRows.map((build) => {
          const selected = build.id === selectedBuildId
          return <TableRow
            key={build.id}
            data-state={selected ? "selected" : undefined}
            className="cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            tabIndex={0}
            onClick={() => onShowBuild(build)}
            onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onShowBuild(build) } }}
          >
            <TableCell><code className="text-xs" title={build.id}>{shortId(build.id)}</code><div className="text-xs text-muted-foreground" title={build.upload_id}>{t("uploadId")}: {shortId(build.upload_id)}</div></TableCell>
            <TableCell>{build.runtime}{build.steps?.find(step => step.package_manager)?.package_manager && <div className="break-all text-xs text-muted-foreground">{build.steps.find(step => step.package_manager)!.package_manager!.name}@{build.steps.find(step => step.package_manager)!.package_manager!.version}</div>}</TableCell>
            <TableCell><StatusBadge value={build.status} t={t} /></TableCell>
            <TableCell className="whitespace-nowrap text-xs text-muted-foreground">{formatDateTime(build.created_at)}</TableCell>
            <TableCell className="whitespace-nowrap text-xs text-muted-foreground">{formatDateTime(build.updated_at)}</TableCell>
            <TableCell className="text-right" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
              <ActionMenu inline label={t("actions")}>
                <ActionMenuItem onClick={() => onShowBuild(build)}>{tx("view")}</ActionMenuItem>
                <ActionMenuItem onClick={() => onLoadLogs(build)}>{tx("viewLogs")}</ActionMenuItem>
                {canRequestStop(build) ? <ActionMenuItem disabled={busy} onClick={() => onRequestStop(build.id)}>{t("requestStop")}</ActionMenuItem> : null}
                {build.status === "success" ? <ActionMenuItem disabled={busy} onClick={() => onDeploy(build.id)}>{t("uploads") === "项目上传" ? "配置并部署" : "Configure & deploy"}</ActionMenuItem> : null}
                {RETRYABLE_BUILD_STATUSES.has(build.status) ? <ActionMenuItem disabled={busy} onClick={() => onRetry(build)}>{tx("retryBuild")}</ActionMenuItem> : null}
                <ActionMenuItem destructive disabled={busy || ACTIVE_BUILD_STATUSES.has(build.status)} onClick={() => onDelete(build)}>{tx("deleteRecord")}</ActionMenuItem>
              </ActionMenu>
            </TableCell>
          </TableRow>
        })}</TableBody>
      </Table>
      </div>
      </RemainingList>
    </CardContent>
  </Card>
}
