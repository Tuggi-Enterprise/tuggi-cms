/**
 * #1320 lote 8: one Escape closes one dialog. `useDialogShell` used to put a key listener on the
 * document for every open shell, so a drawer opened over another (the coupon over the client
 * record) went away together with the one under it on a single Escape.
 */

import { test, expect } from '@playwright/experimental-ct-react'
import { NestedDrawers } from './dialog-shell-nested-1320-helpers'

test('Escape closes only the top drawer, focus returns under it, the second Escape closes the bottom one', async ({ mount, page }) => {
  await mount(<NestedDrawers />)
  await page.getByRole('button', { name: 'open record' }).click()
  await page.getByRole('button', { name: 'open coupon' }).click()
  await expect(page.getByRole('dialog', { name: 'coupon' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'close coupon' })).toBeFocused()

  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'coupon' })).toHaveCount(0)
  await expect(page.getByRole('dialog', { name: 'record' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'open coupon' })).toBeFocused()
  await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe('hidden')

  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'record' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'open record' })).toBeFocused()
  await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe('')
})

test('a drawer opened again after the stack emptied still closes on Escape', async ({ mount, page }) => {
  await mount(<NestedDrawers />)
  for (let round = 0; round < 2; round++) {
    await page.getByRole('button', { name: 'open record' }).click()
    await expect(page.getByRole('dialog', { name: 'record' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', { name: 'record' })).toHaveCount(0)
  }
})
