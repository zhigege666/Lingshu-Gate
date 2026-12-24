import type { Skill } from "@/api/skills"
import { authorizationKindLabel, authorizationRows, readAuthorizationSources, type AuthorizationRow, type Kind } from "@/features/external-connections/my-authorizations-model"
import { oauthRequest } from "@/features/external-connections/oauth-api"

export type PublishedSkill = { id: string; name: string; digest: string; version: number; revision: number }
type GrantItem = PublishedSkill & { description: string; selected: boolean }
export type SkillSelection = { skills: GrantItem[]; selection_revision: string; external_client_id?: string | null }
export const SKILL_GRANT_LIMIT = 512

export function publishedSkill(item: Skill): PublishedSkill | null {
  if (!item.active_digest || !item.active_version) return null
  return { id: item.id, name: item.name, digest: item.active_digest, version: item.active_version, revision: item.revision }
}

export function skillGrantPath(row: Pick<AuthorizationRow, "kind" | "id" | "purpose">) {
  if (row.purpose !== "business") return null
  return "/v1/auth/authorizations/" + row.kind + "/" + encodeURIComponent(row.id) + "/skills"
}

export function skillReadScope(row: AuthorizationRow) {
  if (row.purpose !== "business") return null
  if ("skill_read_allowed" in row.source && row.source.skill_read_allowed === false) return null
  if (row.kind === "external") {
    if (!("access" in row.source) || !row.source.enabled || !row.source.access.includes("read")) return null
    return row.status === "active" || (row.status === "skills_active" && row.source.skill_read_allowed === true) ? "read" : null
  }
  if (row.status !== "active" || !("scopes" in row.source)) return null
  return row.source.scopes.find(value => ["*", "tools.read", "mcp.read", "mcp.write"].includes(value)) ?? null
}

export function skillClientLabel(row: AuthorizationRow, zh: boolean) {
  return [row.name, authorizationKindLabel(row.kind, zh), row.identifier, skillReadScope(row)].filter(Boolean).join(" · ")
}

export function hasSkillReadScope(row: AuthorizationRow) {
  return skillReadScope(row) !== null
}

export async function readSkillClients(zh: boolean) {
  const [tokens, builtin, external] = await readAuthorizationSources()
  const failed: Kind[] = []
  if (tokens.status === "rejected") failed.push("api")
  if (builtin.status === "rejected") failed.push("builtin")
  if (external.status === "rejected") failed.push("external")
  const clients = authorizationRows(
    tokens.status === "fulfilled" ? tokens.value.tokens : [],
    builtin.status === "fulfilled" ? builtin.value.grants : [],
    external.status === "fulfilled" ? external.value.grants : [],
    zh,
  ).filter(hasSkillReadScope)
  return { clients, failed }
}

export async function readSkillSelection(path: string, externalClientId?: string) {
  const data = await oauthRequest<SkillSelection>(path)
  // 外部授权换绑后记录 ID 不变，旧列表里的客户端名称不能用于确认新客户端。
  if ((data.external_client_id ?? undefined) !== externalClientId) throw new Error("skill_client_changed")
  // 写入会替换整份清单，缺少已选标记时不能把它当成未选。
  if (!/^[a-f0-9]{64}$/.test(data.selection_revision) || !Array.isArray(data.skills) || data.skills.some(item => !item.id || typeof item.selected !== "boolean")) {
    throw new Error("invalid_skill_selection")
  }
  return data
}

export function selectedSkillIds(data: SkillSelection) {
  return data.skills.filter(item => item.selected).map(item => item.id)
}

export function skillGrantChange(data: SkillSelection, skill: PublishedSkill) {
  const current = data.skills.find(item => item.id === skill.id)
  if (!current || current.revision !== skill.revision || current.digest !== skill.digest || current.version !== skill.version) return null
  const selected = selectedSkillIds(data)
  const next = current.selected ? selected.filter(id => id !== current.id) : [...selected, current.id]
  return { granted: current.selected, next }
}

export async function saveSkillSelection(path: string, revision: string, skillIds: string[], externalClientId?: string) {
  // 只在用户确认后申请一次性票据，签发和写入均验证原先看到的授权状态。
  const { csrf } = await oauthRequest<{ csrf: string }>(path + "/csrf", { selection_revision: revision })
  if (!csrf || csrf.length !== 43) throw new Error("invalid_skill_confirmation")
  await oauthRequest(path, { csrf, skill_ids: skillIds })
  const saved = await readSkillSelection(path, externalClientId)
  const selected = new Set(selectedSkillIds(saved))
  if (selected.size !== skillIds.length || skillIds.some(id => !selected.has(id))) throw new Error("skill_selection_changed")
  return saved
}
