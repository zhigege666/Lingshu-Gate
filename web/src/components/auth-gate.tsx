import { authRequest, AuthRequestError } from "@/api/auth-request"
import { fetchGateVersion } from "@/api/gate-version"
import { gateVersionText, type GateVersionState } from "@/features/gate-version"
import { createContext, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react"
import { Globe, Moon, ShieldCheck, Sun, UserPlus } from "lucide-react"
import { useOptionalConsoleDesign } from "@/components/console-design-provider"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { getInitialLocale, translate, type Locale } from "@/i18n"
import "./auth-gate.css"

const AUTH_COPY = {
  "zh-CN": {
    loading: "加载登录状态...",
    sessionError: "无法确认登录状态，请检查连接后重试。",
    retrySession: "重新检查登录状态",
    timeout: "认证请求超时，结果尚未确认。请重新检查登录状态，不要重复提交。",
    logoutError: "退出结果尚未确认，请重新检查登录状态。",
    dismiss: "关闭提示",
    loginTitle: "登录 Lingshu Gate",
    registerTitle: "创建 Lingshu Gate 账号",
    changeTitle: "修改临时密码",
    loginDesc: "统一管理 MCP 服务、工具授权与调用审计。",
    registerDesc: "提交注册后，由管理员审核并分配角色与 MCP 资源权限。",
    changeDesc: "默认账号 admin 使用临时密码。设置新密码后需要重新登录。",
    productEyebrow: "MCP ACCESS GOVERNANCE",
    productTitle: "让每一次工具调用都有明确边界",
    productDesc: "读写分类、用户授权、凭据范围与调用审计在同一控制面形成闭环。",
    classificationFeature: "规则建议辅助预判，人工发布决定最终权限",
    lifecycleFeature: "注册、审核、授权、调用与审计形成完整链路",
    displayName: "显示名称",
    username: "用户名",
    password: "密码",
    newPassword: "新密码",
    confirmPassword: "确认密码",
    passwordHint: "至少 8 位字符",
    usernamePlaceholder: "输入用户名",
    passwordPlaceholder: "输入登录密码",
    displayNamePlaceholder: "输入显示名称",
    loginSubmit: "登录",
    registerSubmit: "提交注册",
    changeSubmit: "保存新密码",
    registerLink: "还没有账号？注册",
    loginLink: "已有账号？返回登录",
    pendingNotice: "注册已提交，管理员审核通过后即可登录。",
    changeNotice: "密码已更新，请使用新密码重新登录。",
    mismatch: "两次输入的密码不一致",
  },
  "en-US": {
    loading: "Loading session...",
    sessionError: "Unable to confirm your session. Check the connection and retry.",
    retrySession: "Check session again",
    timeout: "Authentication timed out; the result is unconfirmed. Check your session instead of resubmitting.",
    logoutError: "Sign-out is not confirmed. Check your session again.",
    dismiss: "Dismiss message",
    loginTitle: "Sign in to Lingshu Gate",
    registerTitle: "Create a Lingshu Gate account",
    changeTitle: "Change temporary password",
    loginDesc: "Manage MCP services, tool grants, and invocation audits in one place.",
    registerDesc: "An administrator will review the account and assign roles and MCP access.",
    changeDesc: "The default admin account uses a temporary password. Set a new password and sign in again.",
    productEyebrow: "MCP ACCESS GOVERNANCE",
    productTitle: "Give every tool invocation a clear boundary",
    productDesc: "Tool classification, grants, credential scopes, and audits form one governance loop.",
    classificationFeature: "Rule suggestions support review; human publishing determines access",
    lifecycleFeature: "Registration, review, grants, invocation, and auditing stay connected",
    displayName: "Display name",
    username: "Username",
    password: "Password",
    newPassword: "New password",
    confirmPassword: "Confirm password",
    passwordHint: "At least 8 characters",
    usernamePlaceholder: "Enter your username",
    passwordPlaceholder: "Enter your password",
    displayNamePlaceholder: "Enter a display name",
    loginSubmit: "Sign in",
    registerSubmit: "Submit registration",
    changeSubmit: "Save new password",
    registerLink: "Need an account? Register",
    loginLink: "Already registered? Sign in",
    pendingNotice: "Registration submitted. You can sign in after administrator approval.",
    changeNotice: "Password updated. Sign in again with the new password.",
    mismatch: "Passwords do not match",
  },
} satisfies Record<Locale, Record<string, string>>

export type AuthUser = {
  id: string
  username: string
  display_name: string
  role: string
  roles: string[]
  permissions: string[]
  status: string
  must_change_password: boolean
  auth_type: string
  token_id?: string | null
  scopes: string[]
}

type AuthMode = "error" | "loading" | "login" | "register" | "password" | "ready"

type AuthGateProps = {
  children: ReactNode
}

type AuthContextValue = {
  user: AuthUser
  logout: () => Promise<void>
  runtimeVersion: GateVersionState
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function useAuth() {
  const context = useContext(AuthContext)
  if (!context) throw new Error("useAuth must be used within AuthGate")
  return context
}

export function AuthGate({ children }: AuthGateProps) {
  const design = useOptionalConsoleDesign()
  const locale = design?.locale ?? getInitialLocale()
  const c = AUTH_COPY[locale]
  const [runtimeVersion, setRuntimeVersion] = useState<GateVersionState>({ status: "loading" })
  const versionText = gateVersionText(runtimeVersion, locale)
  const [mode, setMode] = useState<AuthMode>("loading")
  const [user, setUser] = useState<AuthUser | null>(null)
  const [displayName, setDisplayName] = useState("")
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const [confirmPassword, setConfirmPassword] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)
  const sessionVersion = useRef(0)
  function requestError(err: unknown) { return err instanceof AuthRequestError && err.timedOut ? c.timeout : err instanceof Error ? err.message : String(err) }

  async function loadMe() {
    const version = ++sessionVersion.current
    setMode("loading")
    setError(null)
    try {
      const next = await authRequest<AuthUser>("/v1/auth/me")
      if (version !== sessionVersion.current) return
      setUser(next)
      setMode(next.must_change_password ? "password" : "ready")
    } catch (err) {
      if (version !== sessionVersion.current) return
      if (err instanceof AuthRequestError && err.status === 401) {
        setUser(null); setMode("login"); setError(null)
      } else { setMode("error"); setError(err instanceof AuthRequestError && err.timedOut ? c.timeout : c.sessionError) }
    }
  }

  useEffect(() => { void loadMe(); return () => { sessionVersion.current += 1 } }, [])

  // Independent of session/loading/submission. Mode changes never replay this read.
  useEffect(() => {
    let active = true
    const controller = new AbortController()
    void fetchGateVersion(controller.signal).then(
      version => { if (active) setRuntimeVersion({ status: "ready", version }) },
      () => { if (active) setRuntimeVersion({ status: "unavailable" }) },
    )
    return () => { active = false; controller.abort() }
  }, [])

  async function submit() {
    if (submitting.current) return
    submitting.current = true
    setBusy(true)
    setError(null)
    try {
      const response = await authRequest<{ user: AuthUser }>("/v1/auth/login", { username, password })
      setUser(response.user)
      setMode(response.user.must_change_password ? "password" : "ready")
      setPassword("")
      setConfirmPassword("")
    } catch (err) { setError(requestError(err)) }
    finally { submitting.current = false; setBusy(false) }
  }

  async function register() {
    if (submitting.current) return
    if (password !== confirmPassword) {
      setError(c.mismatch)
      return
    }
    submitting.current = true
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await authRequest("/v1/auth/register", { username, display_name: displayName, password })
      setNotice(c.pendingNotice)
      setMode("login")
      setPassword("")
      setConfirmPassword("")
    } catch (err) { setError(requestError(err)) }
    finally { submitting.current = false; setBusy(false) }
  }

  async function changePassword() {
    if (submitting.current) return
    if (password !== confirmPassword) {
      setError(c.mismatch)
      return
    }
    submitting.current = true
    setBusy(true)
    setError(null)
    try {
      await authRequest("/v1/auth/password", { password })
      setUser(null)
      setPassword("")
      setConfirmPassword("")
      setNotice(c.changeNotice)
      setMode("login")
    } catch (err) { setError(requestError(err)) }
    finally { submitting.current = false; setBusy(false) }
  }

  async function logout() {
    if (submitting.current) return
    submitting.current = true
    setError(null)
    setBusy(true)
    try {
      await authRequest("/v1/auth/logout", {})
      setUser(null)
      setMode("login")
    } catch (err) { setError(requestError(err)) }
    finally { submitting.current = false; setBusy(false) }
  }

  if (mode === "error") {
    return <div className="flex min-h-screen items-center justify-center bg-background p-5"><Card className="w-full max-w-md"><CardHeader><CardTitle>{c.sessionError}</CardTitle></CardHeader><CardContent className="space-y-4"><Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert><Button onClick={() => void loadMe()}>{c.retrySession}</Button></CardContent></Card></div>
  }

  if (mode === "loading") {
    return <div className="flex min-h-screen items-center justify-center text-sm text-muted-foreground">{c.loading}</div>
  }

  if (mode === "login" || mode === "register" || mode === "password") {
    const isRegister = mode === "register"
    const isPasswordChange = mode === "password"
    const submitDisabled = busy || (!isPasswordChange && !username) || password.length < (mode === "login" ? 1 : 8) || ((isRegister || isPasswordChange) && !confirmPassword)
    function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
      event.preventDefault()
      if (submitDisabled) return
      if (isRegister) void register()
      else if (isPasswordChange) void changePassword()
      else void submit()
    }
    return (
      <div className="grid min-h-screen bg-background text-foreground lg:grid-cols-[minmax(420px,0.92fr)_minmax(500px,1.08fr)]">
        <section className="auth-brand-panel hidden flex-col justify-between border-r border-white/10 p-12 lg:flex">
          <div className="auth-brand-grid" aria-hidden="true" />
          <svg className="auth-brand-topology" viewBox="0 0 600 800" fill="none" aria-hidden="true">
            <path d="M80 180 L280 260 L480 140 M280 260 L340 480 L520 580 M280 260 L120 520 L340 480" stroke="url(#gate-topo)" strokeWidth="1.2" strokeDasharray="4 6" />
            <circle cx="80" cy="180" r="4" fill="#60a5fa" fillOpacity="0.65" />
            <circle cx="280" cy="260" r="6" fill="#3b82f6" fillOpacity="0.85" />
            <circle cx="480" cy="140" r="4" fill="#38bdf8" fillOpacity="0.65" />
            <circle cx="340" cy="480" r="5" fill="#60a5fa" fillOpacity="0.55" />
            <circle cx="120" cy="520" r="3.5" fill="#94a3b8" fillOpacity="0.45" />
            <circle cx="520" cy="580" r="4" fill="#38bdf8" fillOpacity="0.55" />
            <defs>
              <linearGradient id="gate-topo" x1="80" y1="140" x2="520" y2="580" gradientUnits="userSpaceOnUse">
                <stop stopColor="#60a5fa" stopOpacity="0.35" />
                <stop offset="1" stopColor="#38bdf8" stopOpacity="0.08" />
              </linearGradient>
            </defs>
          </svg>
          <div className="relative flex items-center gap-3.5">
            <div className="flex size-11 items-center justify-center rounded-xl border border-white/15 bg-white/95 shadow-md"><img src="/lingshu-gate-icon.svg" alt="Lingshu Gate" className="size-7" /></div>
            <div><div className="text-base font-semibold tracking-tight text-white">Lingshu Gate</div><div className="text-xs text-slate-300/80">Access Governance Console</div></div>
          </div>
          <div className="relative max-w-xl">
            <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-blue-400/30 bg-blue-500/15 px-3 py-1 text-[11px] font-semibold tracking-[0.18em] text-blue-200">{c.productEyebrow}</div>
            <h1 className="text-4xl font-semibold leading-tight tracking-tight text-white">{c.productTitle}</h1>
            <p className="mt-4 max-w-lg text-base leading-7 text-slate-300">{c.productDesc}</p>
            <div className="mt-8 grid gap-3 text-sm text-slate-200">
              <div className="auth-brand-feature"><ShieldCheck className="size-5 shrink-0 text-blue-400" /><span>{c.classificationFeature}</span></div>
              <div className="auth-brand-feature"><UserPlus className="size-5 shrink-0 text-sky-400" /><span>{c.lifecycleFeature}</span></div>
            </div>
          </div>
          <div className="relative flex items-center justify-between gap-4 border-t border-white/10 pt-5 text-xs text-slate-400">
            <span>Lingshu Gate · MCP Gateway</span>
            <p className="w-fit max-w-full break-all rounded-md border border-white/12 bg-white/8 px-2.5 py-1 text-slate-200" aria-live="polite" data-gate-version>
              {runtimeVersion.status === "ready" && `${translate(locale, "version")} `}<span className="font-mono">{versionText}</span>
            </p>
          </div>
        </section>
        <div className="relative flex flex-col items-center justify-center p-6 sm:p-10">
          {design && <div className="auth-utils absolute right-6 top-6">
            <Button type="button" variant="ghost" size="sm" onClick={() => design.setLocale(locale === "zh-CN" ? "en-US" : "zh-CN")} aria-label={locale === "zh-CN" ? "切换语言" : "Switch language"}>
              <Globe className="size-4" />{locale === "zh-CN" ? "EN" : "中文"}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => design.setTheme(design.theme === "dark" ? "light" : "dark")} aria-label={locale === "zh-CN" ? "切换主题" : "Toggle theme"}>
              {design.theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
            </Button>
          </div>}
          <Card className="auth-card w-full max-w-[420px] border-border/85">
            <CardHeader className="space-y-1.5">
              <div className="mb-3 flex items-center gap-3 lg:hidden">
                <div className="flex size-10 items-center justify-center rounded-xl border bg-background shadow-sm"><img src="/lingshu-gate-icon.svg" alt="Lingshu Gate" className="size-6" /></div>
                <div className="min-w-0"><div className="text-sm font-semibold">Lingshu Gate</div><p className="break-all text-xs text-muted-foreground" aria-live="polite" data-gate-version>{runtimeVersion.status === "ready" && `${translate(locale, "version")} `}<span className="font-mono">{versionText}</span></p></div>
              </div>
              <CardTitle className="text-xl">{isRegister ? c.registerTitle : isPasswordChange ? c.changeTitle : c.loginTitle}</CardTitle>
              <CardDescription>{isRegister ? c.registerDesc : isPasswordChange ? c.changeDesc : c.loginDesc}</CardDescription>
            </CardHeader>
            <CardContent>
              <form className="flex flex-col gap-4" onSubmit={handleFormSubmit}>
                {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription>{error === c.timeout && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void loadMe()}>{c.retrySession}</Button>}</Alert>}
                {notice && <Alert><AlertDescription>{notice}</AlertDescription></Alert>}
                {isRegister && <div className="flex flex-col gap-2"><Label htmlFor="auth-display-name">{c.displayName}</Label><Input id="auth-display-name" placeholder={c.displayNamePlaceholder} value={displayName} onChange={(event) => setDisplayName(event.target.value)} autoComplete="name" /></div>}
                {!isPasswordChange && <div className="flex flex-col gap-2"><Label htmlFor="auth-username">{c.username}</Label><Input id="auth-username" placeholder={c.usernamePlaceholder} value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" /></div>}
                <div className="flex flex-col gap-2"><Label htmlFor="auth-password">{isPasswordChange ? c.newPassword : c.password}</Label><Input id="auth-password" type="password" placeholder={c.passwordPlaceholder} value={password} onChange={(event) => setPassword(event.target.value)} autoComplete={mode === "login" ? "current-password" : "new-password"} />{mode !== "login" && <div className="text-xs text-muted-foreground">{c.passwordHint}</div>}</div>
                {(isRegister || isPasswordChange) && <div className="flex flex-col gap-2"><Label htmlFor="auth-confirm-password">{c.confirmPassword}</Label><Input id="auth-confirm-password" type="password" placeholder={c.passwordPlaceholder} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} autoComplete="new-password" /></div>}
                <Button type="submit" className="auth-submit-btn mt-1 h-10 w-full font-medium" disabled={submitDisabled}>{isRegister ? c.registerSubmit : isPasswordChange ? c.changeSubmit : c.loginSubmit}</Button>
                {(mode === "login" || mode === "register") && <Button type="button" variant="ghost" className="w-full" disabled={busy} onClick={() => { if (submitting.current) return; setMode(isRegister ? "login" : "register"); setError(null); setNotice(null) }}>{isRegister ? c.loginLink : c.registerLink}</Button>}
              </form>
            </CardContent>
          </Card>
        </div>
      </div>
    )
  }

  if (!user) return null
  return <AuthContext.Provider value={{ user, logout, runtimeVersion }}>{children}{error && <div className="fixed bottom-4 right-4 z-[100] max-w-[calc(100vw-2rem)] sm:max-w-md"><Alert variant="destructive"><AlertDescription className="space-y-3"><p>{c.logoutError}</p><p>{error}</p><div className="flex flex-wrap gap-2"><Button size="sm" disabled={busy} onClick={() => void loadMe()}>{c.retrySession}</Button><Button size="sm" variant="outline" disabled={busy} onClick={() => setError(null)}>{c.dismiss}</Button></div></AlertDescription></Alert></div>}</AuthContext.Provider>
}
