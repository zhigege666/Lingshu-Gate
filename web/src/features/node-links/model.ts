import { parseJsonSource } from "@/lib/json-source"
import type { LinkRoute, LinkSnapshot, LocalService, NodeCard, NodeProfile, RouteKind, Share } from "./api"

export const routeKinds: RouteKind[] = ["lan", "overlay", "public", "relay"]

export function routeName(kind: RouteKind, zh: boolean) {
  return { lan: zh ? "局域网" : "LAN", overlay: zh ? "组网" : "Overlay", public: zh ? "公网" : "Public", relay: zh ? "中继" : "Relay" }[kind]
}

export function shareName(mode: Share["mode"] | "none", zh: boolean) {
  return { none: zh ? "不共享" : "Off", read: zh ? "只读" : "Read", write: zh ? "读写" : "Read/write", selected: zh ? "指定工具" : "Selected tools" }[mode]
}

export const nodeErrors: Record<string, [string, string]> = {
  node_forbidden: ["请使用有系统设置权限的管理员会话。", "Sign in as an administrator with system settings permission."],
  node_request_failed: ["无法读取节点信息，请检查连接后重试。", "Could not read node data. Check the connection and retry."],
  node_outcome_unknown: ["操作结果尚未确认，请先刷新列表核对，避免重复提交。", "The outcome is unknown. Refresh the list and verify before resubmitting."],
  node_revision_conflict: ["配置已被修改。请关闭编辑器，刷新后再核对。", "Configuration changed. Close the editor and refresh before reviewing again."],
  node_preview_expired: ["确认已过期，请重新预览。", "Confirmation expired. Preview the change again."],
  node_preview_limit: ["待确认的预览过多，请稍后再预览。", "Too many pending previews. Try again shortly."],
  node_crypto_unavailable: ["加密组件不可用，请检查 cryptography 版本是否支持 HPKE。", "Check that the installed cryptography version supports HPKE."],
  node_identity_invalid: ["无法验证节点身份，请检查本机密钥存储并与对方核对名片和指纹。", "Could not verify identity. Check local key storage and verify the card and fingerprint with the peer."],
  node_request_expired: ["请求已过期，请核对两台节点的系统时钟。", "Request expired. Check the clocks on both nodes."],
  node_replayed: ["检测到重复请求，请核对同步状态。", "Repeated request detected. Verify the sync status."],
  node_frame_too_large: ["请求或目录超出传输大小限制，请缩小共享范围。", "Request or catalog too large. Reduce the sharing scope."],
  node_request_invalid: ["请检查名片、地址和变更范围。", "Check the card, addresses and scope of the change."],
  node_response_invalid: ["节点响应无效，请核对服务版本及地址。", "Invalid response. Verify the service version and address."],
  node_no_route: ["没有可用线路，请检查区域、地址和线路许可。", "No route available. Check areas, addresses and allowed routes."],
  node_busy: ["节点当前繁忙，请稍后刷新查看结果。", "The node is busy. Refresh shortly to see the result."],
  node_unreachable: ["目标不可达，请检查连接地址和网络。", "Node unreachable. Check the address and network."],
  node_auth_failed: ["认证失败，请核对双方是否互相添加并启用。", "Authentication failed. Check that both sides added and enabled each other."],
  node_http_rejected: ["远端拒绝连接，请核对双方是否互相添加并启用，再检查地址和访问策略。", "Connection rejected. Check that both sides added and enabled each other, then verify the address and access policy."],
  node_unavailable: ["节点当前不可用，请检查对端状态。", "Node unavailable. Check peer status."],
  node_share_invalid: ["共享范围无效，请检查服务和工具选择。", "Invalid share. Check the services and tools selected."],
  node_share_denied: ["对端拒绝共享，请核对双方的线路许可与服务范围。", "The peer denied sharing. Verify the permitted routes and services on both sides."],
  node_share_changed: ["共享目录已变化，请关闭编辑器并刷新核对。", "Shared catalog changed. Close the editor and refresh."],
  node_peer_missing: ["此节点已不存在，请刷新列表。", "Node no longer exists. Refresh the list."],
}

export function errorLabel(code: string, zh: boolean) {
  const entry = Object.hasOwn(nodeErrors, code) ? nodeErrors[code] : null
  return (entry?.[zh ? 0 : 1] || (zh ? "请求失败，请刷新后检查。" : "Request failed. Refresh and check.")) +
    (/^node_[a-z_]{1,48}$/.test(code) ? " (" + code + ")" : "")
}

// 名片只携带公开身份和地址。禁止把对端状态、共享清单等管理字段复制到新节点。
export function publicCard({ name, area, routes, node_id, public_key }: NodeCard): NodeCard {
  return { name, area, routes: routes.map(({ kind, url, priority }) => ({ kind, url, priority })), node_id, public_key }
}

export function hasRouteFields(route: LinkRoute) {
  return route && routeKinds.includes(route.kind) && typeof route.url === "string" && Number.isInteger(route.priority)
}

export function hasCardFields(card: NodeCard) {
  return card && typeof card.name === "string" && typeof card.area === "string"
    && typeof card.node_id === "string" && /^[a-f0-9]{64}$/.test(card.node_id)
    && typeof card.public_key === "string" && /^[\w-]{86}$/.test(card.public_key)
    && Array.isArray(card.routes) && card.routes.length > 0 && card.routes.length <= 8 && card.routes.every(hasRouteFields)
}

