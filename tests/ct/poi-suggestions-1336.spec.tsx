/**
 * #1336 (BR-ROTA-010 items 3 and 4, BR-ROTA-009 item 2): the queue of suggestions for a POI, the
 * live text and the suggestion side by side, the photos with their origin, the table of fields,
 * approving with a correction and refusing with the reason. Mounted as a component (see
 * `playwright-ct.config.ts`); the captures go to `test-results/1336/`.
 */

import { test, expect } from '@playwright/experimental-ct-react'
import { SuggestionsWrapper } from './poi-suggestions-1336-helpers'
import { PoiSuggestionsView } from '@/components/admin/poi-suggestions/PoiSuggestionsPageContent'
import type { QueueItem } from '@/lib/poi-suggestions/poi-suggestions'
import { axeClean } from './axe-brand-fill'
import ptMessages from '@/messages/pt.json'

const T = ptMessages.Pages.PoiSuggestions
const svg = (color: string, label: string) =>
  `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#${color}"/><text x="20" y="280" font-family="sans-serif" font-size="26" fill="#fff">${label}</text></svg>`)}`

const TEXT_ID = '11111111-2222-4333-8444-000000000001'
const OTHER_TEXT_ID = '11111111-2222-4333-8444-000000000004'
const PHOTO_ID = '11111111-2222-4333-8444-000000000002'
const FACTS_ID = '11111111-2222-4333-8444-000000000003'
const POI = 'aaaaaaaa-2222-4333-8444-555555555555'

const base: Omit<QueueItem, 'suggestion_id' | 'kind' | 'poi_name' | 'author_nickname' | 'created_at'> = {
  attraction_id: POI, city: 'Paraty', state: 'RJ', country: 'Brazil', poi_block: null, author_user_id: 'u1',
  author_partner: null, language: null, proposed_text: null, current_text: null, current_text_language: null,
  proposed_attributes: null, current_attributes: null, storage_key: null, other_text_suggestion_ids: null,
  current_photos: [], filter_verdict: null, photo_url: null, credits: [],
}

const ITEMS: QueueItem[] = [
  {
    ...base, suggestion_id: TEXT_ID, kind: 'text', poi_name: 'Mirante do Pontal', author_nickname: 'anaserra',
    language: 'pt-br', created_at: '2026-11-28T12:14:00Z', other_text_suggestion_ids: [OTHER_TEXT_ID],
    current_text: 'Do alto do morro dá para ver a baía inteira e as ilhas em fila. Os pescadores sobem aqui antes de sair, para ler o vento pela cor da água.',
    current_text_language: 'pt-br',
    proposed_text: 'O mirante fica no fim da trilha do Pontal, dez minutos a pé desde a praia. Dali se vê a baía de Paraty com as 65 ilhas.',
    credits: [{ role: 'told', handle: 'caio.paraty', handle_kind: 'account' }],
  },
  {
    ...base, suggestion_id: PHOTO_ID, kind: 'photo', poi_name: 'Igreja de Santa Rita', author_nickname: 'pousada.do.cais',
    author_partner: { client_id: 'c1', name: 'Pousada do Cais', handle: 'pousada.do.cais' }, created_at: '2026-11-27T19:40:00Z',
    storage_key: 'u1/poi-suggestions/x.jpg', filter_verdict: 'clean', photo_url: svg('c77d2e', 'sugerida'),
    current_photos: [
      { full_url: svg('2f7a4a', 'curadoria'), thumb_url: null, credit_handle: null },
      { full_url: svg('3b5b8a', 'anaserra'), thumb_url: null, credit_handle: 'anaserra' },
    ],
  },
  {
    ...base, suggestion_id: FACTS_ID, kind: 'attributes', poi_name: 'Praia do Jabaquara', author_nickname: 'anaserra',
    poi_block: 'not_live', created_at: '2026-11-27T14:02:00Z',
    proposed_attributes: { parking: 'yes', restrooms: 'no', best_time: ['afternoon', 'sunset'] },
    current_attributes: { parking: null, restrooms: 'yes', best_time: ['afternoon'] },
  },
]

function mountQueue(mount: Parameters<Parameters<typeof test>[2]>[0]['mount'], decided: unknown[], extra: Partial<Parameters<typeof PoiSuggestionsView>[0]> = {}) {
  return mount(
    <SuggestionsWrapper>
      <PoiSuggestionsView
        items={ITEMS}
        loading={false}
        error={null}
        notice={null}
        filter="all"
        cards={{}}
        onFilter={(f) => decided.push(['filter', f])}
        onDecide={(i, d) => decided.push([i.suggestion_id, d])}
        onRetry={() => decided.push('retry')}
        {...extra}
      />
    </SuggestionsWrapper>
  )
}

test('#1336 BR-ROTA-010 item 3: texto, foto e campos lado a lado, com quem sugeriu e o idioma (1440)', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const decided: unknown[] = []
  const c = await mountQueue(mount, decided)
  const text = c.locator(`[data-suggestion="${TEXT_ID}"]`)
  await expect(text.getByText(T.before, { exact: true })).toBeVisible()
  await expect(text.getByText(T.after, { exact: true })).toBeVisible()
  await expect(text.getByText('Contado por @caio.paraty', { exact: false })).toBeVisible()
  await expect(text.getByText('@anaserra', { exact: true })).toBeVisible()
  await expect(text.getByText('português (Brasil)', { exact: true })).toBeVisible()
  await expect(text.getByText(/1 outra sugestão de texto pendente/)).toBeVisible()
  await expect(text.getByText(/Contado por @anaserra/)).toBeVisible()
  const photo = c.locator(`[data-suggestion="${PHOTO_ID}"]`)
  await expect(photo.getByText(T.photo_curation)).toBeVisible()
  await expect(photo.getByText('Foto: @anaserra')).toBeVisible()
  await expect(photo.getByText(T.photo_checked.trim())).toBeVisible()
  await expect(photo.getByText('Parceiro')).toBeVisible()
  const facts = c.locator(`[data-suggestion="${FACTS_ID}"]`)
  await expect(facts.getByText(T.offline_pill, { exact: true })).toBeVisible()
  await expect(facts.getByText(T.poi_offline)).toBeVisible()
  await expect(facts.getByRole('row')).toHaveCount(4)
  await expect(facts.getByText(T.facts_effect)).toBeVisible()
  await axeClean(page)
  await page.screenshot({ path: 'test-results/1336/fila-1440.png', fullPage: true })
})

test('#1336 BR-ROTA-009 item 2: corrigir antes de aprovar manda o texto corrigido; aprovar como veio manda null', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const decided: unknown[] = []
  const c = await mountQueue(mount, decided)
  const text = c.locator(`[data-suggestion="${TEXT_ID}"]`)
  await text.getByRole('button', { name: T.correct }).click()
  const field = text.getByLabel(T.correction_label)
  await field.fill('O mirante fica no fim da trilha do Pontal, a dez minutos a pé da praia.')
  await expect(text.getByText(T.edit_hint)).toBeVisible()
  await page.screenshot({ path: 'test-results/1336/corrigir-1440.png', fullPage: true })
  await field.fill('   ')
  await expect(text.getByRole('button', { name: T.approve_corrected })).toBeDisabled()
  await field.fill('O mirante fica no fim da trilha do Pontal, a dez minutos a pé da praia.')
  await text.getByRole('button', { name: T.approve_corrected }).click()
  await c.locator(`[data-suggestion="${FACTS_ID}"]`).getByRole('button', { name: T.approve }).click()
  expect(decided).toEqual([
    [TEXT_ID, { decision: 'approved', text: 'O mirante fica no fim da trilha do Pontal, a dez minutos a pé da praia.', category: null }],
    [FACTS_ID, { decision: 'approved', text: null, category: null }],
  ])
})

test('#1336 BR-ROTA-010 item 3: recusar não envia sem motivo, e o motivo vai como escrito; Esc fecha', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const decided: unknown[] = []
  const c = await mountQueue(mount, decided)
  const photo = c.locator(`[data-suggestion="${PHOTO_ID}"]`)
  await photo.getByRole('button', { name: T.reject }).click()
  await expect(photo.getByRole('button', { name: T.reject_confirm })).toBeDisabled()
  await photo.getByLabel(T.reject_label).fill('A foto está escura e a fachada não aparece. Uma foto de dia, de frente, entra.')
  await expect(photo.getByText(T.reject_hint)).toBeVisible()
  await page.screenshot({ path: 'test-results/1336/recusar-1440.png', fullPage: true })
  await photo.getByRole('button', { name: T.reject_confirm }).click()
  expect(decided).toEqual([[PHOTO_ID, { decision: 'rejected', reason: 'A foto está escura e a fachada não aparece. Uma foto de dia, de frente, entra.' }]])
  await photo.getByLabel(T.reject_label).press('Escape')
  await expect(photo.getByRole('button', { name: T.approve })).toBeVisible()
})

test('#1336: decisão que falha deixa o cartão e mostra o erro; aprovando desabilita os dois botões', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const decided: unknown[] = []
  const c = await mountQueue(mount, decided, {
    cards: { [TEXT_ID]: { busy: true, error: null }, [FACTS_ID]: { busy: false, error: T.errors.generic } },
    notice: T.rejected,
  })
  const text = c.locator(`[data-suggestion="${TEXT_ID}"]`)
  await expect(text.getByRole('button', { name: T.approving })).toBeDisabled()
  await expect(text.getByRole('button', { name: T.reject })).toBeDisabled()
  await expect(c.locator(`[data-suggestion="${FACTS_ID}"]`).getByRole('alert')).toHaveText(T.errors.generic)
  await expect(c.getByRole('status')).toHaveText(T.rejected)
})

test('#1336: o chip de tipo filtra a lista; vazio aponta para os roteiros; erro de leitura oferece tentar de novo', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const decided: unknown[] = []
  const photos = await mountQueue(mount, decided, { filter: 'photo' })
  await expect(photos.locator('[data-suggestion]')).toHaveCount(1)
  await photos.getByRole('button', { name: /O que tem no local/ }).click()
  expect(decided).toEqual([['filter', 'facts']])
  await photos.unmount()
  const empty = await mountQueue(mount, decided, { items: [] })
  await expect(empty.getByText(T.empty)).toBeVisible()
  await expect(empty.getByRole('link', { name: T.to_route_review })).toBeVisible()
  await empty.unmount()
  const failed = await mountQueue(mount, decided, { items: [], error: T.errors.generic })
  await failed.getByRole('button', { name: ptMessages.Pages.RouteReview.retry }).click()
  expect(decided).toContain('retry')
})

test('#1336: a 390 px os lados empilham e a página não rola na horizontal', async ({ mount, page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mountQueue(mount, [])
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(0)
  await page.screenshot({ path: 'test-results/1336/fila-390.png', fullPage: true })
})
