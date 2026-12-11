/**
 * #1385: the passes by days and the premium day on the tourist's record, and the free tier's
 * short on the place's record.
 *
 * Run with: npx playwright test -c playwright-ct.config.ts passes-e-curta-1385
 * Captures: CT_CAPTURE_DIR=<dir>.
 */

import { test, expect } from '@playwright/experimental-ct-react'
import type { Page } from '@playwright/test'
import ptMessages from '@/messages/pt.json'
import { AppUserLinkHarness, DashboardWrapper, Wrapper } from './helpers'
import { FreeShortDescriptions } from '@/components/poi-management/FreeShortDescriptions'

const APP = ptMessages.Pages.AppUsers
const PENDING = APP.credit.pending
const FREE = ptMessages.Modals.FreeShortDescriptions
const CAPTURE = process.env.CT_CAPTURE_DIR
const NICKNAME = 'hoppy-otter'
const USER_ID = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890'

const ROW = {
  user_id: USER_ID, nickname: NICKNAME, country: 'BR', language: 'pt', last_platform: 'ios', login_count: 12,
  created_at: '2026-05-01T10:00:00Z', trip_count: 4, total_km: 210.4, poi_visits_count: 31,
  unique_cities_visited: 3, subscription_history: [], linked_client: null, state: 'unlimited', balance_minutes: 150,
}
const STATS = { total_trips: 4, total_passed_lifetime: 17, total_distance_km: 42.5, top_categories: [], total_cities_count: 7 }
const LEDGER = {
  ok: true, user_id: USER_ID, state: 'unlimited', balance_minutes: 150, ends_at: '2026-12-20T10:00:00Z',
  grants: [], grants_count: 0, consumption: [], consumption_sessions_total: 0, session_limit: 50, session_offset: 0,
}
const GRANT = {
  source: 'day_pass', duration_days: 7, available_from: '2026-12-01T10:00:00Z', activated_at: null,
}
const PENDING_ENVELOPE = {
  user_id: USER_ID,
  premium_day_available: false,
  grants: [
    { ...GRANT, id: 'p1', product_id: 'tuggi_pass_3d', duration_days: 3, status: 'active', created_at: '2026-12-01T10:00:00Z', activated_at: '2026-12-02T09:00:00Z' },
    { ...GRANT, id: 'p2', product_id: 'tuggi_pass_7d', status: 'pending', created_at: '2026-12-05T10:00:00Z' },
    { ...GRANT, id: 'p3', product_id: 'tuggi_pass_15d', duration_days: 15, status: 'revoked', created_at: '2026-12-06T10:00:00Z' },
    { id: 'd1', source: 'premium_day', product_id: null, duration_days: 1, status: 'active', available_from: '2026-11-20T10:00:00Z', activated_at: '2026-11-20T10:00:00Z', created_at: '2026-11-20T10:00:00Z' },
  ],
}

async function serveRecord(page: Page, pending: { status: number; json: unknown }) {
  await page.route('**/api/auth/check', (route) => route.fulfill({ json: { user: { role: 'admin' } } }))
  await page.route('**/rest/v1/rpc/dashboard_user_detail', (route) => route.fulfill({ json: [ROW] }))
  await page.route('**/rest/v1/rpc/get_user_passport_stats', (route) => route.fulfill({ json: STATS }))
  await page.route('**/api/admin/users/*/credit*', (route) => route.fulfill({ json: LEDGER }))
  await page.route('**/api/admin/users/*/pending-grants', (route) => route.fulfill(pending))
}

async function openAccessTab(mount: any, page: Page) {
  await mount(<DashboardWrapper><AppUserLinkHarness /></DashboardWrapper>)
  await page.getByRole('button', { name: NICKNAME }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: APP.drawer.tabs.access }).first().click()
  return dialog
}

