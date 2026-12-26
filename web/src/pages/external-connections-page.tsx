import { QuotaSettings } from "@/features/external-connections/mcp-authorization-editor"
import { ConnectionGuide, ConnectionGuideChecks } from "@/features/external-connections/connection-guide"
import { EditorNavigationContext, useEditorNavigationGuards } from "@/components/editor-navigation-guard"
import { Children, cloneElement, isValidElement, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from "react"
import { Alert, Button, Input, Select, Switch, Tabs, Tag } from "antd"
import { api, type ToolDefinition } from "@/api/client"
import { externalRequest as request, activationReason, externalError } from "@/features/external-connections/api"
import { FormDialog } from "@/components/form-dialog"
import { FieldLabel } from "@/components/field-help"
import { useConfirm } from "@/components/confirm-dialog"
import { useDraftCloseGuard } from "@/components/use-draft-close-guard"
import { RemainingList, ListPagination, ListViewport, useListPage } from "@/components/list-pagination"
import { PageHeader, PageToolbar } from "@/components/page-shell"
import { FilterRadio } from "@/components/filter-radio"
import { usePageRefresh } from "@/components/page-refresh"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Toaster } from "@/components/ui/toast"
import { TableEmptyRow } from "@/pages/page-utils"
import { transportLabel, connectionGuideStepErrors, connectionDraft, connectionError, connectionReadiness, emptyConnection, eligibleTools, externalGrantConfirmation, externalGrantStatus, grantError, type ConnectionSnapshot, type Grant, type GrantDraft, type GrantList } from "@/features/external-connections/model"
import { skillAccessStatusLabel } from "@/features/external-connections/my-authorizations-model"
import { ExternalSubjectLinks } from "@/pages/external-subject-links"
import { BuiltinOAuthGrants, BuiltinOAuthInfrastructure } from "@/pages/oauth-management"
import type { Locale, TFunction } from "@/i18n"

type Props = { locale: Locale; t: TFunction }
function Field({ label, help, zh, children }: { label: string; help?: React.ReactNode; zh?: boolean; children: React.ReactNode }) {
  const generatedId = useId()
  const controls = Children.toArray(children)
  const first = controls[0]
  const id = isValidElement<{ id?: string }>(first) ? first.props.id || generatedId : generatedId
  const helpId = help ? `${id}-help` : undefined
  return <div className="gate-form-row text-sm"><label className="gate-form-label" htmlFor={id}><FieldLabel label={label} help={help} helpId={helpId} zh={zh} /></label><div className="gate-form-control">{controls.map((child, index) => index === 0 && isValidElement<{ id?: string; "aria-label"?: string; "aria-describedby"?: string }>(child) ? cloneElement(child, { id, "aria-label": child.props["aria-label"] || label, ...(helpId ? { "aria-describedby": [child.props["aria-describedby"], helpId].filter(Boolean).join(" ") } : {}) }) : child)}</div></div>
}
function QuotaNotice({ zh }: { zh: boolean }) { return <p className="text-sm text-muted-foreground">{zh ? "调用配额仅在单 Core 进程内存中计数，重启后重置；多个进程或实例不共享配额。" : "Call quotas are counted in one Core process's memory and reset on restart; multiple processes or instances do not share quotas."}</p> }
function ConnectionNotice({ zh }: { zh: boolean }) { return <Alert type="info" showIcon title={zh ? "Gate OAuth 令牌验证与个人授权" : "Gate OAuth token verification and personal grants"} description={<>{zh ? "默认关闭。启用后仅接受受信签发方已签发且验证通过的令牌；不会自动注册 OAuth 客户端、启动隧道或完成 ChatGPT 登录。外部提供方的注册与授权须另行完成。" : "Disabled by default. Enabling accepts already-issued tokens only after verification. It does not register an OAuth client, start a tunnel or complete ChatGPT sign-in. Provider registration and authorization are separate steps."}<QuotaNotice zh={zh} /></>} /> }
function statusLabel(state: string, zh: boolean) { return zh ? ({ enabled: "已启用", active: "已启用", disabled: "已关闭", expired: "已过期", revoked: "已撤销" }[state] ?? state) : state }


function AuthorizationModeTabs({ locale, t, infrastructure }: Props & { infrastructure: boolean }) {
  const [mode, setMode] = useState("builtin")
  const guards = useEditorNavigationGuards()
  const parent = useContext(EditorNavigationContext)
  const { confirm, confirmDialog } = useConfirm(t)
  const zh = locale === "zh-CN"
  useEffect(() => parent?.({ dirty: guards.anyDirty, pending: guards.anyPending }), [parent, guards.anyDirty, guards.anyPending])
  return <EditorNavigationContext.Provider value={guards.providerValue}><Tabs activeKey={mode} destroyOnHidden onChange={async value => {
    if (guards.anyPending) return
    if (guards.anyDirty && !(await confirm({ title: zh ? "放弃修改并切换授权模式？" : "Discard edits and switch authorization mode?", description: zh ? "尚未保存的当前表单将被清除。已保存的连接配置保留。" : "The current unsaved form will be cleared. Saved connection configuration is retained.", confirmText: zh ? "放弃修改" : "Discard edits", cancelText: t("cancel"), destructive: true }))) return
    setMode(value)
  }} items={[
    { key: "builtin", label: zh ? "Gate 内置 OAuth" : "Gate built-in OAuth", disabled: guards.anyPending && mode !== "builtin", children: infrastructure ? <BuiltinOAuthInfrastructure locale={locale} t={t} /> : <BuiltinOAuthGrants locale={locale} t={t} /> },
    { key: "external", label: zh ? "外部身份提供方" : "External identity provider", disabled: guards.anyPending && mode !== "external", children: infrastructure ? <ExternalConnectionInfrastructure locale={locale} t={t} /> : <ExternalIdentityGrants locale={locale} t={t} /> },
  ]} />{confirmDialog}</EditorNavigationContext.Provider>
}
export function ConnectionInfrastructurePage(props: Props) { return <AuthorizationModeTabs {...props} infrastructure /> }
export function ExternalGrantsPage(props: Props) { return <AuthorizationModeTabs {...props} infrastructure={false} /> }

