/**
 * #1594: the list of creator activations (spec `docs/design/spec-ativacao-de-criadores-2026-12.md`). Every pill has
 * its text, the link shows only on the air (BR-ROTA-003 item 5: "só abre com este link", never "private"), opens
 * without data say so instead of 0, and the stops still missing as POIs open under the row.
 *
 * `CT_CAPTURE_DIR` set = the screenshots at 1440 and 390 px are written there.
 */
import { test, expect } from '@playwright/experimental-ct-react'
import { CreatorActivationHarness } from './creator-activation-1594-helpers'

const CAPTURE = process.env.CT_CAPTURE_DIR

test('#1594: one row of each state, the link only on the air, and the total leaves the removed out', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const c = await mount(<CreatorActivationHarness />)
  await expect(c.getByRole('heading', { level: 1 })).toHaveText('Ativação de criadores')
  for (const pill of ['No ar', 'Aguardando aprovação', 'Perfil criado, sem roteiro', 'Passou para a conta dele', 'Removido']) {
    await expect(c.getByText(pill, { exact: true })).toBeVisible()
  }
  await expect(c.getByText('tuggi.app/r/paraty-em-um-dia-da-ana')).toHaveCount(1)
  await expect(c.getByRole('button', { name: 'Copiar link' })).toHaveCount(1)
  await expect(c.getByText('4', { exact: true }).first()).toBeVisible()
  await expect(c.getByText('sem dado').first()).toBeVisible()
  await expect(c.getByRole('link', { name: /Abrir no Portal como @/ })).toHaveCount(3)
  await expect(c.getByRole('button', { name: 'Passar para a conta dele' })).toHaveCount(2)
  await expect(c.getByText(/privad/i)).toHaveCount(0)
  await c.getByRole('button', { name: /5 de 7 paradas/ }).click()
  await expect(c.getByText('Cais do Porto')).toBeVisible()
  await expect(c.getByRole('link', { name: 'Criar POI' })).toHaveCount(2)
  if (CAPTURE) {
    await page.screenshot({ path: `${CAPTURE}/creator-activation-1440.png`, fullPage: true })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.screenshot({ path: `${CAPTURE}/creator-activation-390.png`, fullPage: true })
  }
})

test('#1594 BR-ROTA-013 item 3: an editor with the module sees no link to the Portal; transfer and remove stay', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const c = await mount(<CreatorActivationHarness canOpenPortal={false} />)
  await expect(c.getByRole('link', { name: /Abrir no Portal como @/ })).toHaveCount(0)
  await expect(c.getByRole('button', { name: 'Passar para a conta dele' })).toHaveCount(2)
  await expect(c.getByRole('button', { name: 'Tirar do ar' })).toHaveCount(3)
  await expect(c.getByText('lu***@ex***.com')).toBeVisible()
})

test('#1594: empty, loading and read error each have their panel', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const empty = await mount(<CreatorActivationHarness rows={[]} />)
  await expect(empty.getByText('Nenhuma ativação ainda. Cole o link de um post para começar.')).toBeVisible()
  if (CAPTURE) await page.screenshot({ path: `${CAPTURE}/creator-activation-empty-1440.png` })
  await empty.unmount()
  const loading = await mount(<CreatorActivationHarness loading />)
  await expect(loading.getByRole('status')).toBeVisible()
  await loading.unmount()
  const failed = await mount(<CreatorActivationHarness error />)
  await expect(failed.getByRole('alert')).toContainText('Não deu para carregar as ativações.')
})
