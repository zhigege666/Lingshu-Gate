import { RemainingList, ListPagination, ListViewport, useListPage } from "@/components/list-pagination"
import { usePageRefresh } from "@/components/page-refresh"
import { useEffect, useMemo, useRef, useState } from "react"
import { Plus, Save } from "lucide-react"
import {
  api,
  type AccessResource,
  type AccessRole,
  type AccessUser,
  type PermissionType,
  type ResourceGrant,
  type ResourceGrantSaveRequest,
} from "@/api/client"
import { ActionMenu, ActionMenuItem } from "@/components/action-menu"
import { FormDialog } from "@/components/form-dialog"
import { useDraftCloseGuard } from "@/components/use-draft-close-guard"
import { builtinOriginBadge, grantOriginName } from "@/features/tool-origin"
import { useConfirm } from "@/components/confirm-dialog"
import { PageHeader, PageToolbar } from "@/components/page-shell"
import { FilterRadio } from "@/components/filter-radio"
import { ServiceOriginFilter } from "@/components/service-origin-filter"
import { isRemoteService, matchesOrigin, originLabel, originSearch, serviceLabel, type OriginFilter } from "@/features/service-origin"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Select as SearchSelect } from "antd"
import { Label } from "@/components/ui/label"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Toaster } from "@/components/ui/toast"
import type { Locale, TFunction } from "@/i18n"
import { formatDateTime } from "@/lib/utils"
import { TableEmptyRow } from "@/pages/page-utils"

const copy = {
  "zh-CN": {
    eyebrow: "安全与访问 · 资源授权",
    title: "MCP 资源授权",
    description: "对用户或角色授权整个 MCP 服务，也可以下钻到单个工具。用户级授权优先于角色授权，工具级授权优先于服务级授权。",
    subject: "授权主体",
    selectSubject: "请选择授权主体",
    subjectType: "主体类型",
    user: "用户",
    role: "角色",
    server: "MCP 服务",
    selectServer: "请选择 MCP 服务",
    scope: "授权范围",
    wholeServer: "整个 MCP 服务",
    wholeServerHint: "授权作用于整个服务，并非当前工具列表的快照；每次调用仍会校验工具分类。",
    singleTool: "单个工具",
    tool: "工具",
    selectTool: "请选择工具",
    permissionType: "权限类型",
    expiresAt: "失效时间",
    neverExpires: "永久有效",
    saveGrant: "保存授权",
    newGrant: "新增授权",
    editGrant: "编辑授权",
    editHint: "调整此记录的权限和有效期；主体与资源保持原记录。",
    grants: "授权记录",
    classification: "工具分类",
    source: "来源",
    noGrants: "暂无授权记录",
    search: "搜索主体、MCP 服务或工具",
    deleteGrant: "删除授权",
    step1: "识别工具读写",
    step2: "选择授权主体",
    step3: "分配资源范围",
    step4: "调用时强制校验",
    unknownWarning: "未发布分类的工具即使获得授权也无法调用；请先到工具分类页完成审核发布。",
    noneLevel: "无权限",
    readLevel: "只读",
    writeLevel: "读写",
    unknownLevel: "待分类",
    pendingStatus: "待发布",
    staleStatus: "已失效",
    missingStatus: "未分类",
    publishedStatus: "已发布",
    gateBuiltin: "Lingshu Gate 内置",
  },
  "en-US": {
    eyebrow: "SECURITY & ACCESS · RESOURCE GRANTS",
    title: "MCP Resource Grants",
    description: "Grant a user or role access to an MCP server or drill down to one tool. User grants override roles; tool grants override server grants.",
    subject: "Subject",
    selectSubject: "Select a subject",
    subjectType: "Subject type",
    user: "User",
    role: "Role",
    server: "MCP Server",
    selectServer: "Select an MCP server",
    scope: "Scope",
    wholeServer: "Entire server",
    wholeServerHint: "This grants server-level access, not a snapshot of this tool list. Classification is still checked on each invocation.",
    singleTool: "Single tool",
    tool: "Tool",
    selectTool: "Select a tool",
    permissionType: "Permission type",
    expiresAt: "Expires at",
    neverExpires: "Never",
    saveGrant: "Save grant",
    newGrant: "New grant",
    editGrant: "Edit grant",
    editHint: "Adjust permissions and expiry for this record. Its subject and resource remain fixed.",
    grants: "Grants",
    classification: "Tool classification",
    source: "Source",
    noGrants: "No grants",
    search: "Search subject, server, or tool",
    deleteGrant: "Delete grant",
    step1: "Classify tool access",
    step2: "Choose subject",
    step3: "Grant resources",
    step4: "Enforce on invoke",
    unknownWarning: "A tool without a published classification remains blocked even when granted. Review it on the classification page first.",
    noneLevel: "None",
    readLevel: "Read",
    writeLevel: "Read & write",
    unknownLevel: "Unclassified",
    pendingStatus: "Pending",
    staleStatus: "Stale",
    missingStatus: "Missing",
    publishedStatus: "Published",
    gateBuiltin: "Lingshu Gate built-in",
  },
} satisfies Record<Locale, Record<string, string>>

