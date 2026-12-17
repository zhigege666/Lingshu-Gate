import { useEffect, useRef, useState } from "react"
import { Alert, Button, Switch } from "antd"
import { oauthError, oauthRequest } from "@/features/external-connections/oauth-api"
import type { TFunction } from "@/i18n"

type RecoverySettings = { enabled: boolean; revision: number }

export function TokenRecoverySettings({ t, refreshSignal = 0, onBusyChange }: { t: TFunction; refreshSignal?: number; onBusyChange?: (busy: boolean) => void }) {
  const zh = t("uploads") === "项目上传"
  const [settings, setSettings] = useState<RecoverySettings | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const generation = useRef(0)

  async function load() {
    const request = ++generation.current
    setBusy(true); onBusyChange?.(true); setError("")
    try {
      const result = await oauthRequest<RecoverySettings>("/v1/system-settings/token-recovery")
      if (request === generation.current) setSettings(result)
    } catch (cause) { if (request === generation.current) setError(oauthError(cause, zh)) }
    finally { if (request === generation.current) { setBusy(false); onBusyChange?.(false) } }
  }
  useEffect(() => { void load(); return () => { generation.current++ } }, [])
  useEffect(() => { if (refreshSignal) void load() }, [refreshSignal])

  async function save(enabled: boolean) {
    if (!settings || busy) return
    const request = ++generation.current
    setBusy(true); onBusyChange?.(true); setError(""); setNotice("")
    try {
      const result = await oauthRequest<RecoverySettings>("/v1/system-settings/token-recovery", { enabled, expected_revision: settings.revision }, "PUT")
      if (request === generation.current) { setSettings(result); setNotice(zh ? "设置已生效。" : "Setting applied.") }
    } catch (cause) { if (request === generation.current) setError(oauthError(cause, zh)) }
    finally { if (request === generation.current) { setBusy(false); onBusyChange?.(false) } }
  }

  return <div className="flex min-w-0 flex-col gap-3" aria-busy={busy}>
    {error && <Alert type="error" title={error} action={<Button disabled={busy} onClick={() => void load()}>{zh ? "刷新设置" : "Reload"}</Button>} />}
    {!settings && busy && <p role="status">{t("loadingData")}</p>}
    {settings && <><div className="flex flex-wrap items-center gap-3"><label htmlFor="token-recovery-enabled">{zh ? "允许回显 API 令牌" : "Allow API token recovery"}</label><Switch id="token-recovery-enabled" checked={settings.enabled} disabled={busy} onChange={enabled => void save(enabled)} /></div>
      <p>{zh ? "开启时，新令牌加密保存，只有令牌所属账号可再次查看。关闭后停止回显并保留已有加密副本；关闭期间创建的令牌不保存可恢复副本。" : "When enabled, new tokens are stored encrypted and only their owner can recover them. Disabling stops recovery but retains existing encrypted copies; tokens created while disabled are not stored for recovery."}</p>
      <p>{zh ? "旧令牌若只有摘要，需要本人补录原令牌或新建令牌。" : "Older tokens stored only as hashes require their owner to re-enter the original value or create a new token."}</p>
    </>}
    {notice && <p role="status">{notice}</p>}
  </div>
}
