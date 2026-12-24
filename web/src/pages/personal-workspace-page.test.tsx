import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import type { AuthUser } from "@/components/auth-gate"
import { PersonalWorkspacePage, initialPersonalWorkspaceView, personalServicesPath, personalToolAccessLabel, personalCallLabel } from "@/pages/personal-workspace-page"
import { translate, type TFunction } from "@/i18n"

vi.mock("@/components/auth-gate", () => ({
  useAuth: () => ({
    user: {
      id: "operator", username: "operator", display_name: "Operator",
      role: "operator", roles: ["operator"],
      permissions: ["tools.read", "tools.invoke", "credentials.manage.self"],
      status: "active", must_change_password: false, auth_type: "session", scopes: [],
    } satisfies AuthUser,
    logout: vi.fn(),
  }),
}))

const t: TFunction = key => translate("en-US", key)
const props = { locale: "en-US" as const, t, onNavigate: () => {}, onInvoke: () => {} }

describe("personal workspace presentation", () => {
  it("我的 MCP 同时恢复来源筛选与分页，默认请求兼容旧目录", () => {
    expect(personalServicesPath("", 1, "all")).toBe("/v1/me/mcp-servers?offset=0&limit=20")
    expect(personalServicesPath("node 118", 3, "remote")).toBe("/v1/me/mcp-servers?q=node+118&offset=40&limit=20&origin=remote")
    const html = renderToStaticMarkup(<PersonalWorkspacePage {...props} view="myServers" viewState={{ ...initialPersonalWorkspaceView, origin: "remote" }} />)
    expect(html).toContain('aria-label="Service origin"')
    expect(html).toMatch(/<input[^>]+checked=""[^>]+value="remote"/)
    const audit = renderToStaticMarkup(<PersonalWorkspacePage {...props} view="myInvocations" />)
    expect(audit).not.toContain('aria-label="Service origin"')
  })
  it("localizes recorded decisions and outcomes without changing unknown values", () => {
    expect(personalCallLabel("allow", "zh-CN")).toBe("允许")
    expect(personalCallLabel("deny", "en-US")).toBe("Denied")
    expect(personalCallLabel("not_invoked", "zh-CN")).toBe("未执行")
    expect(personalCallLabel("unrecognized", "en-US")).toBe("unrecognized")
  })
  it("uses human readable access labels and does not treat unknown access as a grant", () => {
    expect(personalToolAccessLabel("read", "zh-CN")).toBe("只读")
    expect(personalToolAccessLabel("write", "zh-CN")).toBe("读写")
    expect(personalToolAccessLabel("read", "en-US")).toBe("Read only")
    expect(personalToolAccessLabel("write", "en-US")).toBe("Read and write")
    expect(personalToolAccessLabel("unexpected", "zh-CN")).toBe("待确认")
  })
  it("restores search from the owning user's navigation snapshot", () => {
    const html = renderToStaticMarkup(<PersonalWorkspacePage {...props} view="myServers" viewState={{ ...initialPersonalWorkspaceView, query: "synthetic-service", page: 3 }} />)
    expect(html).toContain('value="synthetic-service"')
    expect(html).not.toContain("Save and restart")
  })
  it("labels the personal audit loaded range rather than implying a complete history", () => {
    const html = renderToStaticMarkup(<PersonalWorkspacePage {...props} view="myInvocations" />)
    expect(html).toContain("up to 500 loaded, not an all-time total")
  })
  it("defaults to unified authorizations presenting personal tokens and OAuth grants", () => {
    const html = renderToStaticMarkup(<PersonalWorkspacePage {...props} view="myConnections" />)
    expect(html).toContain("Client authorizations")
    expect(html).toContain("New authorization")
    expect(html).toContain("API token")
    expect(html).toContain("Gate OAuth")
    expect(html).toContain("External OAuth")
  })
})
