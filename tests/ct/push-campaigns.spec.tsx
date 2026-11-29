/**
 * The push campaign screens (#1318, BR-COMUNICACAO-019 item 12) painted in a browser with the API
 * simulated (the `core.cms_*` functions are not in the database yet, #1315): the list and the page
 * at 1440 and 390 with no horizontal overflow of the page and axe clean, plus the behaviours of
 * the spec's ready list that need a DOM (items 2, 3, 10, 12, 13 and 14).
 */

import { test, expect } from '@playwright/experimental-ct-react'
import type { Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { PushCampaignListHarness, PushCampaignPageHarness } from './push-campaigns-helpers'
import {
  LIST,
  ROUTE_REVISION,
  ROUTE_REVISION_ID,
  STREAK,
  STREAK_ID,
  THURSDAY,
  THURSDAY_ID,
  WELCOME,
  WELCOME_ID,
  WELCOME_LETTER_DE,
  WELCOME_LETTER_PT,
} from './push-campaigns-fixtures'

const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })

async function mockApi(page: Page, writes: string[] = [], bodies: Record<string, unknown> = {}) {
  await page.route('**/api/admin/push-campaigns', (route) => route.fulfill(json(LIST)))
  await page.route('**/api/admin/push-campaigns/audience-count', (route) => route.fulfill(json({ count: 1402 })))
  for (const campaign of [THURSDAY, STREAK, ROUTE_REVISION, WELCOME]) {
    await page.route(`**/api/admin/push-campaigns/${campaign.id}`, (route) => {
      if (route.request().method() !== 'GET') writes.push(`${route.request().method()} ${campaign.id}`)
      return route.fulfill(json(route.request().method() === 'GET' ? campaign : { id: campaign.id }))
    })
    await page.route(`**/api/admin/push-campaigns/${campaign.id}/**`, (route) => {
      const write = `${route.request().method()} ${new URL(route.request().url()).pathname}`
      writes.push(write)
      bodies[write] = route.request().postDataJSON()
      return route.fulfill(json({ ok: true }))
    })
  }
}

async function noPageOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(overflow).toBeLessThanOrEqual(0)
}

async function axeClean(page: Page) {
  const axe = await new AxeBuilder({ page }).include('#root').analyze()
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
}

