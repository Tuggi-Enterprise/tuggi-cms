/**
 * #1323 item 10: the Usage, Value and Content tabs of the tourist's record, against the shapes of
 * `docs/contracts/banco-para-cms.md` Part 33.
 *
 * - Each tab reads its RPC when it opens, not when the record opens, and only once.
 * - Each tab prints its numbers, an empty sentence, an error with a retry, and the admin-only
 *   sentence on 42501.
 * - Usage marks a window that starts before the kept history as partial (BR-COMUNICACAO-022 item 4).
 * - Value prints USD and the per-currency list in the CMS locale; a `null` consent is "did not answer".
 * - Content prints the tourist's comment as text, never as HTML (BR-CONTEUDO-009 item 7).
 * - The linked client section says the admin-only sentence on a 401 and a 403 of `withAuth`.
 *
 * Run with: npx playwright test -c playwright-ct.config.ts app-user-insights-1323
 */

import { test, expect } from '@playwright/experimental-ct-react'
import type { Locator, Page } from '@playwright/test'
import ptMessages from '@/messages/pt.json'
import { AppUserLinkHarness, DashboardWrapper } from './helpers'

const APP = ptMessages.Pages.AppUsers
const INS = APP.insights
const CAPTURE = process.env.CT_CAPTURE_DIR
const NICKNAME = 'hoppy-otter'
const USER_ID = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890'
const ROW = {
  user_id: USER_ID, nickname: NICKNAME, country: 'BR', language: 'pt', last_platform: 'ios', login_count: 12,
  created_at: '2026-05-01T10:00:00Z', trip_count: 4, total_km: 210.4, poi_visits_count: 31,
  subscription_history: [], linked_client: null, state: 'metered', balance_minutes: 150,
}
const STATS = { total_trips: 4, total_passed_lifetime: 17, total_distance_km: 42.5, top_categories: [], total_cities_count: 7 }

const USAGE = {
  user_id: USER_ID,
  time_zone: 'America/Sao_Paulo',
  opens_since: '2026-10-28T12:00:00+00:00',
  active_days_7d: 5, active_days_30d: 18, active_days_90d: 23,
  active_days_7d_complete: true, active_days_30d_complete: true, active_days_90d_complete: false,
  earliest_open_kept_at: '2026-10-29T12:00:00+00:00',
  last_open_at: '2026-11-28T21:15:00+00:00',
  last_used_at: '2026-11-28T22:00:00+00:00',
  traveler: { travel_party: 'family', travel_modes: ['car', 'on_foot'], travel_frequency: 'several_per_year', age_range: '35-44' },
}
const USAGE_EMPTY = {
  ...USAGE,
  active_days_7d: 0, active_days_30d: 0, active_days_90d: 0,
  earliest_open_kept_at: null, last_open_at: null, last_used_at: null,
  traveler: { travel_party: null, travel_modes: null, travel_frequency: null, age_range: null },
}

const VALUE = {
  user_id: USER_ID,
  purchases: {
    count: 3, paid_usd: 41.7,
    paid_by_currency: [{ currency: 'BRL', amount: 149.7 }, { currency: 'EUR', amount: 9.99 }],
    first_at: '2026-09-02T10:00:00+00:00', last_at: '2026-11-20T10:00:00+00:00',
  },
  refunds: { count: 1, refunded_usd: 9.9 },
  first_purchase_at: '2026-08-30T10:00:00+00:00',
  referrals: {
    brought: 4, activated: 2,
    brought_by: {
      user_id: 'ffffeeee-0000-1111-2222-333344445555', nickname: 'brave-heron', redeemed_at: '2026-08-01T10:00:00+00:00',
      redeemed_via: 'code', status: 'activated', activated_at: '2026-08-03T10:00:00+00:00',
    },
  },
  attribution: {
    source: 'play_referrer', tier: 'deterministic', attributed_at: '2026-08-01T09:00:00+00:00',
    partner: { id: 'c0c0c0c0-0000-4000-8000-000000000001', name: 'Pousada Sol Ltda', handle: 'pousadasol', client_type: 'hotel' },
    first_event: {
      recorded_at: '2026-08-01T09:00:00+00:00', occurred_at: '2026-08-01T08:59:00+00:00', matched_by: 'system',
      mechanism: 'install_referrer', outcome: 'credited', partner_id: 'c0c0c0c0-0000-4000-8000-000000000001',
      utm_source: 'qr', utm_medium: 'print', utm_campaign: 'verao',
    },
  },
  partner_audience: [
    { client_id: 'c0c0c0c0-0000-4000-8000-000000000001', name: 'Pousada Sol Ltda', handle: 'pousadasol', client_type: 'hotel', origin: 'attribution', joined_at: '2026-08-01T09:00:00+00:00', contact_consent: null },
    { client_id: 'c0c0c0c0-0000-4000-8000-000000000002', name: null, handle: 'surfbuzios', client_type: 'creator', origin: 'attribution', joined_at: '2026-09-10T09:00:00+00:00', contact_consent: false },
  ],
}
const VALUE_EMPTY = {
  user_id: USER_ID,
  purchases: { count: 0, paid_usd: 0, paid_by_currency: [], first_at: null, last_at: null },
  refunds: { count: 0, refunded_usd: 0 },
  first_purchase_at: null,
  referrals: { brought: 0, activated: 0, brought_by: null },
  attribution: { source: null, tier: null, attributed_at: null, partner: null, first_event: null },
  partner_audience: [],
}

