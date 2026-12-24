import { apiErrorMessage, queryString, request } from "@/api/http"

export type Skill = {
  id: string
  name: string
  revision: number
  updated_at: string
  active_digest: string | null
  active_version: number | null
  latest_digest: string
  latest_version: number
  description: string
  grant_count: number
}
export type SkillVersion = {
  digest: string
  version: number
  description: string
  file_count: number
  size_bytes: number
  created_at: string
}
export type SkillDetail = Pick<Skill, "id" | "name" | "revision" | "updated_at" | "active_digest"> & { versions: SkillVersion[] }
export type SkillFile = { path: string; size_bytes: number }
export type SkillPreview = {
  id: string; digest: string; path: string; encoding: "utf-8" | "base64"; text: string
  offset: number; next_offset: number | null; files?: SkillFile[]
}
export type UploadedVersion = { id: string; version: number; digest: string; created: boolean }
export type SkillIssue = { file: string; line: number | null; code: string }
export type Publication = { skill_id: string; digest: string | null; expected_revision: number }

export class UploadError extends Error {
  constructor(public code: string, message: string, public issues: SkillIssue[], public truncated = false) { super(message) }
}

const base = "/v1/skills"
const csrf = (change: Publication | null) =>
  request<{ csrf: string }>(base + "/csrf", { method: "POST", body: JSON.stringify(change) })

export const skillApi = {
  list: () => request<{ skills: Skill[] }>(base),
  detail: (id: string) => request<SkillDetail>(base + "/" + encodeURIComponent(id)),
  file: (id: string, digest: string, path = "SKILL.md", offset = 0) =>
    request<SkillPreview>(base + "/" + encodeURIComponent(id) + "/versions/" + encodeURIComponent(digest) + "/file" + queryString({ path, offset })),
  async publish(change: Publication) {
    const ticket = await csrf(change)
    return request<Pick<Skill, "id" | "revision" | "active_digest">>(base + "/publication", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Gate-CSRF": ticket.csrf },
      body: JSON.stringify(change),
    })
  },
  async upload(files: File[]): Promise<UploadedVersion> {
    const ticket = await csrf(null)
    const body = new FormData()
    for (const file of files) body.append("files", file, file.webkitRelativePath || file.name)
    const response = await fetch(base + "/upload", {
      method: "POST", credentials: "same-origin", headers: { "X-Gate-CSRF": ticket.csrf }, body,
    })
    const payload = await response.json()
    if (!response.ok) {
      const detail = payload?.detail
      const code = typeof detail === "string" ? detail : detail?.code || "upload_failed"
      const issues = Array.isArray(detail?.issues) ? detail.issues : []
      const extra = Array.isArray(detail?.additional_issues) ? detail.additional_issues : []
      throw new UploadError(code, apiErrorMessage(detail, code), [...issues, ...extra], detail?.truncated === true)
    }
    return payload
  },
}
