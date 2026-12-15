import { hasCardFields, hasRouteFields } from "./model"

export type RouteKind = "lan" | "overlay" | "public" | "relay"
export type LinkRoute = { kind: RouteKind; url: string; priority: number }
export type NodeProfile = { name: string; area: string; routes: LinkRoute[] }
export type NodeCard = NodeProfile & { node_id: string; public_key: string }
export type Share = { server_id: string; mode: "read" | "write" | "selected"; tool_ids: string[]; private_only: boolean }
export type LocalService = { server_id: string; server_name: string; tools: { id: string; name: string; access: "read" | "write" }[] }
export type LinkPolicy = { enabled: boolean; allow_public: boolean; allow_relay: boolean }
export type Peer = NodeCard & LinkPolicy & {
  status: "pending" | "online" | "offline" | "disabled"
  active_route: LinkRoute | null
  last_sync: string | null
  error: string | null
  shares: Share[]
  inactive_shares?: string[]
  service_count: number
  tool_count: number
}
export type LinkSnapshot = { revision: number; local: NodeCard | null; discoverable: boolean; peers: Peer[]; services: LocalService[]; suggestions: NodeCard[] }
export type LinkChange = { expected_revision: number } & (
  | ({ action: "local"; discoverable: boolean } & NodeProfile)
  | ({ action: "peer"; card: NodeCard } & LinkPolicy)
  | { action: "share"; node_id: string; shares: Share[] }
  | { action: "remove" | "sync"; node_id: string }
)
type Preview = { csrf: string; expires_at: number; summary: string }

export class NodeLinkError extends Error {
  constructor(public code: string) { super(code) }
}

async function send(path: "" | "/preview" | "/apply", body?: object) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), path === "/apply" ? 60000 : 15000)
  try {
    const response = await fetch("/v1/node-links" + path, {
      method: body ? "POST" : "GET", credentials: "same-origin", cache: "no-store", redirect: "error", signal: controller.signal,
      ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    })
    if (response.status === 429) throw new NodeLinkError("node_preview_limit")
    if (response.status === 401) throw new NodeLinkError("node_forbidden")
    const data = await response.json().catch(() => null)
    if (response.status === 403 && data?.detail?.code !== "node_preview_expired") throw new NodeLinkError("node_forbidden")
    if (!response.ok) {
      const code = data?.detail?.code
      const fallback = response.status < 500 ? "node_request_invalid" : path === "/apply" ? "node_outcome_unknown" : "node_request_failed"
      // 不回显未经审查的响应正文，尤其是名片、地址和单次确认信息。
      throw new NodeLinkError(typeof code === "string" && /^node_[a-z_]{1,48}$/.test(code) ? code : fallback)
    }
    return data
  } catch (error) {
    if (error instanceof NodeLinkError) throw error
    throw new NodeLinkError(path === "/apply" ? "node_outcome_unknown" : "node_request_failed")
  } finally {
    clearTimeout(timer)
  }
}

export async function previewChange(change: LinkChange): Promise<Preview> {
  const data = await send("/preview", change)
  if (!data || typeof data.csrf !== "string" || !data.csrf || !Number.isSafeInteger(data.expires_at) || data.summary !== change.action)
    throw new NodeLinkError("node_response_invalid")
  return data
}

export async function readLinks(): Promise<LinkSnapshot> {
  return snapshot(await send(""), false)
}

export async function applyChange(change: LinkChange, preview: Preview): Promise<LinkSnapshot> {
  if (preview.summary !== change.action) throw new NodeLinkError("node_response_invalid")
  if (preview.expires_at * 1000 <= Date.now()) throw new NodeLinkError("node_preview_expired")
  return snapshot(await send("/apply", { ...change, csrf: preview.csrf }), true)
}

// 共享保存会替换整个清单。响应缺项时不能按空集合或默认权限继续编辑。
function hasPeerFields(peer: Peer) {
  return hasCardFields(peer) && ["pending", "online", "offline", "disabled"].includes(peer.status)
    && [peer.enabled, peer.allow_public, peer.allow_relay].every(value => typeof value === "boolean")
    && (peer.active_route === null || hasRouteFields(peer.active_route)) && (peer.error === null || typeof peer.error === "string")
    && (peer.last_sync === null || typeof peer.last_sync === "string") && Number.isInteger(peer.service_count) && Number.isInteger(peer.tool_count)
    && (peer.inactive_shares === undefined || (Array.isArray(peer.inactive_shares) && peer.inactive_shares.every(id => typeof id === "string")))
    && Array.isArray(peer.shares) && peer.shares.every(share => share && typeof share.server_id === "string"
      && typeof share.private_only === "boolean" && ["read", "write", "selected"].includes(share.mode)
      && Array.isArray(share.tool_ids) && share.tool_ids.every(id => typeof id === "string"))
}

function snapshot(data: LinkSnapshot, submitted: boolean) {
  if (!data || !Number.isSafeInteger(data.revision) || typeof data.discoverable !== "boolean" || !Array.isArray(data.peers)
      || !data.peers.every(hasPeerFields) || (data.local !== null && !hasCardFields(data.local))
      || !Array.isArray(data.suggestions) || !data.suggestions.every(hasCardFields)
      || !Array.isArray(data.services) || !data.services.every(service => service && typeof service.server_id === "string"
        && typeof service.server_name === "string" && Array.isArray(service.tools)
        && service.tools.every(tool => tool && typeof tool.id === "string" && typeof tool.name === "string" && ["read", "write"].includes(tool.access)))) {
    throw new NodeLinkError(submitted ? "node_outcome_unknown" : "node_response_invalid")
  }
  return data
}
