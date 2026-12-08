import { useEffect, useRef, useState } from "react"
import { Form, Input } from "antd"
import { FormDialog } from "@/components/form-dialog"
import { Button } from "@/components/ui/button"
import { useConfirm } from "@/components/confirm-dialog"
import { useDraftCloseGuard } from "@/components/use-draft-close-guard"
import type { Locale, TFunction } from "@/i18n"
import { oauthError, oauthRequest } from "@/features/external-connections/oauth-api"
import { browserClientSettings, clientConfiguration, clientEndpoint, clientSettingsStorageKey, type McpClientSettings } from "./mcp-client-settings"
import "./mcp-client-settings.css"

type RecoveryResult = { state: "available" | "disabled" | "not_saved"; token?: string }

export function McpClientSettingsDialog({ locale, t, tokenId }: { locale: Locale; t: TFunction; tokenId?: string }) {
  const zh = locale === "zh-CN"
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const [draft, setDraft] = useState<McpClientSettings>({ name: "gate", endpoint: "" })
  const [baseline, setBaseline] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState("")
  const [secret, setSecret] = useState("")
  const [manualSecret, setManualSecret] = useState("")
  const [recovery, setRecovery] = useState<RecoveryResult["state"] | "loading" | "error" | "none">("none")
  const [binding, setBinding] = useState(false)
  const generation = useRef(0)
  useEffect(() => () => { generation.current++ }, [])
  const { confirm, confirmDialog } = useConfirm(t)
  const dirty = JSON.stringify(draft) !== baseline || Boolean(manualSecret)
  const close = useDraftCloseGuard({ dirty, pending: binding, locale, confirm, onClose: () => { generation.current++; setOpen(false); setSecret(""); setManualSecret("") } })
  let configuration = ""
  try { configuration = clientConfiguration(draft, secret) } catch { /* Incomplete drafts retain editable inputs. */ }

  function begin() {
    const initial = browserClientSettings(window.location.origin)
    const request = ++generation.current
    setDraft(initial); setBaseline(JSON.stringify(initial)); setError(null); setNotice(""); setSecret(""); setManualSecret(""); setOpen(true)
    setRecovery(tokenId ? "loading" : "none")
    if (tokenId) loadRecovery(tokenId, request)
  }

  function loadRecovery(id: string, request: number) {
    void oauthRequest<RecoveryResult>(`/v1/auth/tokens/${encodeURIComponent(id)}/recovery-secret`, {}).then(result => {
      if (generation.current !== request) return
      setRecovery(result.state); setSecret(result.token || "")
    }).catch(cause => {
      if (generation.current !== request) return
      setRecovery("error"); setError(oauthError(cause, zh))
    })
  }

  async function bind() {
    if (!tokenId || !manualSecret || binding) return
    const request = generation.current
    setBinding(true); setError(null)
    try {
      const result = await oauthRequest<RecoveryResult>(`/v1/auth/tokens/${encodeURIComponent(tokenId)}/recovery-secret/bind`, { token: manualSecret })
      if (generation.current !== request) return
      setRecovery(result.state); setSecret(result.token || ""); setManualSecret("")
      setNotice(zh ? "令牌已验证并加密保存。" : "Token verified and stored encrypted.")
    } catch (cause) {
      if (generation.current === request) setError(oauthError(cause, zh))
    } finally { if (generation.current === request) setBinding(false) }
  }

  function save() {
    try {
      clientEndpoint(draft)
      localStorage.setItem(clientSettingsStorageKey, JSON.stringify(draft))
      setBaseline(JSON.stringify(draft)); setError(null)
      setNotice(zh ? "客户端设置已保存在此浏览器。复制配置并重新连接客户端后生效。" : "Client settings saved in this browser. Copy the configuration and reconnect your client to apply them.")
    } catch {
      setError(zh ? "检查客户端名称和 /mcp 地址；地址不能包含凭据或其他查询参数。浏览器还需允许保存设置。" : "Check the client name and /mcp URL; credentials and other query parameters are excluded. Browser storage must be available.")
    }
  }

  async function copy() {
    try { await navigator.clipboard.writeText(configuration); setNotice(secret ? (zh ? "配置已复制。" : "Configuration copied.") : (zh ? "配置已复制，请在客户端中替换令牌占位符。" : "Configuration copied. Replace the token placeholder in your client.")); setError(null) }
    catch { setError(zh ? "复制失败，请手动选择并复制配置。" : "Copy failed. Select and copy the configuration manually.") }
  }

  return <>
    <Button ref={trigger} onClick={begin}>{zh ? "客户端设置" : "Client settings"}</Button>
    <FormDialog open={open} title={zh ? "MCP 客户端设置" : "MCP client settings"} closeLabel={t("close")} onClose={() => void close()} dirty={dirty} error={error}
      onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus() }}
      footer={<><Button variant="outline" onClick={() => void close()}>{t("close")}</Button><Button variant="outline" disabled={!configuration || recovery === "loading" || binding} onClick={() => void copy()}>{zh ? "复制配置" : "Copy configuration"}</Button><Button onClick={save}>{zh ? "保存设置" : "Save settings"}</Button></>}>
      {notice && <p role="status" className="mb-4 text-sm">{notice}</p>}
      <Form layout="horizontal" className="mcp-client-inline-form" colon={false}>
        <Form.Item label={zh ? "客户端名称" : "Client name"} htmlFor="mcp-client-name"><Input id="mcp-client-name" value={draft.name} maxLength={64} onChange={event => setDraft({ ...draft, name: event.target.value })} /></Form.Item>
        <Form.Item label={zh ? "MCP 地址" : "MCP URL"} htmlFor="mcp-client-url"><Input id="mcp-client-url" value={draft.endpoint} maxLength={2048} onChange={event => setDraft({ ...draft, endpoint: event.target.value })} /></Form.Item>
        {recovery === "loading" && <p role="status">{zh ? "正在读取令牌…" : "Loading token…"}</p>}
        {recovery === "error" && tokenId && <Button variant="outline" onClick={() => { const request = ++generation.current; setError(null); setRecovery("loading"); loadRecovery(tokenId, request) }}>{zh ? "重新读取令牌" : "Retry token recovery"}</Button>}
        {recovery === "disabled" && <p>{zh ? "系统已关闭令牌回显，请在客户端自行填写令牌。" : "Token recovery is disabled. Enter the token in your client."}</p>}
        {recovery === "not_saved" && <><p>{zh ? "此令牌没有可恢复副本。可粘贴原令牌，验证后加密保存；也可新建令牌。" : "No recoverable copy exists. Paste the original token to verify and store it encrypted, or create a new token."}</p><Form.Item label={zh ? "原令牌" : "Original token"} htmlFor="mcp-client-original-token"><div className="flex gap-2"><Input.Password id="mcp-client-original-token" value={manualSecret} maxLength={512} autoComplete="off" onChange={event => setManualSecret(event.target.value)} /><Button disabled={!manualSecret || binding} onClick={() => void bind()}>{zh ? "验证并保存" : "Verify and save"}</Button></div></Form.Item></>}
        {recovery === "none" && <p>{zh ? "从具体 API 令牌的授权详情打开，可自动回填可恢复的令牌。" : "Open client settings from an API token's details to fill a recoverable token."}</p>}
        <Form.Item label={zh ? "客户端配置" : "Client configuration"} htmlFor="mcp-client-configuration"><Input.TextArea id="mcp-client-configuration" readOnly value={configuration} autoSize={{ minRows: 6, maxRows: 10 }} /></Form.Item>
      </Form>
    </FormDialog>{confirmDialog}
  </>
}