const HOSTILE = '<b>negrito</b><img src="x" onerror="window.__xss=1">'
const CONTENT = {
  user_id: USER_ID,
  discovered_pois: {
    total: 2, live: 1, listeners: 37,
    items: [
      { id: 'p1', name: 'Mirante do Forno', entity_kind: 'poi', live: true, created_at: '2026-10-01T10:00:00+00:00', approved_at: '2026-10-02T10:00:00+00:00' },
      { id: 'p2', name: 'Festa do Camarão', entity_kind: 'event', live: false, created_at: '2026-11-01T10:00:00+00:00', approved_at: null },
    ],
  },
  story_feedback: {
    up: 9, down: 3, down_by_reason: { disliked: 1, wrong_info: 2, no_reason: 0 }, comments_total: 2,
    latest_comments: [
      { id: 'v1', created_at: '2026-11-25T10:00:00+00:00', target_kind: 'poi', attraction_id: 'p9', route_id: null, item_name: 'Praia da Ferradura', language: 'pt', reason: 'wrong_info', comment: HOSTILE },
      { id: 'v2', created_at: '2026-11-20T10:00:00+00:00', target_kind: 'route', attraction_id: null, route_id: 'r1', item_name: 'Costa do Sol', language: null, reason: null, comment: 'Faltou o mirante.' },
    ],
  },
  diaries: { diaries: 2, open: true, last_opened_at: '2026-11-27T10:00:00+00:00', annotations: 14, photos: 6 },
}
const CONTENT_EMPTY = {
  user_id: USER_ID,
  discovered_pois: { total: 0, live: 0, listeners: 0, items: [] },
  story_feedback: { up: 0, down: 0, down_by_reason: { disliked: 0, wrong_info: 0, no_reason: 0 }, comments_total: 0, latest_comments: [] },
  diaries: { diaries: 0, open: false, last_opened_at: null, annotations: 0, photos: 0 },
}

const TABS = {
  usage: { rpc: 'cms_get_app_user_usage', label: INS.tabs.usage, full: USAGE, empty: USAGE_EMPTY, emptyText: INS.usage.empty },
  value: { rpc: 'cms_get_app_user_value', label: INS.tabs.value, full: VALUE, empty: VALUE_EMPTY, emptyText: INS.value.empty },
  content: { rpc: 'cms_get_app_user_content', label: INS.tabs.content, full: CONTENT, empty: CONTENT_EMPTY, emptyText: INS.content.empty },
} as const

type Answer = 'full' | 'empty' | 'fail' | 'forbidden'

/** The record over the list, with the three insight RPCs answering in the order given; returns the call counts. */
async function openRecord(page: Page, answers: Partial<Record<keyof typeof TABS, Answer[]>> = {}) {
  await page.route('**/api/auth/check', (route) => route.fulfill({ json: { user: { role: 'admin' } } }))
  await page.route('**/rest/v1/rpc/dashboard_user_detail', (route) => route.fulfill({ json: [ROW] }))
  await page.route('**/rest/v1/rpc/get_user_passport_stats', (route) => route.fulfill({ json: STATS }))
  await page.route('**/api/admin/users/**/route-publishing', (route) => route.fulfill({ json: { available: false } }))
  await page.route('**/api/admin/users/**/public-identity', (route) => route.fulfill({ status: 404, json: {} }))
  const calls: Record<string, Array<unknown>> = { usage: [], value: [], content: [] }
  for (const [kind, tab] of Object.entries(TABS) as Array<[keyof typeof TABS, (typeof TABS)[keyof typeof TABS]]>) {
    const list = answers[kind] ?? ['full']
    await page.route(`**/rest/v1/rpc/${tab.rpc}`, (route) => {
      const answer = list[Math.min(calls[kind].length, list.length - 1)]
      calls[kind].push(route.request().postDataJSON())
      if (answer === 'fail') return route.fulfill({ status: 500, json: { code: '57014', message: 'canceling statement due to statement timeout' } })
      if (answer === 'forbidden') return route.fulfill({ status: 403, json: { code: '42501', message: 'platform admin only' } })
      return route.fulfill({ json: answer === 'empty' ? tab.empty : tab.full })
    })
  }
  await page.getByRole('button', { name: NICKNAME }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText(APP.modal.platform)).toBeVisible()
  return { dialog, calls }
}

