/**
 * The push campaign screens (#1318, BR-COMUNICACAO-019 item 12; #1319 spec-cms-reguas-de-push-2026-11
 * §10) painted in a browser with the API simulated: the list in the list frame of padrao-paginas-cms
 * §1 and the campaign in the record drawer of §2, at 1440 and 390 with no horizontal overflow of
 * the page and axe clean in light and dark, plus the behaviours of the ready lists (§8 and §10.8)
 * that need a DOM.
 *
 * Set PUSH_CAMPAIGN_SHOTS=<dir> to write the captures of the list and of one campaign of each kind.
 */

import path from 'path'
import { test, expect } from '@playwright/experimental-ct-react'
import type { Page, TestInfo } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { PushCampaignListHarness, PushCampaignRedirectProbe } from './push-campaigns-helpers'
import {
  FIXED_TEXT,
  FIXED_TEXT_ID,
  LIST,
  ROUTE_REVISION,
  ROUTE_REVISION_ID,
  STREAK,
  STREAK_ID,
  THURSDAY,
  THURSDAY_ID,
  TRIP_REMINDER,
  TRIP_REMINDER_ID,
  WELCOME,
  WELCOME_ID,
  WELCOME_LETTER_DE,
  WELCOME_LETTER_PT,
} from './push-campaigns-fixtures'

const SHOTS = process.env.PUSH_CAMPAIGN_SHOTS
const NEW_ID = '00000000-0000-4000-8000-000000000099'

const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })

async function mockApi(page: Page, writes: string[] = [], bodies: Record<string, unknown> = {}) {
  await page.route('**/api/admin/push-campaigns', (route) => {
    if (route.request().method() === 'GET') return route.fulfill(json(LIST))
    writes.push(`${route.request().method()} new`)
    return route.fulfill(json({ id: NEW_ID }))
  })
  await page.route('**/api/admin/push-campaigns/audience-count', (route) => route.fulfill(json({ count: 1402 })))
  for (const campaign of [THURSDAY, STREAK, ROUTE_REVISION, WELCOME, TRIP_REMINDER, FIXED_TEXT]) {
    await page.route(`**/api/admin/push-campaigns/${campaign.id}`, (route) => {
      if (route.request().method() !== 'GET') writes.push(`${route.request().method()} ${campaign.id}`)
      return route.fulfill(json(route.request().method() === 'GET' ? campaign : { id: campaign.id }))
    })
  }
  await page.route('**/api/admin/push-campaigns/*/{texts,active}', (route) => {
    const write = `${route.request().method()} ${new URL(route.request().url()).pathname}`
    writes.push(write)
    bodies[write] = route.request().postDataJSON()
    return route.fulfill(json({ ok: true }))
  })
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

/** Waits for the finite animations and transitions (slide-in, tab color) and takes the pointer off any hover. */
async function settle(page: Page) {
  await page.mouse.move(0, 0)
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity)
  )
}

async function axeClean(page: Page) {
  await settle(page)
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
  const where = (n: (typeof violations)[number]['nodes'][number]) => {
    const data = n.any[0]?.data as { fgColor?: string; bgColor?: string } | undefined
    return data?.fgColor ? `${n.target.join(' ')} (${data.fgColor} on ${data.bgColor})` : n.target.join(' ')
  }
  expect(violations.map((v) => `${v.id}: ${v.nodes.map(where).join(', ')}`)).toEqual([])
}

/** The list is captured whole; a drawer is fixed to the viewport, so it is captured as the screen shows it. */
async function shot(page: Page, testInfo: TestInfo, name: string) {
  await page.screenshot({ path: SHOTS ? path.join(SHOTS, name) : testInfo.outputPath(name), fullPage: name.includes('lista') })
}

const searchOf = (page: Page) => page.locator('[data-search]').getAttribute('data-search')

/** The drawer once the campaign is read: the dialog named by the campaign's `h2`. */
async function openDrawer(page: Page, id: string, name: string) {
  const drawer = page.getByRole('dialog', { name })
  await expect(drawer).toBeVisible()
  await expect(drawer.getByRole('heading', { level: 2, name })).toBeVisible()
  await expect(drawer.getByRole('button', { name: /^(Salvar|Criar) régua$/ })).toBeVisible()
  // The slide-in (300 ms) blends the panel with the veil while it runs; measures come after it.
  await settle(page)
  void id
  return drawer
}

