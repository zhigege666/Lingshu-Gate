import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import { skillApi, UploadError } from "@/api/skills"
import { SkillClientPicker } from "@/features/skills/client-grant-dialog"
import { hasSkillReadScope, skillGrantPath } from "@/features/skills/skill-grants"
import { authorizationRows } from "@/features/external-connections/my-authorizations-model"
import { uploadProblem } from "@/features/skills/upload-dialog"
import { translate, type Locale } from "@/i18n"
import { CONSOLE_ROUTES } from "@/routing/console-routes"
import { parseConsoleHash } from "@/routing/use-console-route"
import { SkillLibraryPage } from "./skill-library-page"

const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
afterEach(() => vi.unstubAllGlobals())

describe("个人 Skill 库", () => {
  it("独立路由只面向已登录且有对应权限的用户", () => {
    expect(parseConsoleHash("#/skills")).toEqual({ view: "skills" })
    expect(CONSOLE_ROUTES.find(route => route.id === "skills")).toMatchObject({
      permission: "skills.manage.self", requiresAuthentication: true, section: "workspace",
    })
  })

  it.each(["zh-CN", "en-US"] as Locale[])("按权限展示授权入口和双语加载状态 %s", locale => {
    const render = (show: boolean) => renderToStaticMarkup(<SkillLibraryPage locale={locale}
      t={key => translate(locale, key)} onAuthorize={show ? vi.fn() : undefined} />)
    const title = locale === "zh-CN" ? "客户端授权" : "Client authorizations"
    expect(render(false)).not.toContain(title)
    expect(render(true)).toContain(title)
    expect(render(true)).toContain(locale === "zh-CN" ? "上传 Skill" : "Upload skill")
    expect(render(true)).toContain(translate(locale, "loadingData"))
  })

  it("目录上传保留浏览器提供的相对路径，先申请一次性票据", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(response({ csrf: "ticket" }))
      .mockResolvedValueOnce(response({ id: "one", digest: "abc", created: true, version: 1 }))
    vi.stubGlobal("fetch", fetch)
    const file = new File(["text"], "ref.md")
    Object.defineProperty(file, "webkitRelativePath", { value: "kit/references/ref.md" })
    expect((await skillApi.upload([file])).created).toBe(true)
    expect(fetch.mock.calls[0][0]).toBe("/v1/skills/csrf")
    const [path, init] = fetch.mock.calls[1]
    expect(path).toBe("/v1/skills/upload")
    expect(init.headers).toEqual({ "X-Gate-CSRF": "ticket" })
    expect(init.body.get("files").name).toBe("kit/references/ref.md")
  })

  it("保留扫描问题的相对路径和行号，失败不会继续发布", async () => {
    const issue = { file: "references/a.md", line: 4, code: "posix" }
    const fetch = vi.fn().mockResolvedValueOnce(response({ csrf: "ticket" })).mockResolvedValueOnce(
      response({ detail: { code: "skill_path_validation_failed", issues: [issue] } }, 422))
    vi.stubGlobal("fetch", fetch)
    const failure = await skillApi.upload([new File(["data"], "kit.zip")]).catch(error => error)
    expect(failure).toBeInstanceOf(UploadError)
    expect(failure.issues).toEqual([issue])
    expect(uploadProblem(failure, true)).toContain("相对路径")
    expect(uploadProblem(failure, false)).toContain("relative paths")
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it("发布和停用均与用户确认的版本、修订号一致", async () => {
    for (const digest of ["a".repeat(64), null]) {
      const change = { skill_id: "one", expected_revision: 3, digest }
      const receipt = { id: "one", revision: 4, active_digest: digest }
      const fetch = vi.fn().mockResolvedValueOnce(response({ csrf: "ticket" })).mockResolvedValueOnce(response(receipt))
      vi.stubGlobal("fetch", fetch)
      expect(await skillApi.publish(change)).toEqual(receipt)
      expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/v1/skills/csrf", "/v1/skills/publication"])
      for (const [, init] of fetch.mock.calls) expect(JSON.parse(init.body)).toEqual(change)
      expect(fetch.mock.calls[1][1].headers["X-Gate-CSRF"]).toBe("ticket")
    }
  })

  it("同名业务授权按类型隔离，管理授权不提供 Skill 选择", () => {
    const paths = (["api", "builtin", "external"] as const).map(kind => skillGrantPath({ id: "a/b", kind, purpose: "business" }))
    expect(new Set(paths).size).toBe(3)
    expect(paths[0]).toBe("/v1/auth/authorizations/api/a%2Fb/skills")
    expect(skillGrantPath({ id: "a", kind: "builtin", purpose: "management" })).toBeNull()
  })

  it("选择客户端默认不勾选，保留同名客户端的真实标识和读取范围，提交时锁定选择", () => {
    const clients = authorizationRows(["first", "second"].map(id => ({
      id, name: "Sample", token_prefix: "demo-" + id, scopes: ["tools.read"], created_at: "2026-01-01T00:00:00Z",
    })), [], [], true)
    const render = (selected: string | undefined, disabled: boolean, zh: boolean) => renderToStaticMarkup(
      <SkillClientPicker clients={clients} selected={selected} disabled={disabled} zh={zh} onSelect={vi.fn()} />)
    const choose = render(undefined, false, true)
    expect(choose).toContain("业务客户端")
    expect(choose).toContain('aria-labelledby="skill-client-label"')
    expect(choose).toContain("Sample · API 令牌 · demo-first · tools.read")
    expect(choose).toContain("Sample · API 令牌 · demo-second · tools.read")
    expect(choose).not.toContain('checked=""')
    const pending = render("api:second", true, false)
    expect(pending).toContain("Business client")
    const radios = pending.match(/<input[^>]*type="radio"[^>]*>/g) ?? []
    expect(radios).toHaveLength(2)
    expect(radios.every(item => item.includes('disabled=""'))).toBe(true)
    expect(radios.filter(item => item.includes('checked=""'))).toEqual([expect.stringContaining('value="api:second"')])
  })

  it("仅有写权限、已撤销及管理用途的授权均无法勾选技能", () => {
    const token = { id: "row", name: "Sample", token_prefix: "prefix", scopes: ["tools.read"], created_at: "2026-01-01T00:00:00Z" }
    const rows = authorizationRows([token, { ...token, id: "write", scopes: ["tools.invoke"] },
      { ...token, id: "old", revoked_at: "2026-01-02T00:00:00Z" }], [], [], true)
    expect(rows.map(hasSkillReadScope)).toEqual([true, false, false])
    expect(hasSkillReadScope({ ...rows[0], purpose: "management" })).toBe(false)
  })

  it("超过五个客户端时使用可搜索的选择器并显示已选身份", () => {
    const clients = authorizationRows(Array.from({ length: 6 }, (_, index) => ({
      id: String(index), name: "Sample", token_prefix: "demo-" + index, scopes: ["tools.read"], created_at: "2026-01-01T00:00:00Z",
    })), [], [], false)
    const html = renderToStaticMarkup(<SkillClientPicker clients={clients} selected="api:4" disabled={false} zh={false} onSelect={vi.fn()} />)
    expect(html).toContain('role="combobox"')
    expect(html).toContain('aria-labelledby="skill-client-label"')
    expect(html).toContain("Sample · API token · demo-4 · tools.read")
  })
})
