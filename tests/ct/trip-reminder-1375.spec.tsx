/**
 * #1375 in a real browser, the API answered by `page.route`: the two tables of the Painel tab of
 * `/admin/trip-reminder` gain the column "Quem", the nicknames of who goes or wants to go, comma
 * separated, before the count (operator order of 2026-12-01, BR-USUARIO-055 item 6.c). A row with no
 * nickname shows the empty cell of the CMS. The intros no longer say the panel never shows a person.
 *
 * `CT_CAPTURE_DIR` set = the inspection screenshots of the tab are written there (1440 and 390 px).
 *
 * Run with: npx playwright test -c playwright-ct.config.ts trip-reminder-1375
 */

import { test, expect } from '@playwright/experimental-ct-react'
import type { Page } from '@playwright/test'
import { TripReminderHarness } from './trip-reminder-helpers'
import { NOW_CREDITS, PANEL, SENDS, SETTINGS } from './trip-reminder-fixtures'

const CAPTURE = process.env.CT_CAPTURE_DIR

async function serve(page: Page) {
  await page.route('**/api/admin/trip-reminder/settings', (route) => route.fulfill({ json: SETTINGS }))
  await page.route('**/api/admin/trip-reminder/sends**', (route) => route.fulfill({ json: { sends: SENDS } }))
  await page.route('**/api/admin/trip-reminder/panel', (route) => route.fulfill({ json: PANEL }))
  await page.route('**/api/admin/trip-reminder/now-credits', (route) => route.fulfill({ json: NOW_CREDITS }))
}

const cells = (rows: import('@playwright/test').Locator) =>
  rows.evaluateAll((trs) => trs.map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent?.trim())))

for (const size of [
  { name: '1440', width: 1440, height: 900 },
  { name: '390', width: 390, height: 844 },
]) {
  test(`#1375 BR-USUARIO-055 item 6.c: the trips and the wishes name who, by the nickname, before the count, at ${size.name} px`, async ({ mount, page }) => {
    await page.setViewportSize({ width: size.width, height: size.height })
    await serve(page)
    const component = await mount(<TripReminderHarness />)

    const trips = component.getByRole('region', { name: 'Viagens por destino, mês e duração' })
    await expect(trips.getByRole('table')).toBeVisible()
    expect(await trips.locator('th').allTextContents()).toEqual(['Mês', 'Destino', 'Duração', 'Quem', 'Viagens'])
    const tripRows = await cells(trips.locator('tbody tr'))
    expect(tripRows.map((r) => r.slice(3))).toEqual([
      ['Ana, Bruno, Carla', '9'],
      ['Davi', '5'],
      ['Lia, Marcos', '6'],
      ['—', '9'],
      ['Zé', '2'],
      ['—', '4'],
      ['Rita', '3'],
    ])

    const wishes = component.getByRole('region', { name: 'Desejos de destino' })
    expect(await wishes.locator('th').allTextContents()).toEqual(['Quando quer ir', 'Destino', 'Quem', 'Desejos'])
    const wishRows = await cells(wishes.locator('tbody tr'))
    expect(wishRows.map((r) => r.slice(2))).toEqual([
      ['Bia, Caio', '6'],
      ['—', '3'],
      ['Hana', '5'],
    ])

    // The sentence that stopped being true is gone from both intros.
    await expect(component.getByText(/nunca a pessoa/)).toHaveCount(0)
    await expect(trips.getByText(/^Uma conta pode ter várias viagens/)).toBeVisible()
    await expect(wishes.getByText(/Não são viagens e não entram nas contagens acima\.$/)).toBeVisible()

    if (CAPTURE) await page.screenshot({ path: `${CAPTURE}/painel-1375-${size.name}.png`, fullPage: true })
  })
}
