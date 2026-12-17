import { replaceConsoleRouteHash } from "@/routing/use-console-route"
import "./servers-page.css"
import { ServiceDeployments } from "@/features/servers/service-deployments"
import { McpGroupsView } from "@/features/servers/groups-view"
import { groupCopy } from "@/features/servers/group-copy"
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import {
  ArrowLeftOutlined, ArrowRightOutlined, CloudServerOutlined, CodeOutlined, ExportOutlined,
  InfoCircleOutlined, PlusOutlined, ReloadOutlined, SearchOutlined, UnorderedListOutlined,
} from "@ant-design/icons"
import { Alert, Badge, Button, Collapse, Empty, Grid, Input, Pagination, Segmented, Skeleton, Table, Tabs, Tag, Tooltip, type TableColumnsType } from "antd"
import type { McpServer, McpServerDetailSlice, ToolClassification, ToolDefinition } from "@/api/client"
import { ServiceConfigDrawer } from "@/features/servers/service-config-drawer"
import { JsonPanel } from "@/components/json-panel"
import { FormDialog } from "@/components/form-dialog"
import { PageHeader, PageToolbar } from "@/components/page-shell"
import { ServiceOriginFilter } from "@/components/service-origin-filter"
import { isRemoteService, matchesOrigin, originLabel, originSearch, type OriginFilter } from "@/features/service-origin"
import { getToolAccessDisplay } from "@/features/tool-access"
import { serverCopy, type ServerCopy } from "@/features/servers/copy"
import { useServerDetails, type DetailSection, type DetailState } from "@/features/servers/use-server-details"
import { localizeStatus, type Locale, type TFunction } from "@/i18n"
import { formatDateTime } from "@/lib/utils"
import type { ConsoleView } from "@/routing/console-routes"

type Action = "start" | "stop" | "restart"
type MainTab = "overview" | "tools" | "logs" | "configuration" | "deployments"
type LogTab = "logs" | "events" | "recovery"
type RecordValue = Record<string, unknown>
type ToolRow = { key: string; name: string; description: string; schema: RecordValue; raw: RecordValue }
type LogRow = { key: string; time: string; level: string; type: string; message: string; raw: RecordValue }
type Props = {
  initialServerId?: string
  locale: Locale
  t: TFunction
  servers: McpServer[]
  loadErrors: string[]
  busy: boolean
  visibleTools: ToolDefinition[] | null
  toolsError: string | null
  canReadTools: boolean
  canManageClassifications: boolean
  canManageHttpTrust?: boolean
  canManageCredentials?: boolean
  canWriteGroups?: boolean
  canManageGroups?: boolean
  onServerAction: (id: string, action: Action) => Promise<void> | void
  onRefresh: () => Promise<void> | void
  onInvoke?: (toolId: string) => void
  onNewConfig: () => void
  onNavigate: (view: ConsoleView) => void
}

