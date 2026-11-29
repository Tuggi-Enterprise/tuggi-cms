/**
 * #1323: the tourist's record says when a read failed, instead of a sentence that reads as data.
 *
 * - A failed first read is an error with a retry, not "Usuário não encontrado".
 * - A failed re-read after a grant keeps the record and the dialog's result on screen.
 * - A failed Passaporte read is an error, not "Nenhuma viagem registrada ainda.".
 * - The cities card of the overview is the Passaporte's count (`drive.user_city_footprint`, #1129).
 * - A failed licence read and a failed access check in the grant dialog say so, with a retry.
 *
 * Run with: npx playwright test -c playwright-ct.config.ts app-user-drawer-1323
 */

import { test, expect } from '@playwright/experimental-ct-react'
import type { Page } from '@playwright/test'
import ptMessages from '@/messages/pt.json'
import { AppUserLinkHarness, DashboardWrapper } from './helpers'
import { GrantCreditHarness } from './grant-credit-1323-helpers'

const APP = ptMessages.Pages.AppUsers
const CAPTURE = process.env.CT_CAPTURE_DIR
const NICKNAME = 'hoppy-otter'
const ROW = {
  user_id: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
  nickname: NICKNAME,
  country: 'BR',
  language: 'pt',
  last_platform: 'ios',
  login_count: 12,
  created_at: '2026-05-01T10:00:00Z',
  trip_count: 4,
  total_km: 210.4,
  poi_visits_count: 31,
  // The distinct `poi_visits.poi_city` of the detail RPC: the number the card must NOT print.
  unique_cities_visited: 3,
  subscription_history: [],
  linked_client: null,
  state: 'metered',
  balance_minutes: 150,
}
const STATS = { total_trips: 4, total_passed_lifetime: 17, total_distance_km: 42.5, top_categories: [], total_cities_count: 7 }
const ENVELOPE = {
  ok: true, user_id: ROW.user_id, state: 'metered', balance_minutes: 150, ends_at: null,
  grants: [], grants_count: 0, consumption: [], consumption_sessions_total: 0, session_limit: 50, session_offset: 0,
}

async function asAdmin(page: Page) {
  await page.route('**/api/auth/check', (route) => route.fulfill({ json: { user: { role: 'admin' } } }))
}

async function serveDetail(page: Page, answers: Array<'ok' | 'fail'>) {
  let call = 0
  await page.route('**/rest/v1/rpc/dashboard_user_detail', (route) => {
    const answer = answers[Math.min(call++, answers.length - 1)]
    return answer === 'ok'
      ? route.fulfill({ json: [ROW] })
      : route.fulfill({ status: 500, json: { code: '57014', message: 'canceling statement due to statement timeout' } })
  })
}

test('#1323 a failed first read is an error with a retry, and the retry opens the record', async ({ mount, page }) => {
  await asAdmin(page)
  await serveDetail(page, ['fail', 'ok'])
  await page.route('**/rest/v1/rpc/get_user_passport_stats', (route) => route.fulfill({ json: STATS }))
  await mount(<DashboardWrapper><AppUserLinkHarness /></DashboardWrapper>)

  await page.getByRole('button', { name: NICKNAME }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('alert')).toContainText(APP.drawer.load_error)
  await expect(dialog).not.toContainText(APP.modal.not_found)

  await dialog.getByRole('button', { name: APP.credit.panel.retry }).click()
  await expect(dialog.getByText(APP.modal.platform)).toBeVisible()
})

test('#1323 the cities card is the Passaporte count, not the distinct POI cities', async ({ mount, page }) => {
  await asAdmin(page)
  await serveDetail(page, ['ok'])
  await page.route('**/rest/v1/rpc/get_user_passport_stats', (route) => route.fulfill({ json: STATS }))
  await mount(<DashboardWrapper><AppUserLinkHarness /></DashboardWrapper>)

  await page.getByRole('button', { name: NICKNAME }).click()
  const card = page.getByRole('dialog').getByText(APP.modal.cities).locator('xpath=ancestor::*[contains(@class,"rounded")][1]')
  await expect(card).toContainText('7')
  await expect(card).not.toContainText('3')
})

