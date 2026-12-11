/**
 * #1530: `/admin/content-switches` in a real browser, the API answered by `page.route`. BR-MONETIZACAO-092 item 9,
 * BR-CONTEUDO-011 item 10.d, BR-ROTA-009 7.g.
 *
 * `CT_CAPTURE_DIR` set = the screenshots at 1440 and 390 px, light and dark, are written there.
 *
 * Run with: npx playwright test -c playwright-ct.config.ts content-switches-1530
 */

import { test, expect } from '@playwright/experimental-ct-react'
import type { Page } from '@playwright/test'
import { axeClean } from './axe-brand-fill'
import { ContentSwitchesHarness } from './content-switches-helpers'

const CAPTURE = process.env.CT_CAPTURE_DIR

const READ = {
  switches: [
    { key: 'content.free_short_audio', is_on: false, rule_id: 'BR-MONETIZACAO-092', updated_at: '2026-12-10T17:32:00Z', updated_by_name: 'Leandro' },
    { key: 'content.free_short_creator', is_on: true, rule_id: 'BR-CONTEUDO-011', updated_at: '2026-12-10T18:05:00Z', updated_by_name: 'curadoria@tuggi.app' },
    { key: 'content.free_short_place', is_on: false, rule_id: 'BR-CONTEUDO-011', updated_at: null, updated_by_name: null },
  ],
  sample: { key: 'content.creator_route_full_stops', value: 2, unit: 'count', rule_id: 'BR-ROTA-009' },
}

type Sent = { method: string; body: unknown }

async function serve(page: Page, sent: Sent[], opts: { read?: number; write?: number } = {}) {
  let read = JSON.parse(JSON.stringify(READ))
  await page.route('**/api/admin/content-switches', (route) =>
    opts.read ? route.fulfill({ status: opts.read, json: { error: { code: 'unreadable', sqlstate: '42501' } } }) : route.fulfill({ json: read })
  )
  await page.route('**/api/admin/trip-reminder/switches', async (route) => {
    const body = route.request().postDataJSON()
    sent.push({ method: route.request().method(), body })
    if (opts.write) return route.fulfill({ status: opts.write, json: { error: { code: 'unknown', sqlstate: 'XX000' } } })
    read = {
      ...read,
      switches: read.switches.map((s: { key: string }) =>
        s.key === body.key ? { ...s, is_on: body.is_on, updated_at: '2026-12-10T22:00:00Z', updated_by_name: 'Leandro' } : s
      ),
    }
    await route.fulfill({ json: { key: body.key, is_on: body.is_on, updated_at: '2026-12-10T22:00:00Z', ask_phone_effective: false } })
  })
}

async function shoot(page: Page, name: string) {
  if (!CAPTURE) return
  await page.screenshot({ path: `${CAPTURE}/${name}.png`, fullPage: true })
}

for (const size of [
  { name: '1440', width: 1440, height: 900 },
  { name: '390', width: 390, height: 844 },
]) {
  for (const theme of ['claro', 'escuro'] as const) {
    test(`#1530 BR-MONETIZACAO-092 the switches at ${size.name} px, ${theme}`, async ({ mount, page }) => {
      await page.setViewportSize({ width: size.width, height: size.height })
      if (theme === 'escuro') await page.evaluate(() => document.documentElement.classList.add('dark'))
      await serve(page, [])
      const component = await mount(<ContentSwitchesHarness />)

      await expect(component.getByRole('heading', { name: 'Chaves do modelo único' })).toBeVisible()
      await expect(component.getByLabel('Grátis ouve a versão curta')).not.toBeChecked()
      await expect(component.getByLabel('Grátis ouve a curta do criador')).toBeChecked()
      // BR-MONETIZACAO-092 item 1: creators and the sample need the points switch; the places switch does not.
      await expect(component.getByText('Sem efeito: a chave "Grátis ouve a versão curta" está desligada.')).toHaveCount(2)
      await expect(component.getByText('Nunca mudou desde a criação')).toBeVisible()
      await expect(component.getByText(/Última mudança: Leandro, 10\/12\/2026,? 14:32/)).toBeVisible()
      await expect(component.getByText('Roteiro de criador: paradas completas para a conta grátis')).toBeVisible()
      await axeClean(page)
      await shoot(page, `chaves-${size.name}-${theme}`)
    })
  }
}

test('#1530 BR-MONETIZACAO-092 item 3: a switch saves on the control, by the door of #1233, and says it applies now', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const sent: Sent[] = []
  await serve(page, sent)
  const component = await mount(<ContentSwitchesHarness />)
  await component.getByLabel('Grátis ouve a versão curta').check()
  await expect(component.getByText('Ligada. Vale a partir de agora.')).toBeVisible()
  await expect(component.getByText('Sem efeito: a chave "Grátis ouve a versão curta" está desligada.')).toHaveCount(0)
  expect(sent).toEqual([{ method: 'PATCH', body: { key: 'content.free_short_audio', is_on: true } }])
  await shoot(page, 'chave-salva-1440')
})

test('#1530: a refused write puts the box back and offers a retry on the line', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const sent: Sent[] = []
  await serve(page, sent, { write: 500 })
  const component = await mount(<ContentSwitchesHarness />)
  await component.getByLabel('Grátis ouve a curta do criador').uncheck()
  await expect(component.getByRole('alert')).toContainText('Não deu para salvar (código XX000). Tente de novo.')
  await expect(component.getByLabel('Grátis ouve a curta do criador')).toBeChecked()
  await component.getByRole('button', { name: 'Tentar de novo' }).click()
  expect(sent.length).toBe(2)
  await shoot(page, 'erro-de-escrita-1440')
})

test('#1530: a read that fails is an alert with a retry, never the switches off', async ({ mount, page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await serve(page, [], { read: 500 })
  const component = await mount(<ContentSwitchesHarness />)
  await expect(component.getByRole('alert')).toContainText('Não foi possível ler as chaves (código 42501).')
  await expect(component.getByRole('checkbox')).toHaveCount(0)
  await shoot(page, 'erro-de-leitura-390')
})

test('#1530: a session that lost the admin role sees the screen is for admins', async ({ mount, page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await serve(page, [], { read: 403 })
  const component = await mount(<ContentSwitchesHarness />)
  await expect(component.getByText('Só administradores mudam as chaves.')).toBeVisible()
  await expect(component.getByRole('checkbox')).toHaveCount(0)
  await shoot(page, 'sem-permissao-390')
})

test('#1530: a switch the database does not have is shown as missing and cannot be ticked', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.route('**/api/admin/content-switches', (route) =>
    route.fulfill({ json: { ...READ, switches: READ.switches.map((s, i) => (i === 2 ? { ...s, is_on: null, rule_id: null } : s)) } })
  )
  const component = await mount(<ContentSwitchesHarness />)
  await expect(component.getByText('Não encontrada no banco')).toBeVisible()
  await expect(component.getByLabel('História de estabelecimento sem plano')).toBeDisabled()
})
