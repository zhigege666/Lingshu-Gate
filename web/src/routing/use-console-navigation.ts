import { useMemo } from "react"
import type { Locale, TFunction } from "@/i18n"
import { navigationCopy, type NavigationSectionKey } from "@/i18n/namespaces/navigation"
import {
  CONSOLE_ROUTES,
  CONSOLE_SECTION_ORDER,
  type ConsoleRouteDefinition,
  type ConsoleView,
} from "@/routing/console-routes"

type ConsoleNavItem = Omit<ConsoleRouteDefinition, "label"> & { label: string; keywords: string[] }
type ConsoleMenuEntry = { label: string; pages: ConsoleNavItem[] }
export type ConsoleNavGroup = { section: NavigationSectionKey; title: string; entries: ConsoleMenuEntry[] }

export function useConsoleNavigation(options: {
  locale: Locale
  t: TFunction
  can: (permission: string) => boolean
  authenticated: boolean
  adminSession?: boolean
}) {
  const { locale, t, can, authenticated, adminSession } = options

  return useMemo(() => {
    const copy = navigationCopy(locale)
    const nav = CONSOLE_ROUTES.map<ConsoleNavItem>((route: ConsoleRouteDefinition) => {
      const label = route.label.source === "messages" ? t(route.label.key) : copy.labels[route.label.key]
      const keywords = route.menu && copy.labels[route.menu] !== label ? [copy.labels[route.menu]] : []
      // 旧页面名仍可搜到原有客户端授权入口。
      if (route.id === "myConnections") keywords.push(copy.labels.tokens)
      return { ...route, label, keywords }
    })
    const navById = Object.fromEntries(nav.map((item) => [item.id, item])) as Record<ConsoleView, ConsoleNavItem>
    const canAccessView = (item: ConsoleNavItem | undefined) => Boolean(
      item && can(item.permission) && (!item.requiresAuthentication || authenticated) && (!item.requiresAdminSession || adminSession),
    )
    const navGroups = CONSOLE_SECTION_ORDER.map<ConsoleNavGroup>((section) => {
      const entries = new Map<string, ConsoleMenuEntry>()
      for (const page of nav) {
        if (page.section !== section || page.hidden || !canAccessView(page)) continue
        const key = page.menu ?? page.id
        const existing = entries.get(key)
        if (existing) existing.pages.push(page)
        else entries.set(key, { label: page.menu ? copy.labels[page.menu] : page.label, pages: [page] })
      }
      return { section, title: copy.sections[section], entries: [...entries.values()] }
    }).filter((group) => group.entries.length > 0)

    return { navById, navGroups, canAccessView }
  }, [authenticated, adminSession, can, locale, t])
}