for (const width of [1440, 390]) {
  test(`#1319 spec 10.8 item 1, BR-COMUNICACAO-019 12.k: the list in the list frame at ${width} px, two bands, no raw kind, ended never reads On`, async ({ mount, page }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    await mockApi(page)
    await mount(<PushCampaignListHarness />)
    const h1 = page.getByRole('heading', { level: 1, name: 'Réguas de push' })
    await expect(h1).toBeVisible()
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

    // The rail: BellRing in the blue box beside the h1, the base, the volume note and the report link.
    const icon = page.locator('aside svg.lucide-bell-ring')
    await expect(icon).toHaveCount(1)
    await expect(icon.locator('..')).toHaveClass(/bg-tuggi-blue\/10/)
    await expect(page.getByText(/Não há teto de volume/)).toBeVisible()
    await expect(page.getByRole('link', { name: 'Ver todos os envios no relatório de push' })).toBeVisible()
    // The summary bar: the total and "New campaign"; the table in a rounded-3xl panel.
    await expect(page.locator('span.text-2xl').getByText(String(LIST.campaigns.length), { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Nova régua' })).toBeVisible()
    const panel = page.locator('section', { has: page.getByRole('table') })
    expect(await panel.evaluate((el) => getComputedStyle(el).borderTopLeftRadius)).toBe('24px')

    // The pill of padrao-paginas-cms §0 and the dark blue tag (DS-COR-002), not a dot and a Badge.
    const on = page.getByRole('row', { name: /Quinta: evento perto/ }).getByText('Ligada', { exact: true })
    await expect(on).toHaveClass(/bg-green-500\/10/)
    await expect(page.getByText('Pedida pela pessoa').first()).toHaveClass(/text-primary-800/)

    // The name stays stuck to the left with the seam of ROW_HEAD; bands are the report's card title.
    const nameCell = page.getByRole('rowheader', { name: /Lembrete da viagem/ })
    expect(await nameCell.evaluate((el) => [getComputedStyle(el).position, getComputedStyle(el).borderRightWidth])).toEqual(['sticky', '1px'])
    const band = page.getByRole('columnheader', { name: 'Dia e hora marcados' })
    expect(await band.evaluate((el) => getComputedStyle(el).textTransform)).toBe('uppercase')

    const rail = await page.locator('aside').first().boundingBox()
    const table = await panel.boundingBox()
    if (width === 1440) {
      expect(Math.abs((rail?.width ?? 0) - 248)).toBeLessThanOrEqual(2)
      expect((table?.x ?? 0)).toBeGreaterThan((rail?.x ?? 0) + (rail?.width ?? 0))
    } else {
      // The rail stacks above the content and the table scrolls inside its own box.
      expect((rail?.y ?? 0) + (rail?.height ?? 0)).toBeLessThanOrEqual(table?.y ?? 0)
      const scroller = page.getByRole('region', { name: 'Réguas de push, com enviados e abertos dos últimos 7 dias' })
      expect(await scroller.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
    }
    await noPageOverflow(page)
    await axeClean(page)
    await shot(page, testInfo, `lote1-lista-${width}.png`)
  })

  test(`#1319 spec 10.8 items 5 and 7, BR-COMUNICACAO-019 12.b: the Thursday drawer at ${width} px, four tabs, every section`, async ({ mount, page }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    await mockApi(page)
    await mount(<PushCampaignListHarness search={`editId=${THURSDAY_ID}`} />)
    const drawer = await openDrawer(page, THURSDAY_ID, 'Quinta: evento perto')
    // The drawer sits over the list, which is still there.
    await expect(page.getByRole('heading', { level: 1, name: 'Réguas de push' })).toBeAttached()
    const box = await drawer.boundingBox()
    expect(Math.round(box?.width ?? 0)).toBe(width === 1440 ? 1224 : 390)

    const tabs = ['Textos', 'Público', 'Disparo', 'Limite e período']
    for (const name of tabs) await expect(drawer.getByRole('button', { name, exact: true })).toBeVisible()
    await expect(drawer.getByRole('button', { name: 'Textos', exact: true })).toHaveAttribute('aria-current', 'page')
    await expect(drawer.getByText('Ligada', { exact: true })).toHaveClass(/bg-green-500\/10/)
    for (const name of ['Textos', 'Prévia', 'Últimos 7 dias']) {
      await expect(drawer.getByRole('heading', { level: 3, name, exact: true })).toBeVisible()
    }
    await expect(drawer.getByRole('button', { name: 'Subir Lembrete com cidade' })).toBeVisible()

    // Item 7: title and body with PlaceFormModal's gray ground and radius.
    const title = drawer.locator('[id="text:event:pt:other:title"]')
    const body = drawer.locator('[id="text:event:pt:other:body"]')
    const look = (el: Element) => [getComputedStyle(el).backgroundColor, getComputedStyle(el).borderRadius]
    expect(await title.evaluate(look)).toEqual(['rgb(249, 250, 251)', '12px'])
    expect(await body.evaluate(look)).toEqual(['rgb(249, 250, 251)', '12px'])

    await noPageOverflow(page)
    await axeClean(page)
    await shot(page, testInfo, `lote1-gaveta-${width}.png`)

    await drawer.getByRole('button', { name: 'Público', exact: true }).click()
    await expect(drawer.getByRole('heading', { level: 3, name: 'Público', exact: true })).toBeVisible()
    await expect(drawer.getByText('1.402', { exact: true })).toBeVisible()
    await expect(drawer.getByText('Cada pessoa recebe até 1 por semana.')).toBeVisible()
    // Item 7: checkbox and radio painted blue.
    const checkbox = drawer.locator('input[type=checkbox]').first()
    expect(await checkbox.evaluate((el) => getComputedStyle(el).accentColor)).toBe('rgb(0, 168, 232)')
    await axeClean(page)

    await drawer.getByRole('button', { name: 'Disparo', exact: true }).click()
    await expect(drawer.getByRole('heading', { level: 3, name: 'Disparo', exact: true })).toBeVisible()
    await expect(drawer.getByRole('button', { name: '22h' })).toHaveCount(0)
    await drawer.getByRole('button', { name: 'Limite e período', exact: true }).click()
    await expect(drawer.getByRole('heading', { level: 3, name: 'Limite e período', exact: true })).toBeVisible()
    await noPageOverflow(page)
    await axeClean(page)
  })

  test(`#1319 spec 10.8 item 9: one campaign of each kind at ${width} px, fixed text and route answer`, async ({ mount, page }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    await mockApi(page)
    const fixed = await mount(<PushCampaignListHarness search={`editId=${FIXED_TEXT_ID}`} />)
    const drawer = await openDrawer(page, FIXED_TEXT_ID, 'Black Friday no litoral')
    await expect(drawer.getByText(/^Começa em/)).toHaveClass(/bg-tuggi-blue\/10/)
    await expect(drawer.getByLabel('Nome')).toHaveValue('Black Friday no litoral')
    await noPageOverflow(page)
    await axeClean(page)
    await shot(page, testInfo, `lote1-gaveta-fixo-${width}.png`)
    await fixed.unmount()

    await mount(<PushCampaignListHarness search={`editId=${ROUTE_REVISION_ID}`} />)
    const route = await openDrawer(page, ROUTE_REVISION_ID, 'Resposta do roteiro')
    await expect(route.getByText('Pedida pela pessoa')).toHaveClass(/text-primary-800/)
    await noPageOverflow(page)
    await axeClean(page)
    await shot(page, testInfo, `lote1-gaveta-rota-${width}.png`)
  })
}

test('#1319 spec 10.8 item 9: list and drawer pass axe in the dark theme', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await mockApi(page)
  const list = await mount(<PushCampaignListHarness dark />)
  await expect(page.getByRole('row', { name: /Quinta: evento perto/ })).toBeVisible()
  await axeClean(page)
  await list.unmount()
  await mount(<PushCampaignListHarness dark search={`editId=${THURSDAY_ID}`} />)
  const drawer = await openDrawer(page, THURSDAY_ID, 'Quinta: evento perto')
  await axeClean(page)
  await drawer.getByRole('button', { name: 'Público', exact: true }).click()
  await expect(drawer.getByText('1.402', { exact: true })).toBeVisible()
  await axeClean(page)
})

test('#1319 spec 10.8 item 3: a row opens the drawer over the list with ?editId=, the X brings back the list', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await mockApi(page)
  await mount(<PushCampaignListHarness />)
  await page.getByRole('row', { name: /Quinta: evento perto/ }).getByRole('cell').first().click()
  expect(await searchOf(page)).toBe(`editId=${THURSDAY_ID}`)
  const drawer = await openDrawer(page, THURSDAY_ID, 'Quinta: evento perto')
  await expect(page.getByRole('heading', { level: 1, name: 'Réguas de push' })).toBeAttached()
  await drawer.getByRole('button', { name: 'Fechar' }).click()
  await expect(drawer).toHaveCount(0)
  expect(await searchOf(page)).toBe('')
  await page.getByRole('button', { name: 'Nova régua' }).click()
  expect(await searchOf(page)).toBe('mode=new')
  await expect(page.getByRole('dialog', { name: 'Nova régua' })).toBeVisible()
})

test('#1319 spec 10.8 item 3: /admin/push-campaigns/<id> and /new redirect to the list with the drawer open', async ({ mount, page }) => {
  const edit = await mount(<PushCampaignRedirectProbe id={THURSDAY_ID} />)
  await expect(edit).toContainText(`NEXT_REDIRECT;replace;/pt/admin/push-campaigns?editId=${THURSDAY_ID};`)
  await edit.unmount()
  const fresh = await mount(<PushCampaignRedirectProbe />)
  await expect(fresh).toContainText('NEXT_REDIRECT;replace;/pt/admin/push-campaigns?mode=new;')
  void page
})

test('#1319 spec 10.8 item 4: Esc, veil and X close; with an edit, all three ask first, focused on keeping, and Esc in the dialog keeps the drawer', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await mockApi(page)
  const name = 'Quinta: evento perto'
  const veil = async () => page.mouse.click(60, 500)
  const closers: [string, () => Promise<void>][] = [
    ['Esc', () => page.keyboard.press('Escape')],
    ['veil', veil],
    ['X', () => page.getByRole('button', { name: 'Fechar' }).click()],
  ]
  for (const [label, close] of closers) {
    const harness = await mount(<PushCampaignListHarness search={`editId=${THURSDAY_ID}`} />)
    let drawer = await openDrawer(page, THURSDAY_ID, name)
    await close()
    await expect(drawer, `${label} closes a clean drawer`).toHaveCount(0)
    expect(await searchOf(page)).toBe('')
    await harness.unmount()

    const edited = await mount(<PushCampaignListHarness search={`editId=${THURSDAY_ID}`} />)
    drawer = await openDrawer(page, THURSDAY_ID, name)
    await drawer.locator('[id="text:event:pt:other:title"]').fill('Outro título')
    if (label === 'Esc') await drawer.getByRole('button', { name: 'Fechar' }).focus()
    await close()
    const leave = page.getByRole('dialog', { name: 'Sair sem salvar?' })
    await expect(leave, `${label} asks before losing the edit`).toBeVisible()
    await expect(page.getByRole('button', { name: 'Continuar editando' })).toBeFocused()
    // The dialog is on top of the drawer: the point at its center belongs to it.
    const center = await leave.boundingBox()
    const onTop = await page.evaluate(
      ([x, y]) => !!document.elementFromPoint(x, y)?.closest('[aria-label="Sair sem salvar?"]'),
      [(center?.x ?? 0) + (center?.width ?? 0) / 2, (center?.y ?? 0) + (center?.height ?? 0) / 2]
    )
    expect(onTop).toBe(true)
    await page.keyboard.press('Escape')
    await expect(leave).toHaveCount(0)
    await expect(drawer, `Esc in the dialog after ${label} keeps the drawer`).toBeVisible()
    await expect(drawer.locator('[id="text:event:pt:other:title"]')).toHaveValue('Outro título')
    await page.getByRole('button', { name: 'Fechar' }).click()
    await page.getByRole('button', { name: 'Sair sem salvar', exact: true }).click()
    await expect(drawer).toHaveCount(0)
    expect(await searchOf(page)).toBe('')
    await edited.unmount()
  }
})

test('#1319 spec 10.8 item 5: an act campaign shows two tabs, Texts and Trigger', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await mockApi(page)
  await mount(<PushCampaignListHarness search={`editId=${STREAK_ID}`} />)
  const drawer = await openDrawer(page, STREAK_ID, 'Sequência em risco')
  const tabs = drawer.getByRole('complementary', { name: 'Partes da régua' }).getByRole('button')
  await expect(tabs).toHaveText(['Textos', 'Disparo'])
})

