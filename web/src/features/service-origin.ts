export type ServiceOrigin = {
  origin_node_id?: string | null
  origin_node_name?: string | null
  origin_server_id?: string | null
  max_access?: "read" | "write" | null
}

export type OriginFilter = "all" | "local" | "remote"

// 只取服务来源的展示字段，避免将工具快照、凭据等信息带入分组或策略。
export function serviceOrigin(data?: Record<string, unknown>): ServiceOrigin {
  const origin: ServiceOrigin = {}
  for (const key of ["origin_node_id", "origin_node_name", "origin_server_id"] as const) {
    const value = data?.[key]
    if (typeof value === "string" && value.trim()) origin[key] = value.trim()
  }
  if (data?.max_access === "read" || data?.max_access === "write") origin.max_access = data.max_access
  return origin
}

// 旧快照和离线服务可能仅保留映射 ID。前缀只用于展示和收起本地管理入口，不能用来推导授权。
export function isRemoteService(origin: ServiceOrigin | undefined, serverId?: string | null) {
  return Boolean(origin?.origin_node_id || /^link-[0-9a-f]{32}$/.test(serverId || ""))
}

export function matchesOrigin(filter: OriginFilter, origin: ServiceOrigin | undefined, serverId?: string | null) {
  return filter === "all" || isRemoteService(origin, serverId) === (filter === "remote")
}

export function originLabel(origin: ServiceOrigin | undefined, serverId: string | null | undefined, zh: boolean) {
  if (!isRemoteService(origin, serverId)) return zh ? "本地" : "Local"
  return [zh ? "远程" : "Remote", origin?.origin_node_name || origin?.origin_node_id].filter(Boolean).join(" · ")
}

export function originSearch(origin?: ServiceOrigin) {
  return [origin?.origin_node_id, origin?.origin_node_name, origin?.origin_server_id].filter(Boolean).join(" ")
}

export function serviceLabel(id: string, name: string | null | undefined, origin: ServiceOrigin | undefined, zh: boolean) {
  const service = name && name !== id ? `${name} (${id})` : id
  return isRemoteService(origin, id) ? `${originLabel(origin, id, zh)} · ${service}` : service
}
