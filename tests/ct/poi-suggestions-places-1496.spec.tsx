/**
 * #1496 (BR-ROTA-010 items 2.e, 4.d and 11): the edit of a discovered place, from the list of places
 * of the portal. The suggestions of one edit (`edit_id`) show together as one submission, with the
 * origin "Lista de lugares"; a name shows the name now against the proposed one in a field of 1 to
 * 60; a places suggestion is refused with a reason, never closed.
 *
 * Run: npx playwright test -c playwright-ct.config.ts tests/ct/poi-suggestions-places-1496.spec.tsx
 */
import { test, expect } from '@playwright/experimental-ct-react'
import { SuggestionsWrapper } from './poi-suggestions-1336-helpers'
import { PoiSuggestionsView } from '@/components/admin/poi-suggestions/PoiSuggestionsPageContent'
import type { QueueItem } from '@/lib/poi-suggestions/poi-suggestions'
import { axeClean } from './axe-brand-fill'
import ptMessages from '@/messages/pt.json'

const T = ptMessages.Pages.PoiSuggestions

const NAME_ID = '11111111-2222-4333-8444-000000000021'
const TEXT_ID = '11111111-2222-4333-8444-000000000022'
const ALONE_ID = '11111111-2222-4333-8444-000000000023'
const POI = 'aaaaaaaa-2222-4333-8444-555555555555'
const EDIT = 'cccccccc-2222-4333-8444-555555555555'

const base: Omit<QueueItem, 'suggestion_id' | 'kind' | 'poi_name' | 'created_at'> = {
  attraction_id: POI, city: 'Paraty', state: 'RJ', country: 'Brazil', poi_block: 'not_live', author_user_id: 'u1',
  author_nickname: 'anaserra', author_partner: null, language: null, proposed_text: null, current_text: null,
  current_text_language: null, proposed_attributes: null, current_attributes: null, storage_key: null,
  other_text_suggestion_ids: null, current_photos: [], filter_verdict: null, photo_url: null, credits: [],
  origin: 'places', route_id: null, route_name: null, categories: null, current_category: null, edit_id: EDIT,
}

const ITEMS: QueueItem[] = [
  {
    ...base, suggestion_id: NAME_ID, kind: 'name', poi_name: 'Mirante do Pontal', created_at: '2026-12-08T10:00:00Z',
    current_text: 'Mirante do Pontal', proposed_text: 'Mirante do Pontal Velho',
  },
  {
    ...base, suggestion_id: TEXT_ID, kind: 'text', poi_name: 'Mirante do Pontal', created_at: '2026-12-08T10:00:00Z',
    language: 'pt-br', current_text: 'Do alto do morro.', current_text_language: 'pt-br',
    proposed_text: 'Do alto do morro se vê a baía inteira.', other_text_suggestion_ids: [],
  },
  {
    ...base, suggestion_id: ALONE_ID, kind: 'text', poi_name: 'Praia do Jabaquara', created_at: '2026-12-08T10:02:00Z',
    origin: 'app', edit_id: null, poi_block: null, language: 'pt-br', proposed_text: 'Areia firme.', other_text_suggestion_ids: [],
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
  test(`#1496 BR-ROTA-010 item 11: one edit of the list of places is one group, with the name now and the proposed one (${width})`, async ({ mount, page }) => {
    await page.setViewportSize({ width, height: 900 })
    const c = await mountQueue(mount, [])
    const group = c.locator(`[data-edit="${EDIT}"]`)
    await expect(group.locator('[data-suggestion]')).toHaveCount(2)
    await expect(group.getByText('Um envio de @anaserra · 2 campos')).toBeVisible()
    await expect(c.locator(`[data-suggestion="${ALONE_ID}"]`)).toHaveCount(1)
    await expect(c.locator(`[data-edit] [data-suggestion="${ALONE_ID}"]`)).toHaveCount(0)
    const name = c.locator(`[data-suggestion="${NAME_ID}"]`)
    await expect(name.getByText(T.origin_places, { exact: true })).toBeVisible()
    await expect(name.getByText('Mirante do Pontal', { exact: true }).last()).toBeVisible()
    await expect(name.getByLabel(T.name_label)).toHaveValue('Mirante do Pontal Velho')
    await expect(name.getByRole('button', { name: T.reject })).toBeVisible()
    await expect(name.getByRole('button', { name: T.close })).toHaveCount(0)
    await axeClean(page)
    await page.screenshot({ path: `test-results/1496/fila-lista-de-lugares-${width}.png`, fullPage: true })
  })
}

test('#1496 BR-ROTA-010 item 2.e: the corrected name goes with the approval, and a blank one does not approve', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const decided: unknown[] = []
  const c = await mountQueue(mount, decided)
  const name = c.locator(`[data-suggestion="${NAME_ID}"]`)
  const field = name.getByLabel(T.name_label)
  const approve = name.getByRole('button', { name: T.approve })
  await field.fill('   ')
  await expect(approve).toBeDisabled()
  await field.fill('Mirante Velho do Pontal')
  await approve.click()
  expect(decided).toEqual([[NAME_ID, { decision: 'approved', text: 'Mirante Velho do Pontal', category: null }]])
})

test('#1496 BR-ROTA-010 item 11.b: refusing a suggestion of the list asks for a reason', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const decided: unknown[] = []
  const c = await mountQueue(mount, decided)
  const name = c.locator(`[data-suggestion="${NAME_ID}"]`)
  await name.getByRole('button', { name: T.reject }).click()
  await expect(name.getByLabel(T.reject_label)).toBeVisible()
})
