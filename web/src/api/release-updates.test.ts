import { afterEach, describe, expect, it, vi } from "vitest"
import { releaseUpdatesApi } from "./release-updates"

describe("container release updates", () => {
  afterEach(() => vi.unstubAllGlobals())

  it.each<[number, string | undefined, boolean]>([
    [200, "1.2.3", true], [200, "1.2.2", false], [200, undefined, false],
    [202, "1.2.3", false], [503, "1.2.3", false],
  ])("checks readiness against HTTP %s and version %s", async (status, version, expected) => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ version }), { status }))
    vi.stubGlobal("fetch", fetcher)
    const { signal } = new AbortController()
    expect(await releaseUpdatesApi.ready("1.2.3", signal)).toBe(expected)
    expect(fetcher).toHaveBeenCalledWith("/readyz", { credentials: "omit", cache: "no-store", redirect: "error", signal })
  })

  it("keeps the structured unknown outcome and never replays an update", async () => {
    const detail = { code: "update_outcome_unknown", message: "Check running version" }
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail }), { status: 409 }))
    vi.stubGlobal("fetch", fetcher)
    await expect(releaseUpdatesApi.apply(2, "1.2.3")).rejects.toThrow("update_outcome_unknown · Check running version")
    expect(fetcher).toHaveBeenCalledOnce()
    expect(fetcher).toHaveBeenCalledWith("/v1/system-settings/updates/apply", expect.objectContaining({
      credentials: "include", method: "POST", body: JSON.stringify({ expected_revision: 2, expected_version: "1.2.3", confirmed: true }),
    }))
  })
})
