import type { LinkChange, LinkSnapshot, LocalService, Share } from "./api"
import { routeName, shareName } from "./model"

export function reviewTitle(change: LinkChange, snapshot: LinkSnapshot, zh: boolean) {
  const peer = "node_id" in change && snapshot.peers.find(item => item.node_id === change.node_id)
  const target = peer ? peer.name : ""
  switch (change.action) {
    case "local": return zh ? "确认本机名片" : "Confirm local card"
    case "peer": return (zh ? "确认与此节点的连接 · " : "Confirm link · ") + change.card.name
    case "share": return (zh ? "确认共享变更 · " : "Confirm sharing · ") + target
    case "sync": return (zh ? "从此节点同步目录 · " : "Sync catalog from ") + target
    case "remove": return (zh ? "移除互联节点 · " : "Remove link · ") + target
  }
}

export function reviewDescription(change: LinkChange, zh: boolean) {
  switch (change.action) {
    case "local": return zh ? "首次保存将创建本机身份，后续更新名片时保留原指纹。" : "The first save creates a local identity. Later card edits preserve the fingerprint."
    case "peer": return zh ? "核对完整指纹和地址。双方均添加并启用后才能互联。" : "Verify the full fingerprint and addresses. Both sides must add and enable each other."
    case "share": return zh ? "对端管理员可在以下范围内分配权限，工具可能使用本机共享的业务账号。" : "The peer may delegate within these limits. Tools may use shared local service accounts."
    case "sync": return zh ? "将通过已允许的线路连接对端并更新远程工具目录。" : "Connect via approved routes to refresh this peer’s tools."
    case "remove": return zh ? "移除后，本机与该节点之间的共享和远程工具将不可用。对端的本地服务仍会运行。" : "Removing this link disables sharing and remote tools between these nodes. The peer’s local services keep running."
  }
}

function ScopeSummary({ value, service, zh }: { value?: Share; service?: LocalService; zh: boolean }) {
  if (!value) return <>{shareName("none", zh)}</>
  const tools = new Map(service?.tools.map(tool => [tool.id, tool]))
  return <>{shareName(value.mode, zh)} · {value.private_only ? (zh ? "仅私网" : "Private only") : (zh ? "允许已启用的外部线路" : "All enabled routes")}
    {value.mode === "selected" && <ul className="font-mono text-xs">{value.tool_ids.map(id => {
      const tool = tools.get(id)
      const access = !tool ? (zh ? "当前不可用" : "Unavailable") : tool.access === "write" ? (zh ? "写入" : "Write") : (zh ? "读取" : "Read")
      return <li key={id}>{access} · {id}</li>
    })}</ul>}
  </>
}

export function ChangeReview({ change, snapshot, zh }: { change: LinkChange; snapshot: LinkSnapshot; zh: boolean }) {
  if (change.action === "local" || change.action === "peer") {
    const card = change.action === "local" ? change : change.card
    return <div className="space-y-2 text-sm [overflow-wrap:anywhere]">
      <p>{card.name} · {card.area}</p>
      {change.action === "local" && <p>{change.discoverable
        ? (zh ? "允许已配对节点向其他对端推荐本机名片和地址。" : "Paired nodes may suggest this card and its addresses to other peers.")
        : (zh ? "不允许对端推荐本机名片。" : "Peers cannot suggest this card.")}</p>}
      {change.action === "peer" && <>
        <code className="block break-all">{change.card.node_id}</code>
        <p>{change.enabled ? (zh ? "启用后自动同步" : "Enabled with automatic sync") : (zh ? "停用互联" : "Link disabled")}</p>
        <p>{change.allow_public ? (zh ? "允许公网" : "Public allowed") : (zh ? "禁用公网" : "Public disabled")} · {change.allow_relay ? (zh ? "允许中继" : "Relay allowed") : (zh ? "禁用中继" : "Relay disabled")}</p>
      </>}
      <ul className="space-y-1">{card.routes.map(route => <li key={route.url}>{routeName(route.kind, zh)} · {route.priority} · <code>{route.url}</code></li>)}</ul>
    </div>
  }
  const peer = snapshot.peers.find(item => item.node_id === change.node_id)
  const services = new Map(snapshot.services.map(service => [service.server_id, service]))
  const before = new Map(peer?.shares.map(share => [share.server_id, share]))
  const after = new Map(change.action === "share" ? change.shares.map(share => [share.server_id, share]) : [])
  const differences = [...new Set([...before.keys(), ...after.keys()])].filter(id => JSON.stringify(before.get(id)) !== JSON.stringify(after.get(id)))
  return <div className="space-y-2 text-sm [overflow-wrap:anywhere]">
    <code className="block break-all">{change.node_id}</code>
    {change.action === "share" && differences.map(id => <section key={id} className="space-y-1 border-t pt-2">
      <strong>{id}</strong>
      <div className="text-muted-foreground">{zh ? "当前" : "Current"} · <ScopeSummary zh={zh} service={services.get(id)} value={before.get(id)} /></div>
      <div>{zh ? "变更后" : "After"} · <ScopeSummary zh={zh} service={services.get(id)} value={after.get(id)} /></div>
    </section>)}
  </div>
}
