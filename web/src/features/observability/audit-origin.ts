import type { InvocationAudit } from "@/api/client"
import { isRemoteService, originLabel, originSearch, serviceOrigin } from "@/features/service-origin"

// 审计采用调用时保存的节点身份，不能用当前节点目录回填旧记录或将调用方当作服务来源。
export function auditOrigin(audit: Pick<InvocationAudit, "server_id" | "payload">, zh: boolean) {
  const payload = audit.payload
  const origin = serviceOrigin(payload)
  const remote = isRemoteService(origin, audit.server_id)
  const callerId = typeof payload?.caller_node_id === "string" ? payload.caller_node_id : ""
  const callerName = typeof payload?.caller_node_name === "string" ? payload.caller_node_name : ""
  const user = callerId && typeof payload?.caller_user_id === "string" ? payload.caller_user_id : ""
  return {
    remote,
    service: remote ? `${originLabel(origin, audit.server_id, zh)} · ${audit.server_id}` : audit.server_id,
    caller: callerId ? [callerName || callerId, user].filter(Boolean).join(" · ") : "",
    search: [originSearch(origin), callerId, callerName, user].join(" "),
  }
}