test('#1319 spec 10.8 item 5, BR-COMUNICACAO-019 12.e: a 41-character title with Audience open does not save, Texts shows 1 in red, "go to the first" opens Texts and focuses the title', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  const writes: string[] = []
  await mockApi(page, writes)
  await mount(<PushCampaignListHarness search={`editId=${THURSDAY_ID}`} />)
  const drawer = await openDrawer(page, THURSDAY_ID, 'Quinta: evento perto')
  await drawer.locator('[id="text:event:pt:other:title"]').fill('x'.repeat(41))
  await drawer.getByRole('button', { name: 'Público', exact: true }).click()
  await drawer.getByRole('button', { name: 'Salvar régua' }).click()
  await expect(drawer.getByText('Corrija 1 campo para salvar')).toBeVisible()
  expect(writes).toEqual([])
  const textsTab = drawer.getByRole('button', { name: 'Textos 1 campo para corrigir' })
  await expect(textsTab).toBeVisible()
  await expect(textsTab.locator('span.bg-red-600')).toHaveText('1 campo para corrigir')
  await expect(drawer.getByRole('button', { name: 'Público', exact: true })).toHaveAttribute('aria-current', 'page')
  await drawer.getByRole('button', { name: 'Ir para o primeiro' }).click()
  await expect(textsTab).toHaveAttribute('aria-current', 'page')
  const title = drawer.locator('[id="text:event:pt:other:title"]')
  await expect(title).toBeFocused()
  await expect(title).toHaveAttribute('aria-invalid', 'true')
  await expect(drawer.getByText('O título passa de 40 caracteres, sem contar as variáveis. Encurte.')).toBeVisible()
})

