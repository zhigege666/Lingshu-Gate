import { useEffect, useRef, useState } from "react"
import { Alert, Button, Form, Input, Radio, Spin, Tag, Tooltip } from "antd"
import { useConsoleDesign } from "@/components/console-design-provider"
import { McpAuthorizationEditor, QuotaSettings, validQuotas, policyGroups, selectContinuousServers, selectCurrentTools, clearServersAuthorization, reconcileConsentDraft, currentAuthorizationSummary, type CurrentToolAccess, type McpServerPolicy, type McpAuthorizationMode } from "@/features/external-connections/mcp-authorization-editor"
import "@/features/external-connections/authorization-editor.css"
import { OAuthToolPicker } from "@/features/external-connections/oauth-tool-picker"
import { oauthError, oauthRequest, OAuthRequestError, type ConsentContext } from "@/features/external-connections/oauth-api"
import { ManagementTargetsEditor } from "@/features/external-connections/management-targets-editor"
import { managementTargets, newManagementTarget, type ManagementTargetRow } from "@/features/external-connections/management-targets-model"

type ConsentDetails = ConsentContext & { default_rate_per_minute?: number; default_concurrency?: number; server_bindings?: Record<string, string> }

export function OAuthConsentPage() {
  const { locale, setLocale, theme, setTheme } = useConsoleDesign()
  const zh = locale === "zh-CN"
  const [requestId] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get("request") || "")
  const [context, setContext] = useState<ConsentDetails | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [targets, setTargets] = useState<ManagementTargetRow[]>(() => [newManagementTarget()])
  const [days, setDays] = useState(7)
  const [rate, setRate] = useState<number | null>(6000)
  const [concurrency, setConcurrency] = useState<number | null>(100)
  const [policies, setPolicies] = useState<McpServerPolicy[]>([])
  const [modes, setModes] = useState<Record<string, McpAuthorizationMode>>({})
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [targetError, setTargetError] = useState("")
  const [terminal, setTerminal] = useState(false)
  const [toolsExpanded, setToolsExpanded] = useState(true)
  const [focusServer, setFocusServer] = useState<{ serverId: string; nonce: number } | null>(null)
  const [loadedAt, setLoadedAt] = useState(() => Date.now())
  const [nowSeconds, setNowSeconds] = useState(() => Math.floor(Date.now() / 1000))
  const [refreshNotice, setRefreshNotice] = useState("")
  const lock = useRef(false)
  const version = useRef(0)
  const actionGeneration = useRef(0)
  const userId = useRef<string | null>(null)
  const offeredSnapshots = useRef(new Map<string, string>())
  const limitsInitialized = useRef(false)
  const toolPickerRef = useRef<HTMLDivElement | null>(null)
  const focusNonce = useRef(0)
  const selectedRef = useRef(selected)
  const policiesRef = useRef(policies)
  const modesRef = useRef(modes)
  selectedRef.current = selected
  policiesRef.current = policies
  modesRef.current = modes

  function adopt(next: ConsentDetails, manualRefresh = false) {
    setContext(next)
    const nowMs = Date.now()
    setLoadedAt(nowMs)
    setNowSeconds(Math.floor(nowMs / 1000))
    if (!limitsInitialized.current) {
      setRate(next.default_rate_per_minute ?? (next.resource_kind === "management" ? 30 : 6000))
      setConcurrency(next.default_concurrency ?? (next.resource_kind === "management" ? 1 : 100))
      limitsInitialized.current = true
    }
    const snapshots = new Map(next.tools.map(tool => [tool.id, tool.snapshot]))
    const previousSnapshots = offeredSnapshots.current
    if (next.user && userId.current && next.user.id !== userId.current) {
      setSelected([]); setPolicies([]); setModes({}); setTargets([newManagementTarget()]); setTargetError(""); setFocusServer(null); setRefreshNotice("")
    } else if (next.user && previousSnapshots.size > 0) {
      const reconciled = reconcileConsentDraft({
        tools: next.tools,
        previousSnapshots,
        serverBindings: next.server_bindings,
        selected: selectedRef.current,
        policies: policiesRef.current,
        modes: modesRef.current,
      })
      setSelected(reconciled.selected); setPolicies(reconciled.policies); setModes(reconciled.modes)
      if (reconciled.removedTools > 0 || reconciled.removedPolicies > 0) {
        const parts: string[] = []
        if (reconciled.removedTools > 0) parts.push(zh ? `${reconciled.removedTools} 个已变更或下线工具` : `${reconciled.removedTools} changed or unavailable tools`)
        if (reconciled.removedPolicies > 0) parts.push(zh ? `${reconciled.removedPolicies} 个服务身份已变更或下线的持续策略` : `${reconciled.removedPolicies} continuous MCP policies with changed or unavailable service identity`)
        setRefreshNotice(zh ? `目录已刷新，已自动移除 ${parts.join("和")}，请重新确认。` : `Catalog refreshed; removed ${parts.join(" and ")} for re-review.`)
      } else if (manualRefresh) {
        setRefreshNotice(zh ? "目录已刷新，已保留当前选择。" : "Catalog refreshed; current selections retained.")
      }
    }
    // Keep selections while the same account reauthenticates after expiry.
    if (next.user) { userId.current = next.user.id; offeredSnapshots.current = snapshots }
    const allowedDays = [1, 7, 30].filter(value => value <= (next.max_grant_days || 30))
    const fallbackDay = allowedDays[allowedDays.length - 1] ?? 1
    setDays(current => allowedDays.includes(current) ? current : fallbackDay)
    setTerminal(next.completed)
  }

  const canWrite = Boolean(context?.scopes.includes("tools.invoke"))
  const groups = context ? policyGroups(context.tools, policies).map(group => ({ ...group, server_binding: context.server_bindings?.[group.server_id] })) : []
  const initialLoading = loading && !context
  const refreshing = loading && Boolean(context)
  const actionDisabled = busy || refreshing
  const overContinuousLimit = groups.length > 100

  function chooseCurrent(access: CurrentToolAccess, serverId?: string) {
    if (!context || actionDisabled) return
    setRefreshNotice("")
    const next = selectCurrentTools({ tools: context.tools, selected, policies, modes, access, serverId })
    setSelected(next.selected); setPolicies(next.policies); setModes(next.modes)
  }
  function chooseContinuous(access: "read" | "write") {
    if (!context || actionDisabled || !groups.length || overContinuousLimit || (access === "write" && !canWrite)) return
    setRefreshNotice("")
    const next = selectContinuousServers({ groups, tools: context.tools, selected, policies, modes, access })
    setSelected(next.selected); setPolicies(next.policies); setModes(next.modes)
  }
  function handleBulkFiltered(serverIds: string[], action: "continuous-read" | "continuous-write" | "none") {
    if (!context || actionDisabled || !serverIds.length || (action !== "none" && serverIds.length > 100) || (action === "continuous-write" && !canWrite)) return
    setRefreshNotice("")
    const next = action === "none"
      ? clearServersAuthorization({ tools: context.tools, selected, policies, modes, serverIds })
      : selectContinuousServers({ groups, tools: context.tools, selected, policies, modes, access: action === "continuous-write" ? "write" : "read", serverIds })
    setSelected(next.selected); setPolicies(next.policies); setModes(next.modes)
  }
  function inspectServerTools(serverId: string) {
    setToolsExpanded(true)
    setFocusServer({ serverId, nonce: ++focusNonce.current })
    window.requestAnimationFrame(() => toolPickerRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }))
  }
  const summary = currentAuthorizationSummary(context?.tools || [], selected, policies)
  const allContinuousRead = groups.length > 0 && policies.length === groups.length && !selected.length && policies.every(policy => policy.access === "read")
  const allContinuousWrite = groups.length > 0 && policies.length === groups.length && !selected.length && policies.every(policy => policy.access === "write")
  const eligibleTools = context ? context.tools.filter(tool => tool.currently_authorized !== false) : []
  const eligibleReadTools = eligibleTools.filter(tool => tool.access === "read")
  const selectedSet = new Set(selected)
  const allCurrentRead = policies.length === 0 && eligibleReadTools.length > 0 && selected.length === eligibleReadTools.length && eligibleReadTools.every(tool => selectedSet.has(tool.id))
  const allCurrentAll = policies.length === 0 && eligibleTools.length > 0 && eligibleTools.length !== eligibleReadTools.length && selected.length === eligibleTools.length && eligibleTools.every(tool => selectedSet.has(tool.id))
  const emptySelectedServers = Object.entries(modes).filter(([serverId, mode]) => mode === "selected" && !policies.some(policy => policy.server_id === serverId) && (summary.byServer[serverId] || 0) === 0).map(([serverId]) => serverId)
  const hasAnySelection = selected.length > 0 || policies.length > 0 || Object.values(modes).some(mode => mode !== "none")
  const exceedsServerLimit = summary.servers > 100
  const validityOptions = [1, 7, 30].filter(value => value <= (context?.max_grant_days || 30))
  const expiresAtMs = loadedAt + days * 86400000
  const expiresLocal = new Intl.DateTimeFormat(locale, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", timeZoneName: "short" }).format(new Date(expiresAtMs))
  const remainingMinutes = context ? Math.max(0, Math.ceil((context.expires_at - nowSeconds) / 60)) : 0
  const requestExpired = Boolean(context && context.expires_at <= nowSeconds)
  const requestExpiresAtLocal = context ? new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(new Date(context.expires_at * 1000)) : ""
  async function refresh(manualRefresh = false) {
    if (!requestId) { setTerminal(true); setError(zh ? "请从客户端发起 OAuth 连接后打开此页。" : "Open this page by starting an OAuth connection from the client."); setLoading(false); return }
    const current = ++version.current
    setLoading(true)
    try {
      const next = await oauthRequest<ConsentDetails>(`/oauth/context?request_id=${encodeURIComponent(requestId)}`)
      if (current === version.current) { adopt(next, manualRefresh); setError("") }
    } catch (cause) {
      if (current === version.current) {
        setError(oauthError(cause, zh))
        if (cause instanceof OAuthRequestError && [404, 410].includes(cause.status)) setTerminal(true)
      }
    } finally { if (current === version.current) setLoading(false) }
  }
  useEffect(() => { void refresh(); return () => { version.current++; actionGeneration.current++ } }, [])
  useEffect(() => {
    if (loading || terminal || !context) return
    const timer = window.setInterval(() => setNowSeconds(Math.floor(Date.now() / 1000)), 30000)
    return () => window.clearInterval(timer)
  }, [loading, terminal, Boolean(context)])

  async function act(action: "login" | "logout" | "decision", deny = false) {
    if (lock.current || !context) return
    const current = ++actionGeneration.current
    version.current++
    lock.current = true
    setBusy(true); setError("")
    try {
      const base = { request_id: requestId, csrf: context.csrf }
      if (action === "login") {
        const next = await oauthRequest<ConsentDetails>("/oauth/login", { ...base, username, password })
        if (current !== actionGeneration.current) return
        adopt(next)
        setPassword("")
      } else if (action === "logout") {
        await oauthRequest("/oauth/logout", base)
        if (current !== actionGeneration.current) return
        userId.current = null; setSelected([]); setPolicies([]); setModes({}); setTargets([newManagementTarget()]); setTargetError(""); setPassword(""); setFocusServer(null); setRefreshNotice("")
        await refresh()
      } else {
        const management = !deny && context.resource_kind === "management" ? { management_targets: managementTargets(targets) } : {}
        const result = await oauthRequest<{ redirect: string }>("/oauth/decision", { ...base, deny, tool_ids: deny ? [] : selected, ...(context.resource_kind !== "management" ? { server_policies: deny ? [] : policies } : {}), grant_days: days, rate_per_minute: rate, concurrency, ...management })
        if (current !== actionGeneration.current) return
        setTerminal(true)
        // The server returns only the pre-registered exact HTTPS callback.
        window.location.assign(result.redirect)
      }
    } catch (cause) {
      if (current !== actionGeneration.current) return
      if (cause instanceof OAuthRequestError && cause.code === "invalid_management_targets") setTargetError(oauthError(cause, zh))
      else setError(oauthError(cause, zh))
      if (cause instanceof OAuthRequestError && cause.code === "login_required") setContext(current => current ? { ...current, user: null } : current)
      if (cause instanceof OAuthRequestError && ["authorization_completed", "authorization_expired", "authorization_changed"].includes(cause.code)) setTerminal(true)
    } finally { lock.current = false; if (current === actionGeneration.current) setBusy(false) }
  }

  return <main className="oauth-public">
    <header className="oauth-public-header">
      <div className="oauth-public-brand">
        <span className="console-brand-mark" aria-hidden="true"><img src="/lingshu-gate-icon.svg" alt="" className="size-5 object-contain" /></span>
        <strong>Lingshu Gate</strong><span className="oauth-header-divider" aria-hidden="true">/</span><h1>{zh ? "授权连接" : "Authorize connection"}</h1>
      </div>
      <div className="oauth-header-controls">
        <Button size="small" aria-label={theme === "dark" ? (zh ? "切换为浅色主题" : "Switch to light theme") : (zh ? "切换为深色主题" : "Switch to dark theme")} onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>{theme === "dark" ? (zh ? "浅色主题" : "Light") : (zh ? "深色主题" : "Dark")}</Button>
        <Radio.Group aria-label={zh ? "界面语言" : "Interface language"} value={locale} onChange={event => setLocale(event.target.value)} options={[{ value: "zh-CN", label: "中文" }, { value: "en-US", label: "English" }]} />
      </div>
    </header>
    {error && <Alert type="error" showIcon title={error} action={!terminal && <Button disabled={actionDisabled} onClick={() => void refresh(true)}>{zh ? "刷新授权信息" : "Refresh authorization details"}</Button>} />}
    {initialLoading && <div role="status" className="oauth-loading"><Spin /> {zh ? "正在读取授权请求…" : "Loading authorization request…"}</div>}
    {!initialLoading && terminal && <Alert type="info" title={context?.completed ? (zh ? "此授权请求已处理。返回客户端查看连接结果；失败时重新发起授权。" : "This authorization request was processed. Return to the client to check the connection; start a new authorization if it failed.") : (zh ? "请返回客户端重新发起连接。" : "Return to the client to start a new connection.")} />}
    {!initialLoading && context && !terminal && <>
      <section className="oauth-client" aria-label={zh ? "请求连接的客户端" : "Client requesting access"}>
        <div className="oauth-client-head">
          <div><h2>{context.client.name}</h2><div className="oauth-muted oauth-wrap">{context.client.id}</div></div>
          <div className="oauth-client-scopes">{context.scopes.map(scope => <Tag key={scope} color={scope === "tools.invoke" ? "warning" : undefined}>{scope === "operations.manage" ? zh ? "外部配置管理" : "External configuration management" : scope === "credentials.manage.system" ? zh ? "共享凭据管理" : "Shared credential management" : scope === "tools.invoke" ? zh ? "写入工具" : "Write tools" : zh ? "只读工具" : "Read tools"}</Tag>)}</div>
        </div>
        <div className="oauth-client-meta">
          <p className="oauth-client-resource oauth-wrap">{zh ? "请求访问：" : "Requests access to: "}{context.resource}</p>
          <span className={requestExpired ? "oauth-request-expired" : remainingMinutes <= 2 ? "oauth-request-expiring" : "oauth-muted"}>
            {requestExpired
              ? (zh ? "本次授权请求可能已过期，请返回客户端重新发起" : "This authorization request may have expired; restart from the client")
              : (zh ? `本次授权请求有效期至 ${requestExpiresAtLocal}，约剩 ${remainingMinutes} 分钟` : `Request valid until ${requestExpiresAtLocal} (~${remainingMinutes} min left)`)}
          </span>
        </div>
      </section>
      {!context.user ? <section className="oauth-login"><h2>{zh ? "登录已有 Gate 账号" : "Sign in to your Gate account"}</h2><p>{context.resource_kind === "management" ? zh ? "使用当前有效的管理员账号登录，再选择管理工具和精确目标。" : "Sign in with a current administrator account, then choose management tools and exact targets." : zh ? "登录后选择允许此客户端使用的 MCP 和工具。" : "After signing in, choose the MCPs and tools this client may use."}</p>
        <Form layout="horizontal" className="oauth-inline-form" onFinish={() => void act("login")}>
          <Form.Item label={zh ? "用户名" : "Username"} htmlFor="oauth-username"><Input id="oauth-username" autoComplete="username" maxLength={100} value={username} disabled={actionDisabled} onChange={event => setUsername(event.target.value)} /></Form.Item>
          <Form.Item label={zh ? "密码" : "Password"} htmlFor="oauth-password"><Input.Password id="oauth-password" autoComplete="current-password" maxLength={1024} value={password} disabled={actionDisabled} onChange={event => setPassword(event.target.value)} /></Form.Item>
          <div className="oauth-actions"><Button disabled={actionDisabled} onClick={() => void act("decision", true)}>{zh ? "取消连接" : "Cancel connection"}</Button><Button type="primary" htmlType="submit" loading={busy} disabled={actionDisabled || !username.trim() || !password}>{zh ? "登录" : "Sign in"}</Button></div>
        </Form>
      </section> : <div className="oauth-consent-layout">
        <section className="oauth-scope-workspace">
          <div className="oauth-user"><span>{zh ? "当前用户：" : "Current user: "}<strong>{context.user.display_name || context.user.username}</strong> (@{context.user.username})</span><div className="oauth-user-actions"><Button loading={refreshing} disabled={actionDisabled} onClick={() => void refresh(true)}>{zh ? "刷新目录" : "Refresh catalog"}</Button><Button disabled={actionDisabled} onClick={() => void act("logout")}>{zh ? "切换账号" : "Switch account"}</Button></div></div>
          {refreshNotice && <Alert type="info" showIcon closable onClose={() => setRefreshNotice("")} title={refreshNotice} />}
          {context.resource_kind === "management" ? <>
            <p>{zh ? "选择管理工具，并填写允许操作的精确服务或凭据 ID。" : "Select management tools and the exact service or credential IDs they may manage."}</p>
            <ManagementTargetsEditor rows={targets} onChange={rows => { setTargets(rows); setTargetError("") }} zh={zh} disabled={actionDisabled} />
            {targetError && <Alert type="error" title={targetError} />}
            <OAuthToolPicker tools={context.tools} selected={selected} onChange={setSelected} zh={zh} disabled={actionDisabled} />
          </> : <>
            <div className="oauth-scope-toolbar">
              <div className="oauth-scope-group" role="group" aria-label={zh ? "批量持续授权" : "Bulk continuous authorization"}>
                <span className="oauth-scope-group-label">{zh ? "持续授权" : "Continuous"}</span>
                <Tooltip title={overContinuousLimit ? (zh ? "单次授权最多 100 个 MCP，请先搜索或筛选后再批量持续授权" : "Up to 100 MCPs per grant; search or filter MCPs before applying") : undefined}>
                  <span className="inline-flex"><Button className={allContinuousRead ? "oauth-preset-active" : undefined} aria-pressed={allContinuousRead} disabled={actionDisabled || !groups.length || overContinuousLimit} onClick={() => chooseContinuous("read")}>{zh ? "全部持续授权（只读）" : "Continuous read for all MCPs"}</Button></span>
                </Tooltip>
                <Tooltip title={overContinuousLimit ? (zh ? "单次授权最多 100 个 MCP，请先搜索或筛选后再批量持续授权" : "Up to 100 MCPs per grant; search or filter MCPs before applying") : !canWrite ? (zh ? "当前 OAuth 请求未包含 tools.invoke（写入工具）权限" : "This OAuth request does not include tools.invoke (write tools)") : undefined}>
                  <span className="inline-flex"><Button className={allContinuousWrite ? "oauth-preset-active" : undefined} aria-pressed={allContinuousWrite} disabled={actionDisabled || !groups.length || !canWrite || overContinuousLimit} onClick={() => chooseContinuous("write")}>{zh ? "全部持续授权（读写）" : "Continuous read/write for all MCPs"}</Button></span>
                </Tooltip>
              </div>
              <div className="oauth-scope-group" role="group" aria-label={zh ? "批量选择当前工具" : "Select current tools in bulk"}>
                <span className="oauth-scope-group-label">{zh ? "当前工具" : "Current tools"}</span>
                <Button className={allCurrentRead ? "oauth-preset-active" : undefined} aria-pressed={allCurrentRead} disabled={actionDisabled || !context.tools.some(tool => tool.access === "read")} onClick={() => chooseCurrent("read")}>{zh ? "选择所有 MCP 当前只读工具" : "Select current read tools across all MCPs"}</Button>
                <Button className={allCurrentAll ? "oauth-preset-active" : undefined} aria-pressed={allCurrentAll} disabled={actionDisabled || !context.tools.length} onClick={() => chooseCurrent("all")}>{zh ? "选择所有 MCP 当前全部工具" : "Select all current tools across all MCPs"}</Button>
              </div>
              <Button className="oauth-scope-toolbar-reset" disabled={actionDisabled || !hasAnySelection} onClick={() => { setSelected([]); setPolicies([]); setModes({}); setFocusServer(null); setRefreshNotice("") }}>{zh ? "清空选择" : "Clear selection"}</Button>
            </div>
            <p className="oauth-muted">{zh ? "持续授权自动纳入所选 MCP 后续新发布且本人获准的工具（“读写”包含未来写工具）；选择“当前工具”仅保存现在可用的工具快照，后续新增工具需再次确认。" : "Continuous authorization includes future published tools within your permissions and token scopes (read/write includes future write tools). Current-tool batch actions save only tools available now; future tools require a new selection."}{overContinuousLimit && (zh ? " 当前 MCP 超过 100 个，请先在下方搜索或筛选后再批量持续授权。" : " More than 100 MCPs available; search or filter below before applying bulk continuous policies.")}{!canWrite && (zh ? " 当前客户端未申请 tools.invoke（写入工具）权限，读写选项已禁用。" : " This client did not request tools.invoke (write tools), so read/write options are disabled.")}</p>
            <McpAuthorizationEditor groups={groups} policies={policies} modes={modes} selectionCounts={summary.byServer} onSelectCurrent={(server, access) => chooseCurrent(access, server)} onInspectTools={inspectServerTools} onBulkFiltered={handleBulkFiltered} showModeFilter canWrite={canWrite} disabled={actionDisabled} zh={zh} onMode={(server, mode) => { setRefreshNotice(""); setModes(current => ({ ...current, [server]: mode })); setPolicies(current => [...current.filter(policy => policy.server_id !== server), ...(mode === "continuous" ? [{ server_id: server, server_binding: context.server_bindings?.[server], mode: "continuous" as const, access: "read" as const }] : [])]); if (mode !== "selected") setSelected(current => current.filter(id => !context.tools.some(tool => tool.id === id && tool.server_id === server))) }} onAccess={(server, access) => { setRefreshNotice(""); setPolicies(current => current.map(policy => policy.server_id === server ? { ...policy, access } : policy)) }} />
            {Object.values(modes).includes("selected") && <div ref={toolPickerRef} className="oauth-selected-tools-panel">
              <div className="oauth-selected-tools-head">
                <div><strong>{zh ? "指定工具明细" : "Selected tools detail"}</strong> <span className="oauth-muted">{zh ? `已选 ${selected.length} 个工具` : `${selected.length} tools selected`}</span></div>
                <Button size="small" aria-expanded={toolsExpanded} onClick={() => setToolsExpanded(value => !value)}>{toolsExpanded ? (zh ? "收起明细" : "Collapse") : (zh ? "展开明细" : "Expand")}</Button>
              </div>
              {toolsExpanded && <OAuthToolPicker tools={context.tools.filter(tool => modes[tool.server_id] === "selected")} selected={selected} onChange={setSelected} zh={zh} disabled={actionDisabled} compact focusServer={focusServer} />}
            </div>}
          </>}
        </section>
        <aside className="oauth-consent-summary"><h2>{zh ? "本次授权" : "This authorization"}</h2>
          <div className="oauth-scope-summary" aria-live="polite" aria-atomic="true">
            <div className="oauth-selection-counts"><strong>{summary.servers} MCP</strong><strong>{zh ? `${summary.tools} 个当前工具` : `${summary.tools} current tools`}</strong></div>
            <div><Tag>{zh ? `只读 ${summary.read}` : `${summary.read} read`}</Tag><Tag color={summary.write ? "warning" : undefined}>{zh ? `写入 ${summary.write}` : `${summary.write} write`}</Tag></div>
            {summary.servers === 0 && <p className="oauth-muted">{zh ? "请先在左侧选择要授权的 MCP 或工具。" : "Select at least one MCP or tool on the left to continue."}</p>}
            {summary.continuous > 0 && <>
              <p>{zh ? `${summary.continuous} 个 MCP 持续授权（读写 ${summary.continuousWrite} · 只读 ${summary.continuousRead}）` : `${summary.continuous} continuous MCPs (${summary.continuousWrite} read/write · ${summary.continuousRead} read-only)`}</p>
              {summary.continuousWrite > 0
                ? <p className="oauth-summary-warning">{zh ? "持续读写将在本人权限与 OAuth scope 内自动纳入后续新增的读写工具。" : "Continuous read/write automatically includes future read and write tools within your permissions and OAuth scopes."}</p>
                : <p className="oauth-muted">{zh ? "持续只读将自动纳入后续新增的只读工具。" : "Continuous read-only automatically includes future read-only tools."}</p>}
              {summary.selectedServers > 0 && <p className="oauth-muted">{zh ? `另有 ${summary.selectedServers} 个 MCP 仅按当前指定工具快照授权。` : `Another ${summary.selectedServers} MCPs use explicit current-tool snapshots.`}</p>}
            </>}
            {emptySelectedServers.length > 0 && <p className="oauth-summary-warning"><span>{zh ? `有 ${emptySelectedServers.length} 个 MCP 设为“指定工具”但尚未勾选工具，提交时不会生效。` : `${emptySelectedServers.length} MCPs are set to Selected tools with 0 tools picked and will not be granted.`}</span> <Button type="link" size="small" className="oauth-inline-jump" disabled={actionDisabled} onClick={() => inspectServerTools(emptySelectedServers[0])}>{zh ? "去勾选" : "Pick tools"}</Button></p>}
          </div>
          {exceedsServerLimit && <Alert type="error" showIcon title={zh ? `当前选择了 ${summary.servers} 个 MCP，已超过单次授权最多 100 个 MCP 的上限，请减少授权范围。` : `${summary.servers} MCPs selected, exceeding the 100-MCP limit per grant. Reduce the selection to continue.`} />}
          <Form layout="horizontal" className="oauth-inline-form">
          <Form.Item label={zh ? "授权有效期" : "Grant validity"}><Radio.Group aria-label={zh ? "授权有效期" : "Grant validity"} disabled={actionDisabled} value={days} onChange={event => setDays(Number(event.target.value))} options={(validityOptions.length ? validityOptions : [1]).map(value => ({ value, label: zh ? `${value} 天` : `${value} days` }))} /></Form.Item>
        </Form>
          <p className="oauth-expiry-local">{zh ? "预计到期（本地）：" : "Estimated expiry (local): "}<time dateTime={new Date(expiresAtMs).toISOString()}>{expiresLocal}</time></p>
          <QuotaSettings rate={rate} concurrency={concurrency} onRate={setRate} onConcurrency={setConcurrency} disabled={actionDisabled} zh={zh} singleColumn />
          <p className="oauth-muted">{zh ? "之后可在“客户端授权”中调整或撤销，调用始终受当前角色和资源权限约束。" : "Adjust or revoke access later in Client authorizations. Calls remain subject to your current role and resource permissions."}</p>
          <details><summary>{zh ? "令牌与授权规则" : "Token and grant rules"}</summary><p>{zh ? `访问令牌最长 ${context.access_seconds / 60} 分钟；刷新令牌族最长 ${context.refresh_days} 天，均不超过授权到期时间。配额在单 Core 进程中计数，重启后重置。` : `Access tokens last up to ${context.access_seconds / 60} minutes; refresh families last up to ${context.refresh_days} days. Both stop at grant expiry. Quotas are counted in one Core process and reset on restart.`}</p>{context.resource_kind === "management" && <p>{zh ? "精确目标的变更不能增加已同意的工具或 scope，已有配置计划会失效。" : "Changes to exact targets cannot add consented tools or scopes and invalidate existing configuration plans."}</p>}</details>
          {error && <p className="oauth-request-expired">{zh ? "顶部存在未解决的错误提示，请先刷新授权信息后再提交。" : "Resolve or refresh the error banner at the top before allowing authorization."}</p>}
          <div className="oauth-actions"><Button disabled={actionDisabled} title={zh ? "拒绝本次连接并返回客户端" : "Deny this connection and return to the client"} onClick={() => void act("decision", true)}>{zh ? "拒绝授权" : "Deny"}</Button><Button type="primary" loading={busy} disabled={actionDisabled || (!selected.length && !policies.length) || exceedsServerLimit || !validQuotas(rate, concurrency) || Boolean(error)} onClick={() => void act("decision")}>{zh ? "允许授权" : "Allow authorization"}</Button></div>
        </aside>
      </div>}
    </>}
  </main>
}
