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

/**
 * DS-COR-002: the primary button is filled with the brand blue and carries white ink, decided by
 * identity knowing it measures 2.70:1. That exact pair, and only it, passes axe's color-contrast;
 * any other contrast failure still fails the test.
 */
const BRAND_FILL = { fgColor: '#ffffff', bgColor: '#00a8e8' }

async function axeClean(page: Page) {
  const axe = await new AxeBuilder({ page }).include('#root').analyze()
  const violations = axe.violations
    .map((v) =>
      v.id !== 'color-contrast'
        ? v
        : {
            ...v,
            nodes: v.nodes.filter((n) => {
              const data = n.any[0]?.data as { fgColor?: string; bgColor?: string } | undefined
              return !(data?.fgColor === BRAND_FILL.fgColor && data?.bgColor === BRAND_FILL.bgColor)
            }),
          }
    )
    .filter((v) => v.nodes.length > 0)
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
}

/** The header of every CMS work page (padrao-paginas-cms §1): the orange BellRing of the menu entry beside the h1. */
async function headerIcon(page: Page, name: string) {
  const icon = page.getByRole('heading', { level: 1, name }).locator('svg.lucide-bell-ring')
  await expect(icon).toHaveCount(1)
  await expect(icon).toHaveClass(/text-tuggi-orange/)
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
    await headerIcon(page, 'Réguas de push')
    // #1319 spec 9.5: the list table, the name stuck to the left with no vertical rule after it, bands in sentence case.
    const nameCell = page.getByRole('rowheader', { name: /Lembrete da viagem/ })
    expect(await nameCell.evaluate((el) => [getComputedStyle(el).position, getComputedStyle(el).borderRightWidth])).toEqual(['sticky', '0px'])
    const band = page.getByRole('columnheader', { name: 'Dia e hora marcados' })
    expect(await band.evaluate((el) => getComputedStyle(el).textTransform)).toBe('none')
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
    await headerIcon(page, 'Quinta: evento perto')
    await expect(page.getByRole('link', { name: 'Todas as réguas' })).toHaveClass(/text-gray-500/)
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
  const header = page.locator('header')
  await expect(header).toContainText('Ligada')
  await header.getByRole('button', { name: 'Desligar' }).click()
  const dialog = page.getByRole('dialog', { name: 'Desligar um push que a pessoa pediu?' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('A mensagem no Correio continua.')
  await expect(page.getByRole('button', { name: 'Manter ligada' })).toBeFocused()
  await page.screenshot({ path: testInfo.outputPath('push-campaigns-requested-off-1440.png'), fullPage: true })
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(header).toContainText('Ligada')
  await expect(header.getByRole('button', { name: 'Desligar' })).toBeEnabled()
  expect(writes).toEqual([])
})

test('#1319: on/off is a state and a button in the header, never a loose checkbox; a new campaign says why it cannot turn on', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await mockApi(page)
  await mount(<PushCampaignPageHarness id={null} />)
  await expect(page.locator('input[type=checkbox]#campaign-active')).toHaveCount(0)
  const header = page.locator('header')
  await expect(header).toContainText('Desligada')
  const turnOn = header.getByRole('button', { name: 'Ligar' })
  await expect(turnOn).toBeDisabled()
  await expect(page.getByText('Salve a régua para poder ligar.')).toBeVisible()
  await expect(turnOn).toHaveAttribute('aria-describedby', 'campaign-active-hint')
})

test('#1319: title and body share one field style, the body has no grip, the empty preview shows the sample in gray and cuts like the phone', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await mockApi(page)
  await mount(<PushCampaignPageHarness id={null} />)
  const title = page.locator('[id$=":pt:other:title"]').first()
  const body = page.locator('[id$=":pt:other:body"]').first()
  const look = (el: Element) => {
    const s = getComputedStyle(el)
    return [s.borderTopWidth, s.borderTopColor, s.borderRadius, s.backgroundColor]
  }
  expect(await body.evaluate(look)).toEqual(await title.evaluate(look))
  expect(await body.evaluate((el) => getComputedStyle(el).resize)).toBe('none')
  const preview = page.getByRole('region', { name: 'Prévia' })
  const sampleTitle = preview.getByText('Título da notificação')
  await expect(sampleTitle).toBeVisible()
  await expect(sampleTitle).toHaveClass(/text-gray-500/)
  await title.fill('Fim de semana no litoral')
  await body.fill('Primeira linha da mensagem que segue. Segunda linha que continua o texto. Terceira linha que o aparelho corta antes de mostrar.')
  const shownTitle = preview.getByText('Fim de semana no litoral')
  const shownBody = preview.getByText(/^Primeira linha/)
  expect(await shownTitle.evaluate((el) => getComputedStyle(el).webkitLineClamp)).toBe('1')
  expect(await shownBody.evaluate((el) => getComputedStyle(el).webkitLineClamp)).toBe('2')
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
