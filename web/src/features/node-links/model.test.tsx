import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import { copyNodeText, LocalFingerprint, peerStatusSummary } from "@/pages/node-links-page"
import type { LinkSnapshot, NodeCard, Peer, Share } from "./api"
import { draftChange, initialDraft } from "./editor"
import { parseCard, peerIssue, profileIssues, publicCard, replaceShare, routeIssue, servicesWithSaved } from "./model"
import { PeerTable } from "./peers"
import { ChangeReview } from "./review"
import { RouteEditor, RoutePolicy } from "./route-editor"
import { ShareEditor } from "./share-editor"

const card: NodeCard = {
  name: "Gate A", area: "office", routes: [{ kind: "lan", url: "http://192.168.1.10:8000", priority: 100 }],
  node_id: "a".repeat(64), public_key: "A".repeat(86),
}
const saved: Share = { server_id: "offline", mode: "read", tool_ids: [], private_only: true }
const selected: Share = { server_id: "notes", mode: "selected", tool_ids: ["notes.update"], private_only: false }
const peer: Peer = {
  ...card, node_id: "b".repeat(64), public_key: "B".repeat(86), name: "Gate B",
  enabled: false, allow_public: true, allow_relay: false, status: "disabled", active_route: null,
  last_sync: null, error: null, shares: [saved], service_count: 0, tool_count: 0,
}
const snapshot: LinkSnapshot = {
  revision: 7, local: card, discoverable: true, peers: [peer], suggestions: [],
  services: [{ server_id: "notes", server_name: "Notes", tools: [{ id: "notes.update", name: "update", access: "write" }] }],
}

describe("本机指纹复制", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("中英文按钮明确复制动作，复制完整指纹而非缩略文本", async () => {
    for (const zh of [true, false]) {
      const html = renderToStaticMarkup(<LocalFingerprint id={card.node_id} zh={zh} />)
      expect(html).toContain(zh ? 'aria-label="复制本机完整指纹"' : 'aria-label="Copy full local fingerprint"')
      expect(html).toContain(card.node_id.slice(0, 12) + "…")
    }
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal("navigator", { clipboard: { writeText } })
    expect(await copyNodeText(card.node_id)).toBe(true)
    expect(writeText).toHaveBeenCalledWith(card.node_id)
  })

  it("剪贴板不可用或异步拒绝时返回失败，交由界面显示手动复制入口", async () => {
    vi.stubGlobal("navigator", {})
    expect(await copyNodeText(card.node_id)).toBe(false)
    vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockRejectedValue(new Error("denied")) } })
    expect(await copyNodeText(card.node_id)).toBe(false)
  })
})