for (const size of [
  { name: '1440', width: 1440, height: 1300 },
  { name: '390', width: 390, height: 1500 },
]) {
  test(`#1385 BR-MONETIZACAO-095 the record shows the pending, active and revoked passes and the premium day at ${size.name} px`, async ({ mount, page }) => {
    await page.setViewportSize({ width: size.width, height: size.height })
    await serveRecord(page, { status: 200, json: PENDING_ENVELOPE })
    const dialog = await openAccessTab(mount, page)

    const section = dialog.getByRole('region', { name: PENDING.title })
    await expect(section).toContainText(PENDING.status_pending)
    await expect(section).toContainText(PENDING.status_revoked)
    await expect(section).toContainText('tuggi_pass_15d')
    await expect(section).toContainText('15 dias')
    await expect(section).toContainText(PENDING.premium_day_label)
    await expect(section).not.toContainText(PENDING.premium_day_available)

    const main = dialog.locator('main')
    expect(await main.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    if (CAPTURE) {
      await page.waitForTimeout(400)
      await page.screenshot({ path: `${CAPTURE}/ficha-usuario-passes-${size.name}.png` })
    }
  })
}

test('#1385 BR-MONETIZACAO-094 an account with no premium day row says whether it is still on offer', async ({ mount, page }) => {
  await serveRecord(page, { status: 200, json: { user_id: USER_ID, premium_day_available: true, grants: [] } })
  const dialog = await openAccessTab(mount, page)
  const section = dialog.getByRole('region', { name: PENDING.title })
  await expect(section).toContainText(PENDING.premium_day_available)
  await expect(section).toContainText(PENDING.empty)
})

test('#1385 a failed read of the passes says so with a retry, and never prints an empty list', async ({ mount, page }) => {
  await serveRecord(page, { status: 500, json: { error: { code: 'unknown' } } })
  const dialog = await openAccessTab(mount, page)
  const section = dialog.getByRole('region', { name: PENDING.title })
  await expect(section.getByRole('alert')).toContainText(PENDING.error)
  await expect(section).not.toContainText(PENDING.empty)
  await expect(section.getByRole('button', { name: PENDING.retry })).toBeVisible()
})

test('#1385 a viewer gets the forbidden sentence, not an error box', async ({ mount, page }) => {
  await serveRecord(page, { status: 403, json: { error: { code: 'forbidden' } } })
  const dialog = await openAccessTab(mount, page)
  const section = dialog.getByRole('region', { name: PENDING.title })
  await expect(section).toContainText(PENDING.forbidden)
  await expect(section.getByRole('alert')).toHaveCount(0)
})

// ---------------------------------------------------------------------------
// The place's record
// ---------------------------------------------------------------------------

const SHORTS = [
  { id: 's1', attraction_id: 'poi-1', language: 'pt-br', gender: 'male', name: 'Pedra do Sal', description_text: 'Pedra do Sal, do lado do mar: aqui nasceu o samba carioca.', audio_url: 'https://ct-fixture.supabase.co/storage/v1/object/public/travel-app-audios/short_audio/poi-1/poi-1-pt-br-male.mp3', generating_since: null, updated_at: '2026-12-09T10:00:00Z' },
  { id: 's2', attraction_id: 'poi-1', language: 'en-us', gender: 'male', name: 'Salt Rock', description_text: 'Salt Rock, by the sea: where Rio samba was born.', audio_url: null, generating_since: null, updated_at: '2026-12-09T10:05:00Z' },
]

for (const size of [
  { name: '1440', width: 1440, height: 900 },
  { name: '390', width: 390, height: 844 },
]) {
  test(`#1385 BR-CONTEUDO-011 the place's record lists the short per language and voice at ${size.name} px`, async ({ mount, page }) => {
    await page.setViewportSize({ width: size.width, height: size.height })
    await page.route('**/rest/v1/attraction_free_descriptions*', (route) => route.fulfill({ json: SHORTS }))
    await mount(
      <Wrapper>
        <div className="p-6 bg-gray-50"><FreeShortDescriptions attractionId="poi-1" canEdit /></div>
      </Wrapper>
    )

    const band = page.getByRole('region', { name: FREE.title })
    await expect(band).toContainText('Pedra do Sal, do lado do mar')
    await expect(band).toContainText(FREE.no_audio)
    await expect(band.getByRole('button', { name: FREE.regenerate_cta })).toHaveCount(2)
    if (CAPTURE) await page.screenshot({ path: `${CAPTURE}/ficha-ponto-curta-${size.name}.png` })
  })
}

test('#1385 security review: a viewer, whom RLS does not let read the shorts, gets no band and no read', async ({ mount, page }) => {
  let reads = 0
  await page.route('**/rest/v1/attraction_free_descriptions*', (route) => {
    reads += 1
    return route.fulfill({ json: [] })
  })
  await mount(<Wrapper><div data-testid="host"><FreeShortDescriptions attractionId="poi-1" canEdit={false} /></div></Wrapper>)
  await expect(page.getByTestId('host')).toBeAttached()
  await expect(page.getByRole('region', { name: FREE.title })).toHaveCount(0)
  await expect(page.getByText(FREE.empty)).toHaveCount(0)
  expect(reads).toBe(0)
})

test('#1385 a failed read of the short says so, and a place with none says it has none', async ({ mount, page }) => {
  await page.route('**/rest/v1/attraction_free_descriptions*', (route) =>
    route.fulfill({ status: 500, json: { code: '57014', message: 'timeout' } })
  )
  await mount(<Wrapper><FreeShortDescriptions attractionId="poi-1" canEdit /></Wrapper>)
  const band = page.getByRole('region', { name: FREE.title })
  await expect(band.getByRole('alert')).toContainText(FREE.error)
  await expect(band).not.toContainText(FREE.empty)
})

test('#1385 a place with no short says it has none', async ({ mount, page }) => {
  await page.route('**/rest/v1/attraction_free_descriptions*', (route) => route.fulfill({ json: [] }))
  await mount(<Wrapper><FreeShortDescriptions attractionId="poi-1" canEdit /></Wrapper>)
  await expect(page.getByRole('region', { name: FREE.title })).toContainText(FREE.empty)
})
