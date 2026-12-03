/**
 * #1422 — nationality, the WhatsApp of any country and the languages the person speaks in the queue,
 * in a real browser. BR-B2B-066 items 2.b and 2.c, BR-COMUNICACAO-024 item 2.
 *
 * `CT_CAPTURE_DIR` set = the inspection screenshots are written there (1440 and 390 px).
 *
 * Run with: npx playwright test -c playwright-ct.config.ts partner-requests-1422
 */

import { test, expect } from '@playwright/experimental-ct-react'
import type { Route } from '@playwright/test'
import { PartnerRequestsBandHarness } from './partner-requests-helpers'
import { NATIONALITY_REQUESTS, REQUESTS } from './partner-requests-fixtures'

const CAPTURE = process.env.CT_CAPTURE_DIR

for (const size of [
  { name: '1440', width: 1440, height: 900 },
  { name: '390', width: 390, height: 844 },
]) {
  test(`#1422 BR-B2B-066 2.b and 2.c at ${size.name} px: nationality, international WhatsApp, spoken languages`, async ({ mount, page }) => {
    await page.setViewportSize({ width: size.width, height: size.height })
    await page.route('**/api/admin/partner-requests', (route: Route) =>
      route.fulfill({ json: { requests: [...NATIONALITY_REQUESTS, REQUESTS[0]] } })
    )
    const component = await mount(<PartnerRequestsBandHarness />)

    const lucas = component.getByRole('row', { name: /Lucas Peeters/ })
    await expect(lucas.getByText('Nacionalidade: Bélgica')).toBeVisible()
    await expect(lucas.getByRole('link', { name: '+32470123456' })).toHaveAttribute('href', 'https://wa.me/32470123456')
    await expect(lucas.getByText('Idiomas que fala: francês, holandês, inglês')).toBeVisible()

    const ana = component.getByRole('row', { name: /Ana Souza/ })
    await expect(ana.getByRole('link', { name: '+5524999998888' })).toHaveAttribute('href', 'https://wa.me/5524999998888')
    await expect(ana.getByText(/Nacionalidade/)).toHaveCount(0)
    if (CAPTURE) await page.screenshot({ path: `${CAPTURE}/fila-nacionalidade-${size.name}.png`, fullPage: true })
  })
}
