import type { JSX, ReactNode } from "react"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent } from "@/components/ui/card"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { TableCell, TableRow } from "@/components/ui/table"
import { localizeStatus, type TFunction } from "@/i18n"
import { cn } from "@/lib/utils"

export function codePanelClass(extra = "") {
  return cn("overflow-auto rounded-lg border bg-muted p-3 text-xs text-foreground", extra)
}

/** Empty state rendered as a full-width table row (use inside TableBody). */
export function TableEmptyRow({ colSpan, title, description, icon, action }: { colSpan: number; title: string; description?: string; icon?: ReactNode; action?: ReactNode }) {
  return (
    <TableRow className="hover:bg-transparent">
      <TableCell colSpan={colSpan} className="py-6">
        <Empty className="gap-2 border-none p-0 md:p-0">
          <EmptyHeader>
            {icon && <EmptyMedia variant="icon">{icon}</EmptyMedia>}
            <EmptyTitle className="text-sm font-normal text-muted-foreground">{title}</EmptyTitle>
            {description ? <EmptyDescription>{description}</EmptyDescription> : null}
            {action ? <div className="pt-2">{action}</div> : null}
          </EmptyHeader>
        </Empty>
      </TableCell>
    </TableRow>
  )
}

export function statusBadge(status?: string | boolean, t?: TFunction) {
  const value = String(status ?? "unknown")
  let variant: "success" | "warning" | "danger" | "outline" | "secondary" = "secondary"
  let dotClass = "bg-muted-foreground/70"
  if (["ok", "true", "running"].includes(value)) { variant = "success"; dotClass = "bg-[hsl(var(--success))]" }
  else if (["starting", "external", "warning"].includes(value)) { variant = "warning"; dotClass = "bg-[hsl(var(--warning))]" }
  else if (["failed", "false", "error"].includes(value)) { variant = "danger"; dotClass = "bg-[hsl(var(--destructive))]" }
  else variant = "outline"
  const label = t ? localizeStatus(t, value) : value
  return <Badge variant={variant}><span className={cn("size-1.5 shrink-0 rounded-full", dotClass)} aria-hidden="true" />{label}</Badge>
}

export function Metric({ title, value, hint, badge, icon, tone = "default" }: { title: string; value: string; hint?: string; badge?: JSX.Element; icon?: ReactNode; tone?: "default" | "success" | "warning" | "danger" }) {
  const valueTone = tone === "warning" ? "text-[hsl(var(--warning))]" : tone === "danger" ? "text-[hsl(var(--destructive))]" : tone === "success" ? "text-[hsl(var(--success))]" : "text-foreground"
  const iconTone = tone === "warning" ? "bg-[hsl(var(--warning)/.12)] text-[hsl(var(--warning))]" : tone === "danger" ? "bg-[hsl(var(--destructive)/.12)] text-[hsl(var(--destructive))]" : tone === "success" ? "bg-[hsl(var(--success)/.12)] text-[hsl(var(--success))]" : "bg-primary/10 text-primary"
  return (
    <Card className="group transition-[border-color,box-shadow] duration-150 hover:border-primary/35 hover:shadow-[var(--shadow-card-hover)]">
      <CardContent className="flex h-full items-start justify-between gap-3 p-[var(--panel-padding)]">
        <div className="min-w-0">
          <div className="text-[12.5px] font-medium text-muted-foreground">{title}</div>
          <div className={cn("mt-2 truncate text-[28px] font-semibold leading-tight tracking-tight tabular-nums", valueTone)}>{value}</div>
          {hint && <div className="mt-1.5 text-[12px] text-muted-foreground">{hint}</div>}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-2">
          {icon && <div className={cn("flex size-9 items-center justify-center rounded-[var(--radius-control)] border border-border/60 transition-transform duration-150 group-hover:scale-105", iconTone)}>{icon}</div>}
          {badge}
        </div>
      </CardContent>
    </Card>
  )
}