test('#1323 a failed Passaporte read is an error, never "no trips yet"', async ({ mount, page }) => {
  await asAdmin(page)
  await serveDetail(page, ['ok'])
  await page.route('**/rest/v1/rpc/get_user_passport_stats', (route) => route.fulfill({ json: STATS }))
  let tripsCalls = 0
  await page.route('**/rest/v1/rpc/get_user_trips_with_stats', (route) =>
    tripsCalls++ === 0 ? route.fulfill({ status: 500, json: { code: '57014', message: 'timeout' } }) : route.fulfill({ json: [] })
  )
  await page.route('**/api/admin/users/**', (route) => route.fulfill({ json: ENVELOPE }))
  await mount(<DashboardWrapper><AppUserLinkHarness /></DashboardWrapper>)

  await page.getByRole('button', { name: NICKNAME }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('complementary', { name: APP.drawer.title }).getByRole('button', { name: APP.drawer.tabs.passport }).click()
  await expect(dialog.getByRole('alert')).toContainText(APP.passport.load_error)
  await expect(dialog.getByText(APP.passport.empty)).toHaveCount(0)

  await dialog.getByRole('button', { name: APP.passport.retry }).click()
  await expect(dialog.getByText(APP.passport.empty)).toHaveCount(2)
})

test('#1323 a failed re-read after a grant keeps the record and the result of the dialog', async ({ mount, page }) => {
  await asAdmin(page)
  await serveDetail(page, ['ok', 'fail'])
  await page.route('**/rest/v1/rpc/get_user_passport_stats', (route) => route.fulfill({ json: STATS }))
  await page.route('**/api/admin/users/**', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ json: { ok: true, balance_minutes: 210 } })
      : route.fulfill({ json: ENVELOPE })
  )
  await mount(<DashboardWrapper><AppUserLinkHarness /></DashboardWrapper>)

  await page.getByRole('button', { name: NICKNAME }).click()
  const drawer = page.getByRole('dialog', { name: new RegExp(NICKNAME) })
  await drawer.getByRole('complementary', { name: APP.drawer.title }).getByRole('button', { name: APP.drawer.tabs.access }).click()
  await drawer.getByRole('button', { name: APP.credit.panel.grant_cta }).click()

  const grant = page.getByRole('dialog', { name: APP.credit.form.title })
  await grant.getByRole('button', { name: APP.credit.form.review }).click()
  await page.getByRole('dialog', { name: APP.credit.confirm.title }).getByRole('button', { name: 'Conceder 60 minutos' }).click()

  // The re-read after the grant fails: the result stays, and the record says it is stale.
  await expect(page.getByText('Concedido. Saldo agora: 3 h 30 min.')).toBeVisible()
  await expect(drawer.getByText(APP.drawer.refresh_error)).toBeVisible()
  await expect(drawer.getByText(APP.modal.hours)).toBeVisible()
})

test('#1323 a failed licence read says so in the dialog, and the retry fills the list', async ({ mount, page }) => {
  let calls = 0
  await page.route('**/rest/v1/subscription_tiers**', (route) =>
    calls++ === 0
      ? route.fulfill({ status: 500, json: { code: '57014', message: 'timeout' } })
      : route.fulfill({ json: [{ id: '0b4c1f7e-2d8a-4f43-9a51-7d6e2c3b1a90', display_name: 'Pro', name: 'pro' }] })
  )
  const component = await mount(<GrantCreditHarness />)
  await component.getByLabel(new RegExp(APP.credit.form.type_until)).check()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('alert')).toContainText(APP.credit.form.license_load_error)

  await dialog.getByRole('button', { name: APP.credit.panel.retry }).click()
  await expect(dialog.getByLabel(APP.credit.form.license).locator('option')).toHaveText(['—', 'Pro'])
  await expect(dialog.getByRole('alert')).toHaveCount(0)
})

test('#1323 a failed access check is said before the confirm, and the confirm waits for it', async ({ mount, page }) => {
  await page.route('**/api/admin/users/**', (route) => route.fulfill({ status: 500, json: { error: 'Internal server error' } }))
  await mount(<GrantCreditHarness />)
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: APP.credit.form.review }).click()

  await expect(dialog.getByRole('alert')).toContainText('Não deu para conferir o acesso atual de hoppy-otter · hoppy@example.com.')
  await expect(dialog.getByRole('button', { name: 'Conceder 60 minutos' })).toBeEnabled()
})

test('#1323 removing the linked client asks first, and a refusal is a sentence, never the database text', async ({ mount, page }) => {
  await asAdmin(page)
  await page.route('**/rest/v1/rpc/dashboard_user_detail', (route) =>
    route.fulfill({ json: [{ ...ROW, linked_client: { id: 'c1', name: 'Pousada Sol', client_type: 'hotel', slug: 'sol', qr_url: 'https://tuggi.app/d/sol' } }] })
  )
  await page.route('**/rest/v1/rpc/get_user_passport_stats', (route) => route.fulfill({ json: STATS }))
  const patches: unknown[] = []
  await page.route('**/api/admin/users/*/client', (route) => {
    patches.push(route.request().postDataJSON())
    return route.fulfill({ status: 500, json: { error: 'update or delete on table "clients" violates foreign key constraint' } })
  })
  await page.route('**/api/admin/users/**/route-publishing', (route) => route.fulfill({ json: { available: false } }))
  await page.route('**/api/admin/users/**/public-identity', (route) => route.fulfill({ status: 404, json: {} }))
  await mount(<DashboardWrapper><AppUserLinkHarness /></DashboardWrapper>)

  await page.getByRole('button', { name: NICKNAME }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: APP.modal.remove_link }).click()
  await expect(dialog.getByText('Remover o vínculo com Pousada Sol?', { exact: false })).toBeVisible()
  expect(patches).toHaveLength(0)
  // The safe choice has the focus.
  await expect(dialog.getByRole('button', { name: APP.modal.cancel, exact: true })).toBeFocused()

  await dialog.getByRole('button', { name: APP.modal.remove_link }).click()
  await expect(dialog.getByRole('alert')).toContainText(APP.modal.link_error)
  await expect(dialog).not.toContainText('violates foreign key')
  expect(patches).toEqual([{ client_id: null }])
})

