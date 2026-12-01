/**
 * #1375 in a real browser, the API answered by `page.route`: the two tables of the Painel tab of
 * `/admin/trip-reminder` read who, when, where and how long, one line per nickname (operator orders
 * of 2026-12-01, BR-USUARIO-055 item 6.c). A row with no nickname is one line with the empty cell of
 * the CMS. Lines go by month, the ones without a month last, then by nickname. No count column.
 *
 * `CT_CAPTURE_DIR` set = the inspection screenshots of the tab are written there (1440 and 390 px).
 *
 * Run with: npx playwright test -c playwright-ct.config.ts trip-reminder-1375
 */

import { test, expect } from '@playwright/experimental-ct-react'
import type { Locator, Page } from '@playwright/test'
import { TripReminderHarness } from './trip-reminder-helpers'
import { NOW_CREDITS, PANEL, SENDS, SETTINGS } from './trip-reminder-fixtures'

const CAPTURE = process.env.CT_CAPTURE_DIR

async function serve(page: Page) {
  await page.route('**/api/admin/trip-reminder/settings', (route) => route.fulfill({ json: SETTINGS }))
  await page.route('**/api/admin/trip-reminder/sends**', (route) => route.fulfill({ json: { sends: SENDS } }))
  await page.route('**/api/admin/trip-reminder/panel', (route) => route.fulfill({ json: PANEL }))
  await page.route('**/api/admin/trip-reminder/now-credits', (route) => route.fulfill({ json: NOW_CREDITS }))
}

/** The text of every cell, the month normalized so the abbreviation dot of the ICU build does not matter. */
const cells = (rows: Locator) =>
  rows.evaluateAll((trs) =>
    trs.map((tr) => [...tr.querySelectorAll('td')].map((td) => (td.textContent ?? '').replace(/\s+/g, ' ').trim().replace(/^([a-z]{3})\. de/, '$1 de'))),
  )

for (const size of [
  { name: '1440', width: 1440, height: 900 },
  { name: '390', width: 390, height: 844 },
]) {
  test(`#1375 BR-USUARIO-055 item 6.c: one line per nickname, who, when, where and how long, by month then nickname, at ${size.name} px`, async ({ mount, page }) => {
    await page.setViewportSize({ width: size.width, height: size.height })
    await serve(page)
    const component = await mount(<TripReminderHarness />)

    const trips = component.getByRole('region', { name: 'Quem vai, quando, para onde e por quanto tempo' })
    await expect(trips.getByRole('table')).toBeVisible()
    expect(await trips.locator('th').allTextContents()).toEqual(['Quem', 'Quando', 'Onde', 'Quanto tempo'])
    // Ana (a row of her own) comes before Bruno and Carla; the line with no one closes March; no month is last.
    expect(await cells(trips.locator('tbody tr'))).toEqual([
      ['Ana', 'dez de 2026', expect.stringMatching(/Brasil· Búzios$/), 'De 4 a 7 dias'],
      ['Bruno', 'dez de 2026', expect.stringMatching(/Brasil· Búzios$/), 'Até 3 dias'],
      ['Carla', 'dez de 2026', expect.stringMatching(/Brasil· Búzios$/), 'Até 3 dias'],
      ['Lia', 'dez de 2026', expect.stringMatching(/Portugal· Lisboa$/), 'Mais de 7 dias'],
      ['Marcos', 'dez de 2026', expect.stringMatching(/Portugal· Lisboa$/), 'Mais de 7 dias'],
      ['—', 'jan de 2027', expect.stringMatching(/Brasil· Paraty$/), 'Sem duração'],
      ['Zé', 'mar de 2027', expect.stringMatching(/França$/), 'Mais de 7 dias'],
      ['—', 'mar de 2027', 'Sem destino', 'De 4 a 7 dias'],
      ['Rita', 'Sem data', expect.stringMatching(/Brasil· Ouro Preto$/), 'Até 3 dias'],
    ])
    await expect(trips.getByText(/^Uma conta pode ter várias viagens/)).toBeVisible()

    const wishes = component.getByRole('region', { name: 'Desejos de destino' })
    expect(await wishes.locator('th').allTextContents()).toEqual(['Quem', 'Quando quer ir', 'Onde'])
    expect(await cells(wishes.locator('tbody tr'))).toEqual([
      ['Hana', 'abr de 2027', expect.stringMatching(/Japão$/)],
      ['Bia', 'set de 2027', expect.stringMatching(/Itália· Roma$/)],
      ['Caio', 'set de 2027', expect.stringMatching(/Itália· Roma$/)],
      ['—', 'Sem mês', expect.stringMatching(/Itália· Roma$/)],
    ])
    // The badge still reads the total of wishes, not the number of lines.
    await expect(wishes.getByText('Desejos de destino: 14')).toBeVisible()
    await expect(wishes.getByText(/Não são viagens e não entram nas contagens acima\.$/)).toBeVisible()

    if (CAPTURE) await page.screenshot({ path: `${CAPTURE}/painel-1375-${size.name}.png`, fullPage: true })
  })
}