function ExternalConnectionInfrastructure({ locale, t }: Props) {
  const zh = locale === "zh-CN"
  const [snapshot, setSnapshot] = useState<ConnectionSnapshot | null>(null)
  const [draft, setDraft] = useState(emptyConnection)
  const [open, setOpen] = useState(false)
  const [guideOpen, setGuideOpen] = useState(false)
  const [guideStep, setGuideStep] = useState(() => { try { const value = Number(sessionStorage.getItem("gate-connection-guide-step") || 0); return Number.isInteger(value) && value >= 0 && value <= 3 ? value : 0 } catch { return 0 } })
  const registerExit = useContext(EditorNavigationContext)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [formError, setFormError] = useState("")
  const [message, setMessage] = useState("")
  const pending = useRef(false)
  const generation = useRef(0)
  const baseline = useRef("")
  const dirty = JSON.stringify(draft) !== baseline.current
  const { confirm, confirmDialog } = useConfirm(t)
  const close = useDraftCloseGuard({ dirty, pending: busy, locale, confirm, onClose: () => setOpen(false) })
  const closeGuide = useDraftCloseGuard({ dirty, pending: busy, locale, confirm, onClose: () => { setGuideOpen(false); if(snapshot) setDraft(connectionDraft(snapshot)) } })
  useEffect(() => { if (guideOpen) return registerExit?.({dirty,pending:busy}) }, [guideOpen, dirty, busy, registerExit])
  function changeGuideStep(next: number) { setGuideStep(next); setFormError(""); setMessage(""); try { sessionStorage.setItem("gate-connection-guide-step", String(next)) } catch { /* optional progress preference */ } }
  function beginGuide() { if (!snapshot) return; const next=connectionDraft(snapshot); setDraft(next); baseline.current=JSON.stringify(next); setFormError(""); setGuideOpen(true) }
  async function load() {
    const revision = ++generation.current
    setBusy(true); setError("")
    try { const result = await request<ConnectionSnapshot>("/v1/auth/external-connection/config"); if (revision === generation.current) setSnapshot(result) }
    catch (cause) { if (revision === generation.current) setError(externalError(cause, zh)) }
    finally { if (revision === generation.current) setBusy(false) }
  }
  useEffect(() => { void load(); return () => { generation.current++ } }, [])
  usePageRefresh(load, busy || open || guideOpen)
  function edit() { if (!snapshot) return; const next = connectionDraft(snapshot); setDraft(next); baseline.current = JSON.stringify(next); setFormError(""); setOpen(true) }
  async function save() {
    if (pending.current || !snapshot) return
    setMessage("")
    const invalid = connectionError(draft)
    if (invalid) { setFormError(externalError(new Error(invalid), zh)); return }
    if (draft.enabled && connectionReadiness(draft).length) { setFormError((zh ? "尚未配置完成：" : "Configuration incomplete: ") + connectionReadiness(draft).map(reason => activationReason(reason, zh)).join(" · ")); return }
    pending.current = true; setBusy(true); setFormError("")
    try {
      if (draft.enabled && !(await confirm({ title: zh ? "启用外部令牌验证配置？" : "Enable external token verification?", description: zh ? "此设置将立即控制受信令牌的接受范围。它不会完成外部 OAuth 登录或启动隧道。" : "This immediately controls which trusted tokens Gate accepts. It does not complete OAuth sign-in or launch a tunnel." }))) return
      const result = await request<ConnectionSnapshot>("/v1/auth/external-connection/config", { method: "PUT", body: JSON.stringify({ ...draft, expected_revision: snapshot.revision }) })
      if (result.enabled !== draft.enabled) throw new Error("Unexpected enablement state")
      setSnapshot(result); baseline.current = JSON.stringify(draft); setOpen(false); setMessage(zh ? "配置已保存；未执行外部 OAuth 登录。" : "Configuration saved; no external OAuth sign-in was performed."); return true
    } catch (cause) { setFormError(externalError(cause, zh)) }
    finally { pending.current = false; setBusy(false) }
  }
  const configurationForm = (<form id="connection-draft" className="grid min-w-0 grid-cols-1 items-start gap-6 lg:grid-cols-2" onSubmit={event => { event.preventDefault(); void save() }}>
        {(!guideOpen || guideStep === 0) && <fieldset className="min-w-0 space-y-4"><legend className="mb-3 font-medium">{zh ? "连通配置" : "Connectivity"}</legend>
        <Field label={zh ? "传输方式" : "Transport mode"}><FilterRadio hideLabel label={zh ? "计划传输方式" : "Planned transport"} value={draft.mode} disabled={busy} onChange={mode => setDraft(current => ({ ...current, mode: mode as typeof current.mode }))} options={[{ value: "disabled", label: zh ? "关闭" : "Disabled" }, { value: "direct", label: transportLabel("direct", zh) }, { value: "secure_mcp_tunnel", label: transportLabel("secure_mcp_tunnel", zh) }]} /></Field>
        {(!guideOpen || draft.mode === "direct") && <Field label={zh ? "HTTPS 接入地址" : "HTTPS endpoint"}><Input disabled={busy} value={draft.endpoint ?? ""} onChange={event => setDraft(current => ({ ...current, endpoint: event.target.value || null }))} /></Field>}
        {(!guideOpen || draft.mode !== "disabled") && <Field label={zh ? "Gate 规范资源 URL" : "Gate canonical resource URL"} help={zh ? "空白时使用接入地址。" : "Defaults to the endpoint when empty."} zh={zh}><Input disabled={busy} value={draft.canonical_resource_url ?? ""} onChange={event => setDraft(current => ({ ...current, canonical_resource_url: event.target.value || null }))} /></Field>}
        {(!guideOpen || draft.mode === "secure_mcp_tunnel") && <Field label={zh ? "隧道引用" : "Tunnel reference"} help={zh ? "使用 tunnel:ID 格式。" : "Use the tunnel:ID format."} zh={zh}><Input disabled={busy} value={draft.tunnel_reference ?? ""} onChange={event => setDraft(current => ({ ...current, tunnel_reference: event.target.value || null }))} /></Field>}
        {(!guideOpen || draft.mode === "secure_mcp_tunnel") && <Field label={zh ? "运行秘密引用" : "Runtime secret reference"} help={zh ? "使用 credential:ID 格式，勿填写秘密。" : "Use the credential:ID format; never enter the secret."} zh={zh}><Input disabled={busy} autoComplete="off" value={draft.runtime_secret_reference ?? ""} onChange={event => setDraft(current => ({ ...current, runtime_secret_reference: event.target.value || null }))} /></Field>}
        </fieldset>}
        {(!guideOpen || guideStep === 1) && <fieldset className="min-w-0 space-y-4"><legend className="mb-3 font-medium">{zh ? "令牌信任" : "Token trust"}</legend>
        <Field label={zh ? "接受已签发的受信 OAuth 令牌" : "Accept already-issued trusted OAuth tokens"}><Switch className="self-start shrink-0" aria-label={zh ? "启用令牌验证" : "Enable token verification"} checked={draft.enabled} disabled={busy || (!draft.enabled && connectionReadiness(draft).length > 0)} onChange={enabled => setDraft(current => ({ ...current, enabled }))} /></Field>
        <Field label={zh ? "受信 issuer" : "Trusted issuers"} help={zh ? "每行填写一个 HTTPS URL。" : "Enter one HTTPS URL per line."} zh={zh}><Input.TextArea disabled={busy} rows={3} value={draft.trusted_issuers.join("\n")} onChange={event => setDraft(current => ({ ...current, trusted_issuers: event.target.value ? event.target.value.split("\n") : [] }))} /></Field>
        <Field label={zh ? "允许的客户端 ID" : "Allowed client IDs"} help={zh ? "每行填写一个，匹配 client_id / azp。" : "Enter one per line; matches client_id / azp."} zh={zh}><Input.TextArea disabled={busy} value={draft.client_allowlist.join("\n")} onChange={event => setDraft(current => ({ ...current, client_allowlist: event.target.value ? event.target.value.split("\n") : [] }))} /></Field>
        {connectionReadiness(draft).length > 0 && <Alert type="warning" title={zh ? "启用前须完成配置" : "Complete configuration before enabling"} description={connectionReadiness(draft).map(reason => activationReason(reason, zh)).join(" · ")} />}
        </fieldset>}
        {(!guideOpen || guideStep === 1) && <fieldset className="min-w-0 space-y-3 lg:col-span-2"><legend>{zh ? "受信 issuer → 固定 JWKS URL（仅 RS256）" : "Trusted issuer → fixed JWKS URL (RS256 only)"}</legend>
          {draft.issuer_jwks.map((pair, index) => <div className="flex min-w-0 flex-col gap-2 rounded border p-3" key={index}>{pair.map((value, part) => <Input key={part} aria-label={`${part === 0 ? "Issuer" : "JWKS URL"} ${index + 1}`} disabled={busy} value={value} onChange={event => setDraft(current => ({ ...current, issuer_jwks: current.issuer_jwks.map((item, row) => row === index ? item.map((entry, column) => column === part ? event.target.value : entry) as [string, string] : item) }))} />)}<Button className="self-end" disabled={busy} onClick={() => setDraft(current => ({ ...current, issuer_jwks: current.issuer_jwks.filter((_, row) => row !== index) }))}>{t("delete")}</Button></div>)}
          <Button disabled={busy || draft.issuer_jwks.length >= 20} onClick={() => setDraft(current => ({ ...current, issuer_jwks: [...current.issuer_jwks, ["", ""]] }))}>{zh ? "添加签发方 JWKS" : "Add issuer JWKS"}</Button>
        </fieldset>}
        {(!guideOpen || guideStep === 1) && <fieldset className="min-w-0 space-y-3 lg:col-span-2"><legend>{zh ? "外部 audience → canonical resource 精确映射" : "Exact external audience → canonical resource mappings"}</legend>
          {draft.resource_mappings.map((pair, index) => <div className="flex min-w-0 flex-col gap-2 rounded border p-3" key={index}>{pair.map((value, part) => <Input key={part} aria-label={`${part === 0 ? "External audience" : "Canonical resource"} ${index + 1}`} disabled={busy} value={value} onChange={event => setDraft(current => ({ ...current, resource_mappings: current.resource_mappings.map((item, row) => row === index ? item.map((entry, column) => column === part ? event.target.value : entry) as [string, string] : item) }))} />)}<Button className="self-end" disabled={busy} onClick={() => setDraft(current => ({ ...current, resource_mappings: current.resource_mappings.filter((_, row) => row !== index) }))}>{t("delete")}</Button></div>)}
          <Button disabled={busy || draft.resource_mappings.length >= 20} onClick={() => setDraft(current => ({ ...current, resource_mappings: [...current.resource_mappings, ["", ""]] }))}>{zh ? "添加映射" : "Add mapping"}</Button>
        </fieldset>}
      </form>)
  if (guideOpen) return <div className="space-y-4">
    <PageHeader variant="detail" title={zh ? "外部接入引导" : "External connection setup"} closeLabel={t("close")} actions={<Button disabled={busy} onClick={() => void closeGuide()}>{zh ? "返回总览" : "Back to overview"}</Button>} />
    <p className="text-sm text-muted-foreground">{zh ? "可返回任意步骤。步骤位置会保留；未保存的输入离开前会提示，已保存配置可继续编辑。" : "Revisit any step. Your step position is retained; leaving warns about unsaved input, and saved configuration can be resumed."}</p>
    <ConnectionGuide zh={zh} mode={draft.mode} step={guideStep} onStep={changeGuideStep} disabled={busy}>
      {guideStep < 2 && configurationForm}
      {guideStep === 2 && <div className="space-y-4"><ExternalSubjectLinks locale={locale} t={t} issuers={snapshot?.trusted_issuers ?? []} /><p>{zh ? "用户自行在“客户端授权”中配置访问权限。管理员不能代替用户同意 OAuth。" : "Users configure their own grants in Client authorizations. Administrators cannot consent on their behalf."}</p><a href="#/myConnections" className="underline">{zh ? "打开客户端授权" : "Open Client authorizations"}</a></div>}
      {guideStep === 3 && <><ConnectionGuideChecks draft={connectionDraft(snapshot || {revision:0})} zh={zh} />{dirty && <p className="text-sm text-warning">{zh ? "检查针对已保存配置；前面步骤还有未保存修改。" : "Checks use saved configuration; previous steps contain unsaved edits."}</p>}<Button className="mt-3" disabled={busy} onClick={() => void load()}>{zh ? "重新读取配置状态" : "Reload configuration status"}</Button></>}
      {formError && <Alert className="mt-4" type="error" title={formError} />}
      {message && <Alert className="mt-4" type="success" title={message} />}
    </ConnectionGuide>
    <div className="connection-guide-footer">{guideStep < 2 && <Button disabled={busy} onClick={() => void save()}>{draft.enabled ? (zh ? "保存配置" : "Save configuration") : (zh ? "保存草稿" : "Save draft")}</Button>}<Button disabled={busy || guideStep === 0} onClick={() => changeGuideStep(guideStep-1)}>{zh ? "上一步" : "Previous"}</Button>
      {guideStep < 2 ? <Button type="primary" loading={busy} onClick={async () => { const missing=connectionGuideStepErrors(draft,guideStep); if(missing.length){setMessage("");setFormError(missing.map(reason=>activationReason(reason,zh)).join(" · "));return} if (await save()) changeGuideStep(guideStep+1) }}>{zh ? "保存配置并继续" : "Save configuration and continue"}</Button> : guideStep === 2 ? <Button type="primary" disabled={busy} onClick={() => changeGuideStep(3)}>{zh ? "检查与验证" : "Check and verify"}</Button> : <Button disabled={busy} onClick={() => void closeGuide()}>{zh ? "返回总览" : "Back to overview"}</Button>}
    </div>{confirmDialog}
  </div>
  return <div className="space-y-4">
    <PageHeader closeLabel={t("close")} title={zh ? "连接基础设施" : "Connection infrastructure"} actions={<><Button type="primary" disabled={busy || !snapshot || Boolean(error)} onClick={beginGuide}>{zh ? "接入引导" : "Setup guide"}</Button><Button disabled={busy || !snapshot || Boolean(error)} onClick={edit}>{zh ? "编辑验证配置" : "Edit verification configuration"}</Button></>} />
    <ConnectionNotice zh={zh} />
    {error && <Alert type="error" title={error} action={<Button disabled={busy} onClick={() => void load()}>{t("retry")}</Button>} />}
    {message && <Alert type="success" title={message} />}
    {snapshot && <div className="gate-surface-card space-y-4 p-5">
      <div className="grid gap-3 md:grid-cols-3">
        <div className="rounded-[var(--radius-control)] border border-border/80 bg-muted/50 p-3.5">
          <div className="text-xs font-medium text-muted-foreground">{zh ? "配置修订与传输模式" : "Revision & transport"}</div>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm font-semibold">r{snapshot.revision}</span>
            <Tag>{transportLabel(snapshot.mode ?? "disabled", zh)}</Tag>
            <span className="gate-status-pill" data-tone={snapshot.enabled ? "success" : "default"}><span className="gate-status-dot" aria-hidden="true" />{statusLabel(snapshot.enabled ? "enabled" : "disabled", zh)}</span>
          </div>
        </div>
        <div className="rounded-[var(--radius-control)] border border-border/80 bg-muted/50 p-3.5">
          <div className="text-xs font-medium text-muted-foreground">{zh ? "JWT 请求验证" : "JWT request verification"}</div>
          <div className="mt-1.5 flex items-center gap-2 text-sm font-medium">
            <span className="gate-status-pill" data-tone={snapshot.enabled && snapshot.oauth_verifier_ready ? "success" : "warning"}>
              <span className="gate-status-dot" aria-hidden="true" />
              {snapshot.enabled && snapshot.oauth_verifier_ready ? (zh ? "已就绪" : "Ready") : (zh ? "未启用或不完整" : "Disabled or incomplete")}
            </span>
          </div>
        </div>
        <div className="rounded-[var(--radius-control)] border border-border/80 bg-muted/50 p-3.5">
          <div className="text-xs font-medium text-muted-foreground">{zh ? "外部提供方连通验证" : "External provider connectivity"}</div>
          <div className="mt-1.5 flex items-center gap-2 text-sm font-medium">
            <span className="gate-status-pill" data-tone={snapshot.provider_verified ? "success" : "default"}>
              <span className="gate-status-dot" aria-hidden="true" />
              {snapshot.provider_verified ? (zh ? "已验证" : "Verified") : (zh ? "尚未验证" : "Not verified")}
            </span>
          </div>
        </div>
      </div>
      {snapshot.validation_errors?.length ? <div className="border-t border-border/75 pt-3">
        <div className="text-xs font-semibold text-muted-foreground">{zh ? "待完成本地配置检查（不进行网络探测）" : "Outstanding local configuration checks (no network probe)"}</div>
        <ul className="mt-2 grid list-disc gap-x-8 gap-y-1 pl-5 text-sm text-foreground xl:grid-cols-2">{snapshot.validation_errors.map(item => <li key={item} title={item}>{activationReason(item, zh)}</li>)}</ul>
      </div> : null}
    </div>}
    <FormDialog open={open} title={zh ? "外部接入验证配置" : "External access verification configuration"} description={zh ? "部署级传输与令牌信任规则；每位用户仍需独立身份绑定及个人授权。" : "Deployment transport and token trust rules; each user still needs an individual identity binding and grant."} className="max-w-[1120px]" closeLabel={t("close")} onClose={() => void close()} dirty={dirty} pending={busy} error={formError} footer={<><Button disabled={busy} onClick={() => void close()}>{t("cancel")}</Button><Button type="primary" htmlType="submit" form="connection-draft" loading={busy}>{zh ? "保存配置" : "Save configuration"}</Button></>}>
      {configurationForm}
    </FormDialog>{confirmDialog}
    <ExternalSubjectLinks locale={locale} t={t} issuers={snapshot?.trusted_issuers ?? []} />
  </div>
}

