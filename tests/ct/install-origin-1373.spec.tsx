/**
 * #1373: Reports › Install origin painted in Chromium with the read mocked. The footer of both tables,
 * each week's column and the first number on top close on one total (BR-USUARIO-032 item 2.f.iii,
 * totals only); no week before the frontier appears (DS-COMPONENTE-084); the five page states; axe
 * clean at 1440 and 390; at 390 only the chart and the tables scroll sideways.
 *
 * Set CT_CAPTURE_DIR=<dir> to also write the 1440 and 390 captures.
 */

import { test, expect } from '@playwright/experimental-ct-react'
import type { Page, Route } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { InstallOriginHarness } from './install-origin-1373-helpers'
import { NOW_AT_START, NOW_WITH_DATA, rowsWithData } from './install-origin-1373-fixtures'
import {
  INSTALL_ORIGIN_START,
  installOriginReport,
  mondayOf,
  parseInstallOriginRows,
  periodRange,
  periodWeeks,
} from '@/lib/acquisition/install-origin'

const SHOTS = process.env.CT_CAPTURE_DIR
const ROUTE = /\/api\/dashboard\/reports\/install-origin\?/
const int = new Intl.NumberFormat('pt')

type Rows = ReturnType<typeof rowsWithData>

/** Answers like the admin route: the parsed rows of the weeks between `from` and `to`, in `{ data }`. */
function answer(rows: Rows) {
  return (route: Route) => {
    const q = new URL(route.request().url()).searchParams
    const from = q.get('from') ?? ''
    const to = q.get('to') ?? ''
    const body = parseInstallOriginRows(rows.filter((r) => r.week_start >= mondayOf(from) && r.week_start <= to))
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: body }) })
  }
}

/** The clock and the viewport go before the mount: the page reads today and the width when it mounts. */
async function prepare(page: Page, now: Date, width: number) {
  await page.clock.setFixedTime(now)
  await page.setViewportSize({ width, height: 1000 })
}

async function shot(page: Page, name: string, width: number) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/install-origin-1373-${name}-${width}.png`, fullPage: true })
}

async function axeClean(page: Page) {
  const result = await new AxeBuilder({ page }).include('#root').analyze()
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
}

for (const width of [1440, 390]) {
  test(`BR-USUARIO-032 item 2.f.iii: 12 weeks by default, every total closes on the top number (${width})`, async ({ mount, page }) => {
    const rows = rowsWithData()
    await page.route(ROUTE, answer(rows))
    await prepare(page, NOW_WITH_DATA, width)
    await mount(<InstallOriginHarness />)

    await expect(page.getByTestId('install-origin-period')).toHaveValue('12w')
    const range = periodRange('12w', '2027-02-24')
    const weeks = periodWeeks(range)
    const filtered = rows.filter((r) => r.week_start >= mondayOf(range.from))
    const report = installOriginReport(parseInstallOriginRows(filtered) ?? [], weeks)
    const total = int.format(report.totals.total)

    await expect(page.locator('[data-testid^="install-origin-weeks-col-"]')).toHaveCount(12)
    await expect(page.getByText(total, { exact: true }).first()).toBeVisible()
    for (const table of ['install-origin-by-origin', 'install-origin-by-landing']) {
      const footer = page.getByTestId(`${table}-total`).locator('td')
      await expect(footer.nth(weeks.length)).toHaveText(total)
      for (let i = 0; i < weeks.length; i++) await expect(footer.nth(i)).toHaveText(int.format(report.byWeek[i].total))
    }
    for (const w of report.byWeek) {
      await expect(page.getByTestId(`install-origin-weeks-col-${w.week}`)).toContainText(`${int.format(w.total)} no total`)
    }
    await expect(page.getByTestId('install-origin-by-landing').locator('tbody tr')).toHaveCount(8 + 2)

    if (width === 390) {
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      expect(overflow).toBeLessThanOrEqual(0)
    }
    await axeClean(page)
    await shot(page, 'data', width)
  })

  test(`empty, never: since the start with no row, a link to Acquisition (${width})`, async ({ mount, page }) => {
    await page.route(ROUTE, answer([]))
    await prepare(page, NOW_AT_START, width)
    await mount(<InstallOriginHarness />)
    await expect(page.getByTestId('install-origin-period')).toHaveValue('all')
    await expect(page.getByText('Nenhuma instalação com origem gravada ainda.', { exact: false })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Ver Aquisição' })).toBeVisible()
    await axeClean(page)
    await shot(page, 'empty-never', width)
  })
}

test('DS-COMPONENTE-084: since the start, the first column is the frontier week, marked partial', async ({ mount, page }) => {
  await page.route(ROUTE, answer(rowsWithData()))
  await prepare(page, NOW_WITH_DATA, 1440)
  await mount(<InstallOriginHarness search="period=all" />)
  const first = page.locator('[data-testid^="install-origin-weeks-col-"]').first()
  await expect(first).toHaveAttribute('data-testid', `install-origin-weeks-col-${mondayOf(INSTALL_ORIGIN_START)}`)
  await expect(first).toContainText('desde')
  await expect(page.getByTestId(`install-origin-weeks-col-${mondayOf('2027-02-24')}`)).toContainText('até hoje')
})

test('empty, only in the period: the button switches to since the start', async ({ mount, page }) => {
  const early = rowsWithData().filter((r) => r.week_start === mondayOf(INSTALL_ORIGIN_START))
  await page.route(ROUTE, answer(early))
  await prepare(page, NOW_WITH_DATA, 1440)
  await mount(<InstallOriginHarness />)
  await page.getByRole('button', { name: 'Ver desde o início' }).click()
  await expect(page.getByTestId('install-origin-period')).toHaveValue('all')
  await expect(page.getByTestId('install-origin-by-origin')).toBeVisible()
  await shot(page, 'empty-period-after', 1440)
})

test('error: the numbers and cards go, Tentar de novo reads again', async ({ mount, page }) => {
  let calls = 0
  const ok = answer(rowsWithData())
  await page.route(ROUTE, (route) => {
    calls++
    // The hook retries once, so the first two answers are the failure the operator sees.
    if (calls <= 2) return route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: 'install origin read refused', code: 'XX000' }) })
    return ok(route)
  })
  await prepare(page, NOW_WITH_DATA, 1440)
  await mount(<InstallOriginHarness />)
  await expect(page.getByRole('alert')).toContainText('Não foi possível carregar a origem das instalações.')
  await expect(page.getByTestId('install-origin-by-origin')).toHaveCount(0)
  await shot(page, 'error', 1440)
  await page.getByRole('button', { name: 'Tentar de novo' }).click()
  await expect(page.getByTestId('install-origin-by-origin')).toBeVisible()
})

test('loading: header and period drawn, the rest in skeleton', async ({ mount, page }) => {
  await page.route(ROUTE, () => new Promise(() => undefined))
  await prepare(page, NOW_WITH_DATA, 1440)
  await mount(<InstallOriginHarness />)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Origem das instalações')
  await expect(page.getByRole('status').first()).toBeVisible()
  await shot(page, 'loading', 1440)
})