test('#1318 BR-COMUNICACAO-019 12.e: on Texts a 41-character title does not save, says why and takes the focus; 40 saves and stays in the drawer', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  const writes: string[] = []
  await mockApi(page, writes)
  await mount(<PushCampaignListHarness search={`editId=${THURSDAY_ID}`} />)
  const drawer = await openDrawer(page, THURSDAY_ID, 'Quinta: evento perto')
  const title = drawer.locator('[id="text:event:pt:other:title"]')
  await title.fill('x'.repeat(41))
  await drawer.getByRole('button', { name: 'Salvar régua' }).click()
  await expect(drawer.getByText('Corrija 1 campo para salvar')).toBeVisible()
  await expect(title).toBeFocused()
  await expect(title).toHaveAttribute('aria-invalid', 'true')
  await expect(title).toHaveClass(/border-red-600/)
  expect(writes).toEqual([])
  await title.fill('x'.repeat(40))
  await drawer.getByRole('button', { name: 'Salvar régua' }).click()
  await expect(drawer.getByText('Régua salva. Vale a partir do próximo envio.')).toBeVisible()
  expect(writes).toEqual([`PUT ${THURSDAY_ID}`, `PUT /api/admin/push-campaigns/${THURSDAY_ID}/texts`])
  await expect(drawer).toBeVisible()
})

