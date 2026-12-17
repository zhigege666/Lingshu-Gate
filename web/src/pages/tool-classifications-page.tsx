import { FilterRadio } from "@/components/filter-radio"
import { classificationChangeReason } from "@/features/classification-change"
import "./tool-classifications-page.css"
import { useRemainingViewport } from "@/components/use-remaining-viewport"
import { ListPagination, ListViewport, useListPage } from "@/components/list-pagination"
import { usePageRefresh } from "@/components/page-refresh"
import { useEffect, useMemo, useRef, useState } from "react"
import { CheckCheck, ListChecks, ScanSearch } from "lucide-react"
import { api, type ToolClassification } from "@/api/client"
import { ActionMenu, ActionMenuItem } from "@/components/action-menu"
import { useConfirm } from "@/components/confirm-dialog"
import { FormDialog } from "@/components/form-dialog"
import { useDraftCloseGuard } from "@/components/use-draft-close-guard"
import { JsonPanel } from "@/components/json-panel"
import { PageHeader, PageToolbar } from "@/components/page-shell"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Textarea } from "@/components/ui/textarea"
import { Toaster, type ToastState } from "@/components/ui/toast"
import type { Locale, TFunction } from "@/i18n"
import { TableEmptyRow } from "@/pages/page-utils"
import { ServiceOriginFilter } from "@/components/service-origin-filter"
import { isRemoteService, matchesOrigin, originSearch, serviceLabel, type OriginFilter } from "@/features/service-origin"
import { builtinOriginBadge, classificationOriginName, classificationServerOriginName, classificationServerRegistrySource } from "@/features/tool-origin"

const copy = {
  "zh-CN": {
    title: "工具读写分类",
    help: "分类说明",
    description: "先读取 MCP 工具标注并运行内部规则，最后由人工确认发布。只有已发布的只读或读写分类才进入运行时授权。",
    pending: "待审核",
    published: "已发布",
    stale: "已失效",
    unknown: "待判定",
    server: "来源",
    tool: "工具",
    suggestion: "机器建议",
    effective: "最终分类",
    confidence: "置信度",
    evidence: "证据",
    flags: "风险标记",
    source: "来源",
    analyzeRules: "运行规则分析",
    batchClassify: "批量设置",
    batchDescription: "为所选工具统一设置最终分类。每条工具已有的“会改变系统状态”和“可安全重试”标记保持不变；已发布工具更新后会回到待发布状态。",
    batchAccess: "批量分类结果",
    batchNote: "批量审核说明",
    batchNotePlaceholder: "可选：记录本次批量判断的依据",
    batchPendingHint: "选择“待判定”会把工具退回人工审核，退回后不能发布。",
    applyBatch: "应用到所选工具",
    batchSaved: "已批量更新",
    batchFailed: "条更新失败，请重试",
    saving: "正在保存…",
    reviewPublish: "审核并发布",
    confirmSelected: "批量确认",
    confirmDescription: "逐条保留每个工具已保存的人工读写结论；没有人工结论时，采纳该工具的规则建议。确认后仍需单独发布才会生效。",
    confirmSaved: "已批量确认",
    confirmSkipped: "条仍待判定，已保留选择",
    confirmAvailable: "可批量确认",
    confirmedPending: "待发布",
    needsConfirmation: "待确认",
    selectVisible: "选择本页工具",
    publishSelected: "发布所选",
    publishConfirm: "发布后会立即进入 REST 与 MCP Gateway 的运行时授权判断。请确认人工分类与风险标记已经复核。",
    edit: "人工确认",
    note: "审核说明",
    destructive: "会改变系统状态",
    idempotent: "可安全重试",
    saveDecision: "保存人工判断",
    saveAndPublish: "保存并发布",
    allServers: "全部 MCP 服务",
    allStatuses: "全部状态",
    search: "搜索来源或工具",
    noData: "暂无工具分类",
    selectHint: "可先批量设置或按各自机器建议批量确认，再单独发布；工具移除/重现、安全边界字段变动或风险升级（如只读升级为读写或破坏性）时会自动标记为已失效并停止授权，常规描述与参数结构演进将保留已发布分类。",
    filterSource: "按 MCP 服务筛选",
    filterStatus: "按显示状态筛选",
    selectRow: "选择工具",
    selectionReady: "勾选工具后可批量分类或发布已确认记录",
    selectionActions: "所选工具操作",
    clearSelection: "取消选择",
    sourceMcp: "下游 MCP",
    sourceUnknown: "来源未确认",
    readAccess: "只读",
    writeAccess: "读写",
    sourceRule: "内部规则",
    sourceAnnotation: "MCP 标注",
    sourceManual: "人工判断",
    sourceNode: "来源节点已审核",
    sourceManaged: "来源节点维护",
    noRiskFlag: "无",
    step1: "MCP 元数据",
    step2: "规则预判",
    step3: "人工确认",
    step4: "发布生效",
  },
  "en-US": {
    title: "Tool Read/Write Classification",
    help: "Classification help",
    description: "Start with MCP annotations and local rules, then publish a human-reviewed decision. Only published read/write results enter enforcement.",
    pending: "Pending",
    published: "Published",
    stale: "Stale",
    unknown: "Unknown",
    server: "MCP Server",
    tool: "Tool",
    suggestion: "Suggestion",
    effective: "Effective",
    confidence: "Confidence",
    evidence: "Evidence",
    flags: "Risk flags",
    source: "Source",
    analyzeRules: "Run rule analysis",
    batchClassify: "Batch set",
    batchDescription: "Apply one effective classification to the selected tools while preserving each tool's destructive and idempotent flags. Updated published tools return to pending.",
    batchAccess: "Batch classification",
    batchNote: "Batch review note",
    batchNotePlaceholder: "Optional: record the rationale for this batch decision",
    batchPendingHint: "Choosing Unknown returns tools to human review and prevents publishing.",
    applyBatch: "Apply to selected tools",
    batchSaved: "Batch updated",
    batchFailed: "updates failed; retry them",
    saving: "Saving…",
    reviewPublish: "Review and publish",
    confirmSelected: "Confirm selected",
    confirmDescription: "Keep each tool's saved human decision; when none exists, adopt that tool's rule suggestion. Confirmation stays pending until you publish it separately.",
    confirmSaved: "Batch confirmed",
    confirmSkipped: "still need a decision and remain selected",
    confirmAvailable: "Ready to confirm",
    confirmedPending: "Pending publish",
    needsConfirmation: "Needs confirmation",
    selectVisible: "Select tools on this page",
    publishSelected: "Publish selected",
    publishConfirm: "Publishing immediately affects REST and MCP Gateway enforcement. Confirm the human classification and risk flags first.",
    edit: "Human review",
    note: "Review note",
    destructive: "Changes system state",
    idempotent: "Safe to retry",
    saveDecision: "Save decision",
    saveAndPublish: "Save & publish",
    allServers: "All MCP services",
    allStatuses: "All statuses",
    search: "Search source or tool",
    noData: "No tool classifications",
    selectHint: "Batch-set a decision or confirm each tool's own machine suggestion, then publish separately. Classifications turn stale and block access when a tool is removed/reappears, security-boundary fields change, or risk escalates; routine description and schema updates preserve published access.",
    filterSource: "Filter by MCP service",
    filterStatus: "Filter by displayed status",
    selectRow: "Select tool",
    selectionReady: "Select tools to classify in bulk or publish reviewed records",
    selectionActions: "Selected tool actions",
    clearSelection: "Clear selection",
    sourceMcp: "Downstream MCP",
    sourceUnknown: "Origin unavailable",
    readAccess: "Read",
    writeAccess: "Read + write",
    sourceRule: "Local rule",
    sourceAnnotation: "MCP annotation",
    sourceManual: "Human decision",
    sourceNode: "Reviewed on source node",
    sourceManaged: "Managed on source node",
    noRiskFlag: "None",
    step1: "MCP metadata",
    step2: "Rule suggestion",
    step3: "Human confirmation",
    step4: "Publish",
  },
} satisfies Record<Locale, Record<string, string>>