for (const width of [1440, 390]) {
  test(`#1318 BR-COMUNICACAO-019 12.k: the list paints two bands at ${width} px, no raw kind, ended never reads On`, async ({ mount, page }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    await mockApi(page)
    await mount(<PushCampaignListHarness />)
    await expect(page.getByRole('heading', { name: 'Réguas de push' })).toBeVisible()
    await expect(page.getByRole('columnheader', { name: 'Dia e hora marcados' })).toBeVisible()
    await expect(page.getByRole('columnheader', { name: 'Quando a pessoa faz algo' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Lembrete da viagem' })).toBeVisible()
    await expect(page.getByText('Pedida pela pessoa')).toHaveCount(2)
    await expect(page.getByRole('row', { name: /Feriado de novembro/ })).toContainText('Terminou em 20/11')
    await expect(page.getByRole('row', { name: /Feriado de novembro/ })).not.toContainText('Ligada')
    await expect(page.getByRole('row', { name: /Quinta: evento perto/ })).toContainText('97 · 8 %')
    await expect(page.getByRole('row', { name: /Posição em risco/ })).not.toContainText('%')
    await expect(page.getByRole('row', { name: /Resposta do roteiro/ })).toContainText('sem dado')
    await expect(page.getByText('Com push ligado agora: 2.004 pessoas')).toBeVisible()
    await expect(page.locator('#root')).not.toContainText(/weekly_|ranking_|nearby_|fixed_text/)
    await noPageOverflow(page)
    await axeClean(page)
    await page.screenshot({ path: testInfo.outputPath(`push-campaigns-list-${width}.png`), fullPage: true })
  })

  test(`#1318 BR-COMUNICACAO-019 12.b: the Thursday page paints every section at ${width} px with the order arrows`, async ({ mount, page }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    await mockApi(page)
    await mount(<PushCampaignPageHarness id={THURSDAY_ID} />)
    for (const name of ['Textos', 'Público', 'Disparo', 'Limite e período', 'Prévia', 'Últimos 7 dias']) {
      await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
    }
    await expect(page.getByRole('button', { name: 'Subir Lembrete com cidade' })).toBeVisible()
    await expect(page.getByText('1.402', { exact: true })).toBeVisible()
    await expect(page.getByText('Cada pessoa recebe até 1 por semana.')).toBeVisible()
    await expect(page.getByRole('button', { name: '22h' })).toHaveCount(0)
    await noPageOverflow(page)
    await axeClean(page)
    await page.screenshot({ path: testInfo.outputPath(`push-campaigns-page-${width}.png`), fullPage: true })
  })
}

test('#1318 BR-COMUNICACAO-019 12.e: a 41-character title does not save, says why and takes the focus; 40 saves', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  const writes: string[] = []
  await mockApi(page, writes)
  await mount(<PushCampaignPageHarness id={THURSDAY_ID} />)
  const title = page.locator('[id="text:event:pt:other:title"]')
  await title.fill('x'.repeat(41))
  await page.getByRole('button', { name: 'Salvar régua' }).click()
  await expect(page.getByText('Corrija 1 campo para salvar')).toBeVisible()
  await expect(title).toBeFocused()
  await expect(title).toHaveAttribute('aria-invalid', 'true')
  await expect(page.getByText('O título passa de 40 caracteres, sem contar as variáveis. Encurte.')).toBeVisible()
  expect(writes).toEqual([])
  await title.fill('x'.repeat(40))
  await page.getByRole('button', { name: 'Salvar régua' }).click()
  await expect(page.getByText('Régua salva. Vale a partir do próximo envio.')).toBeVisible()
  expect(writes).toEqual([`PUT ${THURSDAY_ID}`, `PUT /api/admin/push-campaigns/${THURSDAY_ID}/texts`])
})

test('#1318 BR-COMUNICACAO-019 12.j: turning off a requested campaign asks first, with the focus on keeping it; ESC keeps it on', async ({ mount, page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  const writes: string[] = []
  await mockApi(page, writes)
  await mount(<PushCampaignPageHarness id={ROUTE_REVISION_ID} />)
  await expect(page.getByRole('heading', { name: 'Público', exact: true })).toHaveCount(0)
  await page.getByLabel('Ligar ou desligar Resposta do roteiro').click()
  const dialog = page.getByRole('dialog', { name: 'Desligar um push que a pessoa pediu?' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('A mensagem no Correio continua.')
  await expect(page.getByRole('button', { name: 'Manter ligada' })).toBeFocused()
  await page.screenshot({ path: testInfo.outputPath('push-campaigns-requested-off-1440.png'), fullPage: true })
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page.getByLabel('Ligar ou desligar Resposta do roteiro')).toBeChecked()
  expect(writes).toEqual([])
})

test('#1318: the streak shows the singular and the plural in each language, and no order arrows', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await mockApi(page)
  await mount(<PushCampaignPageHarness id={STREAK_ID} />)
  const texts = page.getByRole('region', { name: 'Textos' })
  await expect(texts.getByText('Quando {{count}} é 1')).toHaveCount(6)
  await expect(texts.getByText('Para os outros números')).toHaveCount(6)
  await expect(page.getByRole('button', { name: /^Subir/ })).toHaveCount(0)
})

test('#1318 BR-COMUNICACAO-019 12.e: the welcome letter takes the 600 of its limit and saves with the push, the whole copy in one call', async ({ mount, page }, testInfo) => {
  expect(WELCOME_LETTER_DE.length).toBe(268)
  await page.setViewportSize({ width: 1440, height: 1000 })
  const writes: string[] = []
  const bodies: Record<string, unknown> = {}
  await mockApi(page, writes, bodies)
  await mount(<PushCampaignPageHarness id={WELCOME_ID} />)
  const push = page.locator('[id="text:push:pt:other:body"]')
  await push.fill('y'.repeat(111))
  await page.getByRole('button', { name: 'Salvar régua' }).click()
  await expect(page.getByText('O corpo passa de 110 caracteres, sem contar as variáveis. Encurte.')).toBeVisible()
  await expect(push).toBeFocused()
  expect(writes).toEqual([])
  await push.fill('Sua conta está pronta. Abra o Correio.')
  await page.getByRole('button', { name: 'Salvar régua' }).click()
  await expect(page.getByText('Régua salva. Vale a partir do próximo envio.')).toBeVisible()
  const textsCall = `PUT /api/admin/push-campaigns/${WELCOME_ID}/texts`
  expect(writes).toEqual([`PUT ${WELCOME_ID}`, textsCall])
  expect(bodies[textsCall]).toEqual({
    texts: {
      push: { pt: { other: { title: 'Boas-vindas ao Tuggi', body: 'Sua conta está pronta. Abra o Correio.' } } },
      inbox: {
        pt: { other: { title: 'Boas-vindas ao Tuggi', body: WELCOME_LETTER_PT } },
        de: { other: { title: 'Willkommen bei Tuggi', body: WELCOME_LETTER_DE } },
      },
    },
  })
  await page.screenshot({ path: testInfo.outputPath('push-campaigns-welcome-1440.png'), fullPage: true })
})
