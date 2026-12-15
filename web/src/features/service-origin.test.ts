import { describe, expect, it } from "vitest"
import { isRemoteService, matchesOrigin, originLabel, originSearch, serviceLabel, serviceOrigin } from "./service-origin"
import { auditOrigin } from "./observability/audit-origin"

const server = `link-${"a".repeat(32)}`
const source = { origin_node_id: "node-118", origin_node_name: "办公室", origin_server_id: "files", max_access: "read" as const }

describe("互联服务来源", () => {
  it("仅提取服务来源，普通外部 MCP 和形似节点的名称仍由本地维护", () => {
    expect(serviceOrigin({ ...source, snapshot: "hidden", authorization: "hidden" })).toEqual(source)
    expect(serviceOrigin({ origin_node_id: 123, max_access: "admin" })).toEqual({})
    expect(isRemoteService({ origin_node_name: "remote" }, "link-demo")).toBe(false)
    expect(matchesOrigin("local", undefined, "external")).toBe(true)
    expect(matchesOrigin("remote", source, server)).toBe(true)
    expect(originSearch(source)).toContain("node-118 办公室 files")
  })

  it("同名服务用映射 ID 区分，历史快照不反推节点身份", () => {
    expect(serviceLabel(server, "Files", source, true)).toContain("远程 · 办公室 · Files")
    expect(serviceLabel(server, "Files", source, true)).toContain(server)
    expect(originLabel(undefined, server, false)).toBe("Remote")
    expect(originLabel(undefined, "files", false)).toBe("Local")
    expect(originLabel({ origin_node_id: "118" }, server, true)).toBe("远程 · 118")
  })

  it("区分调用方和服务维护方，缺少旧审计元数据时不臆造用户或来源", () => {
    const incoming = auditOrigin({ server_id: "files", payload: { caller_node_id: "117", caller_node_name: "入口", caller_user_id: "alice" } }, true)
    expect(incoming).toMatchObject({ service: "files", caller: "入口 · alice", remote: false })
    expect(incoming.search).toContain("117")
    const outgoing = auditOrigin({ server_id: server, payload: source }, true)
    expect(outgoing).toMatchObject({ remote: true, caller: "" })
    expect(outgoing.service).toContain("远程 · 办公室")
    expect(auditOrigin({ server_id: "files", payload: {} }, false)).toMatchObject({ service: "files", caller: "" })
  })
})
