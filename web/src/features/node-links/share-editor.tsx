import { useMemo, useState } from "react"
import { Alert, Button, Checkbox, Input, Radio, Table, Tag } from "antd"
import { useListPage } from "@/components/list-pagination"
import type { LocalService, Share } from "./api"
import { replaceShare, servicesWithSaved, shareName } from "./model"

type ServiceTool = LocalService["tools"][number]

function ToolPicker({ service, value, onChange, disabled, zh }: {
  service: LocalService; value: Share; onChange: (share: Share) => void; disabled: boolean; zh: boolean
}) {
  const [query, setQuery] = useState("")
  const { tools, filtered } = useMemo(() => {
    const known = new Set(service.tools.map(tool => tool.id))
    const tools: (ServiceTool | { id: string; name: string; access: null })[] =
      [...service.tools, ...value.tool_ids.filter(id => !known.has(id)).map(id => ({ id, name: id, access: null }))]
    const needle = query.trim().toLowerCase()
    return { tools, filtered: tools.filter(tool => (tool.name + " " + tool.id).toLowerCase().includes(needle)) }
  }, [query, service.tools, value.tool_ids])
  const paging = useListPage(filtered, query, 10)
  const selected = new Set(value.tool_ids)
  return <div className="space-y-2">
    <div className="flex flex-wrap items-center gap-2">
      <Input allowClear className="max-w-xs" aria-label={zh ? "搜索此服务的工具" : "Search this service's tools"} placeholder={zh ? "搜索工具" : "Search tools"}
        value={query} onChange={event => setQuery(event.target.value)} />
      <span role="status">{zh ? "已选 " : "Selected "}{selected.size} / {tools.length}</span>
    </div>
    <Table size="small" rowKey="id" showHeader={false} dataSource={filtered} locale={{ emptyText: zh ? "无匹配工具" : "No tools match" }}
      pagination={{ current: paging.page, pageSize: 10, showSizeChanger: false, hideOnSinglePage: true, onChange: paging.setPage }}
      columns={[
        { title: zh ? "工具" : "Tool", render: (_, tool) => <Checkbox checked={selected.has(tool.id)}
          disabled={disabled || ((!tool.access || selected.size >= 5000) && !selected.has(tool.id))}
          onChange={event => onChange({ ...value, tool_ids: event.target.checked ? [...value.tool_ids, tool.id] : value.tool_ids.filter(id => id !== tool.id) })}>
          {tool.name}{tool.name !== tool.id && <small className="ml-2 text-muted-foreground">{tool.id}</small>}
        </Checkbox> },
        { title: zh ? "工具权限" : "Tool access", width: 170, render: (_, tool) => <Tag color={tool.access === "write" ? "warning" : undefined}>
          {tool.access === "write" ? (zh ? "写入" : "Write") : tool.access === "read" ? (zh ? "读取" : "Read") : (zh ? "当前不可用" : "Unavailable")}
        </Tag> },
      ]} />
  </div>
}

