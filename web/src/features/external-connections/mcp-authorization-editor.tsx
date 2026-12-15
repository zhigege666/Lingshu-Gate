import { useId, useState } from "react"
import { Button, Collapse, Input, InputNumber, Radio, Table } from "antd"
import { useListPage } from "@/components/list-pagination"
import { ServiceOriginFilter } from "@/components/service-origin-filter"
import { isRemoteService, matchesOrigin, originLabel, originSearch, serviceLabel, serviceOrigin, type OriginFilter } from "@/features/service-origin"
import { canSelectTool } from "./oauth-tool-selection"
import type { McpServerPolicy, OAuthScopeGroup, OAuthTool } from "./oauth-api"

export type { McpServerPolicy } from "./oauth-api"
export type McpAuthorizationMode = "none" | "continuous" | "selected"
export type CurrentToolAccess = "read" | "all"

/** A batch selection is a snapshot of the offered tools, never a future-tool policy. */
export function selectCurrentTools({ tools, selected, policies, modes, access, serverId }: { tools: OAuthTool[]; selected: string[]; policies: McpServerPolicy[]; modes: Record<string, McpAuthorizationMode>; access: CurrentToolAccess; serverId?: string }) {
  const affected = new Set(serverId ? [serverId] : [...tools.map(tool => tool.server_id), ...policies.map(policy => policy.server_id), ...Object.keys(modes)])
  const current = tools.filter(tool => affected.has(tool.server_id) && canSelectTool(tool) && (access === "all" || tool.access === "read"))
  const affectedIds = new Set(tools.filter(tool => affected.has(tool.server_id)).map(tool => tool.id))
  const nextSelected = serverId ? selected.filter(id => !affectedIds.has(id)) : []
  const selectedServers = new Set(current.map(tool => tool.server_id))
  return {
    selected: [...new Set([...nextSelected, ...current.map(tool => tool.id)])],
    policies: policies.filter(policy => !affected.has(policy.server_id)),
    modes: { ...modes, ...Object.fromEntries([...affected].map(server => [server, selectedServers.has(server) ? "selected" as const : "none" as const])) },
  }
}

export function currentAuthorizationSummary(tools: OAuthTool[], selected: string[], policies: McpServerPolicy[]) {
  const ids = new Set(selected)
  const granted = tools.filter(tool => ids.has(tool.id) || policies.some(policy => policy.server_id === tool.server_id && (policy.access === "write" || tool.access === "read")))
  return {
    servers: new Set([...granted.map(tool => tool.server_id), ...policies.map(policy => policy.server_id)]).size,
    tools: granted.length,
    read: granted.filter(tool => tool.access === "read").length,
    write: granted.filter(tool => tool.access === "write").length,
    continuous: policies.length,
    byServer: Object.fromEntries([...new Set(tools.map(tool => tool.server_id))].map(server => [server, granted.filter(tool => tool.server_id === server).length])),
  }
}

export function validQuotas(rate: number | null, concurrency: number | null) {
  return rate !== null && concurrency !== null && Number.isInteger(rate) && rate >= 1 && rate <= 10000 && Number.isInteger(concurrency) && concurrency >= 1 && concurrency <= 100
}
type QuotaFieldsProps = { rate: number | null; concurrency: number | null; onRate: (value: number | null) => void; onConcurrency: (value: number | null) => void; disabled?: boolean; zh: boolean; singleColumn?: boolean }
export function QuotaFields({ rate, concurrency, onRate, onConcurrency, disabled, zh, singleColumn }: QuotaFieldsProps) {
  const id = useId()
  return <div className={`authorization-quota-fields${singleColumn ? " authorization-quota-fields--single" : ""}`}>
    <div className="authorization-field"><label htmlFor={`${id}-rate`}>{zh ? "每分钟调用上限" : "Calls per minute"}</label><div><InputNumber id={`${id}-rate`} disabled={disabled} min={1} max={10000} step={1} changeOnBlur={false} value={rate} status={rate === null || !Number.isInteger(rate) || rate < 1 || rate > 10000 ? "error" : undefined} onChange={onRate} />{(rate === null || !Number.isInteger(rate) || rate < 1 || rate > 10000) && <div role="alert">{zh ? "请输入 1–10000 的整数" : "Enter an integer from 1 to 10000"}</div>}</div></div>
    <div className="authorization-field"><label htmlFor={`${id}-concurrency`}>{zh ? "并发上限" : "Concurrent calls"}</label><div><InputNumber id={`${id}-concurrency`} disabled={disabled} min={1} max={100} step={1} changeOnBlur={false} value={concurrency} status={concurrency === null || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 100 ? "error" : undefined} onChange={onConcurrency} />{(concurrency === null || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 100) && <div role="alert">{zh ? "请输入 1–100 的整数" : "Enter an integer from 1 to 100"}</div>}</div></div>
  </div>
}
export function QuotaSettings(props: QuotaFieldsProps) {
  const [expanded, setExpanded] = useState(false)
  const { rate, concurrency, zh } = props
  const invalid = !validQuotas(rate, concurrency)
  return <Collapse className="authorization-quota-settings" activeKey={expanded || invalid ? ["quota"] : []} onChange={keys => setExpanded(keys.includes("quota"))} items={[{
    key: "quota",
    label: <span className="authorization-quota-summary"><span>{zh ? "高级 · 调用限制" : "Advanced · Call limits"}</span><span className="authorization-quota-values">{zh ? `${rate ?? "—"} 次/分钟 · 并发 ${concurrency ?? "—"}` : `${rate ?? "—"}/min · ${concurrency ?? "—"} concurrent`}</span></span>,
    children: <QuotaFields {...props} />,
  }]} />
}
export function policyGroups(tools: OAuthTool[], policies: McpServerPolicy[] = []): OAuthScopeGroup[] {
  const groups = new Map<string, OAuthScopeGroup>()
  for (const tool of tools) {
    const group = groups.get(tool.server_id) || { ...serviceOrigin(tool), server_id: tool.server_id, server_name: tool.server_name || null, tool_count: 0, read_count: 0, write_count: 0 }
    group.tool_count++; group[tool.access === "write" ? "write_count" : "read_count"]++; groups.set(tool.server_id, group)
  }
  for (const policy of policies) if (!groups.has(policy.server_id)) groups.set(policy.server_id, { server_id: policy.server_id, server_name: null, tool_count: 0, read_count: 0, write_count: 0 })
  return [...groups.values()]
}
function unavailableRemote(group: OAuthScopeGroup) {
  return isRemoteService(group, group.server_id) && !group.tool_count
}

