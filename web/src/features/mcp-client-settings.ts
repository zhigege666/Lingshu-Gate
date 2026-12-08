export type ToolDiscoveryMode = "direct" | "on_demand"
export type McpClientSettings = { name: string; endpoint: string }
export const clientSettingsStorageKey = "lingshu-gate-mcp-client-settings"

export function clientEndpoint(settings: McpClientSettings): string {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(settings.name)) throw new Error("client_name_invalid")
  const url = new URL(settings.endpoint)
  if (!(["http:", "https:"].includes(url.protocol)) || url.username || url.password || url.hash || url.pathname !== "/mcp"
      || [...url.searchParams.keys()].some(key => key !== "tool_mode")) throw new Error("client_endpoint_invalid")
  // 兼容历史浏览器配置，但生成的地址不再覆盖授权级发现设置。
  url.searchParams.delete("tool_mode")
  return url.toString()
}

export function clientConfiguration(settings: McpClientSettings, token?: string): string {
  return JSON.stringify({ mcpServers: { [settings.name]: { type: "http", url: clientEndpoint(settings), headers: { Authorization: `Bearer ${token || "<YOUR_GATE_TOKEN>"}` } } } }, null, 2)
}

export function browserClientSettings(origin: string): McpClientSettings {
  const initial = { name: "gate", endpoint: `${origin}/mcp` }
  try {
    const saved = JSON.parse(localStorage.getItem(clientSettingsStorageKey) || "null") as McpClientSettings | null
    return saved ? { name: saved.name, endpoint: clientEndpoint(saved) } : initial
  } catch { return initial }
}
