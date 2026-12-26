import { usePageRefresh } from "@/components/page-refresh"
import { useEffect, useRef, useState } from "react"
import { api, type DiagnosticsResponse, type RuntimeEnvironment } from "@/api/client"
import { PageHeader, PageToolbar } from "@/components/page-shell"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { JsonPanel } from "@/components/json-panel"
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import type { TFunction } from "@/i18n"
import { statusBadge, TableEmptyRow } from "@/pages/page-utils"

type DiagnosticsCheck = DiagnosticsResponse["checks"][number]

export function DiagnosticsPage({ diagnostics, loadError, t, busy, onRefreshDiagnostics, onRunDiagnostics }: { busy: boolean; loadError?: string | null; onRefreshDiagnostics: () => Promise<void>; diagnostics: DiagnosticsResponse | null; t: TFunction; onRunDiagnostics: () => void }) {
  const [selectedCheck, setSelectedCheck] = useState<DiagnosticsCheck | null>(null)
  const [query, setQuery] = useState("")
  const checks = diagnostics?.checks || []
  const failedChecks = checks.filter((check) => !check.ok)
  const filteredChecks = [...checks]
    .sort((left, right) => Number(left.ok) - Number(right.ok))
    .filter((check) => !query.trim() || `${check.name} ${check.detail} ${check.severity}`.toLowerCase().includes(query.trim().toLowerCase()))
  return (
    <div className="flex flex-col gap-4">
      <PageHeader closeLabel={t("close")}
        eyebrow={t("healthCheck")}
        title={t("diagnostics")}
        description={t("runtimeEnvironmentDesc")}
        helpLabel={t("pageHelp")}
        toolbar={<PageToolbar query={query} onQueryChange={setQuery} placeholder={`${t("search")} ${t("check")} / ${t("detail")}`} resultCount={filteredChecks.length} resultLabel={t("check")} clearLabel={t("clearSearch")} />}
        stats={[
          { label: t("failed"), value: diagnostics ? failedChecks.length : "-", tone: failedChecks.length ? "danger" : checks.length ? "success" : "default" },
        ]}
        actions={<Button disabled={busy} onClick={onRunDiagnostics}>{t("runDiagnostics")}</Button>}
      />
      <Card>
        <CardContent className="overflow-x-auto p-3 md:p-4">
          {loadError && !diagnostics && <Alert variant="destructive" className="mb-3"><AlertDescription className="flex flex-wrap items-center justify-between gap-2"><span>{loadError}</span><Button size="sm" variant="outline" disabled={busy} onClick={() => void onRefreshDiagnostics()}>{t("retry")}</Button></AlertDescription></Alert>}
          <Table><TableHeader><TableRow><TableHead>{t("check")}</TableHead><TableHead>{t("status")}</TableHead><TableHead>{t("detail")}</TableHead></TableRow></TableHeader><TableBody>{filteredChecks.length === 0 ? <TableEmptyRow colSpan={3} title={busy && !diagnostics ? t("loadingData") : loadError && !diagnostics ? t("error") : diagnostics ? query.trim() ? t("noMatchingRecords") : t("noData") : t("waiting")} /> : filteredChecks.map((check) => <TableRow key={check.name} className={`cursor-pointer${!check.ok ? " border-l-[3px] border-l-[hsl(var(--destructive))] bg-[hsl(var(--destructive)/.03)]" : ""}`} onClick={() => setSelectedCheck(check)}><TableCell className="font-mono text-xs font-semibold"><button type="button" className="text-left underline-offset-4 hover:text-primary hover:underline" onClick={e => { e.stopPropagation(); setSelectedCheck(check) }}>{check.name}</button></TableCell><TableCell>{statusBadge(check.ok ? "ok" : check.severity, t)}</TableCell><TableCell className="max-w-md truncate text-muted-foreground" title={check.detail}>{check.detail}</TableCell></TableRow>)}</TableBody></Table>
        </CardContent>
      </Card>
      <RuntimeEnvironmentCard t={t} busy={busy} onRefreshDiagnostics={onRefreshDiagnostics} />

      <Dialog open={selectedCheck !== null} onOpenChange={(open) => { if (!open) setSelectedCheck(null) }}>
        <DialogContent closeLabel={t("close")} className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">{selectedCheck ? statusBadge(selectedCheck.ok ? "ok" : selectedCheck.severity, t) : null}{selectedCheck?.name}</DialogTitle>
            <DialogDescription>{t("detail")}</DialogDescription>
          </DialogHeader>
          <DialogBody><JsonPanel copyLabel={t("copy")} data={selectedCheck} maxHeight="max-h-[60vh]" /></DialogBody>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function RuntimeEnvironmentCard({ t, busy, onRefreshDiagnostics }: { t: TFunction; busy: boolean; onRefreshDiagnostics: () => Promise<void> }) {
  const [env, setEnv] = useState<RuntimeEnvironment | null>(null)
  const [envBusy, setEnvBusy] = useState(true)
  const [error, setError] = useState("")
  const mounted = useRef(true)
  const generation = useRef(0)

  async function refresh() {
    const id = ++generation.current
    setEnvBusy(true)
    try {
      const next = await api.runtimeEnvironment()
      if (mounted.current && id === generation.current) { setEnv(next); setError("") }
    } catch (err) {
      if (mounted.current && id === generation.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (mounted.current && id === generation.current) setEnvBusy(false)
    }
  }

  usePageRefresh(async () => { await Promise.all([onRefreshDiagnostics(), refresh()]) }, busy || envBusy)
  useEffect(() => {
    mounted.current = true
    void refresh()
    return () => { mounted.current = false; generation.current++ }
  }, [])

  return (
    <Card>
      <CardContent className="flex flex-col gap-3 p-3 md:p-4">
        {error ? <Alert variant="destructive"><AlertDescription className="flex flex-wrap items-center justify-between gap-2"><span>{t("runtimeEnvironment")}: {error}</span><Button size="sm" variant="outline" disabled={envBusy} onClick={() => void refresh()}>{t("retry")}</Button></AlertDescription></Alert> : null}
        <details className="group">
          <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 text-sm font-semibold">
            <span>{t("runtimeEnvironment")}</span>
            {env && <span className="flex flex-wrap items-center gap-1.5 font-normal">
              <Badge variant="outline" className="font-mono text-[11px]">{env.platform}</Badge>
              <Badge variant="outline" className="font-mono text-[11px]">Python {env.python_version}</Badge>
              <Badge variant={env.docker.mode === "unavailable" ? "secondary" : "success"} className="font-mono text-[11px]">Docker: {env.docker.mode}</Badge>
            </span>}
          </summary>
          <div className="mt-3 flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-muted-foreground">{t("runtimeEnvironmentDesc")}</p>
              <Button size="sm" variant="secondary" disabled={envBusy} onClick={() => void refresh()}>{t("refresh")}</Button>
            </div>
            {env ? <>
              <div className="grid gap-2 text-sm md:grid-cols-4">
                <Field label={t("platform")} value={env.platform} />
                <Field label={t("gateDeployment")} value={env.gate_deployment} />
                <Field label={t("dockerMode")} value={env.docker.mode} tone={env.docker.mode === "unavailable" ? "muted" : "ok"} />
                <Field label="Python" value={env.python_version} />
              </div>
              <div>
                <div className="mb-1 text-sm font-medium">{t("launchCapabilities")}</div>
                <div className="overflow-x-auto rounded-md border">
                  <table className="w-full text-sm">
                    <thead><tr className="border-b"><th className="px-3 py-2 text-left">{t("launchType")}</th><th className="px-3 py-2 text-left">{t("status")}</th><th className="px-3 py-2 text-left">{t("detail")}</th></tr></thead>
                    <tbody>{Object.entries(env.launch_capabilities).map(([name, cap]) => <tr key={name} className="border-b last:border-0"><td className="px-3 py-2 font-mono">{name}</td><td className="px-3 py-2"><Badge variant={cap.available ? "success" : "secondary"}>{cap.available ? t("available") : t("unavailable")}</Badge></td><td className="px-3 py-2 text-muted-foreground">{cap.reason}</td></tr>)}</tbody>
                  </table>
                </div>
              </div>
              <div>
                <div className="mb-1 text-sm font-medium">{t("toolchain")}</div>
                <div className="flex flex-wrap gap-2">
                  {Object.entries(env.toolchain).map(([name, ok]) => <Badge key={name} variant={ok ? "success" : "outline"} className="font-mono">{name}: {ok ? t("available") : t("unavailable")}</Badge>)}
                  <Badge variant={env.docker.cli_available ? "success" : "outline"} className="font-mono" title={env.docker.version || ""}>docker: {env.docker.cli_available ? t("available") : t("unavailable")}</Badge>
                </div>
              </div>
            </> : !error ? <p className="text-sm text-muted-foreground">{envBusy ? t("loadingData") : t("waiting")}</p> : null}
          </div>
        </details>
      </CardContent>
    </Card>
  )
}

function Field({ label, value, tone }: { label: string; value: string; tone?: "ok" | "muted" }) {
  return <div><span className="text-muted-foreground">{label}</span><div className="font-mono font-medium">{tone === "muted" ? <span className="text-muted-foreground">{value}</span> : tone === "ok" ? <Badge variant="success">{value}</Badge> : value}</div></div>
}
