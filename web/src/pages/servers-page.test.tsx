import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import type { McpServer } from "@/api/client"
import { translate, type Locale, type TFunction } from "@/i18n"
import { ServersPage } from "./servers-page"

const fixture = vi.hoisted(() => ({ server: undefined as McpServer | undefined, requested: null as string | null }))
vi.mock("@/features/servers/use-server-details", () => ({
  useServerDetails: (id: string | null) => {
    fixture.requested = id
    return { states: { overview: { loading: false, data: { server: fixture.server } } }, load: vi.fn() }
  },
}))

function buttons(changes: Partial<McpServer>, busy = false, locale: Locale = "zh-CN") {
  fixture.server = {
    id: "example-service", enabled: true, launch_type: "managed_process", transport_type: "stdio",
    status: "loaded", tool_count: 0, restart_policy: {}, restart_count: 0, restart_attempts: 0,
    consecutive_health_failures: 0, health_status: "unknown", ...changes,
  }
  const t: TFunction = key => translate(locale, key)
  const html = renderToStaticMarkup(<ServersPage locale={locale} t={t} servers={[fixture.server]}
    loadErrors={[]} busy={busy} visibleTools={[]} toolsError={null} canReadTools canManageClassifications={false}
    onServerAction={vi.fn()} onRefresh={vi.fn()} onNewConfig={vi.fn()} onNavigate={vi.fn()} />)
  const header = html.match(/<header\b[\s\S]*?<\/header>/)?.[0] || ""
  expect(header).not.toContain("ant-dropdown")
  return [...header.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)].map(([button]) => ({
    label: button.replace(/<[^>]+>/g, "").replace(/([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, "$1"), disabled: button.includes('disabled=""'),
  }))
}

describe("服务操作直接展示", () => {
  it("远程服务即使带有本机动作或旧快照也不显示启停入口", () => {
    const id = `link-${"2".repeat(32)}`
    expect(buttons({ id, origin_node_id: "118", allowed_actions: ["start", "restart", "stop"] })).toEqual([{ label: "查看工具", disabled: false }])
    expect(buttons({ id, status: "running" }, false, "en-US").map(item => item.label)).toHaveLength(1)
  })
  it("打开互联服务时只使用被授权的工具，并且隔离上一个本机服务的详情", () => {
    const id = `link-${"a".repeat(32)}`
    const remote: McpServer = {
      id, name: "Files", origin_node_id: "118", origin_node_name: "Office", max_access: "read",
      enabled: true, launch_type: "external", transport_type: "http", status: "running", tool_count: 1,
      restart_policy: {}, restart_count: 0, restart_attempts: 0, consecutive_health_failures: 0, health_status: "unknown",
    }
    fixture.server = { ...remote, id: "local", origin_node_id: null, name: "Previous service" }
    const visible = { id: "visible", name: "Remote search", description: "", permission: "tools.read", source: "mcp", input_schema: {}, metadata: { server_id: id, gate_access: { required_access: "read" } } }
    const html = renderToStaticMarkup(<ServersPage locale="en-US" t={key => translate("en-US", key)} servers={[remote]} initialServerId={id}
      loadErrors={[]} busy={false} visibleTools={[visible, { ...visible, id: "local", name: "Previous tool", metadata: { server_id: "local" } }]}
      toolsError={null} canReadTools canManageClassifications
      onServerAction={vi.fn()} onRefresh={vi.fn()} onNewConfig={vi.fn()} onNavigate={vi.fn()} />)
    expect(fixture.requested).toBeNull()
    expect(html).toContain("Remote · Office")
    expect(html).toContain("Remote search")
    expect(html).not.toContain("Previous")
    expect(html).not.toContain("Versions and deployments")
    expect(html).not.toContain("Configuration")
    expect(html).not.toContain("Restart")
  })
  it("截图中的已加载服务直接显示启动", () => {
    expect(buttons({ allowed_actions: ["start"] })).toEqual([
      { label: "查看工具", disabled: false }, { label: "启动", disabled: false },
    ])
  })
  it("运行中服务直接显示停止和重启", () => {
    expect(buttons({ status: "running", allowed_actions: ["stop", "restart"] })).toEqual([
      { label: "查看工具", disabled: false }, { label: "停止", disabled: false }, { label: "重启", disabled: false },
    ])
  })
  it("空 allowed_actions 不暴露写操作", () => {
    expect(buttons({ allowed_actions: [] })).toEqual([{ label: "查看工具", disabled: false }])
  })
  it("忙碌时保留按钮但禁用服务操作", () => {
    expect(buttons({ allowed_actions: ["start"] }, true)).toContainEqual({ label: "启动", disabled: true })
  })
  it("外部服务保留连接和断开语义", () => {
    expect(buttons({ launch_type: "external", allowed_actions: ["start"] })).toContainEqual({ label: "连接", disabled: false })
    expect(buttons({ launch_type: "external", allowed_actions: ["stop"] })).toContainEqual({ label: "断开", disabled: false })
  })
  it("英文按钮复用原有词条", () => {
    expect(buttons({ allowed_actions: ["start"] }, false, "en-US")).toContainEqual({ label: "Start", disabled: false })
  })
})