export function parseCard(raw: string): NodeCard | null {
  if (raw.length > 32768) return null
  try {
    const card = parseJsonSource(raw) as NodeCard
    if (!hasCardFields(card) || Object.keys(card).length !== 5 || card.routes.some(route => Object.keys(route).length !== 3)) return null
    return publicCard(card)
  } catch { return null }
}

export function routeIssue(route: LinkRoute, zh: boolean): string {
  const invalid = zh ? "请填写完整来源地址，去掉路径、参数、片段和账号。" : "Use an origin without a path, query, fragment or credentials."
  const match = /^https?:\/\/(\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::([1-9]\d{0,4}))?\/?$/i.exec(route.url)
  if (!match || route.url.length > 512) return invalid
  try {
    const { hostname, protocol } = new URL(route.url)
    if (hostname === "100.100.100.200" || hostname === "[fd00:ec2::254]") {
      return zh ? "不能使用云服务元数据地址。" : "Cloud metadata addresses are not allowed."
    }
    // 浏览器会自动改写缩写或八进制 IP，不能把它们显示为已经核对过的内网地址。
    const ipv6 = hostname.startsWith("[")
    if (!ipv6 && (match[1].toLowerCase() !== hostname || hostname.length > 253
      || hostname.split(".").some(label => !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))) return invalid
    const privateHost = /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|127\.)\d[\d.]*$/.test(hostname)
      || hostname === "localhost" || hostname === "[::1]"
    // 部分组网软件分配共享 IPv4 或 IPv6 ULA，这些地址不能获得局域网优先级。
    const overlayHost = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(hostname)
      || /^\[f[cd][a-f0-9]{2}:/.test(hostname)
    if (route.kind === "public" || route.kind === "relay") {
      return protocol === "https:" && !privateHost && !overlayHost && (ipv6 || hostname.includes(".")) ? ""
        : (zh ? "公网和中继仅允许公开可达的 HTTPS 地址。" : "Public and relay routes require a public HTTPS origin.")
    }
    if (route.kind === "overlay" && !privateHost) return overlayHost ? ""
      : (zh ? "组网需使用私网或回环地址，也支持 100.64.0.0/10 和 fc00::/7。" : "Use a private or loopback address, 100.64.0.0/10 or fc00::/7.")
    if (!privateHost) return zh ? "请填写私网 IPv4 或回环地址。" : "Enter a private IPv4 or loopback address."
  } catch { return invalid }
  return ""
}

export function profileIssues(profile: NodeProfile, zh: boolean) {
  const issues: Record<string, string> = {}
  if (!profile.name.trim() || Array.from(profile.name.trim()).length > 64 || /\p{C}/u.test(profile.name)) issues.name = zh ? "名称需要 1–64 个可见字符。" : "Enter 1–64 printable characters."
  if (!profile.area.trim() || Array.from(profile.area.trim()).length > 32 || /\p{C}/u.test(profile.area)) issues.area = zh ? "区域需要 1–32 个可见字符。" : "Enter 1–32 printable characters."
  if (!profile.routes.length || profile.routes.length > 8) issues.routes = zh ? "请配置 1–8 条线路。" : "Configure 1–8 routes."
  const urls = new Set<string>()
  profile.routes.forEach((route, index) => {
    const issue = routeIssue(route, zh)
    if (issue) issues["url" + index] = issue
    else {
      const origin = new URL(route.url).origin
      if (urls.has(origin)) issues["url" + index] = zh ? "请移除重复的地址。" : "Remove the duplicate address."
      urls.add(origin)
    }
    if (!Number.isInteger(route.priority) || route.priority < 0 || route.priority > 999) issues["priority" + index] = zh ? "请输入 0–999 的整数。" : "Enter an integer from 0 to 999."
  })
  return issues
}

export function peerIssue(card: NodeCard, snapshot: LinkSnapshot, original: NodeCard | undefined, zh: boolean) {
  if (card.node_id === snapshot.local?.node_id) return zh ? "不能添加本机。" : "You cannot add this node to itself."
  if (original && (original.node_id !== card.node_id || original.public_key !== card.public_key)) return zh ? "不能更换已配对节点的身份。" : "The paired node identity cannot be changed."
  if (!original && snapshot.peers.some(peer => peer.node_id === card.node_id)) return zh ? "节点已添加，请编辑原有连接。" : "Already linked. Edit the existing connection."
  if (!original && snapshot.peers.length >= 64) return zh ? "最多可添加 64 个节点。" : "Up to 64 peers can be linked."
  return ""
}

// 修改共享全集时保留其他页、筛选外及暂时离线的服务。关闭共享只移除明确选择的服务。
export function replaceShare(shares: Share[], server: string, next: Share | null): Share[] {
  if (!next) return shares.filter(share => share.server_id !== server)
  if (!shares.some(share => share.server_id === server)) return [...shares, next]
  return shares.map(share => share.server_id === server ? next : share)
}

export function servicesWithSaved(services: LocalService[], saved: Share[]): LocalService[] {
  const known = new Set(services.map(service => service.server_id))
  return [...services, ...saved.filter(share => !known.has(share.server_id)).map(({ server_id }) => ({ server_id, server_name: server_id, tools: [] }))]
}