test('#1323 the valid hours are summed by source, revoked grants and periods out', async ({ mount, page }) => {
  await asAdmin(page)
  await serveDetail(page, ['ok'])
  await page.route('**/rest/v1/rpc/get_user_passport_stats', (route) => route.fulfill({ json: STATS }))
  const grant = (id: string, source: string, minutes: number | null, extra: Record<string, unknown> = {}) => ({
    id, grant_type: minutes === null ? 'until' : 'minutes', source, source_ref: null, product_id: null,
    minutes_granted: minutes, minutes_consumed: 0, ends_at: minutes === null ? '2026-12-31T23:59:59Z' : null,
    granted_at: '2026-11-01T10:00:00Z', granted_by_email: null, granted_by_name: null,
    invalidated_at: null, invalidation_reason: null, transferred_from_grant_id: null, ...extra,
  })
  await page.route('**/api/admin/users/**', (route) =>
    route.fulfill({
      json: {
        ...ENVELOPE,
        grants: [
          grant('g1', 'purchase', 300), grant('g2', 'purchase', 300), grant('g3', 'welcome', 60),
          grant('g4', 'cms', 120, { invalidated_at: '2026-11-02T10:00:00Z' }), grant('g5', 'cms', null),
        ],
      },
    })
  )
  await mount(<DashboardWrapper><AppUserLinkHarness /></DashboardWrapper>)

  await page.getByRole('button', { name: NICKNAME }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('complementary', { name: APP.drawer.title }).getByRole('button', { name: APP.drawer.tabs.access }).click()
  const sums = dialog.getByText(APP.credit.grants.sums_title).locator('xpath=following-sibling::ul[1]')
  await expect(sums.getByRole('listitem')).toHaveText([`${APP.credit.grants.source_purchase} 10 h`, `${APP.credit.grants.source_welcome} 1 h`])
})

for (const size of [
  { name: '1440', width: 1440, height: 900 },
  { name: '390', width: 390, height: 844 },
]) {
  test(`#1323 the record at ${size.name} px: the ledger tables scroll on their own, never the record`, async ({ mount, page }) => {
    await page.setViewportSize({ width: size.width, height: size.height })
    await asAdmin(page)
    await serveDetail(page, ['ok'])
    await page.route('**/rest/v1/rpc/get_user_passport_stats', (route) => route.fulfill({ json: STATS }))
    await page.route('**/api/admin/users/**', (route) =>
      route.fulfill({
        json: {
          ...ENVELOPE,
          grants: [{
            id: 'g1', grant_type: 'minutes', source: 'purchase', source_ref: null, product_id: null, minutes_granted: 300,
            minutes_consumed: 30, ends_at: null, granted_at: '2026-11-01T10:00:00Z', granted_by_email: 'operador@tuggi.app',
            granted_by_name: null, invalidated_at: null, invalidation_reason: null, transferred_from_grant_id: null,
          }],
          consumption: [{
            session_id: 'abcdef123456', blocks: 30, minutes: 30, first_consumed_at: '2026-11-02T10:00:00Z',
            last_consumed_at: '2026-11-02T10:30:00Z', blocks_offline: 0, blocks_offline_pending: 0, last_reconciled_at: null,
          }],
          consumption_sessions_total: 1,
        },
      })
    )
    await mount(<DashboardWrapper><AppUserLinkHarness /></DashboardWrapper>)

    await page.getByRole('button', { name: NICKNAME }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByText(APP.modal.platform)).toBeVisible()
    if (CAPTURE) await page.screenshot({ path: `${CAPTURE}/ficha-visao-geral-${size.name}.png` })

    await dialog.getByRole('button', { name: APP.drawer.tabs.access }).first().click()
    await expect(dialog.getByText(APP.credit.tabs.consumption)).toBeVisible()
    const main = dialog.locator('main')
    // The record's own scroll box does not scroll sideways; a wide table scrolls inside its card.
    expect(await main.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    if (CAPTURE) {
      // The tab bar and the slide-in run 300 ms; a capture inside them paints the previous tab blue.
      await page.waitForTimeout(400)
      await page.screenshot({ path: `${CAPTURE}/ficha-acesso-${size.name}.png` })
    }
  })
}