export function resourceGrantEditorDraft(grant: ResourceGrant) {
  const expires = grant.expires_at ? new Date(grant.expires_at) : null
  const localExpiry = expires ? new Date(expires.getTime() - expires.getTimezoneOffset() * 60000).toISOString().slice(0, 19) : null
  return {
    form: { subject_type: grant.subject_type, subject_id: grant.subject_id, server_id: grant.server_id, tool_id: grant.tool_id || null, permission_type_code: grant.permission_type_code, expires_at: localExpiry } satisfies ResourceGrantSaveRequest,
    scope: grant.tool_id ? "tool" as const : "server" as const,
  }
}

export function resourceGrantSavePayload(form: ResourceGrantSaveRequest, scope: "server" | "tool", original: ResourceGrant | null): ResourceGrantSaveRequest {
  // The API upserts this natural key; editing it would create an additional grant.
  const identity = original ? { subject_type: original.subject_type, subject_id: original.subject_id, server_id: original.server_id, tool_id: original.tool_id || null } : { subject_type: form.subject_type, subject_id: form.subject_id, server_id: form.server_id, tool_id: scope === "tool" ? form.tool_id : null }
  const unchangedExpiry = original && form.expires_at === resourceGrantEditorDraft(original).form.expires_at
  return { ...identity, permission_type_code: form.permission_type_code, expires_at: unchangedExpiry ? original.expires_at || null : form.expires_at ? new Date(form.expires_at).toISOString() : null }
}

// 整服务以共享上限为准。指定工具还需要当前已发布的分类，已撤回的共享仅允许撤销。
export function grantAccessLimit(serverId: string, server?: AccessResource, toolId?: string | null, tool?: AccessResource): PermissionType["base_level"] {
  if (!isRemoteService(server, serverId)) return "write"
  if (!server?.max_access) return "none"
  if (!toolId) return server.max_access
  if (!tool || tool.classification_status !== "published" || tool.classification === "unknown") return "none"
  if (tool.classification === "write" && server.max_access === "read") return "none"
  return tool.classification
}

