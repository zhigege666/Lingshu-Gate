import {
  cloneElement, forwardRef, isValidElement, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState,
  type ComponentPropsWithRef, type ComponentRef, type MouseEvent, type ReactNode, type RefObject,
} from "react"
import {
  ApiOutlined, DownOutlined, GlobalOutlined, LogoutOutlined, MenuFoldOutlined, MenuOutlined,
  MenuUnfoldOutlined, MoonOutlined, ReloadOutlined, SearchOutlined, SunOutlined,
} from "@ant-design/icons"
import { Avatar, Button, Drawer, Dropdown, Menu, Select, Tooltip, type MenuProps } from "antd"
import type { AuthUser } from "@/components/auth-gate"
import { useConsoleDesign } from "@/components/console-design-provider"
import type { ConsoleNavGroup } from "@/routing/use-console-navigation"
import type { ConsoleView } from "@/routing/console-routes"
import { consoleViewHash } from "@/routing/use-console-route"

type Props = {
  view: ConsoleView
  title: string
  user: AuthUser
  version: string
  groups: ConsoleNavGroup[]
  busy: boolean
  onNavigate: (view: ConsoleView) => void
  onSearch: () => void
  onRefresh: () => void
  onLogout: () => void
  children: ReactNode
}

// The dropdown can finish deferred autofocus during its closing animation.
// Keep the original AntD menu's focus behavior scoped to the current open state.
const AccountMenuPopup = forwardRef<{ focus: (options?: FocusOptions) => void }, { open: RefObject<boolean>; children: ReactNode }>(function AccountMenuPopup({ open, children }, ref) {
  const menu = useRef<ComponentRef<typeof Menu>>(null)
  useImperativeHandle(ref, () => ({ focus: (options?: FocusOptions) => {
    if (open.current) menu.current?.focus(options)
  } }), [open])
  return isValidElement<ComponentPropsWithRef<typeof Menu>>(children)
    ? cloneElement(children, { ref: menu })
    : children
})

const RAIL_COLLAPSED_KEY = "lingshu-gate-rail-collapsed"

function readInitialRailCollapsed(): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage.getItem(RAIL_COLLAPSED_KEY) === "true"
  } catch {
    return false
  }
}

