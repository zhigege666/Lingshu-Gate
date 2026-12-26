import { useContext, useEffect, useId, useRef, useState } from "react"
import { Alert, Button, Card, Select, Switch, Tag, Typography } from "antd"
import { networkApi, type NetworkProfile } from "@/api/network"
import { releaseUpdatesApi, type ReleaseUpdateResult, type ReleaseUpdateSettings } from "@/api/release-updates"
import { useConfirm } from "@/components/confirm-dialog"
import { EditorNavigationContext } from "@/components/editor-navigation-guard"
import type { TFunction } from "@/i18n"

type Action = "check" | "save" | "apply" | "automatic" | "profiles"
type Verification = { target: string; phase: "waiting" | "ready" | "unconfirmed" }
const proxyKey = (profile: { id: string; version: number } | null) => profile ? `${profile.id}:${profile.version}` : "direct"

export function ReleaseUpdatesPanel({ t, profilesVersion = 0, refreshSignal = 0, onBusyChange }: { t: TFunction; profilesVersion?: number; refreshSignal?: number; onBusyChange?: (busy: boolean) => void }) {
  const zh = t("uploads") === "项目上传"
  const copy = (cn: string, en: string) => zh ? cn : en
  const field = useId()
  const { confirm, confirmDialog } = useConfirm(t, true)
  const registerExit = useContext(EditorNavigationContext)
  const [settings, setSettings] = useState<ReleaseUpdateSettings | null>(null)
  const [profiles, setProfiles] = useState<NetworkProfile[]>([])
  const [draft, setDraft] = useState<string | null>(null)
  const [result, setResult] = useState<ReleaseUpdateResult | null>(null)
  const [action, setAction] = useState<Action | null>("check")
  const [error, setError] = useState<string | null>(null)
  const [verification, setVerification] = useState<Verification | null>(null)
  const requestId = useRef(0)
  const running = useRef(false)
  const loadedProfiles = useRef(profilesVersion)
  const busy = action !== null || verification?.phase === "waiting"
  const pinned = settings?.proxy_profile ?? null
  const saved = proxyKey(pinned)
  const selected = draft ?? saved
  const dirty = selected !== saved
  const available = profiles.filter(p => p.enabled && p.credential_configured && ["http", "https"].includes(p.scheme))
  const profile = selected === "direct" ? null : available.find(p => proxyKey(p) === selected)
  const unavailable = dirty && profile === undefined
  const options = available.map(p => ({ value: proxyKey(p), label: `${p.name} · v${p.version}`, disabled: false }))
  // 网络列表只含最新修订，已保存的旧修订仍由服务端按固定版本检查。
  if (pinned && !options.some(p => p.value === saved)) {
    options.push({ value: saved, label: `${pinned.name} · v${pinned.version}`, disabled: true })
  }
  if (unavailable) options.push({ value: selected, label: copy("代理已失效", "Proxy unavailable"), disabled: true })

  const container = settings?.container_update
  const configured = container?.mode === "configured"
  const canToggle = container?.can_manage && (configured || container.automatic)
  const target = configured && container.can_manage && !verification && result?.update_available
    && /^\d+\.\d+\.\d+$/.test(result.latest_version) ? result.latest_version : null

  async function run(kind: Action, task: (current: () => boolean) => Promise<void>) {
    if (running.current) return
    running.current = true
    const id = ++requestId.current
    const current = () => id === requestId.current
    setAction(kind)
    setError(null)
    try { await task(current) }
    catch (cause) { if (current()) setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { if (current()) { running.current = false; setAction(null) } }
  }

  function check(reload = false) {
    const save = dirty && !reload
    return run(save ? "save" : "check", async current => {
      setResult(null)
      if (reload || !settings) {
        const [next, network] = await Promise.all([releaseUpdatesApi.settings(), networkApi.settings()])
        if (!current()) return
        setSettings(next)
        setProfiles(network.profiles || [])
        const pending = next.container_update?.pending_version
        setVerification(pending ? { target: pending, phase: "waiting" } : null)
        if (pending || (draft && draft !== proxyKey(next.proxy_profile))) return
        setDraft(null)
      } else if (save) {
        if (profile === undefined) return
        const next = await releaseUpdatesApi.save(settings.revision, profile?.id ?? null, profile?.version ?? null)
        if (!current()) return
        setSettings({ ...settings, ...next })
        setDraft(null)
      }
      const checked = await releaseUpdatesApi.check()
      if (current()) setResult(checked)
    })
  }

  const risk = copy(
    "请先备份数据库、配置和凭据密钥。Watchtower 将拉取官方 Docker Hub 镜像的 latest 浮动标签，实际版本可能变化。重启 Gate 会短暂停机。",
    "Back up the database, configuration and credential keys first. Watchtower pulls the official image from Docker Hub using the floating latest tag. The version may change. Restarting Gate causes brief downtime.",
  )
  const schedule = copy("开启后，Gate 约每 24 小时检查一次，发现新正式版后自动升级。关闭页面后仍会运行。", "When enabled, Gate checks about every 24 hours and installs newer stable releases even when the Console is closed.")

  function changeAutomatic(enabled: boolean) {
    if (!settings || !canToggle || busy) return
    void run("automatic", async current => {
      const confirmed = await confirm({
        title: enabled ? copy("开启自动升级？", "Enable automatic updates?") : copy("关闭自动升级？", "Disable automatic updates?"),
        description: enabled ? `${schedule}\n${risk}` : copy("停止后续自动检查和升级，已发出的升级请求仍可能执行。", "Stop future automatic checks and updates. An update already requested may still run."),
        confirmText: enabled ? copy("开启自动升级", "Enable automatic updates") : copy("关闭自动升级", "Disable automatic updates"),
        destructive: enabled,
      })
      if (!confirmed || !current()) return
      const next = await releaseUpdatesApi.automatic(settings.revision, enabled)
      if (!current()) return
      setSettings(next)
      const pending = next.container_update?.pending_version
      if (pending) {
        setResult(null)
        setVerification({ target: pending, phase: "waiting" })
      }
    })
  }

  function applyUpdate() {
    if (!settings || !target || busy) return
    void run("apply", async current => {
      const confirmed = await confirm({
        title: copy(`在线升级 Gate 至 v${target}？`, `Update Gate to v${target}?`),
        description: risk, confirmText: copy("确认升级", "Confirm update"), destructive: true,
      })
      if (!confirmed || !current()) return
      setResult(null)
      try {
        const receipt = await releaseUpdatesApi.apply(settings.revision, target)
        if (receipt.target_version !== target) throw new Error(copy("升级回执与目标版本不符，请重新加载。", "The update receipt does not match the target. Reload settings."))
      } catch (cause) {
        // 重启可能中断响应。回执不明时只核对运行版本，不重发写请求。
        if (!(cause instanceof TypeError || cause instanceof SyntaxError || (cause instanceof Error && cause.message.startsWith("update_outcome_unknown")))) throw cause
      }
      if (current()) setVerification({ target, phase: "waiting" })
    })
  }

  useEffect(() => {
    void check(true)
    return () => { requestId.current++; running.current = false }
  }, [])
  useEffect(() => { onBusyChange?.(busy) }, [onBusyChange, busy])
  const writing = action === "save" || action === "apply" || action === "automatic"
  useEffect(() => registerExit?.({ dirty, pending: writing }), [registerExit, dirty, writing])
  useEffect(() => { if (refreshSignal) void check(true) }, [refreshSignal])
  useEffect(() => {
    if (busy || loadedProfiles.current === profilesVersion) return
    loadedProfiles.current = profilesVersion
    void run("profiles", async current => {
      setProfiles([])
      setResult(null)
      const network = await networkApi.settings()
      if (current()) setProfiles(network.profiles || [])
    })
  }, [profilesVersion, busy])

  useEffect(() => {
    if (verification?.phase !== "waiting") return
    const { target } = verification
    const controller = new AbortController()
    let timer: number
    const deadline = window.setTimeout(() => {
      controller.abort()
      window.clearTimeout(timer)
      setVerification({ target, phase: "unconfirmed" })
    }, 60_000)
    async function poll() {
      const ready = await releaseUpdatesApi.ready(target, controller.signal).catch(() => false)
      if (controller.signal.aborted) return
      if (ready) {
        window.clearTimeout(deadline)
        setVerification({ target, phase: "ready" })
      } else timer = window.setTimeout(poll, 3_000)
    }
    void poll()
    return () => { controller.abort(); window.clearTimeout(timer); window.clearTimeout(deadline) }
  }, [verification])

  const guide = <a className="font-medium text-primary underline underline-offset-4" href={`https://github.com/zhigege666/Lingshu-Gate/blob/main/docs/${zh ? "zh-CN/" : ""}release-updates.md`} target="_blank" rel="noreferrer">{copy("升级指南", "Update guide")}</a>
  const currentVersion = verification?.phase === "ready" ? verification.target : result?.current_version ?? settings?.current_version
  return <Card title={copy("GitHub 版本检查", "GitHub release checks")} extra={guide}>
    <div className="flex min-w-0 flex-col gap-4" aria-busy={busy}>
      <div className="flex flex-wrap items-center gap-3 [overflow-wrap:anywhere]" role="status">
        {currentVersion && <span>{copy("运行版本", "Running")} <strong>v{currentVersion}</strong></span>}
        {result && <>
          <span>{copy("最新正式版", "Latest stable")} <strong>v{result.latest_version}</strong></span>
          <Tag color={result.update_available ? "blue" : "green"}>{result.update_available ? copy("发现新版本", "Update available") : copy("暂无可用更新", "No update available")}</Tag>
          {result.published_at && <time dateTime={result.published_at}>{result.published_at.slice(0, 10)}</time>}
          {result.release_url && <a className="text-primary underline underline-offset-4" href={result.release_url} target="_blank" rel="noreferrer">{result.release_name || copy("查看发行版本", "View release")}</a>}
        </>}
        {target && <Button type="primary" disabled={busy} loading={action === "apply"} onClick={applyUpdate}>{copy("在线升级", "Update now")}</Button>}
        {!settings && busy && t("loadingData")}
      </div>
      {verification && <Alert showIcon
        type={verification.phase === "ready" ? "success" : verification.phase === "waiting" ? "info" : "warning"}
        title={verification.phase === "ready"
          ? copy(`Gate v${verification.target} 已就绪`, `Gate v${verification.target} is ready`)
          : verification.phase === "waiting"
            ? copy(`正在核对 v${verification.target} 是否就绪，重启期间连接可能中断。`, `Checking readiness of v${verification.target}. The connection may drop during restart.`)
            : copy(`尚未确认 v${verification.target} 已就绪，请核对容器状态。`, `Readiness of v${verification.target} is unconfirmed. Check the container status.`)}
        action={verification.phase !== "waiting" && <Button onClick={() => window.location.reload()}>{copy("刷新控制台", "Refresh Console")}</Button>} />}
      {error && <Alert type="error" showIcon title={error}
        action={<Button onClick={() => void check(true)} disabled={busy}>{copy("重新加载", "Reload")}</Button>} />}
      <div className="gate-form-row">
        <label className="gate-form-label" htmlFor={field}>{copy("检查代理", "Check proxy")}</label>
        <div className="gate-form-control">
          <div className="flex flex-wrap items-center gap-2">
            <Select id={field} className="min-w-48 max-w-full" value={settings ? selected : undefined} disabled={busy || !settings}
              onChange={value => { setDraft(value === saved ? null : value); setResult(null) }}
              options={[{ value: "direct", label: copy("直连 GitHub", "Direct to GitHub") }, ...options]} />
            <Button type={target ? "default" : "primary"} disabled={busy || unavailable} loading={action === "check" || action === "save"} onClick={() => void check()}>
              {dirty ? copy("保存并检查", "Save and check") : copy("检查更新", "Check for updates")}
            </Button>
            {result && <Typography.Text type="secondary">{copy("本次检查", "Checked via")} · {result.proxy === "configured" ? copy("代理", "Proxy") : copy("直连", "Direct")}</Typography.Text>}
          </div>
          {unavailable && <p role="alert" className="gate-form-help">{copy("所选代理已失效，请重新选择可用代理或明确选择直连。", "The selected proxy is unavailable. Choose another proxy or select direct access.")}</p>}
        </div>
      </div>
      {container && <>
        {(configured || container.automatic) && <div className="gate-form-row">
          <label className="gate-form-label whitespace-nowrap" htmlFor={`${field}-automatic`}>{copy("自动升级", "Automatic updates")}</label>
          <div className="gate-form-control">
            <div className="flex min-h-[var(--control-height)] flex-wrap items-center gap-3">
              <Switch id={`${field}-automatic`} checked={container.automatic} disabled={busy || !canToggle} loading={action === "automatic"} onChange={changeAutomatic} />
              {configured && container.automatic && container.next_check_at !== null && <span>{copy("下次检查", "Next check")} · {new Date(container.next_check_at * 1000).toLocaleString(zh ? "zh-CN" : "en-US")}</span>}
              {!container.can_manage && <span>{copy("仅管理员登录后可管理升级。", "Sign in as an administrator to manage updates.")}</span>}
            </div>
            <p className="gate-form-help">{configured
              ? <>{!container.automatic && copy("默认关闭。", "Off by default. ")}{schedule}</>
              : copy("当前环境无法执行容器升级，可关闭已保存的自动升级设置。", "Container updates are unavailable here. You can turn off the saved schedule.")}</p>
          </div>
        </div>}
        {(container.mode === "unconfigured" || container.mode === "invalid") && <Alert type={container.mode === "invalid" ? "warning" : "info"} showIcon
          title={container.mode === "invalid" ? copy("容器升级配置无效", "Invalid container update configuration") : copy("Docker / Unraid 在线升级未配置", "Docker / Unraid updates are not configured")}
          description={copy("请按升级指南配置专用 Watchtower，并使用官方 Docker Hub 镜像的 latest 标签。", "Follow the update guide to configure a dedicated Watchtower instance and use the official Docker Hub image tagged latest.")} />}
      </>}
      {settings && (!container || container.mode === "native") && <details><summary>{copy("原生包自动更新", "Native automatic updates")}</summary>
        <p>{copy("宿主机安装 GitHub CLI 后，使用以下命令启动 Gate。Windows 使用 .\\lingshu-gate.exe。", "Install GitHub CLI on the host, then use this command to start Gate. On Windows use .\\lingshu-gate.exe.")}</p>
        <Typography.Text code copyable>./lingshu-gate native-update update-start</Typography.Text>
      </details>}
      {result?.release_notes && <details className="w-full min-w-0"><summary>{copy("发行说明", "Release notes")}</summary>
        <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-3 text-xs">{result.release_notes}</pre></details>}
    </div>
    {confirmDialog}
  </Card>
}