function ExternalGrantStatus({ grant, zh }: { grant: Grant; zh: boolean }) {
  const status = externalGrantStatus(grant)
  if (status === "skills_active") return <Tag color="warning" className="whitespace-normal">{skillAccessStatusLabel(zh)}</Tag>
  return <><Tag>{statusLabel(status, zh)}</Tag>
    {grant.activation_errors?.length ? <p className="text-xs">{grant.activation_errors.map(reason => activationReason(reason, zh)).join(" · ")}</p> : null}
    {!grant.scope_currently_authorized && <p>{zh ? "原工具范围不再全部有效" : "Some selected tools are no longer authorized"}</p>}
  </>
}

const newGrant = (): GrantDraft => ({ enabled: false, client_id: "", server_allowlist: [], tool_allowlist: [], access: ["read"], expires_at: "", rate_per_minute: 6000, concurrency: 100 })
export function ExternalIdentityGrants({ locale, t, embedded = false, snapshot, action, onChanged, onDialogOpenChange, returnFocusState = "ready" }: Props & { embedded?: boolean; snapshot?: GrantList | null; action?: { grant?: Grant; action: "edit" | "revoke"; nonce: number }; onChanged?: () => void; onDialogOpenChange?: (open: boolean) => void; returnFocusState?: "pending" | "ready" | "error" }) {
  const zh = locale === "zh-CN"
  const [grants, setGrants] = useState<Grant[]>([])
  const [readiness, setReadiness] = useState({ connection_ready: false, activation_errors: [] as string[], allowed_client_ids: [] as string[] })
  const [tools, setTools] = useState<ToolDefinition[]>([])
  const [toolError, setToolError] = useState("")
  const [toolsBusy, setToolsBusy] = useState(false)
  const [query, setQuery] = useState("")
  const [toolQuery, setToolQuery] = useState("")
  const [server, setServer] = useState("")
  const [accessFilter, setAccessFilter] = useState<"all" | "read" | "write">("all")
  const [draft, setDraft] = useState<GrantDraft>(newGrant)
  const [editing, setEditing] = useState<Grant | null>(null)
  const [open, setOpen] = useState(false)
  const [serverSelectOpen, setServerSelectOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [formError, setFormError] = useState("")
  const [message, setMessage] = useState("")
  const pending = useRef(false)
  const generation = useRef(0)
  const toolGeneration = useRef(0)
  const editTrigger = useRef<HTMLElement | null>(null)
  const editReturnScope = useRef<HTMLElement | null>(null)
  const editFocusPending = useRef(false)
  const baseline = useRef("")
  const { confirm, confirmDialog } = useConfirm(t)
  const dirty = JSON.stringify(draft) !== baseline.current
  const close = useDraftCloseGuard({ dirty, pending: busy, locale, confirm, onClose: () => { toolGeneration.current++; setToolsBusy(false); setOpen(false) } })
  const restoreEditFocus = useCallback(() => {
    if (busy || returnFocusState === "pending") return
    const trigger = editTrigger.current
    const scope = editReturnScope.current
    const target = [trigger, scope?.querySelector<HTMLElement>('[data-authorization-retry]'), scope?.querySelector<HTMLElement>('[data-authorization-create]')]
      .find(element => element?.isConnected && !element.matches(':disabled, [aria-disabled="true"]') && !element.closest('[inert], [aria-hidden="true"]') && element.getClientRects().length > 0)
    editFocusPending.current = false
    target?.focus({ preventScroll: target === trigger })
  }, [busy, returnFocusState])
  useEffect(() => { if (!open && editFocusPending.current) restoreEditFocus() }, [open, restoreEditFocus])
  useEffect(() => { onDialogOpenChange?.(open) }, [open, onDialogOpenChange])
  function adopt(result: GrantList) {
    setGrants(result.grants)
    setReadiness({ connection_ready: result.connection_ready === true, activation_errors: result.activation_errors ?? [], allowed_client_ids: result.allowed_client_ids ?? [] })
  }
  async function load() {
    const revision = ++generation.current
    setBusy(true); setError("")
    try {
      const result = await request<GrantList>("/v1/auth/external-grants")
      if (revision !== generation.current) return
      adopt(result)
    } catch (cause) { if (revision === generation.current) setError(externalError(cause, zh)) }
    finally { if (revision === generation.current) setBusy(false) }
  }
  async function loadTools() {
    const revision = ++toolGeneration.current
    setToolsBusy(true); setTools([]); setToolError("")
    try {
      const result = await api.tools()
      if (revision === toolGeneration.current) setTools(result)
    } catch (cause) { if (revision === toolGeneration.current) setToolError(externalError(cause, zh)) }
    finally { if (revision === toolGeneration.current) setToolsBusy(false) }
  }
  useEffect(() => { if (!embedded) void load(); return () => { generation.current++; toolGeneration.current++ } }, [embedded])
  useEffect(() => { if (embedded && snapshot) adopt(snapshot) }, [embedded, snapshot])
  usePageRefresh(load, busy || open)
  const trimmedQuery = query.trim().toLowerCase()
  const paging = useListPage(grants.filter(item => !trimmedQuery || `${item.client_id} ${item.id} ${item.state}`.toLowerCase().includes(trimmedQuery)), trimmedQuery)
  const eligible = useMemo(() => {
    if (accessFilter !== "all") return eligibleTools(tools, accessFilter)
    return [...new Map([...eligibleTools(tools, "read"), ...eligibleTools(tools, "write")].map(tool => [tool.id, tool])).values()]
  }, [tools, accessFilter])
  const trimmedToolQuery = toolQuery.trim().toLowerCase()
  const filteredTools = useMemo(() => eligible.filter(tool => (!server || tool.metadata.server_id === server) && (!trimmedToolQuery || `${tool.name} ${tool.id}`.toLowerCase().includes(trimmedToolQuery))), [eligible, server, trimmedToolQuery])
  const toolPaging = useListPage(filteredTools, JSON.stringify([trimmedToolQuery, server, accessFilter]))
  const selected = new Set(draft.tool_allowlist)
  const parsedExpiry = draft.expires_at ? new Date(draft.expires_at) : null
  const expiryInputValue = parsedExpiry && !Number.isNaN(parsedExpiry.getTime()) ? parsedExpiry.toISOString().slice(0, 16) : ""
  const activationBlockers = [...readiness.activation_errors, ...(!readiness.allowed_client_ids.includes(draft.client_id) ? ["client_not_allowed"] : [])]

  function edit(item?: Grant) {
    editTrigger.current = document.querySelector<HTMLElement>(".ant-dropdown-trigger.ant-dropdown-open") || (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    editReturnScope.current = editTrigger.current?.closest<HTMLElement>('[data-authorization-page]') || null
    editFocusPending.current = false
    const next = item ? { enabled: item.enabled, client_id: item.client_id, server_allowlist: item.server_allowlist, tool_allowlist: item.tool_allowlist, access: item.access, expires_at: item.expires_at, rate_per_minute: item.rate_per_minute, concurrency: item.concurrency } : newGrant()
    setEditing(item ?? null); setAccessFilter("all"); setDraft(next); baseline.current = JSON.stringify(next); setToolQuery(""); setServer(""); setFormError(""); setOpen(true)
    void loadTools()
  }
  function selectTool(id: string, checked: boolean) {
    setDraft(current => {
      const ids = checked ? [...new Set([...current.tool_allowlist, id])] : current.tool_allowlist.filter(item => item !== id)
      const serverIds = [...new Set(ids.map(toolId => tools.find(tool => tool.id === toolId)?.metadata.server_id).filter((value): value is string => typeof value === "string"))]
      const access = [...new Set(ids.map(toolId => (tools.find(tool => tool.id === toolId)?.metadata.gate_access as { required_access?: "read" | "write" } | undefined)?.required_access).filter((value): value is "read" | "write" => value === "read" || value === "write"))]
      return { ...current, tool_allowlist: ids, server_allowlist: serverIds, access }
    })
  }
  function selectFilteredTools() {
    setDraft(current => {
      const ids = [...new Set([...current.tool_allowlist, ...filteredTools.map(tool => tool.id)])]
      const serverIds = [...new Set(ids.map(toolId => tools.find(tool => tool.id === toolId)?.metadata.server_id).filter((value): value is string => typeof value === "string"))]
      const access = [...new Set(ids.map(toolId => (tools.find(tool => tool.id === toolId)?.metadata.gate_access as { required_access?: "read" | "write" } | undefined)?.required_access).filter((value): value is "read" | "write" => value === "read" || value === "write"))]
      return { ...current, tool_allowlist: ids, server_allowlist: serverIds, access }
    })
  }
  function deselectFilteredTools() {
    const filteredIds = new Set(filteredTools.map(tool => tool.id))
    setDraft(current => {
      const ids = current.tool_allowlist.filter(id => !filteredIds.has(id))
      const serverIds = [...new Set(ids.map(toolId => tools.find(tool => tool.id === toolId)?.metadata.server_id).filter((value): value is string => typeof value === "string"))]
      const access = [...new Set(ids.map(toolId => (tools.find(tool => tool.id === toolId)?.metadata.gate_access as { required_access?: "read" | "write" } | undefined)?.required_access).filter((value): value is "read" | "write" => value === "read" || value === "write"))]
      return { ...current, tool_allowlist: ids, server_allowlist: serverIds, access }
    })
  }
  async function save() {
    if (pending.current || toolsBusy || toolError) return
    const invalid = grantError(draft, tools)
    if (invalid) { setFormError(externalError(new Error(invalid), zh)); return }
    if (draft.enabled && (!readiness.connection_ready || activationBlockers.length)) { setFormError(activationBlockers.map(code => activationReason(code, zh)).join(" · ") || (zh ? "外部验证配置尚未启用" : "External verification is not enabled")); return }
    pending.current = true; setBusy(true); setFormError("")
    try {
      const review = externalGrantConfirmation(editing, draft, zh)
      if (review && !(await confirm(review))) return
      const result = await request<Grant>(`/v1/auth/external-grants${editing ? `/${encodeURIComponent(editing.id)}` : ""}`, { method: editing ? "PATCH" : "POST", body: JSON.stringify({ ...draft, ...(editing ? { expected_revision: editing.revision } : {}) }) })
      if (result.enabled !== draft.enabled) throw new Error("Unexpected enablement state")
      setGrants(current => editing ? current.map(item => item.id === result.id ? result : item) : [result, ...current]); setOpen(false); onChanged?.(); setMessage(zh ? "个人授权设置已保存；未执行外部 OAuth 登录。" : "Personal grant saved; no external OAuth sign-in was performed.")
    } catch (cause) { setFormError(externalError(cause, zh)) }
    finally { pending.current = false; setBusy(false) }
  }
  async function disable(item: Grant) {
    if (pending.current) return
    pending.current = true; setBusy(true); setError("")
    try {
      const result = await request<Grant>(`/v1/auth/external-grants/${encodeURIComponent(item.id)}`, { method: "PATCH", body: JSON.stringify({ enabled: false, expected_revision: item.revision }) })
      if (result.enabled !== false) throw new Error("Disable state unknown")
      setGrants(current => current.map(grant => grant.id === result.id ? result : grant))
    } catch (cause) { setError(externalError(cause, zh)) }
    finally { pending.current = false; setBusy(false) }
  }
  async function revoke(item: Grant) {
    if (pending.current) return
    pending.current = true
    try {
      if (!(await confirm({ title: zh ? "撤销个人授权？" : "Revoke personal grant?", description: `${item.client_id} · ${item.id}`, destructive: true }))) return
      setBusy(true); setError("")
      const result = await request<Grant>(`/v1/auth/external-grants/${encodeURIComponent(item.id)}`, { method: "DELETE" })
      if (result.state !== "revoked") throw new Error("Revocation state unknown")
      setGrants(current => current.map(grant => grant.id === item.id ? result : grant)); onChanged?.()
    } catch (cause) { setError(externalError(cause, zh)) }
    finally { pending.current = false; setBusy(false) }
  }
  useEffect(() => { if (!action) return; if (action.action === "revoke" && action.grant) void revoke(action.grant); else edit(action.grant) }, [action?.nonce])
  return <div className="space-y-4" data-authorization-page={!embedded ? "" : undefined}>
    {!embedded && <>
    <PageHeader closeLabel={t("close")} title={zh ? "客户端授权" : "Client authorizations"} toolbar={<PageToolbar query={query} onQueryChange={setQuery} placeholder={zh ? "搜索本人授权" : "Search your grants"} clearLabel={t("clearSearch")} />} actions={<Button data-authorization-create disabled={busy || Boolean(error)} onClick={() => edit()}>{zh ? "新建个人授权" : "New personal grant"}</Button>} />
    <ConnectionNotice zh={zh} />
    {error && <Alert type="error" title={error} action={<Button data-authorization-retry disabled={busy} onClick={() => void load()}>{t("retry")}</Button>} />}
    {message && <Alert type="success" title={message} />}
    <RemainingList>
    <ListViewport viewport={paging.viewport} label={zh ? "本人授权" : "Your grants"}><Table><TableHeader><TableRow><TableHead>Client ID</TableHead><TableHead>{zh ? "范围 / 有效期" : "Scope / expiry"}</TableHead><TableHead>{t("status")}</TableHead><TableHead>{t("actions")}</TableHead></TableRow></TableHeader><TableBody>{!paging.items.length ? <TableEmptyRow colSpan={4} title={busy ? t("loadingData") : error ? t("notLoaded") : trimmedQuery && grants.length ? t("noMatchingRecords") : zh ? "还没有个人授权。" : "No personal grants yet."} action={trimmedQuery && grants.length ? <Button size="small" onClick={() => setQuery("")}>{t("clearSearch")}</Button> : undefined} /> : paging.items.map(item => <TableRow key={item.id}><TableCell>{item.client_id}<div className="text-xs">{item.id}</div></TableCell><TableCell>{item.tool_allowlist.length} {zh ? "个工具" : "tools"} · {item.access.join(" / ")}<div>{item.expires_at}</div></TableCell><TableCell><ExternalGrantStatus grant={item} zh={zh} /></TableCell><TableCell><div className="flex gap-2">{item.enabled && <Button size="small" disabled={busy} onClick={() => void disable(item)}>{zh ? "关闭" : "Disable"}</Button>}<Button size="small" disabled={busy || item.state === "revoked"} onClick={() => edit(item)}>{t("edit")}</Button><Button size="small" danger disabled={busy || item.state === "revoked"} onClick={() => void revoke(item)}>{zh ? "撤销" : "Revoke"}</Button></div></TableCell></TableRow>)}</TableBody></Table></ListViewport>
    <ListPagination paging={paging} t={t} />
    </RemainingList>
    </>}
    {embedded && error && <Alert type="error" title={error} />}
    {embedded && <Toaster toast={message ? { message, tone: "success" } : null} onClose={() => setMessage("")} />}
    <FormDialog onCloseAutoFocus={event => { event.preventDefault(); editFocusPending.current = true; restoreEditFocus() }} open={open} title={zh ? "调整授权" : "Adjust authorization"} closeLabel={t("close")} onClose={() => void close()} dirty={dirty} pending={busy} error={formError} className="max-w-3xl" footer={<><Button disabled={busy} onClick={() => void close()}>{t("cancel")}</Button><Button type="primary" htmlType="submit" form="external-grant-draft" loading={busy} disabled={toolsBusy || Boolean(toolError)}>{zh ? "保存个人授权" : "Save personal grant"}</Button></>}>
      <form id="external-grant-draft" className="flex flex-col gap-4" onSubmit={event => { event.preventDefault(); void save() }}>
        <Field label={zh ? "启用本人授权" : "Enable my grant"}><Switch aria-label={zh ? "启用本人授权" : "Enable my grant"} checked={draft.enabled} disabled={busy || (!draft.enabled && (!readiness.connection_ready || activationBlockers.length > 0))} onChange={enabled => setDraft(current => ({ ...current, enabled }))} /></Field>
        {(!readiness.connection_ready || activationBlockers.length > 0) && <Alert type="warning" title={zh ? "当前不能启用：检查配置、身份绑定和客户端" : "Cannot enable: check infrastructure, identity binding and client"} description={activationBlockers.map(reason => activationReason(reason, zh)).join(" · ")} />}
        <QuotaSettings rate={draft.rate_per_minute} concurrency={draft.concurrency} onRate={value => setDraft(current => ({ ...current, rate_per_minute: value }))} onConcurrency={value => setDraft(current => ({ ...current, concurrency: value }))} disabled={busy} zh={zh} />
        <Field label="Client ID"><Input list="external-allowed-clients" disabled={busy} value={draft.client_id} onChange={event => setDraft(current => ({ ...current, client_id: event.target.value }))} /><datalist id="external-allowed-clients">{readiness.allowed_client_ids.map(id => <option key={id} value={id} />)}</datalist></Field>
        <Field label={zh ? "到期时间（UTC）" : "Expiry (UTC)"}><Input type="datetime-local" disabled={busy} value={expiryInputValue} onChange={event => setDraft(current => ({ ...current, expires_at: event.target.value ? `${event.target.value}:00Z` : "" }))} /></Field>
        <Field label={zh ? "筛选已获准的工具类型" : "Filter authorized tool access"}><FilterRadio hideLabel label={zh ? "工具访问类型" : "Tool access type"} disabled={busy} value={accessFilter} options={[{ value: "all", label: zh ? "全部已获准工具" : "All authorized tools" }, { value: "read", label: zh ? "已获准的只读工具" : "Authorized read tools" }, { value: "write", label: zh ? "已获准的写工具" : "Authorized write tools" }]} onChange={value => { setAccessFilter(value as "all" | "read" | "write"); setServer("") }} /></Field>
        {toolsBusy && <div role="status">{zh ? "正在读取可授权工具…" : "Loading available tools…"}</div>}
        {toolError && <Alert type="error" title={zh ? "工具目录读取失败，草稿已保留。" : "Tool catalog could not be loaded. Your draft is retained."} description={toolError} action={<Button disabled={busy || toolsBusy} onClick={() => void loadTools()}>{t("retry")}</Button>} />}

        <div className="flex flex-wrap gap-2"><Input allowClear className="min-w-48 flex-1" aria-label={zh ? "搜索获准工具" : "Search authorized tools"} placeholder={zh ? "搜索工具名称或 ID" : "Search tool name or ID"} value={toolQuery} onChange={event => setToolQuery(event.target.value)} /><Select open={serverSelectOpen} onOpenChange={setServerSelectOpen} onKeyDown={event => { if (event.key === "Escape" && serverSelectOpen) { event.stopPropagation(); setServerSelectOpen(false) } }} getPopupContainer={(trigger: HTMLElement) => trigger.closest<HTMLElement>('[role="dialog"]') || trigger.parentElement!} className="min-w-48" aria-label={zh ? "筛选获准 MCP" : "Filter authorized MCP"} showSearch optionFilterProp="label" value={server} onChange={setServer} options={[{ value: "", label: zh ? "所有获准 MCP" : "All authorized MCP" }, ...[...new Set(eligible.map(tool => String(tool.metadata.server_id)))].map(id => ({ value: id, label: id }))]} /></div>
        <div className="flex flex-wrap items-center justify-between gap-2"><span>{zh ? `跨页已选 ${selected.size} 项` : `${selected.size} selected across pages`}</span><div className="flex flex-wrap gap-2"><Button disabled={busy || !filteredTools.length} onClick={selectFilteredTools}>{zh ? `全选当前筛选 (${filteredTools.length})` : `Select filtered (${filteredTools.length})`}</Button>{filteredTools.some(tool => selected.has(tool.id)) && <Button disabled={busy} onClick={deselectFilteredTools}>{zh ? "取消当前筛选" : "Deselect filtered"}</Button>}<Button disabled={busy || !selected.size} onClick={() => setDraft(current => ({ ...current, tool_allowlist: [], server_allowlist: [], access: [] }))}>{zh ? "清空选择" : "Clear selection"}</Button></div></div>
        <ListViewport actions={false} viewport={toolPaging.viewport} label={zh ? "已发布且获准工具" : "Published authorized tools"}><Table><TableHeader><TableRow><TableHead>{zh ? "选择" : "Select"}</TableHead><TableHead>{zh ? "MCP / 工具" : "MCP / tool"}</TableHead></TableRow></TableHeader><TableBody>{!toolPaging.items.length ? <TableEmptyRow colSpan={2} title={toolsBusy ? t("loadingData") : toolError ? t("notLoaded") : (trimmedToolQuery || server) ? t("noMatchingRecords") : zh ? "当前类型下暂无可用工具。" : "No tools available for this access type."} action={(trimmedToolQuery || server) ? <Button size="small" onClick={() => { setToolQuery(""); setServer("") }}>{t("resetFilters")}</Button> : undefined} /> : toolPaging.items.map(tool => { const requiredAccess = (tool.metadata.gate_access as { required_access?: "read" | "write" } | undefined)?.required_access; return <TableRow key={tool.id}><TableCell><input type="checkbox" aria-label={tool.id} checked={selected.has(tool.id)} disabled={busy} onChange={event => selectTool(tool.id, event.target.checked)} /></TableCell><TableCell><div className="flex flex-wrap items-center gap-2"><span>{String(tool.metadata.server_id)} · {tool.name}</span>{requiredAccess && <Tag color={requiredAccess === "write" ? "orange" : "green"}>{requiredAccess === "write" ? (zh ? "读写" : "Write") : (zh ? "只读" : "Read")}</Tag>}</div><div className="text-xs">{tool.id}</div></TableCell></TableRow> })}</TableBody></Table></ListViewport><ListPagination paging={toolPaging} t={t} />
      </form>
    </FormDialog>{confirmDialog}
  </div>
}
