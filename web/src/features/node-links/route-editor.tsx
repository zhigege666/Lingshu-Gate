import { useId, useState } from "react"
import { Button, Input, InputNumber, Switch } from "antd"
import { Plus, Trash2 } from "lucide-react"
import { FilterRadio } from "@/components/filter-radio"
import type { LinkPolicy, LinkRoute, NodeProfile, RouteKind } from "./api"
import { routeKinds, routeName } from "./model"

export const firstRoute = (): LinkRoute => ({ kind: "lan", url: "", priority: 100 })

export function RouteEditor({ profile, onChange, issues, attempted, disabled, zh }: {
  profile: NodeProfile; onChange: (next: NodeProfile) => void; issues: Record<string, string>; attempted: boolean; disabled: boolean; zh: boolean
}) {
  const id = useId()
  const [touched, setTouched] = useState<string[]>([])
  const visited = (key: string) => () => setTouched(previous => previous.includes(key) ? previous : [...previous, key])
  const issue = (key: string) => (attempted || touched.includes(key)) && issues[key]
  const feedback = (key: string) => issue(key) && <div role="alert" id={id + key + "-error"} className="text-sm text-destructive">{issues[key]}</div>
  const invalidProps = (key: string) => issue(key) ? { "aria-invalid": true, "aria-describedby": id + key + "-error", status: "error" as const } : {}
  function update(index: number, change: Partial<LinkRoute>) {
    onChange({ ...profile, routes: profile.routes.map((value, i) => index === i ? { ...value, ...change } : value) })
  }
  return <>
    <div className="link-profile">
      {(["name", "area"] as const).map(key => <div key={key} className="gate-form-row">
        <label className="gate-form-label" htmlFor={id + key}>{key === "name" ? (zh ? "节点名称" : "Node name") : (zh ? "网络区域" : "Network area")}</label>
        <div className="gate-form-control">
          <Input id={id + key} aria-required disabled={disabled} value={profile[key]} onChange={event => onChange({ ...profile, [key]: event.target.value })}
            onBlur={visited(key)} placeholder={key === "area" ? (zh ? "例如 office" : "e.g. office") : undefined} {...invalidProps(key)} />
          {feedback(key)}
        </div>
      </div>)}
    </div>
    <div className="text-sm text-muted-foreground">{zh
      ? "同一局域网使用相同的区域名。按局域网、组网、公网、中继顺序选择线路，同类优先选择较小的优先级数值。"
      : "Use the same area name on the same LAN. Route order is LAN, overlay, public, then relay. Lower priorities win within each kind."}</div>
    <div className="space-y-3">
      {profile.routes.map((route, i) => {
        const label = (zh ? "线路 " : "Route ") + (i + 1)
        return <fieldset className="link-route" key={i}>
          <legend className="sr-only">{label}</legend>
          <div className="flex flex-wrap items-center gap-2">
            <strong>{label}</strong>
            <FilterRadio hideLabel label={label + (zh ? " 类型" : " type")} disabled={disabled} value={route.kind}
              options={routeKinds.map(kind => ({ value: kind, label: routeName(kind, zh) }))}
              onChange={kind => update(i, { kind: kind as RouteKind })} />
            <Button type="text" className="ml-auto" danger aria-label={(zh ? "移除" : "Remove ") + label}
              disabled={disabled || profile.routes.length === 1}
              onClick={() => {
                setTouched(previous => previous.filter(key => key === "name" || key === "area"))
                onChange({ ...profile, routes: profile.routes.filter((_, index) => index !== i) })
              }} icon={<Trash2 aria-hidden size={16} />} />
          </div>
          <div className="link-route-address">
            <div className="gate-form-row">
              <label className="gate-form-label" htmlFor={id + "url" + i}>{zh ? "地址" : "Address"}</label>
              <div className="gate-form-control">
                <Input id={id + "url" + i} aria-required value={route.url} onBlur={visited("url" + i)} disabled={disabled} autoComplete="off" spellCheck={false}
                  placeholder={route.kind === "public" || route.kind === "relay" ? "https://gate.example.test" : "http://192.168.1.10:8000"}
                  onChange={event => update(i, { url: event.target.value })} {...invalidProps("url" + i)} />
                {feedback("url" + i)}
              </div>
            </div>
            <div className="gate-form-row">
              <label className="gate-form-label" htmlFor={id + "priority" + i}>{zh ? "优先级" : "Priority"}</label>
              <div className="gate-form-control">
                <InputNumber id={id + "priority" + i} aria-required value={Number.isNaN(route.priority) ? null : route.priority}
                  onBlur={visited("priority" + i)} disabled={disabled} changeOnBlur={false} placeholder="0–999"
                  onChange={priority => update(i, { priority: priority ?? NaN })} {...invalidProps("priority" + i)} />
                {feedback("priority" + i)}
              </div>
            </div>
          </div>
        </fieldset>
      })}
      {feedback("routes")}
      <Button icon={<Plus aria-hidden size={15} />} disabled={disabled || profile.routes.length >= 8}
        onClick={() => {
          onChange({ ...profile, routes: [...profile.routes, firstRoute()] })
          requestAnimationFrame(() => document.getElementById(id + "url" + profile.routes.length)?.focus())
        }}>
        {zh ? "添加线路" : "Add route"} ({profile.routes.length}/8)
      </Button>
      <p className="text-sm text-muted-foreground">{zh
        ? "仅填协议、主机和端口，不带 /mcp。局域网使用私网 IPv4 或回环地址。组网还支持 100.64.0.0/10 和 fc00::/7（如 http://[fd00::1]:8000）。公网和中继要求 HTTPS。"
        : "Enter only scheme, host and port. Omit /mcp. LAN uses private IPv4 or loopback. Overlay also allows 100.64.0.0/10 and fc00::/7 (e.g. http://[fd00::1]:8000). Public and relay require HTTPS."}</p>
    </div>
  </>
}

export function RoutePolicy({ policy, onChange, disabled, zh }: {
  policy: LinkPolicy; onChange: (next: LinkPolicy) => void; disabled: boolean; zh: boolean
}) {
  const id = useId()
  const labels = { enabled: zh ? "启用互联" : "Enable link", allow_public: zh ? "允许公网" : "Allow public", allow_relay: zh ? "允许中继" : "Allow relay" }
  return <div className="flex flex-wrap items-center gap-5 border-t pt-3">
    {(["enabled", "allow_public", "allow_relay"] as const).map(key => <div key={key} className="flex items-center gap-2">
      <label htmlFor={id + key}>{labels[key]}</label>
      <Switch id={id + key} checked={policy[key]} disabled={disabled} onChange={value => onChange({ ...policy, [key]: value })} />
    </div>)}
  </div>
}
