/**
 * #1327: the route review in real Chromium with the real Tailwind. A version whose first annotation
 * carries every key of "o que tem no local" and tips, and whose second carries only unknown: the
 * curator reads the first, the second shows nothing more, and the route header says who it is good
 * for (BR-ROTA-006 item 3, BR-ROTA-008 item 4.a). axe passes on the review panel.
 * Set CT_SHOTS=<folder> to also write the 390 and 1440 px captures.
 */

import { test, expect } from '@playwright/experimental-ct-react'
import type { Route } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { RouteReviewFullHost } from './route-review-place-details-1327-helpers'

const json = (route: Route, body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })

const A1 = 'aaaaaaaa-1327-4000-8000-000000000001'
const A2 = 'aaaaaaaa-1327-4000-8000-000000000002'

const stop = (ref: string, title: string, description: string, place_details: Record<string, unknown>) =>
  ({ kind: 'annotation', ref, title, description, lat: null, lng: null, at: null, photo_keys: [], categories: [], place_details })

test('BR-ROTA-006 item 3: the curator reads what the place has, the tips and who the route is good for', async ({ mount, page }) => {
  await page.route('**/api/route-revisions', (r) =>
    json(r, {
      items: [{ revision_id: 'r1', route_id: 'x1', revision_no: 1, submitted_at: '2026-11-29T10:00:00Z', route_status: 'pending_review', slug: null, author_user_id: 'u1', author_nickname: 'ana.viaja', name: 'Búzios a pé', live_revision_id: null, live_revision_no: null, filter_flag_reason: null, report_count: 0, author_partner: null }],
    }))
  await page.route('**/api/route-revisions/r1', (r) =>
    json(r, {
      revision: {
        id: 'r1', route_id: 'x1', revision_no: 1, state: 'pending', name: 'Búzios a pé',
        description: 'Da Rua das Pedras ao Mirante do João Fernandes, três praias a pé.',
        visibility: 'public', cover_photo_key: null, uncovered_segments: [], filter_flag_reason: null,
        submitted_at: '2026-11-29T10:00:00Z', good_for: ['couple', 'family'],
        stops: [
          stop(A1, 'Mirante do João Fernandes', 'A vista das duas praias de cima da pedra.', {
            wheelchair_access: 'partial', parking: 'yes', restrooms: 'no', rest_areas: 'yes', pet_friendly: 'yes',
            photogenic_rating: 'high', activities: ['sunset', 'photo'],
            tips: ['Chegue antes das 17h, <b>o mirante enche</b>.\nLeve água.', 'O caminho de pedra escorrega com chuva.'],
            good_for: ['couple', 'friends'], best_time: ['sunset'], entrance_fee: 'free', suggested_minutes: 30, crowd_level: 'high',
          }),
          stop(A2, 'Quiosque da Praia', 'Peixe frito na areia.', {}),
        ],
      },
      live: null,
      route: { id: 'x1', slug: null, status: 'pending_review', live_revision_id: null },
      line: [], liveLine: [],
      diff: { first: true, fields: [], stops: [], lineChanged: false },
      photoUrls: {}, nearby: { [A1]: [], [A2]: [] }, promoted: {},
    }))
  await page.route('**/api/route-revisions/r1/photo-check', (r) => json(r, { photos: [] }))

  await page.setViewportSize({ width: 1440, height: 900 })
  const c = await mount(<RouteReviewFullHost />)
  await c.getByRole('button', { name: 'Búzios a pé' }).click()

  const place = c.getByRole('group', { name: 'O que tem no local' })
  await expect(place).toHaveCount(1)
  await expect(place).toContainText('Cadeirante')
  await expect(place).toContainText('Pôr do sol, Foto')
  await expect(place).toContainText('30 min')
  await expect(place.locator('li').first()).toHaveText('Chegue antes das 17h, <b>o mirante enche</b>.\nLeve água.')
  await expect(place.locator('b')).toHaveCount(0)
  await expect(c.getByText('Bom para quem:')).toBeVisible()
  await expect(c.getByText('Em casal, Em família')).toBeVisible()

  // The version opens in a drawer that slides in (#1320 lote 6): axe measures the colours once it stops.
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'))
  const axe = await new AxeBuilder({ page }).include('[aria-labelledby="rr-stops"]').analyze()
  expect(axe.violations.map((v) => v.id)).toEqual([])

  const dir = process.env.CT_SHOTS
  if (!dir) return
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.screenshot({ path: `${dir}/route-review-1327-${width}.png`, fullPage: true })
  }
})
