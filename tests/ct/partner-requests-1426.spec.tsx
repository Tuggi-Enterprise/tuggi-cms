/**
 * #1426 — the document changes in the band of partner requests, in a real browser. BR-B2B-066 item
 * 6.e.iii: the document now and the new one, the mark of a document already another partner's with
 * "Aprovar" disabled, the refusal with its reason and the cancellation without one.
 *
 * `CT_CAPTURE_DIR` set = the inspection screenshots are written there (1440 and 390 px).
 *
 * Run with: npx playwright test -c playwright-ct.config.ts partner-requests-1426
 */

import { test, expect } from '@playwright/experimental-ct-react'
import type { Route } from '@playwright/test'
import { PartnerRequestsBandHarness } from './partner-requests-helpers'
import { DOCUMENT_CHANGES, REQUESTS } from './partner-requests-fixtures'

const CAPTURE = process.env.CT_CAPTURE_DIR

async function routes(page: import('@playwright/test').Page, posts: unknown[]) {
  await page.route('**/api/admin/partner-requests', (route: Route) => route.fulfill({ json: { requests: [REQUESTS[0]] } }))
  await page.route('**/api/admin/document-changes', (route: Route) => route.fulfill({ json: { changes: DOCUMENT_CHANGES } }))
  await page.route('**/api/admin/document-changes/*', async (route: Route) => {
    const body = route.request().postDataJSON() as { decision: string }
    posts.push(body)
    const kind = body.decision === 'refuse' ? 'refused' : 'canceled'
    await route.fulfill({ json: { outcome: { kind } } })
  })
}

for (const width of [1440, 390]) {
  test(`#1426 BR-B2B-066 6.e.iii at ${width} px: the second table, the mark and "Aprovar" disabled on it`, async ({ mount, page }) => {
    await page.setViewportSize({ width, height: 900 })
    await routes(page, [])
    const component = await mount(<PartnerRequestsBandHarness />)

    await expect(component.getByRole('heading', { name: 'Trocas de documento' })).toBeVisible()
    const clean = component.getByRole('row').filter({ hasText: 'CNPJ 11.222.333/0001-81' })
    await expect(clean.getByRole('button', { name: 'Aprovar' })).toBeEnabled()
    const marked = component.getByRole('row').filter({ hasText: 'CPF 390.533.447-05' })
    await expect(marked.getByText('Documento já está em outro parceiro')).toBeVisible()
    await expect(marked.getByRole('button', { name: 'Aprovar' })).toBeDisabled()
    if (CAPTURE) await page.screenshot({ path: `${CAPTURE}/fila-trocas-de-documento-${width}.png`, fullPage: true })
  })
}

test('#1426 BR-B2B-066 6.e.iii: refusing sends the reason, cancelling sends none', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const posts: unknown[] = []
  await routes(page, posts)
  const component = await mount(<PartnerRequestsBandHarness />)

  const marked = component.getByRole('row').filter({ hasText: 'CPF 390.533.447-05' })
  await marked.getByRole('button', { name: 'Recusar' }).click()
  const confirm = component.getByRole('button', { name: 'Recusar com este motivo' })
  await expect(confirm).toBeDisabled()
  await component.getByLabel(/Motivo da recusa/).fill('Não conseguimos confirmar que o documento é seu.')
  await confirm.click()
  await expect(component.getByText('Troca recusada. O documento anterior continua, e a pessoa vê o motivo no painel.')).toBeVisible()
  expect(posts[0]).toEqual({ decision: 'refuse', reason: 'Não conseguimos confirmar que o documento é seu.' })

  const clean = component.getByRole('row').filter({ hasText: 'CNPJ 11.222.333/0001-81' })
  await clean.getByRole('button', { name: 'Cancelar a pedido da pessoa' }).click()
  await component.getByRole('button', { name: 'Cancelar a troca' }).click()
  await expect(component.getByText('Troca cancelada. O documento anterior continua.')).toBeVisible()
  expect(posts[1]).toEqual({ decision: 'cancel', reason: null })
})