export function McpAuthorizationEditor({ groups, policies, modes = {}, onMode, onAccess, onSelectCurrent, selectionCounts, canWrite, disabled, zh }: { groups: OAuthScopeGroup[]; policies: McpServerPolicy[]; modes?: Record<string, McpAuthorizationMode>; onMode: (server: string, mode: McpAuthorizationMode) => void; onAccess: (server: string, access: "read" | "write") => void; onSelectCurrent?: (server: string, access: CurrentToolAccess) => void; selectionCounts?: Record<string, number>; canWrite: boolean; disabled?: boolean; zh: boolean }) {
  const [query, setQuery] = useState("")
  const [help, setHelp] = useState(false)
  const [origin, setOrigin] = useState<OriginFilter>("all")
  const showOrigin = origin !== "all" || groups.some(group => isRemoteService(group, group.server_id))
  const filtered = groups.filter(group => matchesOrigin(origin, group, group.server_id) &&
    `${group.server_id} ${group.server_name || ""} ${originSearch(group)}`.toLowerCase().includes(query.trim().toLowerCase()))
  const paging = useListPage(filtered, `${origin}:${query}`, 10)
  return <section className="authorization-mcp-editor" aria-label={zh ? "MCP 资源范围" : "MCP resource scope"}>
    {showOrigin && <ServiceOriginFilter value={origin} onChange={setOrigin} zh={zh} disabled={disabled} />}
    <div className="flex items-center gap-2"><Input.Search aria-label={zh ? "搜索 MCP" : "Search MCP"} value={query} onChange={event => setQuery(event.target.value)} allowClear placeholder={showOrigin ? zh ? "搜索 MCP 或节点" : "Search MCP or node" : zh ? "搜索 MCP" : "Search MCP"} /><Button aria-expanded={help} onClick={() => setHelp(value => !value)}>{zh ? "授权规则" : "Scope rules"}</Button></div>
    {help && <div role="note">{zh ? "持续授权自动纳入此 MCP 后续已发布且本人获准的工具。只读不包含写工具；读写包含未来写工具，仍受当前令牌 scope 限制。指定工具仅保存明确选择的工具。" : "Continuous authorization includes future published tools in this MCP within your permissions and token scopes. Read excludes write tools; read/write includes future write tools. Selected mode saves only explicitly chosen tools."}{!canWrite && <p>{zh ? "当前功能权限不包含写入；OAuth 需从客户端重新申请 tools.invoke。" : "Current scopes exclude write access; OAuth clients must request tools.invoke again."}</p>}</div>}
    <Table<OAuthScopeGroup> rowKey="server_id" size="small" dataSource={filtered} pagination={{ current: paging.page, onChange: paging.setPage, pageSize: 10, hideOnSinglePage: true, showSizeChanger: false }} scroll={{ x: onSelectCurrent ? 940 : 720 }} columns={[
      { title: "MCP", render: (_, group) => { const policy = policies.find(item => item.server_id === group.server_id); const identityChanged = Boolean(policy?.server_binding && group.server_binding && policy.server_binding !== group.server_binding); return <><strong className="break-all">{group.server_name || group.server_id}</strong>{showOrigin && <div className="text-xs">{originLabel(group, group.server_id, zh)}{unavailableRemote(group) ? zh ? " · 当前不可授权" : " · Currently unavailable" : group.max_access === "read" && (zh ? " · 仅可授予只读" : " · Read grants only")}</div>}{group.server_name && <div className="break-all text-xs text-muted-foreground">{group.server_id}</div>}{identityChanged && <div role="status">{zh ? "服务身份已改变" : "Service identity changed"}<Button size="small" disabled={disabled || unavailableRemote(group)} onClick={() => onMode(group.server_id, "continuous")}>{zh ? "重新确认服务" : "Reconfirm service"}</Button></div>}</> } },
      { title: zh ? "授权方式" : "Authorization", width: 360, render: (_, group) => <Radio.Group aria-label={`${group.server_id} ${zh ? "授权方式" : "authorization"}`} value={policies.some(policy => policy.server_id === group.server_id) ? "continuous" : modes[group.server_id] || "none"} disabled={disabled} onChange={event => onMode(group.server_id, event.target.value)} options={[{ value: "none", label: zh ? "不授权" : "None" }, { value: "continuous", label: zh ? "持续授权" : "Continuous", disabled: disabled || unavailableRemote(group) }, { value: "selected", label: zh ? "指定工具" : "Selected tools", disabled: disabled || unavailableRemote(group) }]} /> },
      { title: zh ? "访问权限" : "Access", width: 208, render: (_, group) => { const policy = policies.find(item => item.server_id === group.server_id); return policy ? <Radio.Group aria-label={`${group.server_id} ${zh ? "访问权限" : "access"}`} value={policy.access} disabled={disabled || unavailableRemote(group)} onChange={event => onAccess(group.server_id, event.target.value)}><Radio value="read">{zh ? "只读" : "Read"}</Radio><Radio value="write" disabled={disabled || !canWrite || unavailableRemote(group) || group.max_access === "read"}>{zh ? "读写" : "Read/write"}</Radio></Radio.Group> : "—" } },
      { title: zh ? "当前工具" : "Current tools", width: onSelectCurrent ? 256 : 100, render: (_, group) => <><span>{selectionCounts ? `${selectionCounts[group.server_id] || 0} / ${group.tool_count}` : group.tool_count}</span>{onSelectCurrent && <><div className="text-xs text-muted-foreground">{zh ? `只读 ${group.read_count} · 写入 ${group.write_count}` : `${group.read_count} read · ${group.write_count} write`}</div><div className="authorization-current-actions"><Button size="small" disabled={disabled || !group.read_count} aria-label={`${group.server_id} ${zh ? "选择当前只读工具" : "select current read tools"}`} onClick={() => onSelectCurrent(group.server_id, "read")}>{zh ? "当前只读" : "Current read"}</Button><Button size="small" disabled={disabled || !group.tool_count} aria-label={`${group.server_id} ${zh ? "选择当前全部工具" : "select all current tools"}`} onClick={() => onSelectCurrent(group.server_id, "all")}>{zh ? "当前全部" : "All current"}</Button></div></>}</> },
    ]} />
  </section>
}

