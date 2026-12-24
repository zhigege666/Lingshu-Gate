import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { ConsoleShell } from "@/components/console-shell"
import { PageHeader } from "@/components/page-shell"
import type { AuthUser } from "@/components/auth-gate"
import { translate, type Locale, type TFunction } from "@/i18n"
import { CONSOLE_ROUTES, type ConsoleView } from "@/routing/console-routes"
import { useConsoleNavigation } from "@/routing/use-console-navigation"
import { consoleViewHash, parseConsoleHash } from "@/routing/use-console-route"

vi.mock("@/components/console-design-provider", () => ({
  useConsoleDesign: () => ({ theme: "light", locale: "zh-CN", setTheme: vi.fn(), setLocale: vi.fn() }),
}))

const user: AuthUser = {
  id: "test-user", username: "test-user", display_name: "Test", role: "user", roles: [],
  permissions: [], status: "active", must_change_password: false, auth_type: "session", scopes: [],
}

function NavigationFixture({ permissions, authenticated = true, adminSession = true, view = "tools", locale = "zh-CN" }: {
  permissions: string[]; authenticated?: boolean; adminSession?: boolean; view?: ConsoleView; locale?: Locale
}) {
  const t: TFunction = key => translate(locale, key)
  const { navGroups, navById } = useConsoleNavigation({ locale, t, can: permission => permissions.includes(permission), authenticated, adminSession })
  return <ConsoleShell view={view} title={navById[view].label} user={user} version="test" groups={navGroups} busy={false}
    onNavigate={() => {}} onRefresh={() => {}} onSearch={() => {}} onLogout={() => {}}>
    <PageHeader title={navById[view].label} />
  </ConsoleShell>
}

