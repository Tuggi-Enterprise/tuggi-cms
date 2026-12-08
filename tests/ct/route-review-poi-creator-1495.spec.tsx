/**
 * #1495 (BR-ROTA-006 item 3, BR-ROTA-009 item 7): in the review of a version the curator reads, on a
 * POI stop, the creator's text, the suggested categories and the photos, and that approving sends
 * them to the POI suggestions. axe passes on the stops.
 *
 * Run: npx playwright test -c playwright-ct.config.ts tests/ct/route-review-poi-creator-1495.spec.tsx
 */

import { test, expect } from '@playwright/experimental-ct-react'
import type { Route } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { RouteReviewFullHost } from './route-review-place-details-1327-helpers'
import ptMessages from '@/messages/pt.json'

const T = ptMessages.Pages.RouteReview
const json = (route: Route, body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })

const USER = '4f1c0000-0000-4000-8000-000000000001'
const DRAFT = '7b0e2c0a-3f5e-4c1b-9a43-0d6f1b0c2a11'
const POI = '1f0d0000-0000-4000-8000-000000000001'
const POI2 = '1f0d0000-0000-4000-8000-000000000002'
const PHOTO = `${USER}/route-drafts/${DRAFT}/a1b20000-0000-4000-8000-000000000001.jpg`
const PIXEL = 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="160" height="112"><rect width="160" height="112" fill="%2394a3b8"/></svg>'
const stop = (ref: string, title: string, over: Record<string, unknown>) => ({
  kind: 'poi', ref, title, description: null, lat: -23.2185, lng: -44.7143, at: null, photo_keys: [], categories: [],
  place_details: {}, point_type: null, establishment_type: null, linked: false, ...over,
})

for (const width of [1440, 390]) {
  test(`BR-ROTA-009 item 7 (#1495): the curator reads the creator content of a POI stop (${width})`, async ({ mount, page }) => {
    await page.route('**/api/route-revisions', (r) =>
      json(r, {
        items: [{ revision_id: 'r1', route_id: 'x1', revision_no: 1, submitted_at: '2026-12-08T14:05:00Z', route_status: 'pending_review', slug: null, author_user_id: 'u1', author_nickname: 'ana.viaja', name: 'Orla de Paraty', live_revision_id: null, live_revision_no: null, filter_flag_reason: null, report_count: 0, author_partner: null }],
      }))
    await page.route('**/api/route-revisions/r1', (r) =>
      json(r, {
        revision: {
          id: 'r1', route_id: 'x1', revision_no: 1, state: 'pending', name: 'Orla de Paraty',
          description: 'Do forte ao mirante, pela orla.', visibility: 'public', cover_photo_key: null,
          uncovered_segments: [], filter_flag_reason: null, submitted_at: '2026-12-08T14:05:00Z', good_for: [],
          origin: 'map', travel_mode: 'walk', distance_m: 1840, duration_s: 1500,
          stops: [
            stop(POI, 'Forte Defensor Perpétuo', { description: 'Subi cedo e vi o sol nascer atrás das ilhas.', categories: ['historic_site', 'viewpoint'], photo_keys: [PHOTO] }),
            stop(POI2, 'Igreja Matriz', {}),
          ],
        },
        live: null,
        route: { id: 'x1', slug: null, status: 'pending_review', live_revision_id: null },
        line: [{ lat: -23.2185, lng: -44.7143 }, { lat: -23.2199, lng: -44.7122 }],
        liveLine: [],
        diff: { first: true, fields: [], stops: [], lineChanged: false },
        photoUrls: { [PHOTO]: PIXEL }, nearby: {}, promoted: {},
      }))
    await page.route('**/api/route-revisions/r1/photo-check', (r) => json(r, { photos: [{ key: PHOTO, status: 'clean', categories: [] }] }))

    await page.setViewportSize({ width, height: 900 })
    const c = await mount(<RouteReviewFullHost />)
    await c.getByRole('button', { name: 'Orla de Paraty' }).click()

    const stops = c.locator('[aria-labelledby="rr-stops"] li')
    await expect(stops.nth(0)).toContainText(T.creator_content)
    await expect(stops.nth(0)).toContainText('Subi cedo e vi o sol nascer atrás das ilhas.')
    await expect(stops.nth(0).getByText('historic_site', { exact: true })).toBeVisible()
    await expect(stops.nth(0).getByText('viewpoint', { exact: true })).toBeVisible()
    await expect(stops.nth(0).getByRole('img')).toHaveCount(1)
    await expect(stops.nth(0)).toContainText(T.creator_to_queue)
    await expect(stops.nth(1)).not.toContainText(T.creator_content)

    await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'))
    const axe = await new AxeBuilder({ page }).include('[aria-labelledby="rr-stops"]').analyze()
    expect(axe.violations.map((v) => v.id)).toEqual([])
    await page.setViewportSize({ width, height: width === 390 ? 2600 : 1600 })
    await page.screenshot({ path: `test-results/1495/revisao-parada-poi-${width}.png` })
  })
}