test('#1319 spec 10.8 item 6, BR-COMUNICACAO-019 12.j: turning off the trip reminder asks over the drawer, focused on keeping it; Esc keeps it on', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  const writes: string[] = []
  await mockApi(page, writes)
  await mount(<PushCampaignListHarness search={`editId=${TRIP_REMINDER_ID}`} />)
  const drawer = await openDrawer(page, TRIP_REMINDER_ID, 'Lembrete da viagem')
  await expect(drawer.getByRole('button', { name: 'Público', exact: true })).toHaveCount(0)
  await expect(drawer.getByText('Ligada', { exact: true })).toBeVisible()
  await drawer.getByRole('button', { name: 'Desligar' }).click()
  const dialog = page.getByRole('dialog', { name: 'Desligar um push que a pessoa pediu?' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('O e-mail e a mensagem no celular continuam.')
  await expect(page.getByRole('button', { name: 'Manter ligada' })).toBeFocused()
  const center = await dialog.boundingBox()
  const onTop = await page.evaluate(
    ([x, y]) => !!document.elementFromPoint(x, y)?.closest('[aria-label="Desligar um push que a pessoa pediu?"]'),
    [(center?.x ?? 0) + (center?.width ?? 0) / 2, (center?.y ?? 0) + (center?.height ?? 0) / 2]
  )
  expect(onTop).toBe(true)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(drawer).toBeVisible()
  await expect(drawer.getByText('Ligada', { exact: true })).toBeVisible()
  await expect(drawer.getByRole('button', { name: 'Desligar' })).toBeEnabled()
  expect(writes).toEqual([])
})

test('#1319: on/off is a state and a button in the drawer header; a new campaign says why it cannot turn on', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await mockApi(page)
  await mount(<PushCampaignListHarness search="mode=new" />)
  const drawer = await openDrawer(page, '', 'Nova régua')
  await expect(page.locator('input[type=checkbox]#campaign-active')).toHaveCount(0)
  await expect(drawer.getByText('Desligada', { exact: true })).toBeVisible()
  const turnOn = drawer.getByRole('button', { name: 'Ligar' })
  await expect(turnOn).toBeDisabled()
  await expect(drawer.getByText('Salve a régua para poder ligar.')).toBeVisible()
  await expect(turnOn).toHaveAttribute('aria-describedby', 'campaign-active-hint')
})