export function ServersPage(props: Props) {
  const { t, servers, locale } = props
  const c = serverCopy(locale)
  const gc = groupCopy(locale)
  const zh = locale === "zh-CN"
  const [directoryView, setDirectoryView] = useState("instances")
  const [groupBusy, setGroupBusy] = useState(false)
  const [groupSelected, setGroupSelected] = useState(false)
  const screens = Grid.useBreakpoint()
  const workspace = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = workspace.current
    if (!node) return
    const measure = () => {
      const top = Math.max(0, node.getBoundingClientRect().top + window.scrollY)
      node.style.setProperty("--service-workspace-top", `${top}px`)
    }
    measure()
    const observer = new ResizeObserver(measure)
    const header = document.querySelector(".console-header")
    if (header) observer.observe(header)
    // Shell errors can appear above this workspace without a viewport resize.
    if (node.parentElement) observer.observe(node.parentElement)
    window.addEventListener("resize", measure)
    return () => { observer.disconnect(); window.removeEventListener("resize", measure) }
  }, [])
  const [selectedId, setSelectedId] = useState<string | null>(props.initialServerId || null)
  const [configSession, setConfigSession] = useState<{ server: McpServer; manifest: RecordValue; configDigest?: string } | null>(null)
  const [requestedConfigId, setRequestedConfigId] = useState<string | null>(null)
  const [directoryPage, setDirectoryPage] = useState(1)
  const [query, setQuery] = useState("")
  const [filter, setFilter] = useState("all")
  const [origin, setOrigin] = useState<OriginFilter>("all")
  const scopedServers = useMemo(() => servers.filter(item => matchesOrigin(origin, item, item.id)), [servers, origin])
  const showOrigin = origin !== "all" || servers.some(item => isRemoteService(item, item.id))
  const [tab, setTab] = useState<MainTab>("overview")
  const [logTab, setLogTab] = useState<LogTab>("logs")
  const [toolQuery, setToolQuery] = useState("")
  const [selectedTool, setSelectedTool] = useState<ToolRow | null>(null)
  const [selectedRecord, setSelectedRecord] = useState<RecordValue | null>(null)
  const detailTrigger = useRef<HTMLElement | null>(null)
  const [actionBusy, setActionBusy] = useState(false)
  const selected = servers.find(server => server.id === selectedId) || null
  // 远程服务只读取已授权的发现结果，不请求本机的进程、配置、日志或审核接口。
  const selectedRemote = isRemoteService(selected || undefined, selectedId)
  const { states, load } = useServerDetails(selectedRemote ? null : selected?.id || null, servers, props.canManageClassifications)
  const activeSection: DetailSection = tab === "logs" ? logTab : tab === "deployments" ? "overview" : tab

  useEffect(() => { if (props.initialServerId) chooseServer(props.initialServerId) }, [props.initialServerId])

  function chooseServer(id: string | null) {
    setRequestedConfigId(null)
    setSelectedId(id)
    setTab("overview")
    setToolQuery("")
    setSelectedTool(null)
    setSelectedRecord(null)
  }

  useEffect(() => {
    if (selectedId && !servers.some(server => server.id === selectedId)) {
      // Route-targeted delivery results may precede the refreshed list snapshot.
      if (selectedId === props.initialServerId) return
      chooseServer(screens.md && scopedServers[0] ? scopedServers[0].id : null)
    } else if (!selectedId && screens.md && scopedServers[0]) {
      chooseServer(scopedServers[0].id)
    }
  }, [selectedId, servers, scopedServers, screens.md, props.initialServerId])
  useEffect(() => {
    if (!selected || selectedRemote || directoryView !== "instances") return
    void load(activeSection)
    if (activeSection !== "overview") void load("overview")
  }, [selected?.id, selectedRemote, activeSection, servers, load, directoryView])

  useEffect(() => {
    const detail = states.configuration
    if (selectedRemote || !requestedConfigId || requestedConfigId !== selected?.id || detail?.loading || !detail?.data?.manifest || detail.data.server.id !== requestedConfigId) return
    setConfigSession({ server: detail.data.server, manifest: detail.data.manifest, configDigest: detail.data.config_digest })
    setRequestedConfigId(null)
  }, [requestedConfigId, selected?.id, selectedRemote, states.configuration])

  const filteredServers = useMemo(() => scopedServers.filter(server => {
    if (filter === "running" && server.status !== "running") return false
    if (filter === "issues" && !hasServerIssue(server)) return false
    const needle = query.trim().toLowerCase()
    return !needle || [server.id, server.name, server.last_error, originSearch(server)].filter(Boolean).join(" ").toLowerCase().includes(needle)
  }), [scopedServers, query, filter])
  const runningCount = scopedServers.filter(server => server.status === "running").length
  const issueCount = scopedServers.filter(hasServerIssue).length
  const server = selectedRemote ? selected : states.overview?.data?.server || selected
  const remote = isRemoteService(server || undefined, server?.id)
  const visible = selected && props.visibleTools ? props.visibleTools.filter(tool => tool.source === "mcp" && asRecord(tool.metadata).server_id === selected.id) : null
  const preview = visible && props.canReadTools && !props.toolsError ? toTools(visible.map(tool => asRecord(tool))) : []
  const classifications = states.overview?.classifications
  const published = classifications?.filter(item => item.status === "published" && asRecord(item.evidence.lifecycle).status !== "retired").length
  const pendingReviewCount = classifications ? classifications.filter(item => item.status !== "published" && asRecord(item.evidence.lifecycle).status !== "retired").length : 0
  const pendingReviewNotice = props.canManageClassifications && !states.overview?.loading && !states.overview?.classificationError && pendingReviewCount > 0 ? (
    <Alert className="service-panel-error" type="info" showIcon
      title={locale === "zh-CN" ? `当前服务有 ${pendingReviewCount} 个工具待审核发布，审核发布后才可被客户端调用` : `${pendingReviewCount} tool(s) need classification review and publishing before callers can invoke them`}
      action={<Button size="small" type="primary" onClick={() => props.onNavigate("toolClassifications")}>{locale === "zh-CN" ? "前往审核发布" : "Review & publish"}</Button>} />
  ) : null
  const classificationByName = useMemo(() => {
    const result = new Map<string, ToolClassification>()
    for (const item of classifications || []) {
      result.set(item.tool_name, item)
      result.set(item.tool_id, item)
    }
    return result
  }, [classifications])

  function classification(row: ToolRow) {
    if (remote) {
      const tool = visible?.find(item => item.id === row.raw.id)
      const access = tool && getToolAccessDisplay(tool).access
      if (access === "read" || access === "write") return <Tag color={access === "read" ? "success" : "warning"}>{access === "read" ? c.read : c.write}</Tag>
      return <span className="service-description">{c.unknownAccess}</span>
    }
    const item = classificationByName.get(row.name) || classificationByName.get(String(row.raw.id || ""))
    if (item?.status === "published") return <Tag color={item.effective_access === "read" ? "success" : "warning"}>{item.effective_access === "read" ? c.read : c.write}</Tag>
    if (item) return <Tag>{c.review}</Tag>
    return <span className="service-description">{c.unknownAccess}</span>
  }

  const toolColumns: TableColumnsType<ToolRow> = [
    { title: c.name, dataIndex: "name", key: "name", width: "30%", render: (_, row) => <Button type="link" size="small" className="service-tool-name" onClick={event => { detailTrigger.current = event.currentTarget; setSelectedTool(row) }} title={row.name}>{row.name}</Button> },
    { title: c.description, dataIndex: "description", key: "description", ellipsis: true, render: text => <span className="service-description" title={text}>{text || "-"}</span> },
    { title: c.classification, key: "classification", width: 120, render: (_, row) => classification(row) },
  ]
  const logColumns: TableColumnsType<LogRow> = [
    { title: c.time, dataIndex: "time", key: "time", width: 165 },
    { title: c.level, dataIndex: "level", key: "level", width: 80, render: value => <Tag color={value === "error" ? "error" : value === "warning" ? "warning" : undefined}>{value || "-"}</Tag> },
    { title: c.eventType, dataIndex: "type", key: "type", width: 190, ellipsis: true },
    { title: c.message, key: "message", ellipsis: true, render: (_, row) => <Button type="link" size="small" onClick={event => { detailTrigger.current = event.currentTarget; setSelectedRecord(row.raw) }} title={row.message}>{row.message || c.recordDetails}</Button> },
  ]
  const actions = server && !remote ? server.allowed_actions ?? fallbackActions(server.status) : []
  async function runAction(action: Action) {
    if (!server || !actions.includes(action)) return
    setActionBusy(true)
    try { await props.onServerAction(server.id, action) }
    finally { setActionBusy(false) }
  }
  const actionName = (action: Action) => action === "start" ? (server?.launch_type === "external" ? c.connect : c.start) : action === "stop" ? (server?.launch_type === "external" ? c.disconnect : c.stop) : c.restart
  const rows = remote ? preview : toTools(states.tools?.data?.tools || [])
  const toolState: DetailState | undefined = remote && server
    ? { loading: visible === null, data: { server }, error: props.toolsError || undefined }
    : states.tools
  function refreshTools() {
    if (remote) void props.onRefresh()
    else void load("tools", true)
  }
  const filteredTools = rows.filter(row => [row.name, row.description].join(" ").toLowerCase().includes(toolQuery.trim().toLowerCase()))

  const overview = server && <div>
    {remote ? <section>
      <Alert type="info" showIcon title={zh ? "由来源节点维护，配置和启停请前往该节点操作。" : "Manage configuration and runtime on the originating node."} />
      <dl className="service-facts">
        <dt>{zh ? "服务来源" : "Service origin"}</dt><dd>{originLabel(server, server.id, zh)}</dd>
        {server.origin_server_id && <><dt>{zh ? "原服务 ID" : "Original service ID"}</dt><dd>{server.origin_server_id}</dd></>}
        <dt>{zh ? "共享上限" : "Shared access"}</dt><dd>{server.max_access === "read" ? c.read : server.max_access === "write" ? zh ? "读写" : "Read/write" : "—"}</dd>
        <dt>{c.visible}</dt><dd>{!props.canReadTools ? c.noToolsAccess : props.toolsError ? c.visibleError : visible === null ? c.loading : visible.length}</dd>
      </dl>
    </section> : <>
    {states.overview?.error && <Alert className="service-panel-error" type="warning" showIcon title={c.loadFailed} description={states.overview.error} action={<Button onClick={() => void load("overview", true)}>{c.retry}</Button>} />}
    {(server.last_error || server.restore_blocked_reason) && <Alert className="service-panel-error" type={isPlannedDisabled(server) ? "info" : "error"} showIcon title={isPlannedDisabled(server) ? c.disabled : c.lastError} description={isPlannedDisabled(server) ? c.disabledHint : [server.last_error, server.restore_blocked_reason].find(reason => reason && reason !== "Server is disabled") || server.last_error || server.restore_blocked_reason}
      action={isPlannedDisabled(server) ? <Button disabled={props.busy || Boolean(requestedConfigId)} onClick={() => { setRequestedConfigId(server.id); setTab("configuration"); void load("configuration", true) }}>{c.editAndEnable}</Button> : undefined} />}
    {pendingReviewNotice}
    <div className="service-summary-grid">
      <section>
        <h2 className="service-section-title"><CodeOutlined aria-hidden="true" />{c.connection}</h2>
        <dl className="service-facts">
          <dt>{c.transport}</dt><dd>{server.transport_type}</dd>
          <dt>{c.protocolVersion}</dt><dd>{server.negotiated_protocol_version || "—"}</dd>
          <dt>{c.process}</dt><dd><RuntimeBadge server={server} t={t} /></dd>
          <dt>{c.launch}</dt><dd>{server.launch_type}</dd>
          <dt>{c.pid}</dt><dd>{server.pid ?? "-"}</dd>
          <dt>{c.health}</dt><dd>{asRecord(asRecord(server.restart_policy).health_check).enabled ? localizeStatus(t, server.health_status || "unknown") : c.healthOff}</dd>
          {!asRecord(asRecord(server.restart_policy).health_check).enabled && <dd className="service-fact-note service-fact-note-wide">{c.healthOffHint}</dd>}
        </dl>
      </section>
      <section>
        <h2 className="service-section-title"><CloudServerOutlined aria-hidden="true" />{c.readiness}</h2>
        <dl className="service-facts">
          <dt>{c.discovered}</dt><dd>{server.tool_count}</dd>
          <dt>{c.published}</dt><dd>{!props.canManageClassifications ? c.noClassificationAccess : states.overview?.loading ? c.loading : states.overview?.classificationError ? c.unread : published === undefined ? c.unread : <Button type="link" size="small" style={{ padding: 0, height: "auto" }} onClick={() => props.onNavigate("toolClassifications")} aria-label={`${c.openClassification} · ${published}`}>{published}<ArrowRightOutlined /></Button>}</dd>
          <dt>{c.visible}</dt><dd>{!props.canReadTools ? c.noToolsAccess : props.toolsError ? c.visibleError : visible === null ? c.loading : visible.length}</dd>
          <dd className="service-fact-note service-fact-note-wide">{c.visibleHint}</dd>
          <dt>{c.client}</dt><dd>{c.clientUnknown}</dd>
          <dd className="service-fact-note service-fact-note-wide">{c.clientHint}</dd>
        </dl>
      </section>
    </div>
    </>}
    <section className="service-preview">
      <div className="service-section-heading">
        <h2 className="service-section-title"><UnorderedListOutlined aria-hidden="true" />{c.preview}</h2>
        <Button type="link" onClick={() => setTab("tools")}>{c.allTools}<ArrowRightOutlined /></Button>
      </div>
      {props.canReadTools && visible === null && !props.toolsError ? <Skeleton active paragraph={{ rows: 3 }} /> :
        <Table className="service-table" columns={toolColumns} dataSource={preview.slice(0, 4)} pagination={false} size="small" tableLayout="fixed" locale={{ emptyText: props.toolsError ? c.visibleError : !props.canReadTools ? c.noToolsAccess : c.noTools }} />}
    </section>
  </div>

  return <>
    {props.canManageGroups && <div className="mcp-group-view-switch"><Segmented aria-label={`${gc.groups} / ${gc.instances}`} disabled={groupBusy} value={directoryView} onChange={value => setDirectoryView(String(value))} options={[{ value: "instances", label: gc.instances }, { value: "groups", label: gc.groups }]} /></div>}
    <div ref={workspace} className="server-workspace" data-selected={directoryView === "instances" ? Boolean(selected) : groupSelected}>
    {directoryView === "groups" && props.canManageGroups ? <McpGroupsView locale={locale} t={t} canWrite={Boolean(props.canWriteGroups)} serverIds={new Set(servers.map(item => item.id))} onBusyChange={setGroupBusy} onSelectionChange={setGroupSelected} onSelectInstance={id => { chooseServer(id); setDirectoryView("instances"); replaceConsoleRouteHash(`#/servers/${encodeURIComponent(id)}`) }} /> : <>
    <aside className="service-directory" aria-label={c.directory}>
      <div className="service-directory-header">
        <div className="service-directory-title service-directory-heading">
          <h2>{c.directory}</h2>
          <div className="service-directory-create-actions">
            <Button size="small" icon={<PlusOutlined />} onClick={props.onNewConfig}>{locale === "zh-CN" ? "接入远程 MCP" : "Connect remote MCP"}</Button>
            <Button size="small" onClick={() => props.onNavigate("uploads")}>{locale === "zh-CN" ? "从项目创建" : "From project"}</Button>
          </div>
        </div>
        <PageToolbar query={query} onQueryChange={value => { setQuery(value); setDirectoryPage(1) }} placeholder={c.search} clearLabel={t("clearSearch")} resetFilters={{ label: t("resetFilters"), disabled: !query && filter === "all" && origin === "all", onReset: () => { setQuery(""); setFilter("all"); setOrigin("all"); setDirectoryPage(1) } }} />
        {showOrigin && <ServiceOriginFilter value={origin} zh={zh} onChange={next => {
          setOrigin(next); setDirectoryPage(1)
          if (selected && !matchesOrigin(next, selected, selected.id)) {
            chooseServer(null)
            replaceConsoleRouteHash("#/servers")
          }
        }} />}
        <Segmented aria-label={c.directory} block size="large" value={filter} onChange={value => { setFilter(String(value)); setDirectoryPage(1) }} options={[
          { value: "all", label: c.all + " (" + scopedServers.length + ")" },
          { value: "running", label: c.running + " (" + runningCount + ")" },
          { value: "issues", label: c.issues + " (" + issueCount + ")" },
        ]} />
      </div>
      {props.loadErrors.length > 0 && <Alert type="error" showIcon title={c.loadFailed} description={props.loadErrors.join("; ")} />}
      <div className="service-directory-list">
        {filteredServers.slice((Math.min(directoryPage, Math.max(1, Math.ceil(filteredServers.length / 20))) - 1) * 20, Math.min(directoryPage, Math.max(1, Math.ceil(filteredServers.length / 20))) * 20).map(item => <button key={item.id} className="service-entry" data-active={item.id === selectedId} aria-pressed={item.id === selectedId} onClick={() => { chooseServer(item.id); replaceConsoleRouteHash(`#/servers/${encodeURIComponent(item.id)}`) }}>
          <span><span className="service-entry-name" title={item.name || item.id}>{item.name || item.id}</span><span className="service-entry-subtitle" title={item.id}>{showOrigin && `${originLabel(item, item.id, zh)} · `}{item.id}</span></span>
          <span className="service-entry-meta"><RuntimeBadge server={item} t={t} /><span className="service-entry-count">{item.tool_count}</span></span>
        </button>)}
        {filteredServers.length === 0 && <div className="inline-empty"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={servers.length ? c.noMatches : <>{c.emptyServices}<p className="service-fact-note">{c.emptyHint}</p></>} /></div>}
      </div>
      {filteredServers.length > 20 && <div className="service-directory-footer"><Pagination simple current={Math.min(directoryPage, Math.max(1, Math.ceil(filteredServers.length / 20)))} total={filteredServers.length} pageSize={20} showSizeChanger={false} onChange={setDirectoryPage} /></div>}
    </aside>

    <section className="service-detail" aria-label={selected ? selected.id : c.selectService}>
      {server ? <>
        <Button type="text" className="service-detail-back" icon={<ArrowLeftOutlined />} onClick={() => { chooseServer(null); replaceConsoleRouteHash("#/servers") }}>{c.back}</Button>
        <PageHeader closeLabel={t("close")} variant="detail" title={server.name || server.id} description={server.id} titleExtra={<RuntimeBadge server={server} t={t} pill />} actions={<>
          <Button type="primary" icon={<ExportOutlined />} onClick={() => setTab("tools")}>{c.viewTools}</Button>
          {actions.map(action => <Button key={action} danger={action === "stop"} disabled={actionBusy || props.busy} onClick={() => void runAction(action)}>{actionName(action)}</Button>)}
        </>} />
        <div className="service-detail-identity"><code>{remote ? originLabel(server, server.id, zh) : `${server.launch_type} / ${server.transport_type}`}</code></div>
        <Tabs className="service-detail-tabs" activeKey={tab} onChange={value => { if (value !== "configuration") setRequestedConfigId(null); setTab(value as MainTab) }} items={[
          { key: "overview", label: c.overview, children: overview },
          { key: "tools", label: c.tools + " " + server.tool_count, children: remote && !props.canReadTools ? c.noToolsAccess : <>
            {pendingReviewNotice}
            <div className="service-panel-toolbar"><Input value={toolQuery} onChange={event => setToolQuery(event.target.value)} placeholder={c.searchTools} aria-label={c.searchTools} prefix={<SearchOutlined />} allowClear /><Button icon={<ReloadOutlined />} loading={toolState?.loading} disabled={toolState?.loading} onClick={refreshTools}>{c.refresh}</Button></div>
            <SectionContent state={toolState} c={c} keepMountedOnRefresh onRetry={refreshTools}>{() => <>
              <Table className="service-table" loading={toolState?.loading} columns={toolColumns} dataSource={filteredTools} size="small" tableLayout="fixed" pagination={{ defaultPageSize: 10, showSizeChanger: true, pageSizeOptions: [10, 25, 50], hideOnSinglePage: true }} scroll={{ x: 620 }} locale={{ emptyText: toolQuery.trim() && rows.length > 0 ? <div className="inline-empty"><span>{c.noMatches}</span><Button size="small" onClick={() => setToolQuery("")}>{t("clearSearch")}</Button></div> : c.noTools }} />
            </>}</SectionContent>
          </> },
          ...(remote ? [] : [{ key: "deployments", label: locale === "zh-CN" ? "版本与部署" : "Versions and deployments", children: <ServiceDeployments serverId={server.id} locale={locale} /> },
          { key: "logs", label: c.logs, children: <div className="service-panel-stack">
            <div className="service-panel-toolbar"><Segmented aria-label={c.logs} value={logTab} onChange={value => setLogTab(value as LogTab)} options={[{ value: "logs", label: c.serviceLogs }, { value: "events", label: c.events }, { value: "recovery", label: c.recovery }]} /><Button icon={<ReloadOutlined />} loading={states[logTab]?.loading} disabled={states[logTab]?.loading} onClick={() => void load(logTab, true)} aria-label={c.refresh} /></div>
            <SectionContent state={states[logTab]} c={c} keepMountedOnRefresh onRetry={() => void load(logTab, true)}>{data => <>
              <Table className="service-table" loading={states[logTab]?.loading} columns={logColumns} dataSource={toLogs(logTab === "logs" ? data.logs || [] : logTab === "events" ? data.events || [] : data.restart_history || [])} pagination={{ pageSize: 10, showSizeChanger: false, hideOnSinglePage: true }} size="small" scroll={{ x: 680 }} tableLayout="fixed" locale={{ emptyText: c.noRecords }} />
              <div className="service-panel-toolbar"><span className="service-fact-note">{c.logLimit}</span><Button type="link" onClick={() => props.onNavigate("logs")}>{c.openLogs}<ArrowRightOutlined /></Button></div>
            </>}</SectionContent>
          </div> },
          { key: "configuration", label: c.configuration, children: <div className="service-panel-stack">
            <SectionContent state={states.configuration} c={c} onRetry={() => void load("configuration", true)}>{data => <>
              <div className="service-panel-toolbar"><h2 className="service-section-title"><CodeOutlined aria-hidden="true" />{c.manifest}</h2><Button type="primary" data-service-config-trigger disabled={!data.manifest} onClick={() => setConfigSession({ server, manifest: data.manifest || {}, configDigest: data.config_digest })}>{locale === "zh-CN" ? "修改配置" : "Edit configuration"}</Button></div>
              <dl className="service-facts">
                <dt>{c.desired}</dt><dd>{server.desired_state === "running" ? c.keepRunning : server.desired_state === "stopped" ? c.keepStopped : "-"}</dd>
                <dt>{c.lastStarted}</dt><dd>{formatDateTime(server.last_started_at)}</dd>
                <dt>{c.configPath}</dt><dd>{server.manifest_path || "-"}</dd>
              </dl>
              <JsonPanel copyLabel={t("copy")} data={data.manifest || {}} maxHeight="" className="service-json" />
            </>}</SectionContent>
            <Collapse onChange={keys => { if (keys.includes("cache")) void load("cache"); if (keys.includes("diagnostics")) void load("diagnostics") }} items={[
              { key: "cache", label: c.runtimeCache, children: <><p className="service-fact-note">{c.cacheHint}</p><SectionContent state={states.cache} c={c} onRetry={() => void load("cache", true)}>{data => <JsonPanel copyLabel={t("copy")} data={data.runtime_cache || {}} maxHeight="" className="service-json" />}</SectionContent></> },
              { key: "diagnostics", label: c.fullDiagnostics, children: <><p className="service-fact-note">{c.diagnosticHint}</p><SectionContent state={states.diagnostics} c={c} onRetry={() => void load("diagnostics", true)}>{data => <div className="service-panel-stack">{(data.failure_hints || []).map(hint => <Alert key={hint.code} showIcon type={hint.severity === "error" ? "error" : hint.severity === "warning" ? "warning" : "info"} title={hint.code} description={hint.message} />)}</div>}</SectionContent></> },
            ]} />
          </div> }]),
        ]} />
      </> : <div className="service-unselected"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={c.selectService} /></div>}
    </section>
    </>}

    {configSession && <ServiceConfigDrawer server={configSession.server} manifest={configSession.manifest} configDigest={configSession.configDigest} canManageHttpTrust={props.canManageHttpTrust} canManageCredentials={props.canManageCredentials} locale={locale} t={t} onClose={() => setConfigSession(null)} onSaved={async () => { await props.onRefresh(); await load("configuration", true); await load("overview", true) }} returnFocusFallback={() => {
      const trigger = workspace.current?.querySelector<HTMLElement>("[data-service-config-trigger]")
      const target = trigger && !trigger.matches(":disabled") && trigger.getClientRects().length > 0 ? trigger : workspace.current?.querySelector<HTMLElement>('.service-entry[data-active="true"]')
      target?.focus()
    }} />}
    <FormDialog className="service-tool-dialog max-w-4xl" title={selectedTool?.name || c.toolDetails} closeLabel={t("close")} open={selectedTool !== null} onClose={() => setSelectedTool(null)} footer={null}
      onCloseAutoFocus={event => {
        event.preventDefault()
        const target = detailTrigger.current
        if (target?.isConnected && !target.matches(":disabled") && target.getClientRects().length) target.focus()
        else workspace.current?.querySelector<HTMLElement>('.service-entry[data-active="true"]')?.focus()
      }}>
      {selectedTool && <div className="service-panel-stack">
        {props.onInvoke && props.visibleTools?.filter(tool => tool.source === "mcp" && asRecord(tool.metadata).server_id === server?.id && (tool.id === selectedTool.raw.id || (!remote && tool.name === selectedTool.name))).map(tool => <Button key={tool.id} type="primary" onClick={() => props.onInvoke?.(tool.id)}>{locale === "zh-CN" ? "测试工具" : "Test tool"}</Button>)}
        <p className="service-description" style={{ whiteSpace: "normal" }}>{selectedTool.description}</p>
        <h3 className="service-section-title"><CodeOutlined aria-hidden="true" />{c.inputSchema}</h3>
        <JsonPanel copyLabel={t("copy")} data={selectedTool.schema} maxHeight="max-h-[480px]" />
        <Collapse items={[{ key: "metadata", label: c.metadata, children: <JsonPanel copyLabel={t("copy")} data={selectedTool.raw} maxHeight="max-h-80" /> }]} />
      </div>}
    </FormDialog>
    <FormDialog className="max-w-4xl" title={c.recordDetails} closeLabel={t("close")} open={selectedRecord !== null} onClose={() => setSelectedRecord(null)} footer={null}
      onCloseAutoFocus={event => {
        event.preventDefault()
        const target = detailTrigger.current
        if (target?.isConnected && !target.matches(":disabled") && target.getClientRects().length) target.focus()
        else workspace.current?.querySelector<HTMLElement>('.service-entry[data-active="true"]')?.focus()
      }}>
      {selectedRecord && <JsonPanel copyLabel={t("copy")} data={selectedRecord} maxHeight="max-h-[calc(100vh-140px)]" />}
    </FormDialog>
    </div>
  </>
}

