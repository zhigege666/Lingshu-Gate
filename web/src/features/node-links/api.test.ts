import { afterEach, describe, expect, it, vi } from "vitest"
import { applyChange, previewChange, readLinks, type LinkChange } from "./api"
import { errorLabel } from "./model"

const data = { revision: 4, discoverable: false, local: null, peers: [], suggestions: [], services: [] }
const change: LinkChange = { action: "sync", expected_revision: 4, node_id: "b".repeat(64) }
const preview = { csrf: "test-confirmation", expires_at: Math.floor(Date.now() / 1000) + 600, summary: "sync" }

afterEach(() => vi.unstubAllGlobals())

describe("节点管理请求", () => {
  it("仅使用同源会话，提交与预览相同的变更并附上单次确认", async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json(data))
      .mockResolvedValueOnce(Response.json(preview)).mockResolvedValueOnce(Response.json(data))
    vi.stubGlobal("fetch", request)
    expect(await readLinks()).toEqual(data)
    const approval = await previewChange(change)
    expect(request).toHaveBeenCalledTimes(2)
    expect(await applyChange(change, approval)).toEqual(data)
    expect(request.mock.calls.map(([url, init]) => [url, init.method, init.body && JSON.parse(init.body)])).toEqual([
      ["/v1/node-links", "GET", undefined],
      ["/v1/node-links/preview", "POST", change],
      ["/v1/node-links/apply", "POST", { ...change, csrf: preview.csrf }],
    ])
    for (const [, init] of request.mock.calls) {
      expect(init).toMatchObject({ credentials: "same-origin", cache: "no-store", redirect: "error" })
      expect(new Headers(init.headers).has("Authorization")).toBe(false)
    }
  })

  it("确认过期时拒绝发送，预览结果缺少单次确认也不能提交", async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json({ ...preview, csrf: "" }))
    vi.stubGlobal("fetch", request)
    await expect(applyChange(change, { ...preview, expires_at: 1 })).rejects.toMatchObject({ code: "node_preview_expired" })
    expect(request).not.toHaveBeenCalled()
    await expect(previewChange(change)).rejects.toMatchObject({ code: "node_response_invalid" })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it("过期会话和版本冲突均不得展示服务端响应正文", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response("login", { status: 403 }))
      .mockResolvedValueOnce(Response.json({ detail: { code: "node_revision_conflict", message: "sensitive" } }, { status: 409 })))
    await expect(readLinks()).rejects.toMatchObject({ code: "node_forbidden" })
    await expect(previewChange(change)).rejects.toMatchObject({ code: "node_revision_conflict", message: "node_revision_conflict" })
    expect(errorLabel("sensitive", true)).not.toContain("sensitive")
    expect(errorLabel("node_revision_conflict", false)).toContain("refresh")
  })

  it("草稿的确认失效或预览额度耗尽可以恢复，不当作会话失效", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json({ detail: { code: "node_preview_expired" } }, { status: 403 }))
      .mockResolvedValueOnce(Response.json({ detail: { code: "node_forbidden" } }, { status: 429 })))
    await expect(applyChange(change, preview)).rejects.toMatchObject({ code: "node_preview_expired" })
    await expect(previewChange(change)).rejects.toMatchObject({ code: "node_preview_limit" })
  })

  it("错误动作的预览或缺失共享字段的更新响应均不可使用", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({ ...preview, summary: "remove" }))
      .mockResolvedValueOnce(Response.json({ ...data, peers: [{}] })))
    await expect(previewChange(change)).rejects.toMatchObject({ code: "node_response_invalid" })
    await expect(applyChange(change, preview)).rejects.toMatchObject({ code: "node_outcome_unknown" })
  })

  it("提交后断线或回读结构不完整时标记结果未知，不重试", async () => {
    const request = vi.fn().mockRejectedValueOnce(new Error("disconnected")).mockResolvedValueOnce(Response.json({ revision: 5 }))
    vi.stubGlobal("fetch", request)
    await expect(applyChange(change, preview)).rejects.toMatchObject({ code: "node_outcome_unknown" })
    expect(request).toHaveBeenCalledTimes(1)
    await expect(applyChange(change, preview)).rejects.toMatchObject({ code: "node_outcome_unknown" })
    expect(request).toHaveBeenCalledTimes(2)
  })
})