/** The tab button in whichever drawing of `RecordTabs` the viewport shows. */
function tab(page: Page, dialog: Locator, label: string) {
  const wide = (page.viewportSize()?.width ?? 1280) >= 1024
  return dialog.getByRole(wide ? 'complementary' : 'navigation', { name: APP.drawer.title }).getByRole('button', { name: label, exact: true })
}

test('#1323 the three tabs read their RPC when they open, once, with the user id', async ({ mount, page }) => {
  await mount(<DashboardWrapper><AppUserLinkHarness /></DashboardWrapper>)
  const { dialog, calls } = await openRecord(page)
  expect(calls).toEqual({ usage: [], value: [], content: [] })

  await tab(page, dialog, INS.tabs.usage).click()
  await expect(dialog.getByText(INS.usage.traveler_title)).toBeVisible()
  await tab(page, dialog, INS.tabs.value).click()
  await expect(dialog.getByText(INS.value.audience_title).first()).toBeVisible()
  await tab(page, dialog, INS.tabs.usage).click()
  await expect(dialog.getByText(INS.usage.traveler_title)).toBeVisible()

  expect(calls.usage).toEqual([{ p_user_id: USER_ID }])
  expect(calls.value).toEqual([{ p_user_id: USER_ID }])
  expect(calls.content).toEqual([])
})

test('#1323 Usage prints the active days, marks the 90-day window partial (BR-COMUNICACAO-022), and the travel profile', async ({ mount, page }) => {
  await mount(<DashboardWrapper><AppUserLinkHarness /></DashboardWrapper>)
  const { dialog } = await openRecord(page)
  await tab(page, dialog, INS.tabs.usage).click()

  const card = (label: string) => dialog.getByText(label, { exact: true }).first().locator('xpath=ancestor::*[contains(@class,"rounded-xl")][1]')
  await expect(card(INS.usage.active_days_7d)).toContainText('5')
  await expect(card(INS.usage.active_days_7d)).not.toContainText('Parcial')
  await expect(card(INS.usage.active_days_90d)).toContainText('23')
  await expect(card(INS.usage.active_days_90d)).toContainText('Parcial: o histórico começa em 28/10/2026')
  await expect(dialog.getByText(INS.usage.earliest_open_hint)).toBeVisible()
  await expect(dialog).toContainText('America/Sao_Paulo')
  await expect(dialog).toContainText(INS.usage.party.family)
  await expect(dialog).toContainText(`${INS.usage.mode.car}, ${INS.usage.mode.on_foot}`)
  await expect(dialog).toContainText(INS.usage.frequency.several_per_year)
  await expect(dialog).toContainText('35 a 44 anos')
})

test('#1323 Value prints USD and the list by currency in the CMS locale, and a null consent as "did not answer"', async ({ mount, page }) => {
  await mount(<DashboardWrapper><AppUserLinkHarness /></DashboardWrapper>)
  const { dialog } = await openRecord(page)
  await tab(page, dialog, INS.tabs.value).click()

  const money = (amount: number, currency: string) => new Intl.NumberFormat('pt', { style: 'currency', currency }).format(amount)
  await expect(dialog).toContainText(money(41.7, 'USD'))
  await expect(dialog).toContainText(money(9.9, 'USD'))
  const byCurrency = dialog.getByRole('region', { name: INS.value.by_currency_title })
  await expect(byCurrency.locator('tbody tr')).toHaveText([`BRL${money(149.7, 'BRL')}`, `EUR${money(9.99, 'EUR')}`])

  await expect(dialog).toContainText('brave-heron')
  await expect(dialog).toContainText('Em 01/08/2026, pelo código')
  await expect(dialog).toContainText('@pousadasol')
  await expect(dialog).toContainText(INS.value.outcome.credited)
  await expect(dialog).toContainText('qr / print / verao')

  const audience = dialog.getByRole('region', { name: INS.value.audience_title })
  await expect(audience.locator('tbody tr').nth(0)).toContainText(INS.value.consent.unknown)
  await expect(audience.locator('tbody tr').nth(1)).toContainText(INS.value.consent.no)
  await expect(audience.locator('tbody tr').nth(1)).toContainText('Criador de conteúdo')
})