export function ConsoleShell({ view, title, user, version, groups, busy, onNavigate, onSearch, onRefresh, onLogout, children }: Props) {
  const { theme, setTheme, locale, setLocale } = useConsoleDesign()
  const [mobileOpen, setMobileOpen] = useState(false)
  const [railCollapsed, setRailCollapsed] = useState(readInitialRailCollapsed)
  const [accountOpen, setAccountOpen] = useState(false)
  const accountMenuOpen = useRef(false)
  const accountTrigger = useRef<HTMLButtonElement>(null)
  const activeNavItem = useRef<HTMLAnchorElement>(null)
  // Popup content is cached while closing, so its props can retain open=true.
  // The owner commits current visibility before any deferred focus callback.
  useLayoutEffect(() => {
    accountMenuOpen.current = accountOpen
    return () => { accountMenuOpen.current = false }
  }, [accountOpen])
  useEffect(() => {
    setAccountOpen(false)
    activeNavItem.current?.scrollIntoView({ block: "nearest" })
    if (view !== "tools") window.scrollTo(0, 0)
  }, [view])
  useEffect(() => {
    if (!accountOpen) return
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== "Escape") return
      event.preventDefault()
      event.stopPropagation()
      setAccountOpen(false)
      accountTrigger.current?.focus()
    }
    document.addEventListener("keydown", closeOnEscape, true)
    return () => document.removeEventListener("keydown", closeOnEscape, true)
  }, [accountOpen])
  const zh = locale === "zh-CN"
  const roleNames: Record<string, string> = zh
    ? { admin: "管理员", operator: "运维人员", viewer: "只读观察者" }
    : { admin: "Administrator", operator: "Operator", viewer: "Viewer" }
  const roles = [...new Set(user.roles.filter(Boolean))]
  if (!roles.length && user.role) roles.push(user.role)
  const roleLabels = roles.map(role => Object.hasOwn(roleNames, role) ? roleNames[role] : role).join(", ")
  const languageOptions = [{ value: "zh-CN", label: "中文" }, { value: "en-US", label: "English" }]
  const activeGroup = groups.find(group => group.entries.some(entry => entry.pages.some(page => page.id === view)))
  const activeEntry = activeGroup?.entries.find(entry => entry.pages.some(page => page.id === view))
  function navigate(next: ConsoleView) {
    // 重选当前页时保留服务、交付记录等深链中的对象。
    if (next !== view) onNavigate(next)
    setMobileOpen(false)
    setAccountOpen(false)
  }
  function routeLink(id: ConsoleView) {
    return {
      href: consoleViewHash(id),
      onClick: (event: MouseEvent<HTMLAnchorElement>) => {
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        navigate(id)
      },
    }
  }
  const mobileItems: MenuProps["items"] = groups.map(group => ({
    type: "group", key: group.section, label: group.title,
    children: group.entries.map(entry => {
      const { id, icon: Icon } = entry.pages[0]
      return { key: id, label: entry.label, icon: <Icon size={16} aria-hidden="true" />, onClick: () => navigate(id) }
    }),
  }))

  function toggleRailCollapsed() {
    setRailCollapsed((prev) => {
      const next = !prev
      try { window.localStorage.setItem(RAIL_COLLAPSED_KEY, String(next)) } catch { /* ignore storage errors */ }
      return next
    })
  }

  return <div className="console-shell" data-rail-collapsed={railCollapsed}>
    <aside className="console-sidebar">
      <a href="#/dashboard" className="console-brand" aria-label={`Lingshu Gate ${version}`}>
        <span className="console-brand-mark"><img src="/lingshu-gate-icon.svg" alt="" /></span>
        <span className="console-brand-label">
          <strong>Lingshu Gate</strong>
          <span className="console-version" title={version}>{version}</span>
        </span>
      </a>
      <nav className="console-rail" data-console-nav="desktop" aria-label={zh ? "主导航" : "Main navigation"}>
        {groups.map(group => (
          <div className="console-nav-group" key={group.section}>
            <div className="console-nav-group-title">{group.title}</div>
            {group.entries.map(entry => {
              const { id, icon: Icon } = entry.pages[0]
              const active = entry === activeEntry
              return <a key={id} ref={active ? activeNavItem : undefined} {...routeLink(id)}
                className="console-rail-item" data-active={active}
                aria-current={active ? (entry.pages.length > 1 ? "location" : "page") : undefined}
                title={entry.label} aria-label={entry.label}>
                <Icon size={16} aria-hidden="true" /><span>{entry.label}</span>
              </a>
            })}
          </div>
        ))}
      </nav>
    </aside>
    <header className="console-header">
      <Button className="console-mobile-menu" type="text" icon={<MenuOutlined />} onClick={() => setMobileOpen(true)} aria-label={zh ? "打开导航" : "Open navigation"} />
      <Tooltip title={railCollapsed ? (zh ? "展开侧栏" : "Expand sidebar") : (zh ? "收起侧栏" : "Collapse sidebar")}>
        <Button className="console-rail-toggle" type="text" icon={railCollapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />} onClick={toggleRailCollapsed} aria-label={railCollapsed ? (zh ? "展开侧栏" : "Expand sidebar") : (zh ? "收起侧栏" : "Collapse sidebar")} aria-pressed={railCollapsed} />
      </Tooltip>
      <a href="#/dashboard" className="console-header-mobile-brand" aria-label={`Lingshu Gate ${version}`}>
        <img src="/lingshu-gate-icon.svg" alt="" />
        <strong>Lingshu Gate</strong>
      </a>
      <div className="console-breadcrumb">
        {activeGroup && <><span className="console-breadcrumb-group">{activeGroup.title}</span><span className="console-breadcrumb-sep" aria-hidden="true">/</span></>}
        <span className="console-context" title={title}>{title}</span>
      </div>
      <div className="console-header-actions">
        <Tooltip title={zh ? "搜索 · Ctrl K" : "Search · Ctrl K"}><Button className="console-search-trigger" type="text" icon={<SearchOutlined />} onClick={onSearch} aria-label={zh ? "搜索" : "Search"}><span>{zh ? "搜索页面或操作" : "Search pages or actions"}</span><kbd aria-hidden="true">Ctrl K</kbd></Button></Tooltip>
        <div className="console-header-utils">
          <Tooltip title={zh ? "刷新当前页面" : "Refresh current page"}><Button className="console-icon-btn" type="text" icon={<ReloadOutlined />} loading={busy} onClick={onRefresh} aria-label={zh ? "刷新当前页面" : "Refresh current page"} /></Tooltip>
          <Select className="console-language" size="small" value={locale} onChange={setLocale} prefix={<GlobalOutlined />} variant="borderless" aria-label={zh ? "语言" : "Language"} options={languageOptions} />
          <Tooltip title={theme === "dark" ? (zh ? "切换浅色" : "Light theme") : (zh ? "切换深色" : "Dark theme")}>
            <Button className="console-icon-btn" type="text" icon={theme === "dark" ? <SunOutlined /> : <MoonOutlined />} onClick={() => setTheme(theme === "dark" ? "light" : "dark")} aria-label={zh ? "切换主题" : "Toggle theme"} />
          </Tooltip>
        </div>
        <Dropdown trigger={["click"]} placement="bottomRight" autoFocus destroyOnHidden open={accountOpen} onOpenChange={setAccountOpen} popupRender={menu => <AccountMenuPopup open={accountMenuOpen}>{menu}</AccountMenuPopup>} classNames={{ root: "console-account-menu" }} menu={{ onClick: () => {
          setAccountOpen(false)
          accountTrigger.current?.focus()
        }, items: [
          { key: "identity", label: `${user.display_name || user.username} · ${roleLabels}`, disabled: true },
          { type: "group", key: "version", label: <div className="console-account-version"><span>{zh ? "版本" : "Version"}</span><code>{version}</code></div>, children: [] },
          { type: "divider" },
          { key: "api", icon: <ApiOutlined />, label: zh ? "OpenAPI 文档" : "OpenAPI", onClick: () => window.open("/docs", "_blank", "noreferrer") },
          ...(user.auth_type !== "disabled" ? [{ key: "logout", danger: true, icon: <LogoutOutlined />, label: zh ? "退出登录" : "Sign out", onClick: onLogout }] : []),
        ] }}>
          <Button ref={accountTrigger} type="text" className="console-account" aria-label={zh ? "账号菜单" : "Account menu"} aria-haspopup="menu" aria-expanded={accountOpen}>
            <Avatar size={26}>{(user.display_name || user.username || "U").slice(0, 1).toUpperCase()}</Avatar>
            <span className="console-account-name">{user.display_name || user.username}</span><DownOutlined />
          </Button>
        </Dropdown>
      </div>
    </header>
    <Drawer title="Lingshu Gate" placement="left" size={280} open={mobileOpen} onClose={() => setMobileOpen(false)} styles={{ body: { padding: "var(--space-3)" } }} footer={<Select style={{ width: "100%" }} value={locale} onChange={setLocale} prefix={<GlobalOutlined />} aria-label={zh ? "语言" : "Language"} options={languageOptions} />}>
      <Menu items={mobileItems} selectedKeys={activeEntry ? [activeEntry.pages[0].id] : []} mode="inline" />
    </Drawer>
    <main className="console-main">
      <div className={`console-content${view === "servers" ? " console-content-services" : ""}`}>
        {activeEntry && activeEntry.pages.length > 1 && (
          <nav className="console-page-links" data-console-nav="pages" aria-label={activeEntry.label}>
            {activeEntry.pages.map(page => (
              <a key={page.id} {...routeLink(page.id)} aria-current={page.id === view ? "page" : undefined}>{page.label}</a>
            ))}
          </nav>
        )}
        {children}
      </div>
    </main>
  </div>
}