describe("双向名片和连接配置", () => {
  it("名片只含公开字段，拒绝重复键、管理选项或格式不完整的身份", () => {
    const copy = publicCard(peer)
    expect(Object.keys(copy).sort()).toEqual(["area", "name", "node_id", "public_key", "routes"])
    expect(parseCard(JSON.stringify(copy))).toEqual(copy)
    expect(parseCard(JSON.stringify(peer))).toBeNull()
    expect(parseCard(JSON.stringify({ ...copy, discoverable: true }))).toBeNull()
    expect(parseCard(JSON.stringify(copy).replace("{", '{"area":"elsewhere",'))).toBeNull()
    expect(parseCard(JSON.stringify({ ...copy, public_key: "short" }))).toBeNull()
    expect(parseCard(JSON.stringify({ ...copy, routes: [{ ...card.routes[0], allow_relay: true }] }))).toBeNull()
  })

  it("首次配置默认关闭名片推荐，编辑本机按当前版本保留推荐选择且不回传密钥字段", () => {
    const target = { type: "local" } as const
    const fresh = initialDraft(target, { ...snapshot, local: null })
    expect(fresh).toEqual({ type: "local", discoverable: false, profile: { name: "", area: "", routes: [{ kind: "lan", url: "", priority: 100 }] } })
    expect(draftChange(fresh, target, snapshot, true).change).toBeUndefined()
    const { change } = draftChange(initialDraft(target, snapshot), target, snapshot, true)
    expect(change).toEqual({ action: "local", expected_revision: 7, name: card.name, area: card.area, routes: card.routes, discoverable: true })
    expect(renderToStaticMarkup(<ChangeReview change={change!} snapshot={snapshot} zh />)).toContain("推荐本机名片和地址")
  })

  it("候选节点需要核对，默认禁用公网和中继，重新编辑不能更换身份", () => {
    const suggestion = { ...card, node_id: "c".repeat(64), public_key: "C".repeat(86) }
    const add = { type: "peer", suggestion } as const
    const edit = { type: "peer", peer } as const
    expect(draftChange(initialDraft(add, snapshot), add, snapshot, true).change).toEqual({
      action: "peer", expected_revision: 7, card: suggestion, enabled: true, allow_public: false, allow_relay: false,
    })
    expect(draftChange(initialDraft(edit, snapshot), edit, snapshot, true).change).toEqual({
      action: "peer", expected_revision: 7, card: publicCard(peer), enabled: false, allow_public: true, allow_relay: false,
    })
    expect(peerIssue(card, snapshot, undefined, true)).toContain("本机")
    expect(peerIssue(peer, snapshot, undefined, true)).toContain("已添加")
    expect(peerIssue({ ...peer, public_key: card.public_key }, snapshot, peer, true)).toContain("不能更换")
    expect(draftChange(initialDraft(add, snapshot), edit, snapshot, true).issues.card).toContain("不能更换")
  })

  it("线路设置为每条地址提供独立单选与关联错误，公网和中继由用户单独开启", () => {
    const profile = { ...card, routes: [...card.routes, { ...card.routes[0], url: "http://10.1" }] }
    const html = renderToStaticMarkup(<RouteEditor profile={profile} issues={profileIssues(profile, true)}
      attempted zh disabled={false} onChange={() => {}} />)
    expect(html.match(/role="radiogroup"/g)).toHaveLength(2)
    expect(html.match(/type="radio"/g)).toHaveLength(8)
    expect(html).toContain("100.64.0.0/10")
    expect(html).toContain("fc00::/7")
    expect(html).toContain('aria-invalid="true"')
    const policy = renderToStaticMarkup(<RoutePolicy policy={{ enabled: true, allow_public: false, allow_relay: false }}
      zh={false} disabled={false} onChange={() => {}} />)
    expect(policy).toContain("Allow public")
    expect(policy).toContain("Allow relay")
    expect(policy.match(/aria-checked="false"/g)).toHaveLength(2)
  })

  it("局域网与组网使用私网或回环，公网和中继仅可填写 HTTPS 公开来源", () => {
    for (const url of ["http://localhost", "http://[::1]/", "https://10.0.0.1:8443", "http://172.31.1.4", "http://192.168.22.1/"]) {
      expect(routeIssue({ kind: "overlay", url, priority: 0 }, true)).toBe("")
    }
    for (const url of ["http://example.org", "http://10.1", "http://user@127.0.0.1", "https://10.0.0.1/mcp",
      "https://10.0.0.1?", "http://10.0.0.1#", "http://10.0.0.1:0", "https://10.0.0.2:"]) {
      expect(routeIssue({ kind: "lan", url, priority: 0 }, false)).toBeTruthy()
    }
    for (const kind of ["public", "relay"] as const) {
      expect(routeIssue({ kind, url: "http://gate.example.org", priority: 0 }, true)).toContain("HTTPS")
      expect(routeIssue({ kind, url: "https://10.0.0.1", priority: 0 }, true)).toBeTruthy()
      expect(routeIssue({ kind, url: "https://gate.example.org", priority: 0 }, true)).toBe("")
    }
    const issues = profileIssues({ ...card, routes: [...card.routes, { ...card.routes[0], url: card.routes[0].url + "/", priority: 1000 }] }, true)
    expect(issues.url1).toContain("重复")
    expect(issues.priority1).toContain("999")
  })

  it("仅组网允许共享 IPv4 及 IPv6 ULA，排除边界外、缩写和区域标记", () => {
    for (const url of ["http://100.64.0.1", "https://100.127.255.255", "http://[fc00::1]:8000", "https://[fdff::4]/"]) {
      expect(routeIssue({ kind: "overlay", url, priority: 1 }, true)).toBe("")
      for (const kind of ["lan", "public", "relay"] as const) expect(routeIssue({ kind, url, priority: 1 }, true)).toBeTruthy()
    }
    for (const url of ["http://100.63.255.255", "http://100.128.0.0", "http://100.64.1", "http://[fe80::1]", "http://[fd00::1%25eth0]",
      "https://100.100.100.200", "http://[FD00:0ec2:0:0::0254]"]) {
      expect(routeIssue({ kind: "overlay", url, priority: 1 }, true)).toBeTruthy()
    }
  })
})

