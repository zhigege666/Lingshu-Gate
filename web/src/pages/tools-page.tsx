import { useEffect, useMemo, useRef, useState } from "react"
import { Select } from "antd"
import { FilterRadio } from "@/components/filter-radio"
import { useRemainingViewport } from "@/components/use-remaining-viewport"
import { ArrowUpRight, ChevronLeft, ChevronRight, Eye, LayoutGrid, List, PencilLine, Play, Plug, Server, Wrench } from "lucide-react"
import type { McpServer, ToolDefinition } from "@/api/client"
import { JsonPanel } from "@/components/json-panel"
import { InlineEmpty, PageHeader, PageToolbar } from "@/components/page-shell"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { DEFAULT_TOOL_PAGE_SIZE, ALL_TOOL_SERVICES, BUILTIN_TOOL_SERVICE, filterTools, paginateTools, toolAccess, toolServerId, toolServiceOptions, type ToolAccess } from "@/features/tool-catalog"
import { builtinOriginBadge, toolOriginName } from "@/features/tool-origin"
import { ServiceOriginFilter } from "@/components/service-origin-filter"
import { isRemoteService, matchesOrigin, originLabel, type OriginFilter } from "@/features/service-origin"
import { ArgumentPolicyDialog } from "@/features/argument-policy/policy-dialog"
import type { Locale, TFunction } from "@/i18n"
import "./tools-page.css"

export type ToolCatalogDisplayMode = "cards" | "list"
const TOOL_DISPLAY_MODE_KEY = "lingshu-gate-tool-display-mode"

function readInitialDisplayMode(): ToolCatalogDisplayMode {
  try {
    return typeof window !== "undefined" && window.localStorage.getItem(TOOL_DISPLAY_MODE_KEY) === "list" ? "list" : "cards"
  } catch {
    return "cards"
  }
}

export type ToolCatalogViewState = { origin?: OriginFilter; query: string; service: string; access: "all" | ToolAccess; page: number; pageSize: number; scrollTop: number; selectedId?: string | null; displayMode?: ToolCatalogDisplayMode }
export const initialToolCatalogView: ToolCatalogViewState = { query: "", service: ALL_TOOL_SERVICES, access: "all", page: 1, pageSize: DEFAULT_TOOL_PAGE_SIZE, scrollTop: 0 }

type Props = {
  locale?: Locale
  viewState?: ToolCatalogViewState
  onViewStateChange?: (state: ToolCatalogViewState) => void
  tools: ToolDefinition[]
  servers: McpServer[]
  loading: boolean
  error: string | null
  t: TFunction
  onInvoke: (toolId: string) => void
  onRefresh: () => void
  canManageArgumentPolicy?: boolean
}