test('#1319: title and body share one field style, the body has no grip, the empty preview shows the sample in gray and cuts like the phone', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await mockApi(page)
  await mount(<PushCampaignListHarness search="mode=new" />)
  await openDrawer(page, '', 'Nova régua')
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
  await mount(<PushCampaignListHarness search={`editId=${STREAK_ID}`} />)
  await openDrawer(page, STREAK_ID, 'Sequência em risco')
  const texts = page.getByRole('region', { name: 'Textos' })
  await expect(texts.getByText('Quando {{count}} é 1')).toHaveCount(6)
  await expect(texts.getByText('Para os outros números')).toHaveCount(6)
  await expect(page.getByRole('button', { name: /^Subir/ })).toHaveCount(0)
})

test('#1318 BR-COMUNICACAO-019 12.e: the welcome letter takes the 600 of its limit and saves with the push, the whole copy in one call', async ({ mount, page }) => {
  expect(WELCOME_LETTER_DE.length).toBe(268)
  await page.setViewportSize({ width: 1440, height: 1000 })
  const writes: string[] = []
  const bodies: Record<string, unknown> = {}
  await mockApi(page, writes, bodies)
  await mount(<PushCampaignListHarness search={`editId=${WELCOME_ID}`} />)
  const drawer = await openDrawer(page, WELCOME_ID, 'Boas-vindas do fundador')
  const push = drawer.locator('[id="text:push:pt:other:body"]')
  await push.fill('y'.repeat(111))
  await drawer.getByRole('button', { name: 'Salvar régua' }).click()
  await expect(drawer.getByText('O corpo passa de 110 caracteres, sem contar as variáveis. Encurte.')).toBeVisible()
  await expect(push).toBeFocused()
  expect(writes).toEqual([])
  await push.fill('Sua conta está pronta. Abra o Correio.')
  await drawer.getByRole('button', { name: 'Salvar régua' }).click()
  await expect(drawer.getByText('Régua salva. Vale a partir do próximo envio.')).toBeVisible()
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
})

test('#1319 spec 10.3: a new campaign saved for the first time trades ?mode=new for ?editId=<id> and stays in the drawer', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  const writes: string[] = []
  await mockApi(page, writes)
  await mount(<PushCampaignListHarness search="mode=new" />)
  await (await openDrawer(page, '', 'Nova régua')).getByLabel('Nome').fill('Feriado no litoral')
  // The drawer is named by the campaign, and the name is what was just typed.
  const drawer = page.getByRole('dialog', { name: 'Feriado no litoral' })
  await drawer.locator('[id$=":pt:other:title"]').first().fill('Feriado no litoral')
  await drawer.locator('[id$=":pt:other:body"]').first().fill('Passeios perto de você no feriado. Toque para ver.')
  await drawer.getByRole('button', { name: 'Disparo', exact: true }).click()
  await drawer.getByRole('group', { name: 'Dias da semana' }).getByRole('button').first().click()
  await drawer.getByRole('button', { name: '18h' }).click()
  await drawer.getByRole('button', { name: 'Criar régua' }).click()
  await expect(drawer.getByText('Régua salva. Vale a partir do próximo envio.')).toBeVisible()
  expect(writes).toEqual(['POST new', `PUT /api/admin/push-campaigns/${NEW_ID}/texts`])
  expect(await searchOf(page)).toBe(`editId=${NEW_ID}`)
  await expect(drawer.getByRole('button', { name: 'Salvar régua' })).toBeVisible()
  await expect(drawer.getByRole('button', { name: 'Ligar' })).toBeEnabled()
})