export function isPlannedDisabled(server: McpServer) {
  const reasons = [server.last_error, server.restore_blocked_reason]
  return !server.enabled && reasons.includes("Server is disabled")
    && reasons.every(reason => !reason || reason === "Server is disabled")
    && !["running", "starting", "failed", "unsupported"].includes(server.status)
}

export function hasServerIssue(server: McpServer) {
  return !isPlannedDisabled(server) && Boolean(["failed", "unsupported"].includes(server.status) || server.last_error || server.restore_blocked_reason)
}

function RuntimeBadge({ server, t, pill = false }: { server: McpServer; t: TFunction; pill?: boolean }) {
  const status = isPlannedDisabled(server) ? "default" : server.status === "running" ? "success" : ["failed", "unsupported"].includes(server.status) ? "error" : server.status === "starting" ? "processing" : "default"
  const badge = <Badge status={status} text={localizeStatus(t, isPlannedDisabled(server) ? "disabled" : server.status)} />
  return pill ? <Tag className="service-title-state" color={status === "default" ? undefined : status}>{badge}</Tag> : badge
}

function SectionContent({ state, c, keepMountedOnRefresh = false, onRetry, children }: { state?: DetailState; c: ServerCopy; keepMountedOnRefresh?: boolean; onRetry: () => void; children: (data: McpServerDetailSlice) => ReactNode }) {
  if (state?.error) return <Alert type="error" showIcon title={c.loadFailed} description={state.error} action={<Button onClick={onRetry}>{c.retry}</Button>} />
  if (!state?.data || (state.loading && !keepMountedOnRefresh)) return <Skeleton active paragraph={{ rows: 4 }} />
  return <>{children(state.data)}</>
}

function asRecord(value: unknown): RecordValue {
  return value && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : {}
}

function toTools(values: RecordValue[]): ToolRow[] {
  return values.map((raw, index) => ({
    key: String(raw.id || raw.name || index),
    name: String(raw.name || raw.id || "-"),
    description: typeof raw.description === "string" ? raw.description : "",
    schema: asRecord(raw.input_schema || raw.inputSchema),
    raw,
  }))
}

function toLogs(values: object[]): LogRow[] {
  return values.map((value, index) => {
    const raw = asRecord(value)
    return { key: String(raw.id || index), time: formatDateTime(String(raw.created_at || "")), level: String(raw.level || ""), type: String(raw.event_type || raw.type || ""), message: String(raw.message || raw.type || ""), raw }
  })
}

function fallbackActions(status: string): Action[] {
  const normalized = status.toLowerCase()
  if (["loaded", "stopped", "failed"].includes(normalized)) return ["start"]
  if (normalized === "starting") return ["stop"]
  if (normalized === "running") return ["restart", "stop"]
  return []
}
