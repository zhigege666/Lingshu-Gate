import { expect, test, type Page } from '@playwright/test'
import { login, expectInViewportAndUnobscured } from './helpers'

const profile = { id: 'release-proxy', version: 4, name: 'Release proxy', enabled: true, scheme: 'https', credential_configured: true, credential_ref: null, endpoint_masked: '***' }
const current = '0.5.11'
const latest = '0.5.12'

async function openUpdates(page: Page, container = { mode: 'configured', can_manage: true, automatic: false }) {
  await login(page)
  const state = {
    container, revision: 0, saved: false, profiles: [profile], checkFails: false, updateAvailable: true,
    checks: [] as string[], writes: [] as unknown[], readyVersion: current, reads: 0, unknown: false,
  }
  const proxySettings = () => ({ revision: state.revision, proxy_profile: state.saved ? profile : null })
  const settings = () => ({ current_version: current, ...proxySettings(), container_update: {
    ...container, next_check_at: container.automatic ? 1893456000 : null, pending_version: null,
  } })
  await page.route('**/v1/system-settings/network', route => route.fulfill({ json: {
    profiles: state.profiles, revision: 1, defaults: { git: { mode: 'direct' }, install: { mode: 'direct' }, git_hosts: [] },
    executor: { available: false },
  } }))
  // 截获所有升级端点，包括未预期的写请求，避免测试触发真实升级。
  await page.route(/\/v1\/system-settings\/updates(?:[/?].*)?$/, route => {
    const request = route.request()
    const name = new URL(request.url()).pathname.split('/').pop()
    const method = request.method()
    if (name === 'updates' && method === 'GET') return route.fulfill({ json: settings() })
    if (name === 'check' && method === 'POST') {
      const proxy = state.saved ? 'configured' : 'direct'
      state.checks.push(proxy)
      if (state.checkFails) return route.fulfill({ status: 409, json: { detail: { code: 'github_release_check_failed', message: 'Synthetic check failed' } } })
      return route.fulfill({ json: { current_version: current, latest_version: state.updateAvailable ? latest : current, update_available: state.updateAvailable,
        release_name: 'Gate release', release_url: '', release_notes: 'Synthetic release notes', published_at: '2026-11-04T00:00:00Z', proxy } })
    }
    const body = request.postDataJSON()
    state.writes.push({ name, method, body })
    if (name === 'updates' && method === 'PUT') {
      state.saved = body.proxy_profile_id === profile.id
      state.revision++
      return route.fulfill({ json: proxySettings() })
    }
    if (name === 'automatic' && method === 'PUT') {
      container.automatic = body.enabled
      state.revision++
      return route.fulfill({ json: settings() })
    }
    if (name === 'apply' && method === 'POST') {
      if (state.unknown) return route.fulfill({ status: 409, json: { detail: { code: 'update_outcome_unknown', message: 'Synthetic interruption' } } })
      return route.fulfill({ status: 202, json: { target_version: latest } })
    }
    return route.fulfill({ status: 400, json: { detail: 'Unexpected update operation' } })
  })
  await page.route('**/readyz', route => {
    state.reads++
    return route.fulfill({ json: { version: state.readyVersion } })
  })
  await page.goto('/console/#/systemSettings')
  await page.getByRole('tab', { name: 'Updates', exact: true }).click()
  await expect(page.getByText('Checked via · Direct')).toBeVisible()
  return state
}

