import { request } from "@/api/http"

export type ReleaseUpdateSettings = {
  current_version: string
  revision: number
  proxy_profile: { id: string; version: number; name: string; enabled: boolean } | null
  container_update?: {
    mode: "native" | "unconfigured" | "configured" | "invalid"
    can_manage: boolean
    automatic: boolean
    next_check_at: number | null
    pending_version: string | null
  }
}
export type ReleaseUpdateResult = {
  current_version: string
  latest_version: string
  update_available: boolean
  release_name: string
  release_url: string
  published_at: string
  release_notes: string
  proxy: "direct" | "configured"
}
export const releaseUpdatesApi = {
  settings: () => request<ReleaseUpdateSettings>("/v1/system-settings/updates"),
  save: (expected_revision: number, proxy_profile_id: string | null, proxy_profile_version: number | null) =>
    request<Pick<ReleaseUpdateSettings, "revision" | "proxy_profile">>("/v1/system-settings/updates", {
      method: "PUT",
      body: JSON.stringify({ expected_revision, proxy_profile_id, proxy_profile_version }),
    }),
  check: () => request<ReleaseUpdateResult>("/v1/system-settings/updates/check", { method: "POST", body: "{}" }),
  apply: (expected_revision: number, expected_version: string) =>
    request<{ target_version: string }>("/v1/system-settings/updates/apply", {
      method: "POST", body: JSON.stringify({ expected_revision, expected_version, confirmed: true }),
    }),
  automatic: (expected_revision: number, enabled: boolean) =>
    request<ReleaseUpdateSettings>("/v1/system-settings/updates/automatic", {
      method: "PUT", body: JSON.stringify({ expected_revision, enabled, confirmed: true }),
    }),
  async ready(target: string, signal: AbortSignal): Promise<boolean> {
    const response = await fetch("/readyz", { credentials: "omit", cache: "no-store", redirect: "error", signal })
    return response.status === 200 && (await response.json())?.version === target
  },
}
