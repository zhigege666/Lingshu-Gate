import { Button, Table, Tag } from "antd"
import { useListPage } from "@/components/list-pagination"
import { InlineEmpty } from "@/components/page-shell"
import { formatDateTime } from "@/lib/utils"
import type { Peer } from "./api"
import { errorLabel, routeName } from "./model"

export function PeerTable({ peers, query, disabled, zh, onAction, onReset }: {
  peers: Peer[]; query: string; disabled: boolean; zh: boolean
  onAction: (action: "peer" | "share" | "sync" | "remove", peer: Peer) => void
  onReset: () => void
}) {
  const needle = query.trim().toLowerCase()
  const filtered = peers.filter(peer => [peer.name, peer.area, peer.node_id, ...peer.routes.map(route => route.url)]
    .some(value => value.toLowerCase().includes(needle)))
  const paging = useListPage(filtered, query, 10)
  const status = {
    online: { color: "success", label: zh ? "在线" : "Online" },
    pending: { color: "processing", label: zh ? "待同步" : "Pending" },
    offline: { color: "error", label: zh ? "离线" : "Offline" },
    disabled: { color: "default", label: zh ? "已停用" : "Disabled" },
  }
  if (!filtered.length) return peers.length
    ? <InlineEmpty title={zh ? "无匹配节点" : "No matching nodes"} action={<Button onClick={onReset}>{zh ? "清除搜索" : "Clear search"}</Button>} />
    : <InlineEmpty title={zh ? "尚未添加其他节点" : "No peers added"}
      description={zh ? "分别在两台 Gate 复制本机名片，在对方选择“添加节点”，核对指纹和线路后保存。" : "Copy each Gate’s local card. Choose Add node on the other Gate, verify its fingerprint and routes, then save."} />
  return <Table<Peer> className="link-table" rowKey="node_id" dataSource={filtered} size="small" scroll={{ x: 1100 }}
    pagination={{ current: paging.page, pageSize: 10, onChange: paging.setPage, hideOnSinglePage: true, showSizeChanger: false }}
    columns={[
      { title: zh ? "节点 / 区域" : "Node / Area", width: 193, render: (_, peer) => <>
        <strong>{peer.name}</strong>
        <p className="text-xs text-muted-foreground">{peer.area} · <code>{peer.node_id.slice(0, 10)}…</code></p>
      </> },
      { title: zh ? "连接状态" : "Connection", render: (_, peer) => <>
        <div className="flex flex-wrap items-center gap-2">
          <Tag color={status[peer.status].color}>{status[peer.status].label}</Tag>
          {peer.status === "online" && peer.active_route && <span>{routeName(peer.active_route.kind, zh)}</span>}
        </div>
        {peer.status === "online" && peer.active_route && <p className="mt-1 text-xs text-muted-foreground">{peer.active_route.url}</p>}
        {peer.error && <p className="mt-1 text-xs text-destructive">{errorLabel(peer.error, zh)}</p>}
      </> },
      { title: zh ? "对端目录" : "Peer catalog", width: 152, render: (_, peer) => peer.last_sync
        ? <>{peer.service_count} MCP · {peer.tool_count} {zh ? "工具" : peer.tool_count === 1 ? "tool" : "tools"}</> : "—" },
      { title: zh ? "共享给对端" : "Shared out", width: 123, render: (_, peer) => <>
        {peer.shares.length} MCP
        {!!peer.inactive_shares?.length && <p className="mt-1"><Tag color="warning">
          {peer.inactive_shares.length}{zh ? " 项需核对" : " to check"}
        </Tag></p>}
      </> },
      { title: zh ? "最近同步 (UTC+8)" : "Last sync (UTC+8)", width: 175, render: (_, peer) => <span className="tabular-nums">{formatDateTime(peer.last_sync)}</span> },
      { title: zh ? "操作" : "Actions", fixed: "end", width: zh ? 280 : 320, render: (_, peer) => <div role="group" aria-label={peer.name} className="link-actions flex items-center gap-1">
        <Button size="small" type="link" disabled={disabled} onClick={() => onAction("share", peer)}>{zh ? "服务共享" : "Sharing"}</Button>
        <Button size="small" type="link" disabled={disabled} onClick={() => onAction("peer", peer)}>{zh ? "线路" : "Routes"}</Button>
        <Button size="small" type="link" disabled={disabled || !peer.enabled} onClick={() => onAction("sync", peer)}>{zh ? "同步" : "Sync"}</Button>
        <Button size="small" type="link" danger disabled={disabled} onClick={() => onAction("remove", peer)}>{zh ? "移除" : "Remove"}</Button>
      </div> },
    ]} />
}