function navigationMarkup(props: Parameters<typeof NavigationFixture>[0]) {
  const html = renderToStaticMarkup(<NavigationFixture {...props} />)
  const rail = html.match(/<nav\b[^>]*data-console-nav="desktop"[^>]*>([\s\S]*?)<\/nav>/)?.[1]
  const pages = html.match(/<nav\b[^>]*data-console-nav="pages"[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? ""
  expect(rail).toBeDefined()
  return { rail: rail!, pages }
}

function links(html: string) {
  return [...html.matchAll(/<a\b[^>]*href="([^"]+)"/g)].map(link => link[1])
}

const viewer = ["console.view", "credentials.manage.self", "tools.read"]
const operator = [...viewer, "skills.manage.self", "audit.read", "tools.invoke", "operations.manage"]
const admin = [...new Set(CONSOLE_ROUTES.map(route => route.permission))]

describe("控制台分组导航", () => {
  it.each([
    { role: "管理员", permissions: admin, counts: [6, 6, 2], total: 23 },
    { role: "运维", permissions: operator, counts: [6, 2, 2], total: 15 },
    { role: "观察者", permissions: viewer, counts: [5], total: 7 },
  ])("$role 每个可见路由均可从一级入口或页签直达", ({ permissions, counts, total }) => {
    const { rail } = navigationMarkup({ permissions })
    const groups = rail.split('class="console-nav-group"').slice(1)
    expect(groups.map(group => links(group).length)).toEqual(counts)
    expect(rail).not.toContain("<button")
    const reachable = links(rail).flatMap(hash => {
      const { view } = parseConsoleHash(hash)
      const { pages } = navigationMarkup({ permissions, view })
      if (!pages) return [hash]
      expect(links(pages)[0]).toBe(hash)
      return links(pages)
    })
    const visible = CONSOLE_ROUTES.filter(route => !("hidden" in route && route.hidden) && permissions.includes(route.permission))
    expect(reachable).toHaveLength(total)
    expect(reachable).toEqual(visible.map(route => consoleViewHash(route.id)))
    expect(new Set(reachable).size).toBe(total)
    for (const route of CONSOLE_ROUTES) expect(parseConsoleHash(consoleViewHash(route.id)).view).toBe(route.id)
  })

  it.each(["zh-CN", "en-US"] as const)("%s 显示菜单标题和当前页面，保持原地址", locale => {
    const { rail, pages } = navigationMarkup({ permissions: admin, locale, view: "tools" })
    const expected = locale === "zh-CN"
      ? ["工作台", "MCP 与工具", "Skills", "客户端授权", "服务与管理", "成员与权限", "连接管理", "运行监控"]
      : ["Workspace", "MCP &amp; tools", "Skills", "Client authorizations", "Services &amp; administration", "Members &amp; access", "Connection management", "Monitoring"]
    for (const label of expected) expect(rail).toContain(">" + label + "<")
    expect(rail.match(/data-active="true"/g)).toHaveLength(1)
    expect(rail).toMatch(/<a[^>]*href="#\/myServers"[^>]*aria-current="location"/)
    expect(links(pages)).toEqual(["#/myServers", "#/tools", "#/invoke"])
    expect(pages).toContain(locale === "zh-CN" ? "工具目录" : "Tool catalog")
    expect(pages).toContain(locale === "zh-CN" ? "工具调试" : "Tool testing")
    expect(pages.match(/aria-current="page"/g)).toHaveLength(1)
    expect(pages).toMatch(/<a[^>]*href="#\/tools"[^>]*aria-current="page"/)
  })

  it("每组仅展示有权限的页签，首项无权时直接打开下一个有权页面", () => {
    const permissions = ["classifications.manage", "roles.manage", "grants.manage", "system_settings.manage"]
    const { rail, pages } = navigationMarkup({ permissions, view: "accessGrants" })
    expect(links(rail)).toEqual(["#/toolClassifications", "#/accessRoles", "#/nodeLinks", "#/systemSettings"])
    expect(links(pages)).toEqual(["#/accessRoles", "#/accessGrants"])
    expect(pages).toMatch(/<a[^>]*href="#\/accessGrants"[^>]*aria-current="page"/)
    const review = navigationMarkup({ permissions, view: "toolClassifications" })
    expect(review.rail).toMatch(/<a[^>]*href="#\/toolClassifications"[^>]*aria-current="page"/)
    expect(review.pages).toBe("")
    expect(navigationMarkup({ permissions: operator, view: "configs" }).pages).not.toContain("#/toolClassifications")
  })

  it("节点互联仅对有系统设置权限的管理员会话开放", () => {
    const permissions = ["system_settings.manage", "external_connections.manage"]
    const view = "connectionInfrastructure"
    expect(links(navigationMarkup({ permissions, view }).pages)).toEqual(["#/connectionInfrastructure", "#/nodeLinks"])
    expect(navigationMarkup({ permissions, view, locale: "en-US" }).pages).toContain("Node links")
    for (const options of [{ authenticated: false }, { adminSession: false }, { permissions: ["external_connections.manage"] }]) {
      const { rail, pages } = navigationMarkup({ permissions, view, ...options })
      expect(rail).toContain("#/connectionInfrastructure")
      expect(rail + pages).not.toContain("#/nodeLinks")
    }
  })

  it("无权访问的深链不会借同组其他权限选中页面", () => {
    const { rail, pages } = navigationMarkup({ permissions: operator, view: "toolClassifications" })
    expect(rail).toContain("#/servers")
    expect(rail).not.toContain("aria-current")
    expect(pages).toBe("")
  })

  it("隐藏路由保留地址，单页入口不显示多余的页签", () => {
    const { rail, pages } = navigationMarkup({ permissions: admin, view: "myConnections" })
    expect(rail).not.toContain("#/uploads")
    expect(rail).not.toContain("#/personalTokens")
    expect(rail).toMatch(/<a[^>]*href="#\/myConnections"[^>]*aria-current="page"/)
    expect(pages).toBe("")
  })

  it("未启用登录时不显示绑定个人身份的页面", () => {
    const { rail } = navigationMarkup({ permissions: ["console.view", "credentials.manage.self", "skills.manage.self"], authenticated: false, view: "dashboard" })
    expect(links(rail)).toEqual(["#/dashboard"])
  })

  it("没有可见页面时仍可渲染导航容器，隐藏空分组", () => {
    const { rail, pages } = navigationMarkup({ permissions: [] })
    expect(rail).not.toContain("console-nav-group")
    expect(links(rail + pages)).toEqual([])
  })
})
