/**
 * #1323: the period grant in a real browser, in Brazil's zone, on the day of the card.
 *
 * Two defects this suite holds closed. Picking "Prazo de acesso" with no date threw `RangeError`
 * during render and took the CMS down; and the picked day was read as UTC midnight, so 15/12 was
 * confirmed as 14/12. The third claim is BR-MONETIZACAO-017: the last day the field offers is a day
 * the credit route accepts (`maxPeriodEnd`, one year from the grant), measured on the body the
 * dialog actually sends.
 *
 * `CT_CAPTURE_DIR` set = the compose and confirm steps are written there at 1440 and 390 px.
 *
 * Run with: npx playwright test -c playwright-ct.config.ts grant-credit-1323
 */

import { test, expect } from '@playwright/experimental-ct-react'
import type { Page } from '@playwright/test'
import ptMessages from '@/messages/pt.json'
import { GrantCreditHarness } from './grant-credit-1323-helpers'
import { CT_USER_ID } from './grant-credit-1323-fixtures'

const CREDIT = ptMessages.Pages.AppUsers.credit
const CAPTURE = process.env.CT_CAPTURE_DIR
/** The day of the card, in Brazil: the maximum is 28/11/2027, not 29/11/2027. */
const NOW = new Date('2026-11-29T15:25:00-03:00')
const PRO_TIER = { id: '0b4c1f7e-2d8a-4f43-9a51-7d6e2c3b1a90', display_name: 'Pro', name: 'pro' }

test.use({ timezoneId: 'America/Sao_Paulo', locale: 'pt-BR' })

type Sent = { ends_at?: string; grant_type?: string }

async function serve(page: Page, sent: Sent[]) {
  await page.clock.setFixedTime(NOW)
  await page.route('**/rest/v1/subscription_tiers**', (route) =>
    route.fulfill({
      json: [PRO_TIER, { id: '6a0e1f7e-2d8a-4f43-9a51-7d6e2c3b1a91', display_name: 'Free', name: 'free' }],
    })
  )
  await page.route(`**/api/admin/users/${CT_USER_ID}/credit**`, async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ json: { ok: true, state: 'free', balance_minutes: 0, ends_at: null } })
      return
    }
    const body = route.request().postDataJSON() as Sent
    sent.push(body)
    await route.fulfill({ json: { ok: true, ends_at: body.ends_at, requested_ends_at: body.ends_at } })
  })
}

function watchCrashes(page: Page): string[] {
  const crashes: string[] = []
  page.on('pageerror', (error) => crashes.push(error.message))
  return crashes
}

for (const size of [
  { name: '1440', width: 1440, height: 900 },
  { name: '390', width: 390, height: 844 },
]) {
  test(`#1323 picking the period with no date keeps the dialog on screen, at ${size.name} px`, async ({ mount, page }) => {
    await page.setViewportSize({ width: size.width, height: size.height })
    const crashes = watchCrashes(page)
    await serve(page, [])
    const component = await mount(<GrantCreditHarness />)

    await component.getByLabel(new RegExp(CREDIT.form.type_until)).check()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await expect(dialog.getByLabel(CREDIT.form.until_date)).toHaveValue('')
    await expect(dialog.getByRole('button', { name: CREDIT.form.review })).toBeDisabled()

    // Clearing a filled field is the second way the old render threw.
    await dialog.getByLabel(CREDIT.form.until_date).fill('2026-12-15')
    await dialog.getByLabel(CREDIT.form.until_date).fill('')
    await expect(dialog).toBeVisible()
    expect(crashes).toEqual([])
    if (CAPTURE) await page.screenshot({ path: `${CAPTURE}/concessao-prazo-${size.name}.png`, fullPage: true })
  })
}

test('#1323 the picked day is the day in the confirmation, in the button and in the request', async ({ mount, page }) => {
  const sent: Sent[] = []
  const crashes = watchCrashes(page)
  await serve(page, sent)
  const component = await mount(<GrantCreditHarness />)

  await component.getByLabel(new RegExp(CREDIT.form.type_until)).check()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel(CREDIT.form.until_date).fill('2026-12-15')
  // Free is active in the table and never offered: only Pro is a choice.
  const licence = dialog.getByLabel(CREDIT.form.license)
  await expect(licence.locator('option')).toHaveText(['—', 'Pro'])
  await licence.selectOption(PRO_TIER.id)
  await dialog.getByRole('button', { name: CREDIT.form.review }).click()

  await expect(dialog.getByText('Conceder acesso ilimitado a hoppy-otter · hoppy@example.com até 15/12/2026.')).toBeVisible()
  await expect(dialog).not.toContainText('14/12/2026')
  const confirm = dialog.getByRole('button', { name: 'Conceder acesso até 15/12/2026' })
  await expect(confirm).toBeVisible()
  if (CAPTURE) await page.screenshot({ path: `${CAPTURE}/concessao-confirmacao-1440.png`, fullPage: true })

  await confirm.click()
  await expect(dialog.getByText(/Acesso ilimitado até 15\/12\/2026/)).toBeVisible()
  expect(sent).toHaveLength(1)
  // The last second of 15/12 in Brazil.
  expect(sent[0].ends_at).toBe('2026-12-16T02:59:59.000Z')
  expect(crashes).toEqual([])
})

test('BR-MONETIZACAO-017: the maximum the field offers is accepted by the route rule', async ({ mount, page }) => {
  const sent: Sent[] = []
  await serve(page, sent)
  const component = await mount(<GrantCreditHarness />)

  await component.getByLabel(new RegExp(CREDIT.form.type_until)).check()
  const dialog = page.getByRole('dialog')
  const field = dialog.getByLabel(CREDIT.form.until_date)
  await expect(field).toHaveAttribute('max', '2027-11-28')
  await expect(dialog.getByText('No máximo 28/11/2027.')).toBeVisible()

  await field.fill('2027-11-28')
  await dialog.getByLabel(CREDIT.form.license).selectOption(PRO_TIER.id)
  await dialog.getByRole('button', { name: CREDIT.form.review }).click()
  await dialog.getByRole('button', { name: 'Conceder acesso até 28/11/2027' }).click()
  await expect(dialog.getByText(/Acesso ilimitado até 28\/11\/2027/)).toBeVisible()

  // `maxPeriodEnd(now)` of the credit route: the same instant one calendar year ahead, on the
  // server's UTC calendar. Above it the route answers `until_too_far`.
  const limit = new Date(NOW.getTime())
  limit.setUTCFullYear(limit.getUTCFullYear() + 1)
  expect(new Date(sent[0].ends_at!).getTime()).toBeLessThanOrEqual(limit.getTime())
})

test('#1323 a date past the maximum never reaches the review', async ({ mount, page }) => {
  await serve(page, [])
  const component = await mount(<GrantCreditHarness />)

  await component.getByLabel(new RegExp(CREDIT.form.type_until)).check()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel(CREDIT.form.until_date).fill('2027-11-29')
  await dialog.getByLabel(CREDIT.form.license).selectOption(PRO_TIER.id)
  await expect(dialog.getByRole('button', { name: CREDIT.form.review })).toBeDisabled()
})
