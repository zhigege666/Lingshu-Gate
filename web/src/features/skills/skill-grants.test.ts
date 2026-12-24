import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { PersonalToken } from "@/api/client"
import type { Grant } from "@/features/external-connections/model"
import type { OAuthGrant } from "@/features/external-connections/oauth-api"
import {
  publishedSkill, readSkillClients, readSkillSelection, saveSkillSelection, skillGrantChange, SKILL_GRANT_LIMIT,
  type PublishedSkill, type SkillSelection,
} from "./skill-grants"

const skill: PublishedSkill = { id: "review", name: "review", digest: "a".repeat(64), version: 2, revision: 5 }
const grant = { ...skill, description: "Review", selected: false }
const keep = { ...grant, id: "existing", name: "existing", selected: true }
const offered: SkillSelection = { skills: [keep, grant, { ...grant, id: "other", name: "other" }], selection_revision: "a".repeat(64) }
const ticket = { csrf: "t".repeat(43) }
const path = "/v1/auth/authorizations/api/example/skills"
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

beforeEach(() => vi.stubGlobal("window", { setTimeout, clearTimeout }))
afterEach(() => vi.unstubAllGlobals())

describe("选择业务客户端", () => {
  const token: PersonalToken = { id: "same", name: "Sample", scopes: ["tools.read"], token_prefix: "sample", created_at: "2026-01-01T00:00:00Z" }
  const builtin: OAuthGrant = {
    id: "same", client_id: "client", client_name: "Sample", resource: "https://gate.example.test/mcp",
    scopes: ["tools.read"], tools: [], state: "active", expires_at: 4070908800, rate_per_minute: 300,
    concurrency: 1, revision: 1, effective_tool_count: 0, scope_currently_authorized: true,
  }
  const external: Grant = {
    id: "same", enabled: true, state: "enabled", client_id: "Sample", access: ["read"], expires_at: "2099-01-01T00:00:00Z",
    tool_allowlist: ["example:read"], server_allowlist: ["example"], rate_per_minute: 300,
    concurrency: 1, revision: 1, scope_currently_authorized: true,
  }
  it("只读取三类来源，排除管理、停用、过期、撤销与无读取范围的记录，保留同名同 ID 客户端", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(response({ tokens: [token, { ...token, id: "expired", expires_at: "2020-01-01T00:00:00Z" },
        { ...token, id: "revoked", revoked_at: "2020-01-01T00:00:00Z" }, { ...token, id: "invoke", scopes: ["tools.invoke"] }] }))
      .mockResolvedValueOnce(response({ grants: [builtin, { ...builtin, id: "management", resource_kind: "management" },
        { ...builtin, id: "disabled", state: "disabled" }, { ...builtin, id: "write", scopes: ["tools.invoke"] },
        { ...builtin, id: "narrowed", skill_read_allowed: false }] }))
      .mockResolvedValueOnce(response({ grants: [external, { ...external, id: "write", access: ["write"] },
        { ...external, id: "inactive", enabled: false }, { ...external, id: "disabled", state: "disabled" }] }))
    vi.stubGlobal("fetch", fetch)
    const result = await readSkillClients(true)
    expect(result.failed).toEqual([])
    expect(result.clients.map(row => row.key)).toEqual(["api:same", "builtin:same", "external:same"])
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/v1/auth/tokens", "/v1/auth/oauth/grants", "/v1/auth/external-grants"])
    expect(fetch.mock.calls.every(([, init]) => (init.method ?? "GET") === "GET")).toBe(true)
  })
  it("Gate OAuth 读取资格同时受客户端当前范围、原授权范围、状态和用途约束", async () => {
    const approved = { ...builtin, skill_read_allowed: true }
    const grants = [approved, { ...builtin, id: "restricted", skill_read_allowed: false },
      { ...approved, id: "no-read", scopes: ["tools.invoke"] }, { ...approved, id: "management", resource_kind: "management" },
      { ...approved, id: "revoked", state: "revoked" }]
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(response({ tokens: [] }))
      .mockResolvedValueOnce(response({ grants })).mockResolvedValueOnce(response({ grants: [] })))
    const result = await readSkillClients(false)
    expect(result.clients.map(client => client.key)).toEqual(["builtin:same"])
  })
  it("外部 OAuth 的 Skills 读取范围独立于普通工具，仍排除停用、过期、撤销、身份失效和仅有写权限的授权", async () => {
    const changed = { ...external, id: "changed", state: "disabled", scope_currently_authorized: false,
      activation_errors: ["scope_not_currently_authorized"], skill_read_allowed: true }
    const grants = [external, changed, { ...external, id: "denied", skill_read_allowed: false },
      { ...changed, id: "off", enabled: false }, { ...changed, id: "expired", expires_at: "2020-01-01T00:00:00Z" },
      { ...changed, id: "revoked", state: "revoked" }, { ...changed, id: "write", access: ["write"] },
      { ...changed, id: "unlinked", activation_errors: ["subject_link_required"] },
      { ...external, id: "unavailable", activation_errors: ["external_connection_disabled"] }]
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(response({ tokens: [] }))
      .mockResolvedValueOnce(response({ grants: [] })).mockResolvedValueOnce(response({ grants })))
    const result = await readSkillClients(true)
    expect(result.clients.map(client => client.key)).toEqual(["external:same", "external:changed"])
  })
  it("区分部分来源不可用与完全无可选客户端", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(response({ tokens: [token] }))
      .mockResolvedValueOnce(response({}, 503)).mockResolvedValueOnce(response({ grants: [] })))
    const partial = await readSkillClients(false)
    expect(partial.failed).toEqual(["builtin"])
    expect(partial.clients.map(item => item.key)).toEqual(["api:same"])
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(response({ tokens: [] }))
      .mockResolvedValueOnce(response({ grants: [] })).mockResolvedValueOnce(response({ grants: [] })))
    expect(await readSkillClients(false)).toEqual({ clients: [], failed: [] })
  })
})

