import { describe, expect, it } from "vitest"
import { authorizationRows, matchesAuthorizationStatus, skillAccessStatusLabel } from "@/features/external-connections/my-authorizations-model"
import { hasSkillReadScope, skillClientLabel } from "@/features/skills/skill-grants"
import type { PersonalToken } from "@/api/client"
import type { OAuthGrant } from "@/features/external-connections/oauth-api"
import type { Grant } from "@/features/external-connections/model"

describe("客户端授权来源聚合", () => {
  const token: PersonalToken = { id: "same", name: "Demo", token_prefix: "prefix", scopes: ["tools.read"], created_at: "2026-10-15T00:00:00Z" }
  const oauth: OAuthGrant = { id: "same", client_name: "Demo", client_id: "client", resource: "https://example.test/mcp", scopes: ["tools.read"], tools: [], state: "active", expires_at: 2000000000, rate_per_minute: 300, concurrency: 1, revision: 1, scope_currently_authorized: true, effective_tool_count: 0, server_policies: [{ server_id: "offline", mode: "continuous", access: "read" }] }
  const external: Grant = { id: "same", enabled: true, client_id: "Demo", server_allowlist: ["one"], tool_allowlist: ["one:a"], access: ["read"], expires_at: "2030-01-01T00:00:00Z", rate_per_minute: 6000, concurrency: 100, revision: 1, state: "enabled", scope_currently_authorized: true }
  it("相同名称和ID的不同来源不合并，配额展示真实值", () => {
    const rows = authorizationRows([token], [oauth], [external], true, Date.parse("2026-10-15T00:00:00Z"))
    expect(rows.map(row => row.key)).toEqual(["api:same", "builtin:same", "external:same"])
    expect(rows.map(row => [row.rate, row.concurrency])).toEqual([[null, null], [300, 1], [6000, 100]])
    expect(rows[0].scope).toBe("跟随账号资源权限")
    expect(rows[1].scope).toContain("1 MCP · 1 持续授权")
  })
  it("已撤销或到期API授权仍保留历史且不伪造quota", () => {
    const rows = authorizationRows([{ ...token, revoked_at: "2026-10-14T00:00:00Z" }, { ...token, id: "expired", expires_at: "2026-10-14T00:00:00Z" }], [], [], false, Date.parse("2026-10-15T00:00:00Z"))
    expect(rows.map(row => row.status)).toEqual(["revoked", "expired"])
    expect(rows.every(row => row.rate === null)).toBe(true)
  })
  it("普通工具范围变化时单独标明 Skills 可用，并保留在有效授权中", () => {
    const changed: Grant = { ...external, state: "disabled", scope_currently_authorized: false, activation_errors: ["scope_not_currently_authorized"] }
    const rows = authorizationRows([], [], [{ ...changed, skill_read_allowed: true }, { ...changed, id: "old" },
      { ...changed, id: "blocked", skill_read_allowed: false }], true, Date.parse("2026-10-15T00:00:00Z"))
    expect(rows.map(row => row.status)).toEqual(["skills_active", "disabled", "disabled"])
    expect(rows.filter(row => matchesAuthorizationStatus(row, "active")).map(row => row.id)).toEqual(["same"])
    expect(rows.filter(row => matchesAuthorizationStatus(row, "disabled")).map(row => row.id)).toEqual(["old", "blocked"])
    expect(rows.map(hasSkillReadScope)).toEqual([true, false, false])
    expect(skillAccessStatusLabel(true)).toBe("工具范围有变，Skills 可用")
    expect(skillAccessStatusLabel(false)).toBe("Tool scope changed, skills available")
  })
  it("同名客户端在单项和批量授权中共用授权方式、脱敏标识和读取范围", () => {
    const rows = authorizationRows([token], [{ ...oauth, id: "builtin-private-12345678" }],
      [{ ...external, id: "external-private-87654321" }], true, Date.parse("2026-10-15T00:00:00Z"))
    expect(rows.map(row => skillClientLabel(row, true))).toEqual([
      "Demo · API 令牌 · prefix · tools.read",
      "Demo · Gate OAuth · client · …12345678 · tools.read",
      "Demo · 外部 OAuth · …87654321 · read",
    ])
    expect(skillClientLabel(rows[2], false)).toBe("Demo · External OAuth · …87654321 · read")
  })
})
