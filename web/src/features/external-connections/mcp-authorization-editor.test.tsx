import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { McpAuthorizationEditor, McpPolicyDifference, QuotaFields, QuotaSettings, clearServersAuthorization, currentAuthorizationSummary, reconcileConsentDraft, selectContinuousServers, selectCurrentTools, policyGroups, validQuotas, type McpServerPolicy } from "./mcp-authorization-editor"
import type { OAuthTool } from "./oauth-api"
import { OAuthToolPicker } from "./oauth-tool-picker"
import { ScopeDifference } from "./oauth-scope-difference"

describe("持续 MCP 授权与配额", () => {
  it("同名服务按映射 ID 授权，用户可写时仍不能突破来源的只读共享", () => {
    const id = `link-${"a".repeat(32)}`
    const local: OAuthTool = { id: "local.read", server_id: "local", server_name: "Docs", name: "Read", access: "read", snapshot: "source-snapshot" }
    const remote: OAuthTool = { ...local, id: "remote.read", server_id: id, origin_node_id: "118", origin_node_name: "Office", max_access: "read" }
    const groups = policyGroups([local, remote])
    expect(groups).toHaveLength(2)
    expect(groups[1]).toMatchObject({ server_id: id, max_access: "read", origin_node_name: "Office" })
    expect(groups[1]).not.toHaveProperty("snapshot")
    const policies: McpServerPolicy[] = [{ server_id: id, mode: "continuous", access: "read" }]
    const html = renderToStaticMarkup(<McpAuthorizationEditor groups={groups} policies={policies} onMode={vi.fn()} onAccess={vi.fn()} canWrite zh />)
    expect(html).toContain('aria-label="服务来源"')
    expect(html).toContain("远程 · Office")
    expect(html).toContain("仅可授予只读")
    expect(html).toMatch(/<input[^>]*disabled=""[^>]*value="write"/)
    const preview = renderToStaticMarkup(<McpPolicyDifference groups={groups} before={[]} after={policies} zh={false} />)
    expect(preview).toContain("Remote · Office")
    expect(preview).toContain(id)
    const picker = renderToStaticMarkup(<OAuthToolPicker tools={[local, remote]} selected={[]} zh onChange={vi.fn()} compact />)
    expect(picker).toContain("远程 · Office")
    const previous = { ...remote, id: "remote.previous", name: "Previous" }
    const difference = renderToStaticMarkup(<ScopeDifference before={[previous]} catalog={[remote]} selected={[remote.id]} zh />)
    expect(difference).toContain("远程 · Office")
    expect(difference).toContain("remote.previous")
    expect(difference).toContain("remote.read")
  })
  it("互联服务撤回后保留原策略可撤除，不允许给失效映射新增读写授权", () => {
    const policies: McpServerPolicy[] = [{ server_id: `link-${"b".repeat(32)}`, mode: "continuous", access: "write" }]
    const html = renderToStaticMarkup(<McpAuthorizationEditor groups={policyGroups([], policies)} policies={policies} onMode={vi.fn()} onAccess={vi.fn()} canWrite zh />)
    expect(html).toContain("当前不可授权")
    const radios = [...html.matchAll(/<input\b[^>]*type="radio"[^>]*>/g)].map(match => match[0])
    expect(radios.find(radio => radio.includes('value="none"'))).not.toContain('disabled=""')
    for (const value of ["continuous", "selected", "write"]) expect(radios.find(radio => radio.includes(`value="${value}"`))).toContain('disabled=""')
  })
  it("配额只接受边界内正整数，空白不能静默变成默认值", () => {
    expect(validQuotas(6000, 100)).toBe(true)
    expect(validQuotas(300, 1)).toBe(true)
    for (const value of [null, 0, -1, 1.5, 10001]) expect(validQuotas(value, 1)).toBe(false)
    for (const value of [null, 0, -1, 1.5, 101]) expect(validQuotas(6000, value)).toBe(false)
    const html = renderToStaticMarkup(<QuotaFields rate={null} concurrency={100} onRate={vi.fn()} onConcurrency={vi.fn()} zh />)
    expect(html).toContain("请输入 1–10000 的整数")
    expect(html).toContain('role="alert"')
  })
  it("当前没有工具的已保存持续策略仍显示并可撤除", () => {
    const policies: McpServerPolicy[] = [{ server_id: "offline", server_binding: "saved-binding", mode: "continuous", access: "read" }]
    const groups = policyGroups([], policies)
    expect(groups).toEqual([{ server_id: "offline", server_name: null, tool_count: 0, read_count: 0, write_count: 0 }])
    const html = renderToStaticMarkup(<McpAuthorizationEditor groups={groups} policies={policies} onMode={vi.fn()} onAccess={vi.fn()} canWrite={false} zh />)
    expect(html).toContain("offline")
    expect(html).toContain("不授权")
    expect(html).toContain("持续授权")
    expect(html).toContain("指定工具")
    expect(html).toContain('type="radio"')
    expect(html).toMatch(/disabled=""[^>]*type="radio"[^>]*value="write"|type="radio"[^>]*disabled=""[^>]*value="write"/)
  })
  it("即使工具差异为零也确认持续策略变更及未来写权限", () => {
    const html = renderToStaticMarkup(<McpPolicyDifference before={[]} after={[{ server_id: "demo", mode: "continuous", access: "write" }]} beforeSelected={["demo"]} zh />)
    expect(html).toContain("指定工具")
    expect(html).toContain("含未来写工具")
    expect(html).toContain("→")
    const removal = renderToStaticMarkup(<McpPolicyDifference before={[{ server_id: "offline", mode: "continuous", access: "read" }]} after={[]} zh />)
    expect(removal).toContain("不授权")
  })
  it("保存中即使具备写权限也禁用读写单选", () => {
    const policies: McpServerPolicy[] = [{ server_id: "demo", mode: "continuous", access: "write" }]
    const html = renderToStaticMarkup(<McpAuthorizationEditor groups={policyGroups([], policies)} policies={policies} onMode={vi.fn()} onAccess={vi.fn()} canWrite disabled zh />)
    const radios = [...html.matchAll(/<input\b[^>]*type="radio"[^>]*>/g)].map(match => match[0])
    expect(radios).toHaveLength(5)
    expect(radios.every(radio => radio.includes('disabled=""'))).toBe(true)
  })
  it("工具分类计数取实际读写结果，显示名称不是身份", () => {
    const groups = policyGroups([
      { id: "a", name: "same", server_id: "one", access: "read", snapshot: "a" },
      { id: "b", name: "same", server_id: "one", access: "write", snapshot: "b" },
      { id: "c", name: "same", server_id: "two", access: "read", snapshot: "c" },
    ])
    expect(groups.map(group => [group.server_id, group.tool_count, group.read_count, group.write_count])).toEqual([["one", 2, 1, 1], ["two", 1, 1, 0]])
  })
})

