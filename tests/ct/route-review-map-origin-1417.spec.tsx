/**
 * #1417: the review of a route drawn on the map of the places portal, in real Chromium with the real
 * Tailwind. The curator opens the version from the queue and reads that it came from the map, the
 * measures of the routed line, the own points with type, photo and what the approval does with each
 * (BR-ROTA-009 item 1 and 1.e), and the Tuggi POI. axe passes on the header and the stops.
 * Set CT_SHOTS=<folder> to also write the 1440 and 390 px captures, and CT_MAPS_KEY to draw the map.
 */

import { test, expect } from '@playwright/experimental-ct-react'
import type { Route } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { RouteReviewFullHost } from './route-review-place-details-1327-helpers'

const json = (route: Route, body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })

const USER = '4f1c0000-0000-4000-8000-000000000001'
const DRAFT = '7b0e2c0a-3f5e-4c1b-9a43-0d6f1b0c2a11'
const P1 = 'c3e10000-0000-4000-8000-000000000001'
const P2 = 'c3e10000-0000-4000-8000-000000000002'
const POI = '1f0d0000-0000-4000-8000-000000000001'
const PHOTO = `${USER}/route-drafts/${DRAFT}/a1b20000-0000-4000-8000-000000000001.jpg`
const COVER = `${USER}/route-drafts/${DRAFT}/9d2a0000-0000-4000-8000-000000000001.jpg`
/** A grey 1x1 JPEG-like placeholder: the CT has no bucket. */
const PIXEL = 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="160" height="112"><rect width="160" height="112" fill="%2394a3b8"/></svg>'

test('BR-ROTA-006 item 3 (#1417): the curator reads a version made on the portal map and what becomes a POI', async ({ mount, page }) => {
  const mapsKey = process.env.CT_MAPS_KEY
  if (mapsKey) {
    await page.addInitScript((key) => {
      (globalThis as unknown as { process: unknown }).process = { env: { NEXT_PUBLIC_GOOGLE_MAPS_API_KEY: key } }
    }, mapsKey)
  }
  await page.route('**/api/route-revisions', (r) =>
    json(r, {
      items: [{ revision_id: 'r1', route_id: 'x1', revision_no: 1, submitted_at: '2026-12-02T14:05:00Z', route_status: 'pending_review', slug: null, author_user_id: 'u1', author_nickname: 'ana.viaja', name: 'Volta do centro histórico', live_revision_id: null, live_revision_no: null, filter_flag_reason: null, report_count: 0, author_partner: null }],
    }))
  await page.route('**/api/route-revisions/r1', (r) =>
    json(r, {
      revision: {
        id: 'r1', route_id: 'x1', revision_no: 1, state: 'pending', name: 'Volta do centro histórico',
        description: 'Um passeio pelas ruas de pedra, do cais à igreja.', visibility: 'link_only', cover_photo_key: COVER,
        uncovered_segments: [], filter_flag_reason: null, submitted_at: '2026-12-02T14:05:00Z', good_for: ['family'],
        origin: 'map', travel_mode: 'walk', distance_m: 1840, duration_s: 1500,
        stops: [
          { kind: 'poi', ref: POI, title: 'Igreja Matriz', description: null, lat: -23.2185, lng: -44.7143, at: null, photo_keys: [], categories: [], place_details: {}, point_type: null, establishment_type: null, linked: false },
          { kind: 'annotation', ref: P1, title: 'Mirante do cais', description: 'Daqui se via o porto inteiro.', lat: -23.2191, lng: -44.7131, at: null, photo_keys: [PHOTO], categories: [], place_details: { good_for: ['family'] }, point_type: 'attraction', establishment_type: null, linked: false },
          { kind: 'annotation', ref: P2, title: 'Café do Largo', description: 'O café da esquina da praça, com bolo de banana.', lat: -23.2199, lng: -44.7122, at: null, photo_keys: [], categories: [], place_details: {}, point_type: 'establishment', establishment_type: 'cafe', linked: false },
        ],
      },
      live: null,
      route: { id: 'x1', slug: null, status: 'pending_review', live_revision_id: null },
      line: [
        { lat: -23.2185, lng: -44.7143 }, { lat: -23.2188, lng: -44.7138 }, { lat: -23.2191, lng: -44.7131 },
        { lat: -23.2195, lng: -44.7127 }, { lat: -23.2199, lng: -44.7122 },
      ],
      liveLine: [],
      diff: { first: true, fields: [], stops: [], lineChanged: false },
      photoUrls: { [PHOTO]: PIXEL, [COVER]: PIXEL }, nearby: { [P1]: [], [P2]: [] }, promoted: {},
    }))
  await page.route('**/api/route-revisions/r1/photo-check', (r) =>
    json(r, { photos: [{ key: PHOTO, status: 'clean', categories: [] }, { key: COVER, status: 'clean', categories: [] }] }))

  await page.setViewportSize({ width: 1440, height: 900 })
  const c = await mount(<RouteReviewFullHost />)
  await c.getByRole('button', { name: 'Volta do centro histórico' }).click()

  await expect(c.getByText('Feito no mapa do portal')).toBeVisible()
  await expect(c.getByText('A pé · 1,8 km · 25 min')).toBeVisible()
  await expect(c.getByText('Ao aprovar: 1 ponto vira POI e 1 vira place.')).toBeVisible()
  const stops = c.locator('[aria-labelledby="rr-stops"] li')
  await expect(stops.nth(0)).toContainText('História do Tuggi')
  await expect(stops.nth(1)).toContainText('Ponto próprio')
  await expect(stops.nth(1)).toContainText('Vira POI ao aprovar')
  await expect(stops.nth(1).getByRole('button', { name: 'Virar POI' })).toBeVisible()
  await expect(stops.nth(2)).toContainText('Estabelecimento · Café')
  await expect(stops.nth(2)).toContainText('Vira place ao aprovar')
  await expect(stops.nth(2).getByRole('button', { name: 'Virar POI' })).toHaveCount(0)
  await expect(c.getByRole('img', { name: 'Capa do roteiro' })).toBeVisible()
  await expect(c.getByRole('button', { name: 'Aprovar esta versão' })).toBeEnabled()

  // The version opens in a drawer that slides in (#1320 lote 6): axe measures the colours once it stops.
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'))
  const axe = await new AxeBuilder({ page }).include('[aria-labelledby="rr-stops"]').include('[aria-labelledby="rr-map"]').include('#rr-title').analyze()
  expect(axe.violations.map((v) => v.id)).toEqual([])

  const dir = process.env.CT_SHOTS
  if (!dir) return
  if (mapsKey) await page.waitForTimeout(2500)
  // The drawer scrolls inside itself, so a tall window shows the whole version in one capture.
  for (const [width, height] of [[1440, 2300], [390, 3600]]) {
    await page.setViewportSize({ width, height })
    await page.screenshot({ path: `${dir}/route-review-map-1417-${width}.png` })
  }
})