describe("共享全集与撤销", () => {
  it("补齐离线项，更新一个服务时保留其他服务，允许移除指定项或全部撤销", () => {
    expect(servicesWithSaved(snapshot.services, peer.shares).map(item => item.server_id)).toEqual(["notes", "offline"])
    const next = replaceShare(peer.shares, selected.server_id, selected)
    expect(next).toEqual([saved, selected])
    expect(replaceShare(next, saved.server_id, null)).toEqual([selected])
    expect(peer.shares).toEqual([saved])
    const target = { type: "share", peer } as const
    expect(draftChange({ type: "share", shares: [{ ...selected, tool_ids: [] }] }, target, snapshot, true).issues.tools).toBeTruthy()
    expect(draftChange({ type: "share", shares: [] }, target, snapshot, true).change).toEqual({
      action: "share", node_id: peer.node_id, shares: [], expected_revision: 7,
    })
  })

  it("预览只展示变更的共享，明确工具的读写权限和外部线路许可", () => {
    const html = renderToStaticMarkup(<ChangeReview snapshot={snapshot} zh change={{
      action: "share", expected_revision: 7, node_id: peer.node_id, shares: [saved, selected],
    }} />)
    expect(html).toContain("写入 · notes.update")
    expect(html).toContain("允许已启用的外部线路")
    expect(html).not.toContain("offline")
    expect(html).not.toContain(peer.public_key)
  })

  it("本机共享展示已选工具及离线服务，不混入用户和客户端授权", () => {
    const html = renderToStaticMarkup(<ShareEditor services={snapshot.services} saved={peer.shares} shares={[saved, selected]}
      onChange={() => {}} attempted={false} disabled={false} zh />)
    expect(html).toContain("notes.update")
    expect(html).toContain("当前不可用")
    expect(html).toContain("指定工具")
    expect(html).toContain("仅私网")
    expect(html).not.toMatch(/Token|OAuth|用户授权/)
  })

  it("标记失效共享，同时保留原选择供管理员明确撤销", () => {
    const stale = { ...peer, inactive_shares: ["offline"] }
    const html = renderToStaticMarkup(<PeerTable peers={[stale]} query="" disabled={false} onAction={() => {}} onReset={() => {}} zh />)
    expect(html).toContain("1 项需核对")
    const editor = renderToStaticMarkup(<ShareEditor services={snapshot.services} saved={peer.shares} inactive={stale.inactive_shares}
      shares={peer.shares} onChange={() => {}} attempted={false} disabled={false} zh />)
    expect(editor).toContain("部分已共享工具暂不可用")
    expect(editor).toContain("对端需要重新授权")
    expect(editor).toContain("offline")
    expect(editor).toContain("清除全部共享")
  })

  it("状态筛选单列已停用节点，计数及列表均与连接状态一致", () => {
    const online = { ...peer, node_id: "c".repeat(64), name: "Gate C", enabled: true, status: "online" as const }
    const peers = [peer, online]
    const { counts, options } = peerStatusSummary(peers, true)
    expect(counts).toEqual({ all: 2, online: 1, offline: 0, pending: 0, disabled: 1 })
    expect(options).toContainEqual({ value: "disabled", label: "已停用 1" })
    expect(peerStatusSummary(peers, false).options).toContainEqual({ value: "disabled", label: "Disabled 1" })
    const html = renderToStaticMarkup(<PeerTable peers={peers} query="" statusFilter="disabled" disabled={false}
      onAction={() => {}} onReset={() => {}} zh />)
    expect(html).toContain("Gate B")
    expect(html).not.toContain("Gate C")
  })

  it("连接表格支持地址搜索和中英文，未启用的节点不能手动同步", () => {
    const props = { peers: [peer], query: "192.168", disabled: false, onAction: () => {}, onReset: () => {} }
    const html = renderToStaticMarkup(<PeerTable {...props} zh={false} />)
    expect(html).toContain("Gate B")
    expect(html).toContain("Disabled")
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*><span>Sync<\/span>/)
    expect(html).not.toContain(peer.public_key)
    const online = { ...peer, enabled: true, status: "online" as const, last_sync: "2026-01-01T00:00:00Z", service_count: 1, tool_count: 1 }
    expect(renderToStaticMarkup(<PeerTable {...props} peers={[online]} zh={false} />)).toContain("1 MCP · 1 tool<")
    expect(renderToStaticMarkup(<PeerTable {...props} query="absent" zh />)).toContain("无匹配节点")
    expect(renderToStaticMarkup(<PeerTable {...props} peers={[]} zh />)).toContain("分别在两台 Gate 复制本机名片")
  })
})