export function AccessGrantsPage({ locale, t }: { locale: Locale; t: TFunction }) {
  const c = copy[locale]
  const zh = locale === "zh-CN"
  const [origin, setOrigin] = useState<OriginFilter>("all")
  const [users, setUsers] = useState<AccessUser[]>([])
  const [roles, setRoles] = useState<AccessRole[]>([])
  const [permissionTypes, setPermissionTypes] = useState<PermissionType[]>([])
  const [allPermissionTypes, setAllPermissionTypes] = useState<PermissionType[]>([])
  const [resources, setResources] = useState<AccessResource[]>([])
  const [grants, setGrants] = useState<ResourceGrant[]>([])
  const [form, setForm] = useState<ResourceGrantSaveRequest>({
    subject_type: "user",
    subject_id: "",
    server_id: "",
    tool_id: null,
    permission_type_code: "read",
    expires_at: null,
  })
  const [scope, setScope] = useState<"server" | "tool">("server")
  const [query, setQuery] = useState("")
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingGrant, setEditingGrant] = useState<ResourceGrant | null>(null)
  const createTrigger = useRef<HTMLButtonElement>(null)
  const editorReturnFocus = useRef<HTMLButtonElement | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const baseline = useRef("")
  const saving = useRef(false)
  const { confirm, confirmDialog } = useConfirm(t)

  const closeEditor = useDraftCloseGuard({ dirty: JSON.stringify({ form, scope }) !== baseline.current, pending: busy, locale, confirm, onClose: () => { setEditorOpen(false); setFormError(null) } })
  const serverResources = useMemo(() => new Map(resources.map(resource => [resource.server_id, resource])), [resources])
  const servers = useMemo(() => [...serverResources.keys()].sort(), [serverResources])
  const showOrigin = origin !== "all" || servers.some(id => isRemoteService(serverResources.get(id), id)) || grants.some(grant => isRemoteService(undefined, grant.server_id))
  function serverLabel(id: string) {
    const resource = serverResources.get(id)
    return serviceLabel(id, grantOriginName(resources, id, null, locale) || resource?.server_name, resource, zh)
  }
  const serverTools = useMemo(() => resources.filter((resource) => resource.server_id === form.server_id), [form.server_id, resources])
  const visibleGrants = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return grants.filter(grant => {
      const server = serverResources.get(grant.server_id)
      if (!matchesOrigin(origin, server, grant.server_id)) return false
      return !needle || `${subjectLabel(grant, users, roles)} ${grantOriginName(resources, grant.server_id, grant.tool_id, locale) || ""} ${grant.server_id} ${server?.server_name || ""} ${originSearch(server)} ${grant.tool_id || ""} ${grant.permission_type_name}`.toLowerCase().includes(needle)
    })
  }, [grants, locale, origin, query, resources, roles, serverResources, users])

  const paging = useListPage(visibleGrants, `${origin}:${query}`)

  usePageRefresh(load, busy || editorOpen)
  useEffect(() => { void load() }, [])

  async function load() {
    setBusy(true)
    setError(null)
    try {
      const [subjectResult, typeResult, resourceResult, grantResult] = await Promise.all([
        api.accessSubjects(),
        api.permissionTypes(),
        api.accessResources(),
        api.resourceGrants(),
      ])
      setUsers(subjectResult.users)
      setRoles(subjectResult.roles)
      setAllPermissionTypes(typeResult.permission_types)
      setPermissionTypes(typeResult.permission_types.filter((item) => item.enabled))
      setResources(resourceResult.resources)
      setGrants(grantResult.grants)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function save() {
    if (busy || saving.current || exceedsLimit || !form.subject_id || !form.server_id || (scope === "tool" && !form.tool_id)) return
    saving.current = true
    setBusy(true)
    setFormError(null)
    try {
      await api.saveResourceGrant(resourceGrantSavePayload(form, scope, editingGrant))
      setMessage(`${t("saved")}: ${form.server_id}`)
      await load()
      setEditorOpen(false)
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  async function remove(grant: ResourceGrant) {
    if (busy || saving.current) return
    if (!(await confirm({ title: c.deleteGrant, description: `${subjectLabel(grant, users, roles)} · ${serverLabel(grant.server_id)}/${grant.tool_id || "*"}`, destructive: true }))) return
    setBusy(true)
    setError(null)
    try {
      await api.deleteResourceGrant(grant.id)
      setMessage(`${t("deleted")}: ${grant.server_id}`)
      await load()
    } catch (err) { setError(err instanceof Error ? err.message : String(err)) }
    finally { setBusy(false) }
  }

  function changeSubjectType(subjectType: "user" | "role") {
    setForm((current) => ({
      ...current,
      subject_type: subjectType,
      subject_id: subjectType === "user" ? users[0]?.id || "" : roles[0]?.id || "",
    }))
  }

  function openCreate() {
    if (busy) return
    editorReturnFocus.current = createTrigger.current
    setEditingGrant(null)
    setFormError(null)
    const draft: ResourceGrantSaveRequest = { subject_type: "user", subject_id: users[0]?.id || "", server_id: resources.find(item => matchesOrigin(origin, item, item.server_id))?.server_id || "", tool_id: null, permission_type_code: "read", expires_at: null }
    baseline.current = JSON.stringify({ form: draft, scope: "server" })
    setForm(draft)
    setScope("server")
    setEditorOpen(true)
  }

  function openEdit(grant: ResourceGrant, trigger: HTMLButtonElement) {
    if (busy) return
    editorReturnFocus.current = trigger
    const next = resourceGrantEditorDraft(grant)
    baseline.current = JSON.stringify(next)
    setEditingGrant(grant); setForm(next.form); setScope(next.scope); setFormError(null); setEditorOpen(true)
  }

  function changeServer(serverId: string) {
    const firstTool = resources.find((resource) => resource.server_id === serverId)?.tool_id || null
    setForm((current) => ({ ...current, server_id: serverId, tool_id: scope === "tool" ? firstTool : null }))
  }

  const subjectOptions = form.subject_type === "user"
    ? users.map((user) => ({ value: user.id, label: user.display_name ? `${user.display_name} (@${user.username})` : `@${user.username}` }))
    : roles.map((role) => ({ value: role.id, label: `${role.name} (${role.code})` }))
  const serverOptions = useMemo(() => servers.map((server) => ({
    value: server,
    label: serverLabel(server),
  })), [resources, serverResources, servers, zh, locale])
  const toolOptions = useMemo(() => serverTools.map((resource) => ({
    value: resource.tool_id,
    label: resource.tool_name && resource.tool_name !== resource.tool_id ? `${resource.tool_name} · ${resource.tool_id}` : resource.tool_id,
  })), [serverTools])
  const selectedResource = resources.find((resource) => resource.server_id === form.server_id && resource.tool_id === form.tool_id)
  const limit = grantAccessLimit(form.server_id, serverResources.get(form.server_id), scope === "tool" ? form.tool_id : null, selectedResource)
  const exceeds = (level: PermissionType["base_level"]) => level !== "none" && (limit === "none" || (limit === "read" && level === "write"))
  const selectedType = permissionTypes.find(item => item.code === form.permission_type_code)
  const exceedsLimit = limit !== "write" && (!selectedType || exceeds(selectedType.base_level))
  const permissionTypeOptions = useMemo(() => {
    const options = permissionTypes.map((item) => ({ value: item.code, label: permissionTypeLabel(item, c), disabled: exceeds(item.base_level) }))
    if (editingGrant && form.permission_type_code && !permissionTypes.some((item) => item.code === form.permission_type_code)) {
      const inactive = allPermissionTypes.find((item) => item.code === form.permission_type_code)
      options.unshift({
        value: form.permission_type_code,
        label: inactive
          ? `${permissionTypeLabel(inactive, c)} (${locale === "zh-CN" ? "已停用" : "Disabled"})`
          : `${editingGrant.permission_type_name} (${form.permission_type_code})`,
        disabled: inactive ? exceeds(inactive.base_level) : false,
      })
    }
    return options
  }, [allPermissionTypes, c, editingGrant, form.permission_type_code, limit, locale, permissionTypes])

  return (
    <div className="flex flex-col gap-4">
      <PageHeader closeLabel={t("close")}
        eyebrow={c.eyebrow}
        title={c.title}
        description={c.description}
        helpLabel={t("pageHelp")}
        helpContent={<><ol className="list-inside list-decimal space-y-1">{[c.step1, c.step2, c.step3, c.step4].map(step => <li key={step}>{step}</li>)}</ol><p>{c.unknownWarning}</p></>}
        toolbar={<PageToolbar query={query} onQueryChange={setQuery} placeholder={c.search} resultCount={visibleGrants.length} resultLabel={c.grants} clearLabel={t("clearSearch")}
          resetFilters={showOrigin ? { label: t("resetFilters"), disabled: !query && origin === "all", onReset: () => { setQuery(""); setOrigin("all") } } : undefined}>
          {showOrigin && <ServiceOriginFilter value={origin} onChange={setOrigin} zh={zh} />}
        </PageToolbar>}
        actions={<Button ref={createTrigger} onClick={openCreate} disabled={busy}><Plus />{c.newGrant}</Button>}
      />
      {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription><Button variant="outline" size="sm" className="mt-2" disabled={busy} onClick={() => void load()}>{t("refresh")}</Button></Alert>}
      <FormDialog dirty={JSON.stringify({ form, scope }) !== baseline.current} open={editorOpen} onClose={() => void closeEditor()} title={editingGrant ? c.editGrant : c.newGrant} description={editingGrant ? c.editHint : c.description} closeLabel={t("close")} pending={busy} error={formError}
        onCloseAutoFocus={event => { event.preventDefault(); (editorReturnFocus.current?.isConnected ? editorReturnFocus.current : createTrigger.current)?.focus() }}
        footer={<><Button variant="outline" onClick={() => void closeEditor()} disabled={busy}>{t("cancel")}</Button><Button type="submit" form="resource-grant-editor" disabled={busy || exceedsLimit || !form.subject_id || !form.server_id || (scope === "tool" && !form.tool_id)}><Save />{c.saveGrant}</Button></>}>
        <form id="resource-grant-editor" className="flex flex-col gap-4" onSubmit={event => { event.preventDefault(); void save() }}>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={c.subjectType} id="grant-subjectType"><FilterRadio id="grant-subjectType" hideLabel label={c.subjectType} disabled={busy || Boolean(editingGrant)} value={form.subject_type} onChange={value => changeSubjectType(value as "user" | "role")} options={[{ value: "user", label: c.user }, { value: "role", label: c.role }]} /></Field>
              <Field label={c.subject} id="grant-subject">{editingGrant ? <Input id="grant-subject" readOnly value={subjectLabel(editingGrant, users, roles)} /> : <DialogSelect id="grant-subject" disabled={busy} value={form.subject_id || undefined} placeholder={c.selectSubject} options={subjectOptions} onChange={(subject_id) => setForm((current) => ({ ...current, subject_id }))} />}</Field>
            </div>
            <Field label={c.server} id="grant-server">{editingGrant ? <Input id="grant-server" readOnly value={serverLabel(form.server_id)} /> : <DialogSelect id="grant-server" disabled={busy} value={form.server_id || undefined} placeholder={c.selectServer} options={serverOptions} onChange={changeServer} />}</Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={c.scope} id="grant-scope"><FilterRadio id="grant-scope" hideLabel label={c.scope} disabled={busy || Boolean(editingGrant)} value={scope} onChange={value => { const nextScope = value as "server" | "tool"; setScope(nextScope); setForm(current => ({ ...current, tool_id: nextScope === "server" ? null : (current.tool_id || serverTools[0]?.tool_id || null) })) }} options={[{ value: "server", label: c.wholeServer }, { value: "tool", label: c.singleTool }]} /></Field>
              {scope === "tool" && <Field label={c.tool} id="grant-tool">{editingGrant ? <Input id="grant-tool" readOnly value={form.tool_id || ""} /> : <DialogSelect id="grant-tool" disabled={busy} value={form.tool_id || undefined} placeholder={c.selectTool} options={toolOptions} onChange={(tool_id) => setForm((current) => ({ ...current, tool_id }))} />}</Field>}
            </div>
            {scope === "server" && <p className="text-xs text-muted-foreground">{c.wholeServerHint}</p>}
            {scope === "tool" && selectedResource && <div className="flex items-center justify-between rounded-lg border bg-muted/30 p-3 text-sm"><span>{c.classification}</span><div className="flex gap-2"><AccessBadge level={selectedResource.classification} labels={c} /><Badge variant="outline">{classificationStatusLabel(selectedResource.classification_status, c)}</Badge></div></div>}
            <Field label={c.permissionType} id="grant-permissionType"><DialogSelect id="grant-permissionType" disabled={busy} value={form.permission_type_code} options={permissionTypeOptions} onChange={(permission_type_code) => setForm((current) => ({ ...current, permission_type_code }))} /></Field>
            {limit !== "write" && <p role={exceedsLimit ? "alert" : "note"} className="text-xs text-muted-foreground">{limit === "read"
              ? zh ? "此远程资源最多可授予只读权限。" : "This remote resource allows read grants only."
              : zh ? "此远程资源已不可用，仅可取消授权。" : "This remote resource is unavailable. You can only revoke access."}</p>}
            <Field label={c.expiresAt} id="grant-expiresAt"><Input id="grant-expiresAt" disabled={busy} type="datetime-local" step="1" value={form.expires_at || ""} onChange={(event) => setForm((current) => ({ ...current, expires_at: event.target.value || null }))} /><div className="text-xs text-muted-foreground">{form.expires_at ? formatDateTime(form.expires_at) : c.neverExpires}</div></Field>
            <Alert><AlertDescription>{c.unknownWarning}</AlertDescription></Alert>
        </form>
      </FormDialog>

        <Card>
          <CardContent className="p-3 md:p-4">
            <RemainingList className="rounded-lg border">
              <ListViewport viewport={paging.viewport} label={c.grants}>
            <Table>
                <TableHeader><TableRow><TableHead>{c.subject}</TableHead><TableHead>{c.server}</TableHead><TableHead>{c.scope}</TableHead><TableHead>{c.permissionType}</TableHead><TableHead>{c.expiresAt}</TableHead><TableHead>{t("actions")}</TableHead></TableRow></TableHeader>
                <TableBody>
                  {visibleGrants.length === 0 ? <TableEmptyRow colSpan={6} title={busy ? t("loadingData") : error ? t("error") : query.trim() || origin !== "all" ? t("noMatchingRecords") : c.noGrants} /> : paging.items.map((grant) => {
                    const builtinOrigin = grantOriginName(resources, grant.server_id, grant.tool_id, locale)
                    const serverName = serverResources.get(grant.server_id)?.server_name
                    const displayServer = builtinOrigin || serverName || grant.server_id
                    return <TableRow key={grant.id}>
                    <TableCell><div className="font-medium">{subjectLabel(grant, users, roles)}</div><div className="text-xs text-muted-foreground">{c[grant.subject_type]}</div></TableCell>
                    <TableCell>
                      <div className="font-medium">{displayServer}</div>
                      <div className="flex flex-wrap items-center gap-2">
                        {builtinOrigin ? <Badge variant="outline">{builtinOriginBadge(locale)}</Badge>
                          : showOrigin && <Badge variant="outline">{originLabel(serverResources.get(grant.server_id), grant.server_id, zh)}</Badge>}
                        {displayServer !== grant.server_id && <code className="break-all text-xs text-muted-foreground">{grant.server_id}</code>}
                      </div>
                    </TableCell>
                    <TableCell><div className="max-w-72 truncate" title={grant.tool_id || c.wholeServer}>{grant.tool_id || c.wholeServer}</div></TableCell>
                    <TableCell><AccessBadge level={grant.base_level} labels={c} /><div className="mt-1 text-xs text-muted-foreground">{grant.permission_type_name}</div></TableCell>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">{grant.expires_at ? formatDateTime(grant.expires_at) : c.neverExpires}</TableCell>
                    <TableCell><ActionMenu inline label={t("actions")}><ActionMenuItem disabled={busy} onClick={event => openEdit(grant, event.currentTarget)}>{t("edit")}</ActionMenuItem><ActionMenuItem destructive disabled={busy} onClick={() => void remove(grant)}>{t("delete")}</ActionMenuItem></ActionMenu></TableCell>
                  </TableRow>})}
                </TableBody>
              </Table>
            </ListViewport>
            <ListPagination paging={paging} t={t} />
            </RemainingList>
          </CardContent>
        </Card>
      {confirmDialog}
      <Toaster toast={message ? { message, tone: "success" } : null} onClose={() => setMessage(null)} />
    </div>
  )
}

function DialogSelect({ id, disabled, value, placeholder, options, onChange }: { id: string; disabled: boolean; value?: string; placeholder?: string; options: { value: string; label: string }[]; onChange: (value: string) => void }) {
  const [open, setOpen] = useState(false)
  return <SearchSelect id={id} showSearch optionFilterProp="label" style={{ width: "100%" }} disabled={disabled} value={value} placeholder={placeholder} options={options} open={open} onOpenChange={setOpen}
    getPopupContainer={(trigger: HTMLElement) => (trigger.closest('[role="dialog"]') as HTMLElement) || trigger.parentElement!}
    onKeyDown={event => { if (event.key === "Escape" && open) { event.stopPropagation(); setOpen(false) } }}
    onChange={next => onChange(next)} />
}

function Field({ label, id, children }: { label: string; id: string; children: React.ReactNode }) {
  return <div className="gate-form-row"><Label className="gate-form-label" htmlFor={id}>{label}</Label><div className="gate-form-control">{children}</div></div>
}

function AccessBadge({ level, labels }: { level: "none" | "read" | "write" | "unknown"; labels: Record<string, string> }) {
  if (level === "write") return <Badge variant="warning">{labels.writeLevel}</Badge>
  if (level === "read") return <Badge variant="success">{labels.readLevel}</Badge>
  if (level === "unknown") return <Badge variant="danger">{labels.unknownLevel}</Badge>
  return <Badge variant="secondary">{labels.noneLevel}</Badge>
}

function accessLabel(level: "none" | "read" | "write", labels: Record<string, string>) {
  if (level === "write") return labels.writeLevel
  if (level === "read") return labels.readLevel
  return labels.noneLevel
}

function permissionTypeLabel(item: PermissionType, labels: Record<string, string>) {
  const level = accessLabel(item.base_level, labels)
  return item.name === level ? item.name : `${item.name} · ${level}`
}

function classificationStatusLabel(status: AccessResource["classification_status"], labels: Record<string, string>) {
  if (status === "published") return labels.publishedStatus
  if (status === "stale") return labels.staleStatus
  if (status === "missing") return labels.missingStatus
  return labels.pendingStatus
}

function subjectLabel(grant: ResourceGrant, users: AccessUser[], roles: AccessRole[]) {
  if (grant.subject_type === "user") {
    const user = users.find((item) => item.id === grant.subject_id)
    return user ? (user.display_name ? `${user.display_name} (@${user.username})` : `@${user.username}`) : grant.subject_id
  }
  const role = roles.find((item) => item.id === grant.subject_id)
  return role ? `${role.name} (${role.code})` : grant.subject_id
}
