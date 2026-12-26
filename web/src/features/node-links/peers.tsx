import { Button, Table, Tag } from "antd"
import { Server } from "lucide-react"
import { useListPage } from "@/components/list-pagination"
import { InlineEmpty } from "@/components/page-shell"
import { formatDateTime } from "@/lib/utils"
import type { Peer } from "./api"
import { errorLabel, routeName } from "./model"

export type PeerStatusFilter = "all" | "online" | "offline" | "pending" | "disabled"

export function PeerTable({ peers, query, statusFilter = "all", disabled, zh, onAction, onReset }: {
  peers: Peer[]; query: string; statusFilter?: PeerStatusFilter; disabled: boolean; zh: boolean
  onAction: (action: "peer" | "share" | "sync" | "remove", peer: Peer) => void
  onReset: () => void
}) {
  const needle = query.trim().toLowerCase()
  const filtered = peers.filter(peer =>
    (statusFilter === "all" || peer.status === statusFilter)
    && [peer.name, peer.area, peer.node_id, ...peer.routes.map(route => route.url)]
      .some(value => value.toLowerCase().includes(needle)))
  const paging = useListPage(filtered, `${query}:${statusFilter}`, 10)
  const status = {
    online: { tone: "success", label: zh ? "在线" : "Online" },
    pending: { tone: "info", label: zh ? "待同步" : "Pending" },
    offline: { tone: "danger", label: zh ? "离线" : "Offline" },
    disabled: { tone: "default", label: zh ? "已停用" : "Disabled" },
  } as const
  if (!filtered.length) return <div className="node-peers-card">{peers.length
    ? <InlineEmpty title={zh ? "无匹配节点" : "No matching nodes"} action={<Button onClick={onReset}>{zh ? "清除筛选" : "Clear filters"}</Button>} />
    : <InlineEmpty title={zh ? "尚未添加其他节点" : "No peers added"}
      description={zh ? "分别在两台 Gate 复制本机名片，在对方选择“添加节点”，核对指纹和线路后保存。" : "Copy each Gate’s local card. Choose Add node on the other Gate, verify its fingerprint and routes, then save."} />}
  </div>
  return <div className="node-peers-card">
    <Table<Peer> className="link-table" rowKey="node_id" dataSource={filtered} size="small" scroll={{ x: 1080 }}
      pagination={{ current: paging.page, pageSize: 10, onChange: paging.setPage, hideOnSinglePage: true, showSizeChanger: false }}
      columns={[
        { title: zh ? "节点 / 区域" : "Node / Area", width: 224, render: (_, peer) => <div className="node-peer-cell">
          <span className="node-peer-icon" data-status={peer.status} aria-hidden="true"><Server size={14} /></span>
          <div className="node-peer-info">
            <strong>{peer.name}</strong>
            <div className="node-peer-meta">
              <span>{peer.area}</span>
              <span aria-hidden="true">·</span>
              <code className="gate-code-chip" title={peer.node_id}>{peer.node_id.slice(0, 10)}…</code>
            </div>
          </div>
        </div> },
        { title: zh ? "连接状态" : "Connection", render: (_, peer) => <>
          <div className="node-conn-row">
            <span className="gate-status-pill" data-tone={status[peer.status].tone} data-pulse={peer.status === "online" ? "true" : undefined}>
              <span className="gate-status-dot" aria-hidden="true" />{status[peer.status].label}
            </span>
            {peer.status === "online" && peer.active_route && <span className="node-route-kind">{routeName(peer.active_route.kind, zh)}</span>}
          </div>
          {peer.status === "online" && peer.active_route && <p className="node-route-url">{peer.active_route.url}</p>}
          {peer.error && <p className="mt-1 text-xs text-destructive">{errorLabel(peer.error, zh)}</p>}
        </> },
        { title: zh ? "对端目录" : "Peer catalog", width: 158, render: (_, peer) => peer.last_sync
          ? <span className={peer.service_count > 0 || peer.tool_count > 0 ? "node-metric-active tabular-nums" : "node-metric-muted tabular-nums"}>{peer.service_count} MCP · {peer.tool_count} {zh ? "工具" : peer.tool_count === 1 ? "tool" : "tools"}</span>
          : <span className="node-metric-muted">—</span> },
        { title: zh ? "共享给对端" : "Shared out", width: 132, render: (_, peer) => <>
          <span className={peer.shares.length > 0 ? "node-metric-accent tabular-nums" : "node-metric-muted tabular-nums"}>{peer.shares.length} MCP</span>
          {!!peer.inactive_shares?.length && <p className="mt-1"><Tag color="warning">
            {peer.inactive_shares.length}{zh ? " 项需核对" : " to check"}
          </Tag></p>}
        </> },
        { title: zh ? "最近同步 (UTC+8)" : "Last sync (UTC+8)", width: 176, render: (_, peer) => <span className="font-mono text-xs text-muted-foreground tabular-nums">{formatDateTime(peer.last_sync)}</span> },
        { title: zh ? "操作" : "Actions", fixed: "end", width: zh ? 276 : 316, render: (_, peer) => <div role="group" aria-label={peer.name} className="link-actions">
          <Button size="small" disabled={disabled} onClick={() => onAction("share", peer)}>{zh ? "服务共享" : "Sharing"}</Button>
          <Button size="small" type="text" disabled={disabled} onClick={() => onAction("peer", peer)}>{zh ? "线路" : "Routes"}</Button>
          <Button size="small" type="text" disabled={disabled || !peer.enabled} onClick={() => onAction("sync", peer)}>{zh ? "同步" : "Sync"}</Button>
          <Button size="small" type="text" danger disabled={disabled} onClick={() => onAction("remove", peer)}>{zh ? "移除" : "Remove"}</Button>
        </div> },
      ]} />
  </div>
}
