import type { Locale } from "@/i18n"

const NAVIGATION_COPY = {
  "zh-CN": {
    labels: {
      overview: "总览",
      mcpTools: "MCP 与工具",
      membersAccess: "成员与权限",
      connections: "连接管理",
      monitoring: "运行监控",
      toolCatalog: "工具目录",
      skills: "Skills",
      toolTesting: "工具调试",
      healthChecks: "健康检查",
      users: "成员",
      myServers: "我的 MCP",
      myConnections: "客户端授权",
      myInvocations: "我的调用",
      serviceOperations: "MCP 服务",
      serviceConfigurations: "服务配置",
      sharedCredentials: "共享服务凭据",
      projectDelivery: "项目交付",
      connectionInfrastructure: "连接基础设施",
      nodeLinks: "节点互联",
      maintenance: "运行缓存",
      systemSettings: "系统设置",
      roles: "角色与权限",
      grants: "服务与工具授权",
      classifications: "工具审核",
      tokens: "我的授权",
      downstream: "我的服务凭据",
      audit: "调用审计",
    },
    sections: {
      workspace: "工作台",
      manage: "服务与管理",
      ops: "运行",
    },
  },
  "en-US": {
    labels: {
      overview: "Overview",
      mcpTools: "MCP & tools",
      membersAccess: "Members & access",
      connections: "Connection management",
      monitoring: "Monitoring",
      toolCatalog: "Tool catalog",
      skills: "Skills",
      toolTesting: "Tool testing",
      healthChecks: "Health checks",
      users: "Members",
      myServers: "My MCP",
      myConnections: "Client authorizations",
      myInvocations: "My invocations",
      serviceOperations: "MCP services",
      serviceConfigurations: "Service configurations",
      sharedCredentials: "Shared service credentials",
      projectDelivery: "Project delivery",
      connectionInfrastructure: "Connection infrastructure",
      nodeLinks: "Node links",
      maintenance: "Runtime cache",
      systemSettings: "System settings",
      roles: "Roles & permissions",
      grants: "Service & tool access",
      classifications: "Tool review",
      tokens: "My authorizations",
      downstream: "My service credentials",
      audit: "Invocation Audit",
    },
    sections: {
      workspace: "Workspace",
      manage: "Services & administration",
      ops: "Operations",
    },
  },
} as const

export type NavigationLabelKey = keyof (typeof NAVIGATION_COPY)["zh-CN"]["labels"]
export type NavigationSectionKey = keyof (typeof NAVIGATION_COPY)["zh-CN"]["sections"]

export function navigationCopy(locale: Locale) {
  return NAVIGATION_COPY[locale]
}
