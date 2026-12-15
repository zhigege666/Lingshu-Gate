import type { McpServer, ToolDefinition } from "@/api/client"
import { matchesOrigin, originSearch, serviceOrigin, type OriginFilter, type ServiceOrigin } from "@/features/service-origin"

type CatalogService = Pick<McpServer, "id" | "name"> & ServiceOrigin
type ServiceOption = ServiceOrigin & { value: string; id: string; name: string; count: number }
import { getToolAccessDisplay, type ToolAccess } from "@/features/tool-access"

export type { ToolAccess } from "@/features/tool-access"
export const DEFAULT_TOOL_PAGE_SIZE = 48
export const ALL_TOOL_SERVICES = "all"
export const BUILTIN_TOOL_SERVICE = "builtin"

export function toolServerId(tool: ToolDefinition): string | null {
  const id = tool.metadata.server_id
  return tool.source === "mcp" && typeof id === "string" && id.trim() ? id.trim() : null
}

export function toolServiceKey(tool: ToolDefinition): string {
  const serverId = toolServerId(tool)
  return serverId ? `server:${serverId}` : `source:${tool.source}`
}

// Discovery supplies the effective access decision. MCP annotations and manifest
// defaults alone are not evidence of a reviewed read-only classification.
export function toolAccess(tool: ToolDefinition): ToolAccess {
  return getToolAccessDisplay(tool).access
}

export function toolServiceOptions(tools: ToolDefinition[], servers: CatalogService[]) {
  const services = new Map<string, ServiceOption>()
  for (const server of servers) {
    services.set(`server:${server.id}`, { ...serviceOrigin(server), value: `server:${server.id}`, id: server.id, name: server.name || server.id, count: 0 })
  }
  for (const tool of tools) {
    if (tool.source === "builtin") continue
    const value = toolServiceKey(tool)
    const id = toolServerId(tool) || tool.source
    const option = services.get(value) || {
      ...serviceOrigin(tool.metadata), value, id, count: 0,
      name: typeof tool.metadata.server_name === "string" && tool.metadata.server_name || id,
    }
    option.count += 1
    services.set(value, option)
  }
  return [...services.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
}

export function filterTools(tools: ToolDefinition[], servers: CatalogService[], filters: {
  query: string
  origin?: OriginFilter
  service: string
  access: "all" | ToolAccess
}) {
  const needle = filters.query.trim().toLowerCase()
  const byServer = new Map(servers.map(server => [server.id, server]))
  return tools.filter(tool => {
    if (filters.service === BUILTIN_TOOL_SERVICE && tool.source !== "builtin") return false
    if (filters.service !== ALL_TOOL_SERVICES && filters.service !== BUILTIN_TOOL_SERVICE && toolServiceKey(tool) !== filters.service) return false
    if (filters.access !== "all" && toolAccess(tool) !== filters.access) return false
    const serverId = toolServerId(tool)
    const server = serverId ? byServer.get(serverId) : undefined
    const origin = serverId ? server || serviceOrigin(tool.metadata) : undefined
    if (!matchesOrigin(filters.origin || "all", origin, serverId)) return false
    return !needle || [tool.id, tool.name, tool.description, tool.permission, tool.source, serverId, server?.name, tool.metadata.server_name, originSearch(origin)]
      .filter(Boolean).join(" ").toLowerCase().includes(needle)
  })
}

export function paginateTools<T>(items: T[], page: number, pageSize: number) {
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize))
  const currentPage = Math.min(Math.max(1, page), pageCount)
  const start = (currentPage - 1) * pageSize
  return { items: items.slice(start, start + pageSize), page: currentPage, pageCount, start: items.length ? start + 1 : 0, end: Math.min(start + pageSize, items.length) }
}