export function ToolsPage({ tools, servers, loading, error, t, onInvoke, onRefresh, locale = "en-US", viewState = initialToolCatalogView, onViewStateChange, canManageArgumentPolicy = false }: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(viewState.selectedId ?? null)
  const [policyTool, setPolicyTool] = useState<ToolDefinition | null>(null)
  const [query, setQuery] = useState(viewState.query)
  const [origin, setOrigin] = useState<OriginFilter>(viewState.origin || "all")
  const [service, setService] = useState(viewState.service)
  const [access, setAccess] = useState<"all" | ToolAccess>(viewState.access)
  const [page, setPage] = useState(viewState.page)
  const [pageSize, setPageSize] = useState(viewState.pageSize)
  const [displayMode, setDisplayMode] = useState<ToolCatalogDisplayMode>(() => viewState.displayMode ?? readInitialDisplayMode())
  const container = useRemainingViewport()
  const listViewport = useRef<HTMLDivElement>(null)
  const latestView = useRef(viewState)
  latestView.current = { query, origin, service, access, page, pageSize, scrollTop: viewState.scrollTop, selectedId, displayMode }
  const notifyView = useRef(onViewStateChange)
  notifyView.current = onViewStateChange
  const restoredScroll = useRef(false)
  useEffect(() => {
    const saveScroll = () => { if (window.location.hash === "#/tools") notifyView.current?.({ ...latestView.current, scrollTop: listViewport.current?.scrollTop ?? 0 }) }
    const node = listViewport.current
    node?.addEventListener("scroll", saveScroll, { passive: true })
    return () => node?.removeEventListener("scroll", saveScroll)
  }, [])
  useEffect(() => {
    if (restoredScroll.current || loading || error || !listViewport.current) return
    listViewport.current.scrollTop = viewState.scrollTop
    restoredScroll.current = true
  }, [loading, error, viewState.scrollTop])
  const firstView = useRef(true)
  useEffect(() => {
    if (firstView.current) { firstView.current = false; return }
    if (listViewport.current) listViewport.current.scrollTop = 0
    notifyView.current?.({ ...latestView.current, scrollTop: 0 })
  }, [query, origin, service, access, page, pageSize])
  useEffect(() => { notifyView.current?.(latestView.current) }, [selectedId])
  const services = useMemo(() => toolServiceOptions(tools, servers), [tools, servers])
  const byServer = useMemo(() => new Map(services.map(item => [item.id, item])), [services])
  const showOrigin = origin !== "all" || services.some(item => isRemoteService(item, item.id))
  const filteredTools = useMemo(() => filterTools(tools, servers, { query, origin, service, access }), [tools, servers, query, origin, service, access])
  const paged = paginateTools(filteredTools, page, pageSize)
  const selected = tools.find(tool => tool.id === selectedId) || null
  const filtered = Boolean(query || origin !== "all" || service !== ALL_TOOL_SERVICES || access !== "all")
  const accessLabel = (value: ToolAccess) => t(value === "read" ? "toolReadOnly" : value === "write" ? "toolWrite" : "toolAccessUnknown")
  function catalogServiceLabel(id: string) {
    const entry = byServer.get(id)
    const name = entry?.name
    const label = name && name !== id ? `${name} · ${id}` : id
    return showOrigin ? `${originLabel(entry, id, locale === "zh-CN")} · ${label}` : label
  }
  const serviceLabel = (tool: ToolDefinition) => {
    if (tool.source === "builtin") return toolOriginName(tool, locale) || t("builtinTools")
    const id = toolServerId(tool)
    return id ? catalogServiceLabel(id) : tool.source
  }
  function resetFilters() {
    setQuery(""); setOrigin("all"); setService(ALL_TOOL_SERVICES); setAccess("all"); setPage(1)
  }

  function changeDisplayMode(next: ToolCatalogDisplayMode) {
    setDisplayMode(next)
    try { window.localStorage.setItem(TOOL_DISPLAY_MODE_KEY, next) } catch { /* ignore storage errors */ }
    notifyView.current?.({ ...latestView.current, displayMode: next })
  }

  return <div className="tool-catalog" ref={container}>
    <PageHeader closeLabel={t("close")}
      eyebrow={t("toolRegistry")}
      title={t("tools")}
      description={t("toolCatalogHint")}
      helpLabel={t("pageHelp")}
      toolbar={<PageToolbar
        query={query} onQueryChange={value => { setQuery(value); setPage(1) }}
        placeholder={t("searchTools")} clearLabel={t("clearSearch")} resetFilters={{ label: t("resetFilters"), disabled: !filtered, onReset: resetFilters }}
      >
        {showOrigin && <ServiceOriginFilter value={origin} zh={locale === "zh-CN"} onChange={value => {
          setOrigin(value)
          const current = services.find(item => item.value === service)
          if (!matchesOrigin(value, current, current?.id)) setService(ALL_TOOL_SERVICES)
          setPage(1)
        }} />}
        <Select
          className="tool-service-filter" aria-label={t("mcpServers")}
          value={service} onChange={value => { setService(value); setPage(1) }}
          showSearch={{ optionFilterProp: "label" }}
          popupMatchSelectWidth={false}
          options={(() => {
            const base = [
              { value: ALL_TOOL_SERVICES, label: t("allToolServices") },
              ...(origin === "remote" ? [] : [{ value: BUILTIN_TOOL_SERVICE, label: t("builtinTools") }]),
              ...services.filter(item => matchesOrigin(origin, item, item.id)).map(item => ({ value: item.value, label: `${catalogServiceLabel(item.id)} (${item.count})` })),
            ]
            if (!loading && service !== ALL_TOOL_SERVICES && service !== BUILTIN_TOOL_SERVICE && !base.some(option => option.value === service)) {
              base.push({ value: service, label: `${service.replace(/^server:/, "")} (${t("unavailable")})` })
            }
            return base
          })()}
          notFoundContent={t("noData")}
        />
        <FilterRadio
          label={t("permission")}
          value={access} onChange={value => { setAccess(value as "all" | ToolAccess); setPage(1) }}
          options={[
            { value: "all", label: t("allToolPermissions") },
            { value: "read", label: t("toolReadOnly") },
            { value: "write", label: t("toolWrite") },
            { value: "unknown", label: t("toolAccessUnknown") },
          ]}
        />
      </PageToolbar>}
    />

    <div className="tool-catalog-summary">
      <span role="status"><strong>{t("toolRegistry")}</strong><Badge variant="secondary">{loading ? "…" : filteredTools.length}</Badge></span>
      <div className="tool-catalog-summary-right">
        <span role="status">{loading ? t("toolCatalogLoading") : `${t("total")} ${tools.length} ${t("tools")}`}</span>
        <div className="tool-catalog-view-toggle" role="group" aria-label={locale === "zh-CN" ? "视图切换" : "View mode"}>
          <button type="button" aria-pressed={displayMode === "cards"} onClick={() => changeDisplayMode("cards")}>
            <LayoutGrid className="size-3.5" aria-hidden="true" />{locale === "zh-CN" ? "卡片" : "Cards"}
          </button>
          <button type="button" aria-pressed={displayMode === "list"} onClick={() => changeDisplayMode("list")}>
            <List className="size-3.5" aria-hidden="true" />{locale === "zh-CN" ? "列表" : "List"}
          </button>
        </div>
      </div>
    </div>

    <div className="tool-catalog-scroll" ref={listViewport} tabIndex={0} role="region" aria-label={t("tools")}>
    {error ? <Alert variant="destructive"><AlertDescription className="flex flex-wrap items-center justify-between gap-3">
      <span>{t("toolCatalogLoadFailed")} · {error}</span><Button size="sm" variant="outline" onClick={onRefresh}>{t("retry")}</Button>
    </AlertDescription></Alert> : loading ? <div className="tool-catalog-grid" aria-busy="true" aria-label={t("toolCatalogLoading")}>
      {Array.from({ length: 6 }, (_, index) => <Skeleton key={index} className="h-60" />)}
    </div> : filteredTools.length === 0 ? <div className="tool-catalog-empty">
      <InlineEmpty title={t(filtered ? "noMatchingTools" : "noData")} description={t("toolCatalogEmptyHint")} action={filtered ? <Button variant="outline" onClick={resetFilters}>{t("resetFilters")}</Button> : undefined} />
    </div> : displayMode === "list" ? <Card>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{locale === "zh-CN" ? "工具名称 / ID" : "Tool / ID"}</TableHead>
            <TableHead>{t("source")}</TableHead>
            <TableHead>{t("permission")}</TableHead>
            <TableHead>{t("toolPermissionDeclaration")}</TableHead>
            <TableHead className="text-right">{t("actions")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {paged.items.map(tool => {
            const level = toolAccess(tool)
            const AccessIcon = level === "read" ? Eye : level === "write" ? PencilLine : null
            return <TableRow key={tool.id}>
              <TableCell>
                <div className="font-medium">{tool.name || tool.id}</div>
                {tool.name && tool.name !== tool.id && <code className="text-xs text-muted-foreground">{tool.id}</code>}
              </TableCell>
              <TableCell className="text-xs text-muted-foreground"><div className="flex flex-wrap items-center gap-1.5"><span>{serviceLabel(tool)}</span>{tool.source === "builtin" && <Badge variant="outline">{builtinOriginBadge(locale)}</Badge>}</div></TableCell>
              <TableCell>
                <Badge variant="outline" className={`tool-access-badge tool-access-${level}`}>
                  {AccessIcon && <AccessIcon aria-hidden="true" />}{accessLabel(level)}
                </Badge>
              </TableCell>
              <TableCell><code className="rounded bg-muted px-1.5 py-0.5 text-xs">{tool.permission}</code></TableCell>
              <TableCell className="text-right">
                <div className="inline-flex items-center justify-end gap-1.5">
                  <Button size="sm" variant="ghost" onClick={() => setSelectedId(tool.id)} aria-label={`${t("detail")} · ${tool.name || tool.id}`}>{t("detail")}<ArrowUpRight /></Button>
                  <Button size="sm" variant="outline" className="tool-card-invoke" onClick={() => onInvoke(tool.id)} aria-label={`${t("invokeTool")} · ${tool.name || tool.id}`}><Play />{t("invoke")}</Button>
                </div>
              </TableCell>
            </TableRow>
          })}
        </TableBody>
      </Table>
    </Card> : <>
      <div className="tool-catalog-grid">
        {paged.items.map(tool => {
          const level = toolAccess(tool)
          const AccessIcon = level === "read" ? Eye : level === "write" ? PencilLine : null
          const ToolIcon = tool.source === "builtin" ? Wrench : Plug
          return <article key={tool.id} className="tool-catalog-card" aria-label={tool.name || tool.id}>
            <div className="tool-card-heading">
              <span className="tool-card-icon"><ToolIcon aria-hidden="true" /></span>
              <div className="tool-card-name"><h2 title={tool.name || tool.id}>{tool.name || tool.id}</h2>{tool.name && tool.name !== tool.id && <code title={tool.id}>{tool.id}</code>}</div>
              <Badge variant="outline" className={`tool-access-badge tool-access-${level}`}>
                {AccessIcon && <AccessIcon aria-hidden="true" />}{accessLabel(level)}
              </Badge>
              {tool.source === "builtin" && <Badge variant="outline">{builtinOriginBadge(locale)}</Badge>}
            </div>
            {tool.description && <p className="tool-card-description">{tool.description}</p>}
            <div className="tool-card-permission"><span>{t("toolPermissionDeclaration")}</span><code>{tool.permission}</code></div>
            <div className="tool-card-footer">
              <span className="tool-card-service" title={serviceLabel(tool)}><Server aria-hidden="true" /><span>{serviceLabel(tool)}</span></span>
              <div className="tool-card-actions">
                <Button size="sm" variant="ghost" onClick={() => setSelectedId(tool.id)} aria-label={`${t("detail")} · ${tool.name || tool.id}`}>{t("detail")}<ArrowUpRight /></Button>
                <Button size="sm" variant="outline" className="tool-card-invoke" onClick={() => onInvoke(tool.id)} aria-label={`${t("invokeTool")} · ${tool.name || tool.id}`}><Play />{t("invoke")}</Button>
              </div>
            </div>
          </article>
        })}
      </div>
    </>}
    </div>
    {!error && !loading && filteredTools.length > 0 && <div className="tool-catalog-pagination">
        <span>{t("toolShowing")} {paged.start}–{paged.end} / {filteredTools.length}</span>
        <div className="tool-pagination-controls">
          <Select
            aria-label={t("toolsPerPage")} value={pageSize}
            onChange={value => { setPageSize(value); setPage(1) }}
            options={[24, 48, 96].map(value => ({ value, label: `${value} / ${t("toolPage")}` }))}
          />
          <Button size="sm" variant="outline" disabled={paged.page <= 1} onClick={() => setPage(paged.page - 1)} aria-label={t("previousPage")}><ChevronLeft /></Button>
          <span className="tool-page-number">{paged.page} / {paged.pageCount}</span>
          <Button size="sm" variant="outline" disabled={paged.page >= paged.pageCount} onClick={() => setPage(paged.page + 1)} aria-label={t("nextPage")}><ChevronRight /></Button>
        </div>
      </div>}

    <Dialog open={selected !== null && !loading && !error && !policyTool} onOpenChange={open => { if (!open && !policyTool) setSelectedId(null) }}>
      <DialogContent closeLabel={t("close")} className="max-w-3xl">
        <DialogHeader>
          <DialogTitle className="break-words">{selected?.name || selected?.id}</DialogTitle>
          <DialogDescription className="break-all">{selected?.id}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-4">
          {selected && <>
            <div className="flex flex-wrap gap-2 text-xs">
              <Badge variant="outline" className="break-all">{t("source")}: {serviceLabel(selected)}</Badge>
              <Badge variant="outline" className="break-all">{t("toolPermissionDeclaration")}: {selected.permission}</Badge>
              <Badge variant="secondary">{accessLabel(toolAccess(selected))}</Badge>
            </div>
            <p className="whitespace-pre-wrap break-words text-sm leading-6 text-muted-foreground">{selected.description || t("toolNoDescription")}</p>
            <div><h3 className="mb-2 text-sm font-medium">{t("inputSchema")}</h3><JsonPanel copyLabel={t("copy")} data={selected.input_schema} maxHeight="max-h-80" /></div>
            {Object.keys(selected.metadata).length > 0 && <details>
              <summary className="cursor-pointer text-sm font-medium">{t("metadata")}</summary>
              <div className="mt-2"><JsonPanel copyLabel={t("copy")} data={selected.metadata} maxHeight="max-h-60" /></div>
            </details>}
            <div className="flex flex-wrap gap-2">
              {canManageArgumentPolicy && <Button id="tool-argument-policy-action" variant="outline" onClick={() => setPolicyTool(selected)}>{locale === "zh-CN" ? "参数限制" : "Argument limits"}</Button>}
              <Button onClick={() => onInvoke(selected.id)}><Play />{t("invokeTool")}</Button>
            </div>
          </>}
        </DialogBody>
      </DialogContent>
    </Dialog>
    {policyTool && <ArgumentPolicyDialog tool={policyTool} locale={locale} t={t} onClose={() => setPolicyTool(null)} />}
  </div>
}
