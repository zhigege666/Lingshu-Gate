import { test, expect } from '@playwright/test'
import { login } from './helpers'

test('@smoke @permissions 观察者可用键盘和快捷搜索直达已授权子页', async ({ page }) => {
  await login(page, 'viewer')
  await page.goto('/#/myServers')
  const rail = page.locator('[data-console-nav="desktop"]')
  const pages = page.locator('[data-console-nav="pages"]')
  await expect(rail.getByRole('link')).toHaveCount(5)
  await pages.getByRole('link', { name: 'Tool catalog', exact: true }).press('Enter')
  await expect(page).toHaveURL(/#\/tools$/)
  await expect(rail.getByRole('link', { name: 'MCP & tools' })).toHaveAttribute('aria-current', 'location')
  await expect(pages.locator('[aria-current="page"]')).toHaveText('Tool catalog')
  await page.keyboard.press('Control+k')
  const command = page.getByRole('dialog')
  const input = command.getByRole('combobox')
  await input.fill('MCP & tools')
  for (const label of ['My MCP', 'Tool catalog', 'Tool testing']) {
    await expect(command.getByRole('option', { name: label, exact: true })).toBeVisible()
  }
  await input.fill('Tool review')
  await expect(command.getByRole('option', { name: 'Tool review', exact: true })).toHaveCount(0)
  await input.fill('My authorizations')
  await command.getByRole('option', { name: 'Client authorizations', exact: true }).click()
  await expect(page).toHaveURL(/#\/myConnections$/)
  await expect(pages).toHaveCount(0)
})

test('@smoke @permissions 移动菜单保持父项选中，窄屏回到同组时打开首个有权页', async ({ page }) => {
  await login(page, 'viewer')
  await page.addInitScript(() => localStorage.setItem('lingshu-gate-rail-collapsed', 'true'))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/#/tools')
  await expect(page.locator('.console-main')).toHaveCSS('margin-left', '0px')
  const open = page.getByRole('button', { name: 'Open navigation', exact: true })
  await open.click()
  const menu = page.getByRole('menu')
  const mcp = menu.getByRole('menuitem', { name: 'MCP & tools', exact: true })
  await expect(menu.getByRole('menuitem')).toHaveCount(5)
  await expect(mcp).toHaveClass(/ant-menu-item-selected/)
  await menu.getByRole('menuitem', { name: 'Client authorizations', exact: true }).click()
  await expect(page).toHaveURL(/#\/myConnections$/)
  await expect(menu).toBeHidden()
  await open.click()
  await mcp.click()
  await expect(page).toHaveURL(/#\/myServers$/)
  await expect(menu).toBeHidden()
  await page.locator('[data-console-nav="pages"]').getByRole('link', { name: 'Tool catalog' }).click()
  await expect(page).toHaveURL(/#\/tools$/)
})

test('E2E-203 @full late personal-service detail cannot replace current selection', async ({ page }) => {
  await login(page)
  const summaries = ['a', 'b'].map(id => ({ id: `synthetic-${id}`, name: `Synthetic ${id.toUpperCase()}`, tool_count: 1, read_tool_count: 1, write_tool_count: 0 }))
  let release: (() => void) | undefined
  const gate = new Promise<void>(resolve => { release = resolve })
  await page.route('**/v1/me/mcp-servers?*', route => route.fulfill({ json: { servers: summaries, total: 2 } }))
  await page.route('**/v1/me/mcp-servers/*', async route => {
    const a = route.request().url().endsWith('synthetic-a')
    if (a) await gate
    await route.fulfill({ json: { ...summaries[a ? 0 : 1], tools: [{ id: a ? 'tool-a' : 'tool-b', name: a ? 'Tool A late' : 'Tool B current', description: '', required_access: 'read' }] } })
  })
  await page.goto('/console/#/myServers')
  await page.getByRole('button', { name: 'Synthetic A', exact: true }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByRole('button', { name: 'Synthetic B', exact: true }).click()
  await expect(page.getByText('Tool B current', { exact: true })).toBeVisible()
  const delayed = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/synthetic-a'))
  release!()
  await delayed
  await expect(page.getByRole('dialog')).toContainText('Tool B current')
  await expect(page.getByText('Tool A late', { exact: true })).toHaveCount(0)
})
