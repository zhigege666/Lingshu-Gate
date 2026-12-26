import { useState } from "react"
import { Tabs, Typography } from "antd"
import { PageHeader } from "@/components/page-shell"
import { usePageRefresh } from "@/components/page-refresh"
import { NetworkSettingsPanel } from "@/features/network/network-settings-panel"
import { ReleaseUpdatesPanel } from "@/features/release-updates-panel"
import { TokenRecoverySettings } from "@/features/token-recovery-settings"
import type { TFunction } from "@/i18n"

export function SystemSettingsPage({ t }: { t: TFunction }) {
  const zh = t("uploads") === "项目上传"
  const [activeTab, setActiveTab] = useState<"network" | "tokens" | "tunnel" | "updates">("network")
  const [networkSavedVersion, setNetworkSavedVersion] = useState(0)
  const [refreshSignals, setRefreshSignals] = useState({ network: 0, tokens: 0, updates: 0 })
  const [networkBusy, setNetworkBusy] = useState(false)
  const [tokensBusy, setTokensBusy] = useState(false)
  const [updatesBusy, setUpdatesBusy] = useState(false)
  const tabBusy = { network: networkBusy, tokens: tokensBusy, updates: updatesBusy }
  usePageRefresh(() => {
    if (activeTab === "network" || activeTab === "tokens" || activeTab === "updates") {
      setRefreshSignals(current => ({ ...current, [activeTab]: current[activeTab] + 1 }))
    }
  }, activeTab !== "tunnel" && tabBusy[activeTab])
  return <div className="flex min-w-0 flex-col gap-3">
    <PageHeader title={zh ? "系统设置" : "System settings"} helpLabel={t("pageHelp")} closeLabel={t("close")} helpContent={<p>{zh ? "管理交付网络、令牌回显、Cloudflare Tunnel 与版本更新。" : "Manage delivery networking, token recovery, Cloudflare Tunnel and release updates."}</p>} />
    <Tabs activeKey={activeTab} onChange={key => setActiveTab(key as typeof activeTab)} items={[
      { key: "network", label: zh ? "网络与依赖" : "Network and dependencies", children: <NetworkSettingsPanel t={t} refreshSignal={refreshSignals.network} onSaved={() => setNetworkSavedVersion(value => value + 1)} onBusyChange={setNetworkBusy} /> },
      { key: "tokens", label: zh ? "令牌回显" : "Token recovery", children: <TokenRecoverySettings t={t} refreshSignal={refreshSignals.tokens} onBusyChange={setTokensBusy} /> },
      { key: "tunnel", label: "Cloudflare Tunnel", children: <div className="gate-surface-card flex min-w-0 flex-col gap-4 p-5">
        <p className="text-sm text-muted-foreground">{zh ? "在部署主机的 Compose 目录运行命令。首次启动前，请配置路由和 Token 文件。" : "Run these commands in the deployment host’s Compose directory. Configure the route and token file before the first start."}{" "}
          <a className="font-medium text-primary underline underline-offset-4" href={`https://github.com/zhigege666/Lingshu-Gate/blob/main/docs/${zh ? "zh-CN/" : ""}cloudflare-tunnel.md`} target="_blank" rel="noreferrer">{zh ? "配置指南" : "Setup guide"}</a>
        </p>
        <dl className="grid gap-3 md:grid-cols-2">
          {[
            [zh ? "启动" : "Start", "docker compose --profile cloudflare-tunnel up -d cloudflared"],
            [zh ? "状态" : "Status", "docker compose ps --all cloudflared"],
            [zh ? "日志" : "Logs", "docker compose logs --tail=100 cloudflared"],
            [zh ? "停止" : "Stop", "docker compose stop cloudflared"],
          ].map(([label, command]) => <div key={command} className="flex flex-col gap-1.5 rounded-[var(--radius-control)] border border-border/80 bg-muted/60 p-3">
            <dt className="text-xs font-semibold text-muted-foreground">{label}</dt>
            <dd className="min-w-0 break-words font-mono text-xs text-foreground"><Typography.Text code copyable={{ text: command }}>{command}</Typography.Text></dd>
          </div>)}
        </dl>
      </div> },
      { key: "updates", label: zh ? "版本更新" : "Updates", children: <ReleaseUpdatesPanel t={t} profilesVersion={networkSavedVersion} refreshSignal={refreshSignals.updates} onBusyChange={setUpdatesBusy} /> },
    ]} />
  </div>
}
