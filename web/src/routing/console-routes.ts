import {
  Activity,
  Braces,
  FileKey2,
  Fingerprint,
  Gauge,
  HardDrive,
  Library,
  KeyRound,
  Network,
  Play,
  Rocket,
  ScrollText,
  Server,
  Settings,
  Shield,
  ShieldCheck,
  UploadCloud,
  UserRoundCog,
  Wrench,
  type LucideIcon,
} from "lucide-react"
import type { MessageKey } from "@/i18n"
import type { NavigationLabelKey, NavigationSectionKey } from "@/i18n/namespaces/navigation"

export const CONSOLE_VIEW_IDS = [
  "dashboard",
  "myServers",
  "myConnections",
  "connectionInfrastructure",
  "nodeLinks",
  "myInvocations",
  "configs",
  "servers",
  "builds",
  "credentials",
  "logs",
  "runtimeCache",
  "uploads",
  "systemSettings",
  "accessUsers",
  "accessRoles",
  "accessGrants",
  "toolClassifications",
  "personalTokens",
  "downstreamCredentials",
  "invocationAudit",
  "diagnostics",
  "tools",
  "skills",
  "invoke",
] as const

export type ConsoleView = (typeof CONSOLE_VIEW_IDS)[number]
export type ConsoleRouteLabel =
  | { source: "messages"; key: MessageKey }
  | { source: "navigation"; key: NavigationLabelKey }

export type ConsoleRouteDefinition = {
  id: ConsoleView
  label: ConsoleRouteLabel
  icon: LucideIcon
  permission: string
  section: NavigationSectionKey
  menu?: NavigationLabelKey
  hidden?: boolean
  requiresAuthentication?: boolean
  requiresAdminSession?: boolean
}

const VIEW_SET = new Set<string>(CONSOLE_VIEW_IDS)

export function isConsoleView(value: string): value is ConsoleView {
  return VIEW_SET.has(value)
}

// 同一菜单的路由按声明顺序排列，首个有权访问的页面作为入口。
export const CONSOLE_ROUTES = [
  { id: "dashboard", label: { source: "navigation", key: "overview" }, icon: Gauge, permission: "console.view", section: "workspace" },
  { id: "myServers", label: { source: "navigation", key: "myServers" }, icon: Server, permission: "tools.read", section: "workspace", menu: "mcpTools" },
  { id: "tools", label: { source: "navigation", key: "toolCatalog" }, icon: Wrench, permission: "tools.read", section: "workspace", menu: "mcpTools" },
  { id: "invoke", label: { source: "navigation", key: "toolTesting" }, icon: Play, permission: "tools.read", section: "workspace", menu: "mcpTools" },
  { id: "skills", label: { source: "navigation", key: "skills" }, icon: Library, permission: "skills.manage.self", section: "workspace", requiresAuthentication: true },
  { id: "myConnections", label: { source: "navigation", key: "myConnections" }, icon: Fingerprint, permission: "credentials.manage.self", section: "workspace", requiresAuthentication: true },
  { id: "personalTokens", hidden: true, label: { source: "navigation", key: "tokens" }, icon: KeyRound, permission: "credentials.manage.self", section: "workspace", requiresAuthentication: true },
  { id: "downstreamCredentials", label: { source: "navigation", key: "downstream" }, icon: Fingerprint, permission: "credentials.manage.self", section: "workspace", requiresAuthentication: true },
  { id: "myInvocations", label: { source: "navigation", key: "myInvocations" }, icon: ScrollText, permission: "console.view", section: "workspace", requiresAuthentication: true },

  { id: "servers", label: { source: "navigation", key: "serviceOperations" }, icon: Server, permission: "operations.manage", section: "manage", menu: "serviceOperations" },
  { id: "configs", label: { source: "navigation", key: "serviceConfigurations" }, icon: Braces, permission: "operations.manage", section: "manage", menu: "serviceOperations" },
  { id: "toolClassifications", label: { source: "navigation", key: "classifications" }, icon: FileKey2, permission: "classifications.manage", section: "manage", menu: "serviceOperations" },
  { id: "builds", label: { source: "navigation", key: "projectDelivery" }, icon: Rocket, permission: "operations.manage", section: "manage" },
  { id: "uploads", hidden: true, label: { source: "messages", key: "uploads" }, icon: UploadCloud, permission: "operations.manage", section: "manage" },
  { id: "accessUsers", label: { source: "navigation", key: "users" }, icon: UserRoundCog, permission: "users.manage", section: "manage", menu: "membersAccess" },
  { id: "accessRoles", label: { source: "navigation", key: "roles" }, icon: Shield, permission: "roles.manage", section: "manage", menu: "membersAccess" },
  { id: "accessGrants", label: { source: "navigation", key: "grants" }, icon: ShieldCheck, permission: "grants.manage", section: "manage", menu: "membersAccess" },
  { id: "credentials", label: { source: "navigation", key: "sharedCredentials" }, icon: KeyRound, permission: "credentials.manage.system", section: "manage" },
  { id: "connectionInfrastructure", label: { source: "navigation", key: "connectionInfrastructure" }, icon: Server, permission: "external_connections.manage", section: "manage", menu: "connections" },
  { id: "nodeLinks", label: { source: "navigation", key: "nodeLinks" }, icon: Network, permission: "system_settings.manage", section: "manage", menu: "connections", requiresAuthentication: true, requiresAdminSession: true },
  { id: "systemSettings", label: { source: "navigation", key: "systemSettings" }, icon: Settings, permission: "system_settings.manage", section: "manage" },

  { id: "diagnostics", label: { source: "navigation", key: "healthChecks" }, icon: Activity, permission: "operations.manage", section: "ops", menu: "monitoring" },
  { id: "logs", label: { source: "messages", key: "logs" }, icon: ScrollText, permission: "operations.manage", section: "ops", menu: "monitoring" },
  { id: "runtimeCache", label: { source: "navigation", key: "maintenance" }, icon: HardDrive, permission: "operations.manage", section: "ops", menu: "monitoring" },
  { id: "invocationAudit", label: { source: "navigation", key: "audit" }, icon: ScrollText, permission: "audit.read", section: "ops" },
] as const satisfies readonly ConsoleRouteDefinition[]

export const CONSOLE_SECTION_ORDER: readonly NavigationSectionKey[] = ["workspace", "manage", "ops"]
