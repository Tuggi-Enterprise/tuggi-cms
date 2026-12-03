/**
 * #1423 — the document of another country in the queue, in a real browser. BR-B2B-066 item 5.a:
 * the company of another country with its representative, the country of the document always
 * shown, and the repeated document marked the same way as the CPF.
 *
 * `CT_CAPTURE_DIR` set = the inspection screenshot is written there (1440 px; the queue is a
 * desktop table, `.claude/rules/cms-padrao-de-pagina.md`).
 *
 * Run with: npx playwright test -c playwright-ct.config.ts partner-requests-1423
 */

import { test, expect } from '@playwright/experimental-ct-react'
import type { Route } from '@playwright/test'
import { PartnerRequestsBandHarness } from './partner-requests-helpers'
import { FOREIGN_REQUESTS, REQUESTS } from './partner-requests-fixtures'

const CAPTURE = process.env.CT_CAPTURE_DIR

test('#1423 BR-B2B-066 5.a at 1440 px: company and person of another country, the country of the document, the repeated mark', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.route('**/api/admin/partner-requests', (route: Route) =>
    route.fulfill({ json: { requests: [...FOREIGN_REQUESTS, REQUESTS[1]] } })
  )
  const component = await mount(<PartnerRequestsBandHarness />)

  const company = component.getByRole('row', { name: /Dubois Média SRL/ })
  await expect(company.getByText('Representante: Anne Dubois, Passaporte AB1234567 (França)')).toBeVisible()
  await expect(company.getByText('Registro ou nº fiscal BE0123456789')).toBeVisible()
  await expect(company.getByText('País da empresa: Bélgica')).toBeVisible()

  const person = component.getByRole('row', { name: /Lena Maes/ })
  await expect(person.getByText('Nacionalidade: Bélgica')).toBeVisible()
  await expect(person.getByText('País do documento: Bélgica')).toBeVisible()

  const repeated = component.getByRole('row', { name: /Rui Teixeira/ })
  await expect(repeated.getByText('Documento já está em outro parceiro')).toBeVisible()

  const cnpj = component.getByRole('row', { name: /Viaja Rio Conteúdo LTDA/ })
  await expect(cnpj.getByText(/País d/)).toHaveCount(0)
  if (CAPTURE) await page.screenshot({ path: `${CAPTURE}/fila-documento-de-outro-pais-1440.png`, fullPage: true })
})
