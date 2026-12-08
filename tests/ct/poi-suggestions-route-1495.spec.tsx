/**
 * #1495 (BR-ROTA-010 items 2.d, 4.d and 10): the queue shows a suggestion born from a route with the
 * route's name; a category suggestion shows the POI's category now and the suggested ones, and the
 * curator approves one; "Não promover" closes a route suggestion without a reason form.
 *
 * Run: npx playwright test -c playwright-ct.config.ts tests/ct/poi-suggestions-route-1495.spec.tsx
 */
import { test, expect } from '@playwright/experimental-ct-react'
import { SuggestionsWrapper } from './poi-suggestions-1336-helpers'
import { PoiSuggestionsView } from '@/components/admin/poi-suggestions/PoiSuggestionsPageContent'
import type { QueueItem } from '@/lib/poi-suggestions/poi-suggestions'
import { axeClean } from './axe-brand-fill'
import ptMessages from '@/messages/pt.json'

const T = ptMessages.Pages.PoiSuggestions

const CATEGORY_ID = '11111111-2222-4333-8444-000000000011'
const TEXT_ID = '11111111-2222-4333-8444-000000000012'
const APP_ID = '11111111-2222-4333-8444-000000000013'
const POI = 'aaaaaaaa-2222-4333-8444-555555555555'
const ROUTE = 'bbbbbbbb-2222-4333-8444-555555555555'

const base: Omit<QueueItem, 'suggestion_id' | 'kind' | 'poi_name' | 'created_at'> = {
  attraction_id: POI, city: 'Paraty', state: 'RJ', country: 'Brazil', poi_block: null, author_user_id: 'u1',
  author_nickname: 'anaserra', author_partner: null, language: null, proposed_text: null, current_text: null,
  current_text_language: null, proposed_attributes: null, current_attributes: null, storage_key: null,
  other_text_suggestion_ids: null, current_photos: [], filter_verdict: null, photo_url: null, credits: [],
  origin: 'route', route_id: ROUTE, route_name: 'Orla de Paraty', categories: null, current_category: null,
}

const ITEMS: QueueItem[] = [
  {
    ...base, suggestion_id: CATEGORY_ID, kind: 'category', poi_name: 'Forte Defensor Perpétuo', created_at: '2026-12-08T10:00:00Z',
    categories: ['historic_site', 'viewpoint', 'monument'], current_category: 'attraction',
  },
  {
    ...base, suggestion_id: TEXT_ID, kind: 'text', poi_name: 'Mirante do Pontal', created_at: '2026-12-08T10:01:00Z',
    language: 'pt-br', current_text: 'Do alto do morro dá para ver a baía.', current_text_language: 'pt-br',
    proposed_text: 'Subi cedo e vi o sol nascer atrás das ilhas.', other_text_suggestion_ids: [], route_name: null,
  },
  {
    ...base, suggestion_id: APP_ID, kind: 'text', poi_name: 'Praia do Jabaquara', created_at: '2026-12-08T10:02:00Z',
    origin: 'app', route_id: null, route_name: null, language: 'pt-br', proposed_text: 'Areia firme.', other_text_suggestion_ids: [],
  },
]

function mountQueue(mount: Parameters<Parameters<typeof test>[2]>[0]['mount'], decided: unknown[]) {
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
      />
    </SuggestionsWrapper>
  )
}

for (const width of [1440, 390]) {
  test(`#1495 BR-ROTA-010 item 10: origem roteiro, categoria atual e sugeridas, e Não promover (${width})`, async ({ mount, page }) => {
    await page.setViewportSize({ width, height: 900 })
    const decided: unknown[] = []
    const c = await mountQueue(mount, decided)
    const category = c.locator(`[data-suggestion="${CATEGORY_ID}"]`)
    await expect(category.getByText('Do roteiro Orla de Paraty', { exact: true })).toBeVisible()
    // #1497: the category shows by its Portuguese label, never by its id.
    await expect(category.getByText('Atração', { exact: true })).toBeVisible()
    await expect(category.getByRole('radio', { name: 'Sítio histórico' })).toBeVisible()
    await expect(category.getByRole('radio')).toHaveCount(3)
    await expect(category.getByText(T.category_effect)).toBeVisible()
    await expect(c.locator(`[data-suggestion="${TEXT_ID}"]`).getByText(T.origin_route_gone, { exact: true })).toBeVisible()
    const app = c.locator(`[data-suggestion="${APP_ID}"]`)
    await expect(app.getByRole('button', { name: T.reject })).toBeVisible()
    await expect(app.getByRole('button', { name: T.close })).toHaveCount(0)
    await axeClean(page)
    await page.screenshot({ path: `test-results/1495/fila-roteiro-${width}.png`, fullPage: true })
  })
}

test('#1495 BR-ROTA-010 item 4.d: aprovar categoria espera a escolha e manda a escolhida', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const decided: unknown[] = []
  const c = await mountQueue(mount, decided)
  const category = c.locator(`[data-suggestion="${CATEGORY_ID}"]`)
  const approve = category.getByRole('button', { name: T.approve })
  await expect(approve).toBeDisabled()
  await category.getByRole('radio', { name: 'Mirante' }).check()
  await approve.click()
  expect(decided).toEqual([[CATEGORY_ID, { decision: 'approved', text: null, category: 'viewpoint' }]])
})

test('#1495 BR-ROTA-010 item 10.c: Não promover fecha sem pedir motivo', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const decided: unknown[] = []
  const c = await mountQueue(mount, decided)
  const text = c.locator(`[data-suggestion="${TEXT_ID}"]`)
  await text.getByRole('button', { name: T.close }).click()
  await expect(text.getByLabel(T.reject_label)).toHaveCount(0)
  expect(decided).toEqual([[TEXT_ID, { decision: 'closed' }]])
})