test('#1323 Content prints the tourist comment as text, never as HTML (BR-CONTEUDO-009)', async ({ mount, page }) => {
  await mount(<DashboardWrapper><AppUserLinkHarness /></DashboardWrapper>)
  const { dialog } = await openRecord(page)
  await tab(page, dialog, INS.tabs.content).click()

  const comments = dialog.getByRole('region', { name: INS.content.comments_title })
  await expect(comments.locator('tbody tr').nth(0)).toContainText(HOSTILE)
  await expect(comments.locator('img, b')).toHaveCount(0)
  expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined()
  await expect(comments.locator('tbody tr').nth(1)).toContainText(INS.content.reason.none)
  await expect(comments.locator('tbody tr').nth(1)).toContainText(INS.content.base_text)

  const pois = dialog.getByRole('region', { name: INS.content.discovered_title })
  await expect(pois.locator('tbody tr')).toHaveCount(2)
  await expect(pois.locator('tbody tr').nth(1)).toContainText(INS.content.state_off)
  await expect(dialog).toContainText('Dos negativos: 1 não gostou, 2 informação errada, 0 sem motivo.')
  await expect(dialog).toContainText('37')
})

for (const kind of Object.keys(TABS) as Array<keyof typeof TABS>) {
  const meta = TABS[kind]

  test(`#1323 ${kind}: an empty answer is a sentence, not a page of zeros`, async ({ mount, page }) => {
    await mount(<DashboardWrapper><AppUserLinkHarness /></DashboardWrapper>)
    const { dialog } = await openRecord(page, { [kind]: ['empty'] })
    await tab(page, dialog, meta.label).click()
    await expect(dialog.getByText(meta.emptyText)).toBeVisible()
  })

  test(`#1323 ${kind}: a failed read is an error with a retry, and the retry loads the tab`, async ({ mount, page }) => {
    await mount(<DashboardWrapper><AppUserLinkHarness /></DashboardWrapper>)
    const { dialog, calls } = await openRecord(page, { [kind]: ['fail', 'full'] })
    await tab(page, dialog, meta.label).click()
    await expect(dialog.getByRole('alert')).toContainText(INS.load_error)
    await expect(dialog.getByText(meta.emptyText)).toHaveCount(0)

    await dialog.getByRole('button', { name: APP.credit.panel.retry }).click()
    await expect(dialog.getByRole('alert')).toHaveCount(0)
    expect(calls[kind]).toHaveLength(2)
  })

  test(`#1323 ${kind}: 42501 prints the admin-only sentence, with no retry`, async ({ mount, page }) => {
    await mount(<DashboardWrapper><AppUserLinkHarness /></DashboardWrapper>)
    const { dialog } = await openRecord(page, { [kind]: ['forbidden'] })
    await tab(page, dialog, meta.label).click()
    await expect(dialog.locator('main')).toContainText(APP.drawer.tabs.admin_only)
    await expect(dialog.getByRole('button', { name: APP.credit.panel.retry })).toHaveCount(0)
  })
}

for (const status of [401, 403]) {
  test(`#1323 the linked client: a ${status} of withAuth is the admin-only sentence, not the generic error`, async ({ mount, page }) => {
    await page.route('**/api/admin/clients**', (route) =>
      route.fulfill({ json: { clients: [{ id: 'c0c0c0c0-0000-4000-8000-000000000001', name: 'Pousada Sol', client_type: 'hotel', slug: 'sol' }] } })
    )
    await page.route('**/api/admin/users/*/client', (route) =>
      route.fulfill({
        status,
        json: { error: status === 401 ? 'Unauthorized - Authentication required' : 'Forbidden - Insufficient privileges' },
      })
    )
    await mount(<DashboardWrapper><AppUserLinkHarness /></DashboardWrapper>)
    const { dialog } = await openRecord(page)
    await dialog.getByRole('button', { name: APP.modal.link_client }).click()
    await dialog.getByRole('button', { name: /Pousada Sol/ }).click()
    await expect(dialog.getByRole('alert')).toHaveText(APP.modal.link_error_forbidden)
  })
}

for (const size of [
  { name: '1440', width: 1440, height: 900 },
  { name: '390', width: 390, height: 844 },
]) {
  test(`#1323 the three tabs at ${size.name} px: the lists scroll inside their card, never the record`, async ({ mount, page }) => {
    await page.setViewportSize({ width: size.width, height: size.height })
    await mount(<DashboardWrapper><AppUserLinkHarness /></DashboardWrapper>)
    const { dialog } = await openRecord(page)
    const main = dialog.locator('main')
    for (const [kind, meta] of Object.entries(TABS)) {
      await tab(page, dialog, meta.label).click()
      await expect(tab(page, dialog, meta.label)).toHaveAttribute('aria-current', 'page')
      await expect(main.locator(`section`).first()).toBeVisible()
      // The tab's fill fades in over 300 ms (`transition-all duration-300` of RecordTabs).
      if (CAPTURE) await page.waitForTimeout(350)
      expect(await main.evaluate((el) => el.scrollWidth - el.clientWidth), `${kind} scrolls the record sideways`).toBeLessThanOrEqual(1)
      if (CAPTURE) await page.screenshot({ path: `${CAPTURE}/ficha-${kind}-${size.name}.png`, fullPage: true })
    }
  })
}
