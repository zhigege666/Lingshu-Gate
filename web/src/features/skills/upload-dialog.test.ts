import { afterEach, expect, it, vi } from "vitest"
import { skillApi, UploadError } from "@/api/skills"
import { scanReport } from "./upload-dialog"

afterEach(() => { vi.unstubAllGlobals() })

it.each([false, true])("导出的 JSON 保留超出预览的定位与截断状态，忽略文件正文和额外字段 %s", async truncated => {
  const rows = Array.from({ length: 23 }, (_, i) => ({ file: "docs/check.md", line: i + 1, code: "posix" }))
  const detail = { code: "skill_path_validation_failed", message: "private text", truncated,
    issues: rows.slice(0, 20), additional_issues: rows.slice(20).map(r => ({ ...r, text: "private text" })) }
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ csrf: "ticket" }))
    .mockResolvedValueOnce(Response.json({ detail }, { status: 422 }))
  vi.stubGlobal("fetch", fetch)
  const error = await skillApi.upload([new File(["x"], "sample.zip")]).catch(e => e)
  expect(error).toBeInstanceOf(UploadError)
  expect(JSON.parse(scanReport(error))).toEqual({ truncated, issues: rows })
  expect(fetch).toHaveBeenCalledTimes(2)
})