describe("单项授权与读回", () => {
  it("外部授权换绑后拒绝用旧客户端名称展示或确认同一条记录", async () => {
    const externalPath = "/v1/auth/authorizations/external/example/skills"
    const fetch = vi.fn().mockResolvedValueOnce(response({ ...offered, external_client_id: "replacement" }))
      .mockResolvedValueOnce(response({ ...offered, external_client_id: "replacement" }))
    vi.stubGlobal("fetch", fetch)
    await expect(readSkillSelection(externalPath, "previous")).rejects.toThrow("skill_client_changed")
    expect((await readSkillSelection(externalPath, "replacement")).skills).toEqual(offered.skills)
    expect(fetch.mock.calls.every(([, init]) => init.method === "GET")).toBe(true)
  })
  it("列表项取实际发布版本，未发布或停用时不提供授权入口", () => {
    const item = {
      id: skill.id, name: skill.name, description: "Latest", revision: skill.revision, updated_at: "2026-01-01T00:00:00Z",
      latest_version: 3, latest_digest: "c".repeat(64), active_version: skill.version, active_digest: skill.digest, grant_count: 0,
    }
    expect(publishedSkill(item)).toEqual(skill)
    expect(publishedSkill({ ...item, active_digest: null, active_version: null })).toBeNull()
  })
  it("切换和回读不领票，只在确认保存时按原修订领票，保留其他选择", async () => {
    const granted = { selection_revision: "b".repeat(64), skills: [{ ...grant, selected: true }, keep] }
    const fetch = vi.fn().mockResolvedValueOnce(response(offered))
      .mockResolvedValueOnce(response(ticket))
      .mockResolvedValueOnce(response({ skill_ids: [keep.id, skill.id] })).mockResolvedValueOnce(response(granted))
      .mockResolvedValueOnce(response({ csrf: "u".repeat(43) }))
      .mockResolvedValueOnce(response({ skill_ids: [keep.id] })).mockResolvedValueOnce(response(offered))
    vi.stubGlobal("fetch", fetch)
    const before = await readSkillSelection(path)
    const add = skillGrantChange(before, skill)!
    expect(add).toEqual({ granted: false, next: [keep.id, skill.id] })
    expect(fetch).toHaveBeenCalledTimes(1)
    const after = await saveSkillSelection(path, before.selection_revision, add.next)
    const revoke = skillGrantChange(after, skill)!
    expect(revoke).toEqual({ granted: true, next: [keep.id] })
    await saveSkillSelection(path, after.selection_revision, revoke.next)
    expect(fetch.mock.calls.map(([url, init]) => [url, init.method])).toEqual([
      [path, "GET"], [path + "/csrf", "POST"], [path, "POST"], [path, "GET"],
      [path + "/csrf", "POST"], [path, "POST"], [path, "GET"],
    ])
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ selection_revision: offered.selection_revision })
    expect(JSON.parse(fetch.mock.calls[2][1].body)).toEqual({ csrf: ticket.csrf, skill_ids: [keep.id, skill.id] })
    expect(JSON.parse(fetch.mock.calls[4][1].body)).toEqual({ selection_revision: granted.selection_revision })
    expect(JSON.parse(fetch.mock.calls[5][1].body)).toEqual({ csrf: "u".repeat(43), skill_ids: [keep.id] })
  })
  it("停用、升级或相同摘要重新发布后不会套用旧版本的确认", () => {
    for (const target of [{ ...skill, id: "missing" }, { ...skill, revision: 4 }, { ...skill, digest: "b".repeat(64) }, { ...skill, version: 1 }]) {
      expect(skillGrantChange(offered, target)).toBeNull()
    }
  })
  it("达到上限时保留全部选择，不用挤掉其他 Skill 换取名额", () => {
    const skills = Array.from({ length: 512 }, (_, index) => ({ ...keep, id: String(index) }))
    const full = { ...offered, skills: [...skills, grant] }
    expect(skillGrantChange(full, skill)!.next.length).toBeGreaterThan(SKILL_GRANT_LIMIT)
    expect(skillGrantChange(full, skills[0])!.next).toHaveLength(511)
  })
  it("已选清单缺失或未完整读回时不会宣称保存成功", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(response({ ...offered, skills: [{ id: "existing" }] }))
      .mockResolvedValueOnce(response(ticket))
      .mockResolvedValueOnce(response({ skill_ids: [skill.id, keep.id] }))
      .mockResolvedValueOnce(response({ ...offered, skills: [{ ...grant, selected: true }] }))
    vi.stubGlobal("fetch", fetch)
    await expect(readSkillSelection(path)).rejects.toThrow("invalid_skill_selection")
    await expect(saveSkillSelection(path, offered.selection_revision, [skill.id, keep.id])).rejects.toThrow("skill_selection_changed")
    expect(fetch).toHaveBeenCalledTimes(4)
  })
  it("授权已变化时不会套用新的选择清单或重试写入", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(response({ detail: "skill_selection_changed" }, 409))
    vi.stubGlobal("fetch", fetch)
    await expect(saveSkillSelection(path, offered.selection_revision, [keep.id])).rejects.toMatchObject({ status: 409 })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls[0][0]).toBe(path + "/csrf")
  })
  it.each([403, 409, 503])("写入失败时不自动重发或绕过原快照 %s", async status => {
    const fetch = vi.fn().mockResolvedValueOnce(response(ticket)).mockResolvedValueOnce(response({ detail: "confirmation_changed" }, status))
    vi.stubGlobal("fetch", fetch)
    await expect(saveSkillSelection(path, offered.selection_revision, [keep.id, skill.id])).rejects.toMatchObject({ status })
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})