export function ShareEditor({ services, saved, inactive = [], shares, onChange, attempted, disabled, zh }: {
  services: LocalService[]; saved: Share[]; inactive?: string[]; shares: Share[]; onChange: (value: Share[]) => void
  attempted: boolean; disabled: boolean; zh: boolean
}) {
  const [query, setQuery] = useState("")
  const options = useMemo(() => servicesWithSaved(services, saved), [services, saved])
  const filtered = options.filter(service => (service.server_name + " " + service.server_id).toLowerCase().includes(query.trim().toLowerCase()))
  const paging = useListPage(filtered, query, 6)
  const byId = new Map(shares.map(share => [share.server_id, share]))
  const missing = shares.filter(share => share.mode === "selected" && share.tool_ids.length === 0)
  function set(share: Share) {
    onChange(replaceShare(shares, share.server_id, share))
  }
  return <>
    <p className="text-sm text-muted-foreground">{zh
      ? "对端可在此范围内分配权限。只读、读写会包含今后发布的同类工具。取消“仅私网”后，已启用的公网和中继线路也可使用。"
      : "The peer may delegate access within these limits. Read and Read/write also include future tools of the same access level. Clearing Private only permits enabled public and relay routes."}</p>
    {inactive.length > 0 && <Alert type="warning" showIcon title={zh ? "部分已共享工具暂不可用" : "Some shared tools are unavailable"}
      description={zh
        ? "请先检查服务运行和工具发布状态。如果服务已替换或指定工具已重新审核，先将对应服务设为“不共享”并保存，核对后再重新共享。对端需要重新授权。"
        : "Check the running service and its published tools. If the service was replaced or a selected tool was reviewed again, save it as unshared first. Verify and share it again. The peer must grant access again."} />}
    <div className="flex flex-wrap items-center gap-3">
      <Input allowClear value={query} className="max-w-xs" onChange={event => setQuery(event.target.value)}
        aria-label={zh ? "搜索本机 MCP" : "Search local MCPs"} placeholder={zh ? "搜索本机 MCP" : "Search local MCPs"} />
      <span role="status">{zh ? "共享服务 " : "Shared services "}{shares.length} / {options.length}{shares.length >= 100 && (zh ? "（已达上限）" : " (limit reached)")}</span>
      {shares.length > 0 && <Button danger size="small" disabled={disabled} onClick={() => onChange([])}>{zh ? "清除全部共享" : "Clear all shares"}</Button>}
    </div>
    {attempted && missing.length > 0 && <Alert type="error" title={zh ? "为每个指定工具的服务至少选择一项，或改为不共享。" : "Select at least one tool for each selection or turn sharing off."}
      description={<div className="flex flex-wrap gap-2">{missing.map(item =>
        <Button key={item.server_id} size="small" onClick={() => { setQuery(item.server_id); paging.setPage(1) }}>{item.server_id}</Button>)}</div>} />}
    <Table<LocalService> rowKey="server_id" dataSource={filtered} size="small" scroll={{ x: 805 }}
      pagination={{ current: paging.page, pageSize: 6, onChange: paging.setPage, showSizeChanger: false, hideOnSinglePage: true }}
      locale={{ emptyText: options.length ? (zh ? "无匹配服务" : "No services match") : (zh ? "暂无可共享的已发布本机工具" : "No eligible published local tools") }}
      expandable={{ showExpandColumn: false, expandedRowKeys: shares.filter(item => item.mode === "selected").map(item => item.server_id),
        expandedRowRender: service => {
          const share = byId.get(service.server_id)
          return share?.mode === "selected" && <ToolPicker service={service} value={share} onChange={set} disabled={disabled || !service.tools.length} zh={zh} />
        } }}
      columns={[
        { title: zh ? "本机服务" : "Local service", render: (_, service) => <>
          <strong>{service.server_name || service.server_id}</strong>
          {service.server_name !== service.server_id && <div className="text-xs text-muted-foreground">{service.server_id}</div>}
          {!service.tools.length && <Tag>{zh ? "当前不可用" : "Unavailable"}</Tag>}
          {inactive.includes(service.server_id) && <Tag color="warning">{zh ? "需核对" : "Check share"}</Tag>}
        </> },
        { title: zh ? "共享范围" : "Share scope", width: 421, render: (_, service) => {
          const share = byId.get(service.server_id)
          return <>
            <Radio.Group aria-label={service.server_id + (zh ? " 共享范围" : " share scope")} value={share?.mode ?? "none"} disabled={disabled}
              onChange={event => {
                const mode = event.target.value
                if (mode === "none") onChange(replaceShare(shares, service.server_id, null))
                else set({ server_id: service.server_id, mode, tool_ids: [], private_only: share?.private_only ?? true })
              }}>
              {(["none", "read", "write", "selected"] as const).map(mode => <Radio key={mode} value={mode}
                disabled={disabled || (mode !== "none" && (!service.tools.length || (!share && shares.length >= 100)))
                  || (mode === "read" && !service.tools.some(tool => tool.access === "read"))}>{shareName(mode, zh)}</Radio>)}
            </Radio.Group>
            {share?.mode === "selected" && !share.tool_ids.length && attempted && <p className="text-sm text-destructive" role="alert">{zh ? "请指定工具。" : "Choose tools."}</p>}
          </>
        } },
        { title: zh ? "线路限制" : "Route limit", width: 150, render: (_, service) => {
          const share = byId.get(service.server_id)
          return share && <Checkbox checked={share.private_only} disabled={disabled || !service.tools.length}
            aria-label={service.server_id + (zh ? " 仅私网" : " private only")} onChange={event => set({ ...share, private_only: event.target.checked })}>
            {zh ? "仅私网" : "Private only"}
          </Checkbox>
        } },
      ]} />
  </>
}