test('@smoke check for updates through the selected proxy after saving its revision', async ({ page }) => {
  const state = await openUpdates(page)
  await page.getByLabel('Check proxy', { exact: true }).click()
  await page.getByText('Release proxy · v4', { exact: true }).click()
  await page.getByRole('button', { name: 'Save and check' }).click()
  await expect(page.getByText('Checked via · Proxy')).toBeVisible()
  expect(state.checks).toEqual(['direct', 'configured'])
  await expect(page.getByRole('button', { name: 'Update now' })).toBeEnabled()
  for (const [width, height] of [[2560, 1440], [1920, 1080], [1600, 900], [2560, 1080]]) {
    await page.setViewportSize({ width, height })
    await expectInViewportAndUnobscured(page.getByRole('button', { name: 'Check for updates' }))
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  }
  state.checkFails = true
  await page.getByRole('button', { name: 'Check for updates' }).click()
  await expect(page.getByText('github_release_check_failed · Synthetic check failed')).toBeVisible()
  await expect(page.getByText('Update available', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Update now' })).toHaveCount(0)
  state.checkFails = false
  state.profiles = []
  await page.getByRole('button', { name: 'Reload', exact: true }).click()
  await expect(page.getByText('Checked via · Proxy')).toBeVisible()
  expect(state.writes).toEqual([{ name: 'updates', method: 'PUT', body: { expected_revision: 0, proxy_profile_id: profile.id, proxy_profile_version: 4 } }])
})

test('@smoke confirm automatic and manual updates, verify the running version after acceptance', async ({ page }) => {
  const state = await openUpdates(page)
  const automatic = page.getByRole('switch', { name: 'Automatic updates' })
  const update = page.getByRole('button', { name: 'Update now' })
  const dialog = page.getByRole('alertdialog')
  await expect(automatic).not.toBeChecked()
  for (const trigger of [automatic, update]) {
    await trigger.click()
    await expect(dialog).toContainText('Docker Hub')
    await expect(dialog).toContainText('latest')
    await expect(dialog).toContainText('downtime')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toHaveCount(0)
    expect(state.writes).toEqual([])
  }
  await automatic.click()
  await dialog.getByRole('button', { name: 'Enable automatic updates' }).click()
  await expect(automatic).toBeChecked()
  await expect(page.getByText(/Next check · .*20(29|30)/)).toBeVisible()
  await update.click()
  await expect(dialog).toContainText(`Update Gate to v${latest}?`)
  await dialog.getByRole('button', { name: 'Confirm update' }).click()
  await expect.poll(() => state.reads).toBeGreaterThan(0)
  await expect(page.getByText(`Checking readiness of v${latest}`, { exact: false })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Refresh Console' })).toHaveCount(0)
  state.readyVersion = latest
  await expect(page.getByText(`Gate v${latest} is ready`)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Refresh Console' })).toBeVisible()
  expect(state.writes).toEqual([
    { name: 'automatic', method: 'PUT', body: { expected_revision: 0, enabled: true, confirmed: true } },
    { name: 'apply', method: 'POST', body: { expected_revision: 1, expected_version: latest, confirmed: true } },
  ])
})

test('@smoke preserve an unavailable proxy draft and never silently save direct access', async ({ page }) => {
  const state = await openUpdates(page)
  await page.getByLabel('Check proxy', { exact: true }).click()
  await page.getByText('Release proxy · v4', { exact: true }).click()
  state.profiles = []
  await page.getByRole('button', { name: 'Refresh current page' }).click()
  await expect(page.getByText(/The selected proxy is unavailable/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save and check' })).toBeDisabled()
  expect(state.checks).toEqual(['direct'])
  expect(state.writes).toEqual([])
})

test('@smoke allow disabling after misconfiguration and respect read-only or up-to-date settings', async ({ page }) => {
  const state = await openUpdates(page, { mode: 'invalid', can_manage: true, automatic: true })
  const update = page.getByRole('button', { name: 'Update now' })
  const automatic = page.getByRole('switch', { name: 'Automatic updates' })
  const refresh = page.getByRole('button', { name: 'Refresh current page' })
  await expect(page.getByText(/dedicated Watchtower/)).toBeVisible()
  await expect(update).toHaveCount(0)
  await automatic.click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Disable automatic updates' }).click()
  await expect(automatic).toHaveCount(0)
  state.container.mode = 'configured'
  state.container.can_manage = false
  await refresh.click()
  await expect(automatic).toBeDisabled()
  await expect(page.getByText('Update available', { exact: true })).toBeVisible()
  await expect(update).toHaveCount(0)
  state.container.can_manage = true
  state.updateAvailable = false
  await refresh.click()
  await expect(page.getByText('No update available')).toBeVisible()
  await expect(automatic).toBeEnabled()
  await expect(update).toHaveCount(0)
  expect(state.writes).toEqual([{ name: 'automatic', method: 'PUT', body: { expected_revision: 0, enabled: false, confirmed: true } }])
})

test('@smoke verify an unknown upgrade outcome without repeating the write', async ({ page }) => {
  const state = await openUpdates(page)
  state.unknown = true
  await page.getByRole('button', { name: 'Update now' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Confirm update' }).click()
  await expect.poll(() => state.reads).toBeGreaterThan(0)
  await expect(page.getByText(/Checking readiness/)).toBeVisible()
  state.readyVersion = latest
  await expect(page.getByText(`Gate v${latest} is ready`)).toBeVisible()
  expect(state.writes).toHaveLength(1)
})