describe("当前目录批选", () => {
  const tools: OAuthTool[] = [
    { id: "a-read", name: "Read A", server_id: "a", access: "read", snapshot: "a1" },
    { id: "a-write", name: "Write A", server_id: "a", access: "write", snapshot: "a2" },
    { id: "b-read", name: "Read B", server_id: "b", access: "read", snapshot: "b1" },
    { id: "b-write", name: "Write B", server_id: "b", access: "write", snapshot: "b2" },
  ]
  const policies: McpServerPolicy[] = [{ server_id: "a", mode: "continuous", access: "write" }, { server_id: "offline", mode: "continuous", access: "read" }]
  it("全目录只读跨所有 MCP 替换选择，清除持续策略，不包含未来工具", () => {
    const snapshot = selectCurrentTools({ tools, selected: ["b-write"], policies, modes: { a: "continuous", b: "selected" }, access: "read" })
    expect(snapshot.selected).toEqual(["a-read", "b-read"])
    expect(snapshot.policies).toEqual([])
    expect(snapshot.modes).toEqual({ a: "selected", b: "selected", offline: "none" })
    const afterCatalogGrowth = currentAuthorizationSummary([...tools, { id: "future", name: "Future", server_id: "a", access: "read", snapshot: "future" }], snapshot.selected, snapshot.policies)
    expect(afterCatalogGrowth.tools).toBe(2)
  })
  it("单 MCP 只读替换本 MCP 读写策略，保留其他 MCP 的工具和持续策略", () => {
    const next = selectCurrentTools({ tools, selected: ["b-write"], policies, modes: { a: "continuous", b: "selected" }, access: "read", serverId: "a" })
    expect(next.selected).toEqual(["b-write", "a-read"])
    expect(next.policies).toEqual([policies[1]])
    expect(next.modes).toEqual({ a: "selected", b: "selected" })
  })
  it("当前全部选择保持快照语义，并排除已不获准工具", () => {
    const next = selectCurrentTools({ tools: [...tools, { id: "unavailable", name: "Unavailable", server_id: "a", access: "read", snapshot: "old", currently_authorized: false }], selected: [], policies, modes: {}, access: "all" })
    expect(next.selected).toEqual(tools.map(tool => tool.id))
    expect(next.policies).toEqual([])
  })
  it("摘要按实际工具读写计数，空目录的显式持续授权仍有 MCP 计数", () => {
    expect(currentAuthorizationSummary(tools, ["a-read", "b-write"], policies)).toEqual({ servers: 3, tools: 3, read: 1, write: 2, continuous: 2, continuousRead: 1, continuousWrite: 1, selectedServers: 1, byServer: { a: 2, b: 1 } })
  })
  it("批量持续授权读写清除快照选择，保留绑定身份，并可切回当前工具快照", () => {
    const groups = [
      { ...policyGroups(tools)[0], server_binding: "bind-a" },
      policyGroups(tools)[1],
    ]
    const allWrite = selectContinuousServers({ groups, tools, selected: ["b-write"], policies: [], modes: { b: "selected" }, access: "write" })
    expect(allWrite.selected).toEqual([])
    expect(allWrite.policies).toEqual([
      { server_id: "a", server_binding: "bind-a", mode: "continuous", access: "write" },
      { server_id: "b", mode: "continuous", access: "write" },
    ])
    expect(allWrite.modes).toEqual({ a: "continuous", b: "continuous" })
    expect(currentAuthorizationSummary(tools, allWrite.selected, allWrite.policies)).toMatchObject({ servers: 2, tools: 4, read: 2, write: 2, continuous: 2, continuousRead: 0, continuousWrite: 2, selectedServers: 0 })

    const partialRead = selectContinuousServers({ groups, tools, selected: ["a-read", "b-write"], policies: [{ server_id: "a", server_binding: "bind-a", mode: "continuous", access: "write" }], modes: { a: "continuous", b: "selected" }, access: "read", serverIds: ["b"] })
    expect(partialRead.selected).toEqual(["a-read"])
    expect(partialRead.policies).toEqual([
      { server_id: "a", server_binding: "bind-a", mode: "continuous", access: "write" },
      { server_id: "b", mode: "continuous", access: "read" },
    ])
    expect(partialRead.modes).toEqual({ a: "continuous", b: "continuous" })

    const backToSnapshot = selectCurrentTools({ tools, selected: allWrite.selected, policies: allWrite.policies, modes: allWrite.modes, access: "read" })
    expect(backToSnapshot.policies).toEqual([])
    expect(backToSnapshot.selected).toEqual(["a-read", "b-read"])
  })
  it("刷新或重登时校准草稿：保留未变快照与绑定，剔除变更或下线项", () => {
    const previousSnapshots = new Map([["a-read", "a1"], ["b-write", "b2"], ["gone", "g1"]])
    const nextTools: OAuthTool[] = [
      { id: "a-read", name: "Read A", server_id: "a", access: "read", snapshot: "a1" },
      { id: "b-write", name: "Write B", server_id: "b", access: "write", snapshot: "b2-changed" },
      { id: "c-read", name: "Read C", server_id: "c", access: "read", snapshot: "c1" },
    ]
    const result = reconcileConsentDraft({
      tools: nextTools,
      previousSnapshots,
      serverBindings: { a: "bind-a", c: "bind-c-new" },
      selected: ["a-read", "b-write", "gone"],
      policies: [
        { server_id: "a", server_binding: "bind-a", mode: "continuous", access: "read" },
        { server_id: "c", server_binding: "bind-c-old", mode: "continuous", access: "write" },
        { server_id: "offline", server_binding: "bind-off", mode: "continuous", access: "read" },
      ],
      modes: { a: "continuous", b: "selected", c: "continuous", offline: "continuous" },
    })
    expect(result.selected).toEqual(["a-read"])
    expect(result.policies).toEqual([{ server_id: "a", server_binding: "bind-a", mode: "continuous", access: "read" }])
    expect(result.modes).toEqual({ a: "continuous", b: "selected" })
    expect(result.removedTools).toBe(2)
    expect(result.removedPolicies).toBe(2)
  })
  it("按指定 MCP 清空授权时不误清其他 MCP", () => {
    const cleared = clearServersAuthorization({
      tools,
      selected: ["a-read", "b-write"],
      policies: [{ server_id: "a", mode: "continuous", access: "read" }],
      modes: { a: "continuous", b: "selected" },
      serverIds: ["b"],
    })
    expect(cleared.selected).toEqual(["a-read"])
    expect(cleared.policies).toEqual([{ server_id: "a", mode: "continuous", access: "read" }])
    expect(cleared.modes).toEqual({ a: "continuous", b: "none" })
  })
  it("开启模式筛选与工具跳转时不增加额外单选控件并渲染状态提示", () => {
    const html = renderToStaticMarkup(<McpAuthorizationEditor groups={policyGroups(tools)} policies={[{ server_id: "a", mode: "continuous", access: "write" }]} modes={{ a: "continuous", b: "selected" }} selectionCounts={{ a: 2, b: 0 }} onMode={vi.fn()} onAccess={vi.fn()} onSelectCurrent={vi.fn()} onInspectTools={vi.fn()} onBulkFiltered={vi.fn()} showModeFilter canWrite zh />)
    const radios = [...html.matchAll(/<input\b[^>]*type="radio"[^>]*>/g)]
    expect(radios).toHaveLength(8)
    expect(html).toContain('aria-pressed="true"')
    expect(html).toContain("持续授权 (1)")
    expect(html).toContain("含未来读写")
    expect(html).toContain("未选工具")
    expect(html).toContain("authorization-snapshot-secondary")
    expect(html).toContain("筛选工具")
  })
  it("空模式筛选不渲染匹配批量条，超 100 个过滤结果时阻断批量持续按钮", () => {
    const manyGroups = Array.from({ length: 101 }, (_, index) => ({ server_id: `s-${index}`, server_name: null, tool_count: 1, read_count: 1, write_count: 0 }))
    const html = renderToStaticMarkup(<McpAuthorizationEditor groups={manyGroups} policies={[]} modes={{}} onMode={vi.fn()} onAccess={vi.fn()} onBulkFiltered={vi.fn()} showModeFilter canWrite zh />)
    expect(html).not.toContain("authorization-filtered-bar")
    const overLimit = selectContinuousServers({ groups: manyGroups.slice(0, 2), tools: [], selected: [], policies: [], modes: {}, access: "read" })
    expect(overLimit.policies).toHaveLength(2)
  })
  it("折叠的高级配额仍展示实际值，非法值会展开修正", () => {
    const closed = renderToStaticMarkup(<QuotaSettings rate={6000} concurrency={100} onRate={vi.fn()} onConcurrency={vi.fn()} zh singleColumn />)
    expect(closed).toContain("6000 次/分钟 · 并发 100")
    expect(closed).toContain('aria-expanded="false"')
    const invalid = renderToStaticMarkup(<QuotaSettings rate={null} concurrency={100} onRate={vi.fn()} onConcurrency={vi.fn()} zh singleColumn />)
    expect(invalid).toContain('aria-expanded="true"')
    expect(invalid).toContain("请输入 1–10000 的整数")
    expect(invalid).toContain("authorization-quota-fields--single")
  })
})