export function McpPolicyDifference({ groups = [], before, after, beforeSelected = [], afterSelected = [], zh }: { groups?: OAuthScopeGroup[]; before: McpServerPolicy[]; after: McpServerPolicy[]; beforeSelected?: string[]; afterSelected?: string[]; zh: boolean }) {
  const servers = [...new Set([...before.map(policy => policy.server_id), ...after.map(policy => policy.server_id), ...beforeSelected, ...afterSelected])]
  const services = new Map(groups.map(group => [group.server_id, group]))
  function label(policies: McpServerPolicy[], selected: string[], server: string) {
    const policy = policies.find(item => item.server_id === server)
    if (policy) return policy.access === "write" ? zh ? "持续授权 · 读写（含未来写工具）" : "Continuous · read/write (includes future write tools)" : zh ? "持续授权 · 当前及未来只读工具" : "Continuous · current and future read tools"
    return selected.includes(server) ? zh ? "指定工具" : "Selected tools" : zh ? "不授权" : "None"
  }
  function identityChanged(server: string) { const previous = before.find(policy => policy.server_id === server), next = after.find(policy => policy.server_id === server); return Boolean(previous?.server_binding && next?.server_binding && previous.server_binding !== next.server_binding) }
  return <>{servers.filter(server => identityChanged(server) || label(before, beforeSelected, server) !== label(after, afterSelected, server)).map(server => <p className="break-all" key={server}>{serviceLabel(server, services.get(server)?.server_name, services.get(server), zh)}: {label(before, beforeSelected, server)} → {label(after, afterSelected, server)}{identityChanged(server) && <strong> · {zh ? "重新绑定当前服务身份" : "Rebind to the current service identity"}</strong>}</p>)}</>
}