const CONFIRM_BATCH_SIZE = 500
type ClassificationViewStatus = "__all" | "needs_confirmation" | "confirmed_pending" | "stale" | "published"

// 互联服务只展示来源节点发布的审核结论。逐行选择、跨页全选和批处理共用这一限制。
export function canReviewClassification(item: ToolClassification) {
  return !isRemoteService(item, item.server_id)
}

export function ToolClassificationsPage({ locale, t }: { locale: Locale; t: TFunction }) {
  const workspace = useRemainingViewport()
  const c = copy[locale]
  const [items, setItems] = useState<ToolClassification[]>([])
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [serverFilter, setServerFilter] = useState("__all")
  const [origin, setOrigin] = useState<OriginFilter>("all")
  const [statusFilter, setStatusFilter] = useState<ClassificationViewStatus>("__all")
  const [query, setQuery] = useState("")
  const [editing, setEditing] = useState<ToolClassification | null>(null)
  const [batchOpen, setBatchOpen] = useState(false)
  const [batchAccess, setBatchAccess] = useState<"read" | "write" | "unknown">("read")
  const [batchNote, setBatchNote] = useState("")
  const [batchItems, setBatchItems] = useState<ToolClassification[]>([])
  const [reviewInitial, setReviewInitial] = useState("")
  const [access, setAccess] = useState<"read" | "write" | "unknown">("unknown")
  const [destructive, setDestructive] = useState(false)
  const [idempotent, setIdempotent] = useState(false)
  const [note, setNote] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const { confirm, confirmDialog } = useConfirm(t)
  const submitting = useRef(false)
  const requestGen = useRef(0)
  const reviewTrigger = useRef<HTMLButtonElement | null>(null)
  const batchTrigger = useRef<HTMLButtonElement | null>(null)
  const closeBatch = useDraftCloseGuard({
    dirty: batchOpen && (batchAccess !== "read" || batchNote !== ""), pending: busy, locale, confirm,
    onClose: () => { setBatchOpen(false); setBatchItems([]); setFormError(null) },
  })
  const closeReview = useDraftCloseGuard({
    dirty: editing !== null && JSON.stringify({ access, destructive, idempotent, note }) !== reviewInitial,
    pending: busy, locale, confirm,
    onClose: () => { setEditing(null); setFormError(null) },
  })

  const showOrigin = origin !== "all" || items.some(item => !canReviewClassification(item))
  const scopedItems = useMemo(() => items.filter(item => matchesOrigin(origin, item, item.server_id)), [items, origin])
  const serverOrigins = useMemo(() => new Map(scopedItems.map(item => [item.server_id, item])), [scopedItems])
  const servers = useMemo(() => [...serverOrigins.keys()].sort(), [serverOrigins])
  const readOnlyView = origin === "remote" || isRemoteService(serverOrigins.get(serverFilter), serverFilter)
    || (scopedItems.length > 0 && !scopedItems.some(canReviewClassification))
  const visibleItems = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return scopedItems.filter((item) => {
      if (serverFilter !== "__all" && item.server_id !== serverFilter) return false
      if (statusFilter !== "__all" && classificationViewStatus(item) !== statusFilter) return false
      return !needle || `${sourceDisplayName(item, locale)} ${item.server_id} ${item.tool_id} ${item.tool_name} ${originSearch(item)}`.toLowerCase().includes(needle)
    }).sort((a, b) => classificationOrder(a) - classificationOrder(b) || a.server_id.localeCompare(b.server_id) || a.tool_id.localeCompare(b.tool_id))
  }, [scopedItems, query, serverFilter, statusFilter, locale])
  const paging = useListPage(visibleItems, JSON.stringify([query, origin, serverFilter, statusFilter]))
  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds])
  const selectedItems = useMemo(
    () => items.filter((item) => canReviewClassification(item) && selectedIdSet.has(item.id)),
    [items, selectedIdSet],
  )
  const publishableSelectedItems = useMemo(
    () => selectedItems.filter((item) => item.status !== "published" && item.effective_access !== "unknown"),
    [selectedItems],
  )
  const confirmableSelectedItems = useMemo(
    () => selectedItems.filter((item) => (
      item.status !== "published"
      && (item.effective_access !== "unknown" || item.suggested_access !== "unknown")
    )),
    [selectedItems],
  )
  const unknownSelectedItems = useMemo(
    () => selectedItems.filter((item) => (
      item.status !== "published"
      && item.effective_access === "unknown"
      && item.suggested_access === "unknown"
    )),
    [selectedItems],
  )
  const publishedSelectedCount = selectedItems.filter((item) => item.status === "published").length
  const selectableVisibleItems = paging.items.filter(canReviewClassification)
  const selectedVisibleCount = selectableVisibleItems.filter((item) => selectedIdSet.has(item.id)).length
  const allVisibleSelected = selectableVisibleItems.length > 0 && selectedVisibleCount === selectableVisibleItems.length
  const someVisibleSelected = selectedVisibleCount > 0 && !allVisibleSelected

  usePageRefresh(load, busy || batchOpen || editing !== null)
  useEffect(() => { void load() }, [])

  async function load() {
    const gen = ++requestGen.current
    setBusy(true)
    setError(null)
    try {
      const classificationResult = await api.toolClassifications()
      if (gen !== requestGen.current) return
      setItems(classificationResult.classifications)
      setSelectedIds((current) => current.filter((id) => classificationResult.classifications.some((item) => item.id === id && canReviewClassification(item))))
    } catch (err) {
      if (gen === requestGen.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (gen === requestGen.current) setBusy(false)
    }
  }

  async function analyze() {
    if (readOnlyView || busy) return
    const gen = ++requestGen.current
    setBusy(true)
    setError(null)
    try {
      const result = await api.analyzeToolClassifications({
        server_id: serverFilter === "__all" ? null : serverFilter,
      })
      if (gen !== requestGen.current) return
      setItems(result.classifications)
      setSelectedIds((current) => current.filter((id) => result.classifications.some((item) => item.id === id)))
      setMessage(c.analyzeRules)
    } catch (err) {
      if (gen === requestGen.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (gen === requestGen.current) setBusy(false)
    }
  }

  function openReview(item: ToolClassification, trigger: HTMLButtonElement) {
    if (busy || !canReviewClassification(item)) return
    reviewTrigger.current = trigger
    const nextAccess = item.effective_access !== "unknown" ? item.effective_access : item.suggested_access
    setEditing(item)
    setAccess(nextAccess)
    setDestructive(item.destructive)
    setIdempotent(item.idempotent)
    setNote("")
    setFormError(null)
    setReviewInitial(JSON.stringify({ access: nextAccess, destructive: item.destructive, idempotent: item.idempotent, note: "" }))
  }

  async function saveReview(publishNow = false) {
    if (!editing || busy || submitting.current || access === "unknown") return
    const target = editing
    const payload = { access, destructive, idempotent, note }
    submitting.current = true
    if (publishNow) {
      const confirmed = await confirm({
        title: `${c.saveAndPublish}: ${target.tool_name}`,
        description: c.publishConfirm,
        details: <ul className="space-y-2 text-sm"><li><strong>{target.tool_name}</strong> · {target.server_id} · {access === "write" ? c.writeAccess : c.readAccess}{destructive ? ` · ${c.destructive}` : ""}</li></ul>,
      })
      if (!confirmed) {
        submitting.current = false
        return
      }
    }
    setBusy(true)
    setFormError(null)
    try {
      await api.updateToolClassification(target.server_id, target.tool_id, payload)
      if (publishNow) {
        try {
          const pubResp = await api.publishToolClassifications({ server_id: target.server_id, tool_ids: [target.tool_id] })
          const ok = pubResp.classifications.some(item => item.server_id === target.server_id && item.tool_id === target.tool_id && item.status === "published" && item.effective_access === access)
          if (!ok) {
            setEditing(null)
            await load()
            setError(locale === "zh-CN" ? `已保存 ${target.tool_id}（待发布），但发布确认未能完成，请在列表核对后手动发布。` : `Saved ${target.tool_id} (pending publish), but publish confirmation failed. Review and publish from the list.`)
            return
          }
          setMessage(`${c.published}: ${target.tool_id}`)
        } catch (pubErr) {
          setEditing(null)
          await load()
          setError(`${locale === "zh-CN" ? `已保存 ${target.tool_id}（待发布），但发布失败：` : `Saved ${target.tool_id} (pending publish), but publish failed: `}${pubErr instanceof Error ? pubErr.message : String(pubErr)}`)
          return
        }
      } else {
        setMessage(`${t("saved")}: ${target.tool_id}`)
      }
      setEditing(null)
      await load()
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  function openBatchReview() {
    if (!selectedItems.length || busy) return
    setBatchAccess("read")
    setBatchNote("")
    setBatchItems(selectedItems.map(item => ({ ...item })))
    setFormError(null)
    setBatchOpen(true)
  }

  async function applyBatchReview() {
    if (!batchItems.length || busy || submitting.current) return
    const targets = batchItems
    const decision = { access: batchAccess, note: batchNote }
    submitting.current = true
    setBusy(true)
    setFormError(null)
    try {
      // 限制并发写入数量，避免大批量工具同时更新 SQLite 产生写锁竞争。
      const failed: ToolClassification[] = []
      const failureDetails: string[] = []
      const savedIds = new Set<string>()
      for (let index = 0; index < targets.length; index += 6) {
        const batch = targets.slice(index, index + 6)
        const results = await Promise.allSettled(batch.map((item) => api.updateToolClassification(
          item.server_id,
          item.tool_id,
          {
            access: decision.access,
            destructive: item.destructive,
            idempotent: item.idempotent,
            note: decision.note,
          },
        )))
        results.forEach((result, position) => {
          if (result.status === "rejected") {
            failed.push(batch[position])
            if (failureDetails.length < 3) failureDetails.push(`${batch[position].tool_id}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`)
          }
          else savedIds.add(batch[position].id)
        })
      }
      setSelectedIds(current => current.filter(id => !savedIds.has(id)))
      setBatchItems(failed)
      if (!failed.length) setBatchOpen(false)
      await load()
      if (failed.length > 0) {
        setFormError(`${c.batchSaved}: ${savedIds.size}；${failed.length} ${c.batchFailed}。${failureDetails.join("; ")}`)
      } else {
        setMessage(`${c.batchSaved}: ${targets.length}`)
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  async function confirmSelected(publishNow = false) {
    if (busy || submitting.current) return
    const selected = confirmableSelectedItems
    if (!selected.length) return
    const selectedSnapshotIds = new Set(selectedItems.map((item) => item.id))
    const batchCount = Math.ceil(selected.length / CONFIRM_BATCH_SIZE)
    const selectionDetail = locale === "zh-CN"
      ? `本次可确认 ${selected.length} 条；${unknownSelectedItems.length} 条仍待判定，${publishedSelectedCount} 条已发布不处理。`
      : `${selected.length} can be confirmed; ${unknownSelectedItems.length} still need a decision and ${publishedSelectedCount} published items will not change.`
    const batchDetail = batchCount > 1
      ? locale === "zh-CN"
        ? `系统会自动拆成 ${batchCount} 批，每批最多 ${CONFIRM_BATCH_SIZE} 条并保持批内原子性；若后续批次冲突，已完成批次保留，其余选择会刷新。`
        : `The system will process ${batchCount} batches of up to ${CONFIRM_BATCH_SIZE}, atomically within each batch. If a later batch conflicts, completed batches remain confirmed and the rest refresh.`
      : ""
    submitting.current = true
    if (!(await confirm({
      title: `${publishNow ? c.reviewPublish : c.confirmSelected} (${selected.length})`,
      description: `${publishNow ? c.publishConfirm : c.confirmDescription} ${selectionDetail} ${batchDetail}`.trim(),
      details: publishNow ? <ul className="space-y-2 text-sm">{selected.map(item => <li key={item.id}><strong>{item.tool_name}</strong> · {item.server_id} · {item.effective_access === "write" || (item.effective_access === "unknown" && item.suggested_access === "write") ? c.writeAccess : c.readAccess}{item.destructive ? ` · ${c.destructive}` : ""}</li>)}</ul> : undefined,
    }))) { submitting.current = false; return }

    setBusy(true)
    setError(null)
    const confirmedIds = new Set<string>()
    try {
      const remainingIds = new Set(unknownSelectedItems.map((item) => item.id))
      let confirmedCount = 0
      for (let index = 0; index < selected.length; index += CONFIRM_BATCH_SIZE) {
        const batch = selected.slice(index, index + CONFIRM_BATCH_SIZE)
        const batchItemsByKey = new Map(batch.map((item) => [`${item.server_id}\u0000${item.tool_id}`, item]))
        const result = await api.confirmToolClassifications({
          ...(publishNow ? { publish: true } : {}),
          items: batch.map((item) => ({
            server_id: item.server_id,
            tool_id: item.tool_id,
            expected_fingerprint: item.fingerprint,
          })),
        })
        confirmedCount += result.confirmed_count
        for (const item of result.confirmed) confirmedIds.add(item.id)
        for (const skipped of result.skipped) {
          const item = batchItemsByKey.get(`${skipped.server_id}\u0000${skipped.tool_id}`)
          if (!item) continue
          if (skipped.reason === "unknown") remainingIds.add(item.id)
          if (skipped.reason === "published") confirmedIds.add(item.id)
        }
      }
      setSelectedIds((current) => current.filter((id) => (
        !selectedSnapshotIds.has(id) || remainingIds.has(id)
      )))
      await load()
      const remainingCount = remainingIds.size
      setMessage(remainingCount > 0
        ? `${publishNow ? c.published : c.confirmSaved}: ${confirmedCount}；${remainingCount} ${c.confirmSkipped}`
        : `${publishNow ? c.published : c.confirmSaved}: ${confirmedCount}`)
    } catch (err) {
      // 指纹冲突时刷新最新分类；已成功批次不再保留选择，其余工具可直接重新确认。
      setSelectedIds((current) => current.filter((id) => !confirmedIds.has(id)))
      let refreshed = false
      try {
        const classificationResult = await api.toolClassifications()
        setItems(classificationResult.classifications)
        setSelectedIds((current) => current.filter((id) => (
          !confirmedIds.has(id)
          && classificationResult.classifications.some((item) => item.id === id && canReviewClassification(item))
        )))
        refreshed = true
      } catch {
        // 原始批量确认错误优先展示；刷新失败时明确要求人工刷新，避免误报已拿到新 fingerprint。
      }
      const detail = err instanceof Error ? err.message : String(err)
      setError(refreshed
        ? locale === "zh-CN"
          ? `批量确认未全部完成，已刷新最新工具数据；未处理项仍保持选择。${detail}`
          : `Batch confirmation did not finish. Tool data was refreshed and unprocessed items remain selected. ${detail}`
        : locale === "zh-CN"
          ? `批量确认未全部完成，且最新工具数据刷新失败；未处理项仍保持选择，请先手动刷新再重试。${detail}`
          : `Batch confirmation did not finish and tool data could not be refreshed. Unprocessed items remain selected; refresh manually before retrying. ${detail}`)
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  async function publish() {
    if (busy || submitting.current) return
    const selected = [...publishableSelectedItems]
    if (!selected.length) return
    const selectionSnapshot = [...selectedItems]
    submitting.current = true
    try {
      if (!(await confirm({
        title: `${c.publishSelected} (${selected.length})`,
        description: c.publishConfirm,
        details: <ul className="space-y-2 text-sm">{selected.map(item => <li key={item.id} className="break-words"><strong>{item.tool_name}</strong> · {item.server_id} · {item.effective_access === "write" ? c.writeAccess : c.readAccess}{item.destructive ? ` · ${c.destructive}` : ""}</li>)}</ul>,
      }))) return
      setBusy(true)
      setError(null)
      setMessage(null)
      const result = await publishClassificationBatches(selected, api.publishToolClassifications)
      const confirmed = new Map(result.published.map(item => [item.id, item]))
      // Successful response records remain visible even when the following
      // refresh fails. A failed write is never replayed automatically.
      setItems(current => current.map(item => confirmed.get(item.id) || item))
      let refreshed: ToolClassification[] | null = null
      let refreshError: string | null = null
      try {
        const response = await api.toolClassifications()
        refreshed = response.classifications
        setItems(refreshed)
      } catch (cause) {
        refreshError = cause instanceof Error ? cause.message : String(cause)
      }
      const completed = publishedSelectionIds(selected, refreshed ?? result.published)
      setSelectedIds(current => current.filter(id => !completed.has(id)))
      const remaining = selectionSnapshot.filter(item => !completed.has(item.id)).length
      const unfinished = selected.length - completed.size
      const summary = locale === "zh-CN"
        ? `已发布 ${completed.size} 项；${remaining} 项保留选择。`
        : `${completed.size} published; ${remaining} ${remaining === 1 ? "item remains" : "items remain"} selected.`
      if (result.error || unfinished || refreshError) {
        const recovery = refreshError
          ? locale === "zh-CN" ? "最新状态刷新失败；请先刷新核对，再重试未完成项。" : "Latest status could not be refreshed. Refresh and review the unfinished items before retrying."
          : locale === "zh-CN" ? "已刷新最新状态，请核对仍保留选择的项目。" : "Latest status was refreshed. Review the items that remain selected."
        setError([summary, recovery, result.error, refreshError].filter(Boolean).join(" "))
      } else {
        setMessage(summary)
      }
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  function toggleSelected(item: ToolClassification, checked: boolean) {
    if (!canReviewClassification(item)) return
    setSelectedIds((current) => checked ? [...new Set([...current, item.id])] : current.filter((id) => id !== item.id))
  }

  function toggleVisibleSelected(checked: boolean) {
    const visibleIds = selectableVisibleItems.map((item) => item.id)
    setSelectedIds((current) => checked
      ? [...new Set([...current, ...visibleIds])]
      : current.filter((id) => !visibleIds.includes(id)))
  }

  // 筛选不会清空选择；明确提示视图外的已选项，避免用户误判批量操作范围。
  const hiddenSelectedCount = selectedItems.length - selectedVisibleCount
  const selectionSummary = locale === "zh-CN"
    ? `已选 ${selectedItems.length} 项${hiddenSelectedCount > 0 ? `，其中 ${hiddenSelectedCount} 项不在当前页中（跨页保留选择）` : ""}`
    : `${selectedItems.length} selected${hiddenSelectedCount > 0 ? `, including ${hiddenSelectedCount} outside this page (selection is retained across pages)` : ""}`
  const scopedStatusCounts = useMemo(() => {
    const counts = { needs_confirmation: 0, confirmed_pending: 0, stale: 0, published: 0 }
    for (const item of scopedItems) {
      if (serverFilter !== "__all" && item.server_id !== serverFilter) continue
      counts[classificationViewStatus(item)] += 1
    }
    return counts
  }, [scopedItems, serverFilter])
  const visibleConfirmableIds = useMemo(
    () => visibleItems
      .filter((item) => canReviewClassification(item) && item.status !== "published" && (item.effective_access !== "unknown" || item.suggested_access !== "unknown"))
      .map((item) => item.id),
    [visibleItems],
  )
  const toast: ToastState = message ? { message, tone: "success" } : null

  return (
    <div ref={workspace} className="tool-review-workspace flex flex-col gap-4">
      <PageHeader closeLabel={t("close")} title={c.title} description={c.description} helpLabel={t("pageHelp")}
        helpContent={<>
          <ol className="list-inside list-decimal space-y-1">{[c.step1, c.step2, c.step3, c.step4].map((step) => <li key={step}>{step}</li>)}</ol>
          <p>{c.selectionReady}</p>
          <p className="text-muted-foreground">{c.selectHint}</p>
        </>}
        toolbar={<PageToolbar query={query} onQueryChange={setQuery} placeholder={c.search} resultCount={visibleItems.length} resultLabel={c.tool} clearLabel={t("clearSearch")} resetFilters={{ label: t("resetFilters"), disabled: !query && origin === "all" && serverFilter === "__all" && statusFilter === "__all", onReset: () => { setQuery(""); setOrigin("all"); setServerFilter("__all"); setStatusFilter("__all") } }}>
            {showOrigin && <ServiceOriginFilter zh={locale === "zh-CN"} value={origin} onChange={value => {
              setOrigin(value)
              if (!matchesOrigin(value, serverOrigins.get(serverFilter), serverFilter)) setServerFilter("__all")
            }} />}
            <Select value={serverFilter} onValueChange={setServerFilter}><SelectTrigger aria-label={c.filterSource} className="tool-review-source-filter"><SelectValue /></SelectTrigger><SelectContent className="tool-review-source-options"><SelectItem value="__all">{c.allServers}</SelectItem>{servers.map((server) => {
              const name = classificationServerOriginName(items, server, locale)
              const source = serverOrigins.get(server)
              const label = serviceLabel(server, name || source?.origin_server_id, source, locale === "zh-CN")
              return <SelectItem key={server} value={server} textValue={label}><span className="tool-review-source-label"><span className="tool-review-source-name" title={label}>{label}</span><SourceBadge registrySource={classificationServerRegistrySource(items, server)} locale={locale} labels={c} /></span></SelectItem>
            })}</SelectContent></Select>
            <FilterRadio label={t("status")} value={statusFilter} onChange={value => setStatusFilter(value as ClassificationViewStatus)} options={[{value:"__all",label:t("all")},{value:"needs_confirmation",label:c.needsConfirmation},{value:"confirmed_pending",label:c.confirmedPending},{value:"published",label:c.published},{value:"stale",label:c.stale}]} />
        </PageToolbar>}
        actions={<>
          {!readOnlyView && <Button variant="outline" onClick={() => void analyze()} disabled={busy}><ScanSearch />{c.analyzeRules}</Button>}
        </>}
      />
      {error && <Alert variant="destructive" role="alert"><AlertDescription className="flex flex-wrap items-center justify-between gap-2"><span>{error}</span><Button size="sm" variant="outline" disabled={busy} onClick={() => void load()}>{t("retry")}</Button></AlertDescription></Alert>}
      <Card className="tool-review-card">
        <div className="tool-review-content flex flex-col gap-3 p-3 md:p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              {([
                ["needs_confirmation", c.needsConfirmation, scopedStatusCounts.needs_confirmation, "warning"],
                ["confirmed_pending", c.confirmedPending, scopedStatusCounts.confirmed_pending, "outline"],
                ["stale", c.stale, scopedStatusCounts.stale, "danger"],
                ["published", c.published, scopedStatusCounts.published, "success"],
              ] as const).map(([key, label, count, tone]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={statusFilter === key}
                  onClick={() => setStatusFilter(current => current === key ? "__all" : key)}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 transition-colors ${statusFilter === key ? "border-primary/40 bg-primary/10 text-foreground" : "border-border/70 bg-muted/30 text-muted-foreground hover:text-foreground"}`}
                >
                  <span>{label}</span>
                  <Badge variant={tone} className="px-1.5 py-0 text-[11px]">{count}</Badge>
                </button>
              ))}
            </div>
            {visibleConfirmableIds.length > 0 && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => setSelectedIds(current => [...new Set([...current, ...visibleConfirmableIds])])}
              >
                {locale === "zh-CN" ? `全选待处理项 (${visibleConfirmableIds.length})` : `Select all actionable (${visibleConfirmableIds.length})`}
              </Button>
            )}
          </div>
          {!readOnlyView && selectedItems.length > 0 && <div role="region" aria-label={c.selectionActions} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/25 bg-primary/10 px-3 py-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <span role="status" className="font-medium">{selectionSummary}</span>
              <Button size="sm" variant="ghost" onClick={() => setSelectedIds([])} disabled={busy}>{c.clearSelection}</Button>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button ref={batchTrigger} className="shrink-0" variant="outline" onClick={openBatchReview} disabled={busy}><ListChecks />{c.batchClassify} ({selectedItems.length})</Button>
              <Button className="shrink-0" onClick={() => void confirmSelected(true)} disabled={busy || confirmableSelectedItems.length === 0}><CheckCheck />{c.reviewPublish} ({confirmableSelectedItems.length})</Button>
              <ActionMenu label={locale === "zh-CN" ? "分步操作" : "Step actions"}>
                <ActionMenuItem onClick={() => void confirmSelected()} disabled={busy || confirmableSelectedItems.length === 0}>{c.confirmSelected} ({confirmableSelectedItems.length})</ActionMenuItem>
                <ActionMenuItem onClick={() => void publish()} disabled={busy || publishableSelectedItems.length === 0}>{c.publishSelected} ({publishableSelectedItems.length})</ActionMenuItem>
              </ActionMenu>
            </div>
          </div>}
          <ListViewport viewport={paging.viewport} label={c.tool}>
            <Table className="tool-review-table">
              <colgroup>{[40, 290, 128, 112, 84, 212, 148, 112].map((width, index) => <col key={index} style={{ width: index === 1 ? undefined : width }} />)}</colgroup>
              <TableHeader><TableRow><TableHead className="w-10">{!readOnlyView && <input ref={(node) => { if (node) node.indeterminate = someVisibleSelected }} className="size-4 accent-primary" type="checkbox" aria-label={c.selectVisible} title={c.selectVisible} checked={allVisibleSelected} disabled={busy || selectableVisibleItems.length === 0} onChange={(event) => toggleVisibleSelected(event.target.checked)} />}</TableHead><TableHead>{c.tool}</TableHead><TableHead>{c.suggestion}</TableHead><TableHead>{c.effective}</TableHead><TableHead>{c.confidence}</TableHead><TableHead>{c.flags}</TableHead><TableHead>{t("status")}</TableHead><TableHead>{t("actions")}</TableHead></TableRow></TableHeader>
              <TableBody>
                {visibleItems.length === 0 ? <TableEmptyRow colSpan={8} title={busy ? t("loadingData") : error ? t("error") : query.trim() || origin !== "all" || serverFilter !== "__all" || statusFilter !== "__all" ? t("noMatchingRecords") : c.noData} /> : paging.items.map((item) => <TableRow key={item.id}>
                  <TableCell>{canReviewClassification(item) && <input className="size-4 accent-primary" type="checkbox" aria-label={`${c.selectRow}: ${item.tool_name}`} title={c.selectRow} checked={selectedIdSet.has(item.id)} disabled={busy} onChange={(event) => toggleSelected(item, event.target.checked)} />}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{item.tool_name}</span><SourceBadge registrySource={item.registry_source} locale={locale} labels={c} /></div>
                    <div className="mt-0.5 max-w-96 truncate text-xs text-foreground/65" title={`${item.server_id}/${item.tool_id}`}>{sourceDisplayName(item, locale)} · {item.tool_id}</div>
                  </TableCell>
                  <TableCell><AccessBadge access={item.suggested_access} labels={c} /><div className="mt-1 text-xs text-foreground/65">{suggestionSourceLabel(item.source, c)}</div></TableCell>
                  <TableCell><AccessBadge access={item.effective_access} labels={c} /></TableCell>
                  <TableCell className="font-mono text-xs">{Math.round(item.confidence * 100)}%</TableCell>
                  <TableCell><div className="flex flex-wrap gap-1">{item.destructive && <Badge variant="danger">{c.destructive}</Badge>}{item.idempotent && <Badge variant="outline">{c.idempotent}</Badge>}{!item.destructive && !item.idempotent && <span className="text-xs text-foreground/65">{c.noRiskFlag}</span>}</div></TableCell>
                  <TableCell><StatusBadge item={item} labels={c} /></TableCell>
                  <TableCell>{canReviewClassification(item) ? <Button className="min-h-9" size="sm" variant="outline" disabled={busy} onClick={event => openReview(item, event.currentTarget)}>{c.edit}</Button> : <span className="text-xs text-muted-foreground">{c.sourceManaged}</span>}</TableCell>
                </TableRow>)}
              </TableBody>
            </Table>
          </ListViewport>
          <ListPagination paging={paging} t={t} />
        </div>
      </Card>

      <FormDialog dirty={batchAccess !== "read" || batchNote !== ""} open={batchOpen} onClose={() => void closeBatch()}
        onCloseAutoFocus={event => {
          const target = batchTrigger.current
          if (target?.isConnected && !target.disabled) { event.preventDefault(); target.focus() }
        }}
        title={`${c.batchClassify} (${batchItems.length})`} description={c.batchDescription}
        closeLabel={t("cancel")} pending={busy} className="max-w-lg" error={formError}
        footer={<><Button variant="outline" onClick={() => void closeBatch()} disabled={busy}>{t("cancel")}</Button><Button onClick={() => void applyBatchReview()} disabled={busy || batchItems.length === 0}>{busy ? c.saving : `${c.applyBatch} (${batchItems.length})`}</Button></>}>
        <div className="gate-form-fields">
          <div className="gate-form-row"><Label className="gate-form-label" htmlFor="classification-batch-access">{c.batchAccess}</Label><div className="gate-form-control"><FilterRadio id="classification-batch-access" label={c.batchAccess} hideLabel value={batchAccess} disabled={busy} onChange={value => setBatchAccess(value as typeof batchAccess)} options={[{ value: "read", label: c.readAccess }, { value: "write", label: c.writeAccess }, { value: "unknown", label: c.unknown }]} aria-describedby={batchAccess === "unknown" ? "classification-batch-access-hint" : undefined} />{batchAccess === "unknown" && <p id="classification-batch-access-hint" className="gate-form-help">{c.batchPendingHint}</p>}</div></div>
          <div className="gate-form-row"><Label className="gate-form-label" htmlFor="classification-batch-note">{c.batchNote}</Label><div className="gate-form-control"><Textarea id="classification-batch-note" className="min-h-24" disabled={busy} value={batchNote} placeholder={c.batchNotePlaceholder} onChange={(event) => setBatchNote(event.target.value)} /></div></div>
        </div>
      </FormDialog>

      <FormDialog dirty={JSON.stringify({ access, destructive, idempotent, note }) !== reviewInitial} open={editing !== null} onClose={() => void closeReview()}
        onCloseAutoFocus={event => {
          const target = reviewTrigger.current
          if (target?.isConnected && !target.disabled) { event.preventDefault(); target.focus() }
        }}
        title={c.edit} description={editing ? `${sourceDisplayName(editing, locale)} · ${editing.tool_id}` : ""}
        closeLabel={t("cancel")} pending={busy} className="max-w-3xl" error={formError}
        footer={<><Button variant="outline" onClick={() => void closeReview()} disabled={busy}>{t("cancel")}</Button><Button variant="secondary" onClick={() => void saveReview(false)} disabled={busy || access === "unknown"}>{busy ? c.saving : c.saveDecision}</Button><Button onClick={() => void saveReview(true)} disabled={busy || access === "unknown"}>{busy ? c.saving : c.saveAndPublish}</Button></>}>
        <div className="gate-form-fields">
          {editing && <div><div className="flex flex-wrap items-center gap-2"><span className="font-medium">{editing.tool_name}</span><SourceBadge registrySource={editing.registry_source} locale={locale} labels={c} /></div><p className="mt-1 break-all font-mono text-xs text-muted-foreground">{editing.server_id}/{editing.tool_id}</p></div>}
          <div className="gate-form-row"><Label className="gate-form-label" htmlFor="classification-review-access">{c.effective}</Label><div className="gate-form-control"><FilterRadio id="classification-review-access" label={c.effective} hideLabel value={access} disabled={busy} onChange={value => setAccess(value as typeof access)} options={[{ value: "read", label: c.readAccess }, { value: "write", label: c.writeAccess }, { value: "unknown", label: c.unknown }]} aria-describedby={access === "unknown" ? "classification-review-access-hint" : undefined} />{access === "unknown" && <p id="classification-review-access-hint" className="gate-form-help">{locale === "zh-CN" ? "请选择只读或读写后再保存。" : "Select Read or Read & write before saving."}</p>}</div></div>
          <div className="gate-form-row"><Label className="gate-form-label" htmlFor="classification-destructive">{c.destructive}</Label><div className="gate-form-control min-h-[var(--control-height)] items-center"><Switch id="classification-destructive" disabled={busy} checked={destructive} onCheckedChange={setDestructive} /></div></div>
          <div className="gate-form-row"><Label className="gate-form-label" htmlFor="classification-idempotent">{c.idempotent}</Label><div className="gate-form-control min-h-[var(--control-height)] items-center"><Switch id="classification-idempotent" disabled={busy} checked={idempotent} onCheckedChange={setIdempotent} /></div></div>
          <div className="gate-form-row"><Label className="gate-form-label" htmlFor="classification-review-note">{c.note}</Label><div className="gate-form-control"><Textarea id="classification-review-note" className="min-h-28" disabled={busy} value={note} onChange={(event) => setNote(event.target.value)} /></div></div>
          <details><summary className="cursor-pointer text-sm font-medium">{c.evidence}</summary><div className="mt-2"><JsonPanel copyLabel={t("copy")} data={editing?.evidence || {}} maxHeight="max-h-80" /></div></details>
        </div>
      </FormDialog>
      {confirmDialog}
      <Toaster toast={toast} onClose={() => setMessage(null)} />
    </div>
  )
}

/** Only a matching published snapshot completes the selected review decision. */
export function publishedSelectionIds(selected: readonly ToolClassification[], records: readonly ToolClassification[]) {
  const byId = new Map(records.map(item => [item.id, item]))
  return new Set(selected.filter(item => {
    const current = byId.get(item.id)
    return current?.status === "published" && current.server_id === item.server_id
      && current.tool_id === item.tool_id && current.fingerprint === item.fingerprint
      && current.effective_access === item.effective_access
  }).map(item => item.id))
}

/** Explicit service batches; retain confirmed work and stop after uncertainty. */
export async function publishClassificationBatches(selected: readonly ToolClassification[], publishBatch: (payload: { server_id: string; tool_ids: string[] }) => Promise<{ classifications: ToolClassification[] }>) {
  const groups = new Map<string, ToolClassification[]>()
  for (const item of selected) {
    if (!canReviewClassification(item)) continue
    const group = groups.get(item.server_id)
    if (group) group.push(item)
    else groups.set(item.server_id, [item])
  }
  const published: ToolClassification[] = []
  for (const [serverId, items] of groups) {
    for (let index = 0; index < items.length; index += CONFIRM_BATCH_SIZE) {
      const batch = items.slice(index, index + CONFIRM_BATCH_SIZE)
      try {
        const response = await publishBatch({ server_id: serverId, tool_ids: batch.map(item => item.tool_id) })
        const completed = publishedSelectionIds(batch, response.classifications)
        published.push(...response.classifications.filter(item => completed.has(item.id)))
        if (completed.size !== batch.length) return { published, error: null }
      } catch (cause) {
        return { published, error: cause instanceof Error ? cause.message : String(cause) }
      }
    }
  }
  return { published, error: null }
}

function AccessBadge({ access, labels }: { access: ToolClassification["effective_access"]; labels: Record<string, string> }) {
  if (access === "write") return <Badge variant="warning">{labels.writeAccess}</Badge>
  if (access === "read") return <Badge variant="success">{labels.readAccess}</Badge>
  return <Badge variant="secondary">{labels.unknown}</Badge>
}

function StatusBadge({ item, labels }: { item: ToolClassification; labels: Record<string, string> }) {
  const status = classificationViewStatus(item)
  if (status === "published") return <Badge variant="success">{labels.published}</Badge>
  if (status === "stale") {
    const zh = labels.stale === "已失效"
    const reason = classificationChangeReason(item, zh)
    return <div><Badge variant="danger">{labels.stale}</Badge><p className="mt-1 text-xs text-muted-foreground">{reason}</p></div>
  }
  if (status === "confirmed_pending") return <Badge variant="outline">{labels.confirmedPending}</Badge>
  return <Badge variant="warning">{labels.needsConfirmation}</Badge>
}

export function classificationViewStatus(item: ToolClassification): Exclude<ClassificationViewStatus, "__all"> {
  if (item.status === "published") return "published"
  if (item.status === "stale") return "stale"
  if (item.effective_access !== "unknown") return "confirmed_pending"
  return "needs_confirmation"
}

function SourceBadge({ registrySource, locale, labels }: { registrySource: ToolClassification["registry_source"]; locale: Locale; labels: Record<string, string> }) {
  if (registrySource === "builtin") return <Badge variant="secondary">{builtinOriginBadge(locale)}</Badge>
  return <Badge variant="outline">{registrySource === "mcp" ? labels.sourceMcp : labels.sourceUnknown}</Badge>
}

function sourceDisplayName(item: ToolClassification, locale: Locale) {
  if (!canReviewClassification(item)) return serviceLabel(item.server_id, item.origin_server_id, item, locale === "zh-CN")
  return classificationOriginName(item, locale) ?? item.server_id
}

function suggestionSourceLabel(source: string, labels: Record<string, string>) {
  if (source === "annotation") return labels.sourceAnnotation
  if (source === "manual") return labels.sourceManual
  if (source === "node_link") return labels.sourceNode
  return labels.sourceRule
}

export function classificationOrder(item: ToolClassification) {
  return { needs_confirmation: 0, confirmed_pending: 1, published: 2, stale: 3 }[classificationViewStatus(item)]
}
