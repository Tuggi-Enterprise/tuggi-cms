/**
 * #1417: the review of a version of a route drawn on the map of the places portal (contract
 * `portal-roteiros.md` §9: `route_metadata.source_kind = 'map'`, own points as annotation stops with
 * no time). The curator sees that it came from the map, the measures of the routed line, the own
 * points with their type and photos, the Tuggi POIs, and, on every annotation stop, what the
 * approval does with it (BR-ROTA-009 item 1 and 1.e). A diary version reads as before.
 *
 * Run with: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --experimental-test-module-mocks --test tests/api/route-review-map-origin-1417.test.ts
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { NextIntlClientProvider } from 'next-intl'
import ptMessages from '../../messages/pt.json'
import enMessages from '../../messages/en.json'
import esMessages from '../../messages/es.json'
import {
  approvalFate,
  canPromote,
  diffRevisions,
  normalizeStops,
  REVISION_COLUMNS,
  toRevisionContent,
  type QueueItem,
  type RevisionContent,
} from '@/lib/routes/route-revisions'
import { RevisionReview } from '@/components/admin/route-review/RouteReviewPageContent'
import type { RevisionDetail } from '@/lib/services/route-revision-service'

type IntlMessages = ComponentProps<typeof NextIntlClientProvider>['messages']

const USER = '4f1c0000-0000-4000-8000-000000000001'
const DRAFT = '7b0e2c0a-3f5e-4c1b-9a43-0d6f1b0c2a11'
const P1 = 'c3e10000-0000-4000-8000-000000000001'
const P2 = 'c3e10000-0000-4000-8000-000000000002'
const P3 = 'c3e10000-0000-4000-8000-000000000003'
const POI = '1f0d0000-0000-4000-8000-000000000001'
const PHOTO = `${USER}/route-drafts/${DRAFT}/a1b20000-0000-4000-8000-000000000001.jpg`
const COVER = `${USER}/route-drafts/${DRAFT}/9d2a0000-0000-4000-8000-000000000001.jpg`

/** A version row as `drive.submit_route_draft` writes it (migration 20261203100000). */
const mapRow = {
  id: 'r1', route_id: 'x1', revision_no: 1, state: 'pending', name: 'Volta do centro histórico',
  description: 'Um passeio pelas ruas de pedra, do cais à igreja.', visibility: 'link_only', cover_photo_key: COVER,
  uncovered_segments: [], filter_flag_reason: null, submitted_at: '2026-12-02T14:05:00Z', travel_mode: 'walk',
  route_metadata: { distance: 1840, duration: 1500, source: 'user_trip', source_kind: 'map', good_for: ['family'] },
  stops: [
    { kind: 'poi', ref: POI, title: 'Igreja Matriz', lat: -23.2185, lng: -44.7143, at: null, trip_session_id: null, photo_keys: [] },
    { kind: 'annotation', ref: P1, title: 'Mirante do cais', description: 'Daqui se via o porto inteiro.', lat: -23.2191, lng: -44.7131,
      at: null, trip_session_id: null, photo_keys: [PHOTO], place_details: { good_for: ['family'] }, point_type: 'attraction',
      description_ai_assisted: false },
    { kind: 'annotation', ref: P2, title: 'Café do Largo', description: 'O café da esquina da praça.', lat: -23.219, lng: -44.713,
      at: null, trip_session_id: null, photo_keys: [], place_details: {}, point_type: 'establishment', establishment_type: 'cafe',
      description_ai_assisted: false },
  ],
}

const item: QueueItem = {
  revision_id: 'r1', route_id: 'x1', revision_no: 1, submitted_at: '2026-12-02T14:05:00Z', route_status: 'pending_review',
  slug: null, author_user_id: 'u1', author_nickname: 'ana.viaja', name: 'Volta do centro histórico', live_revision_id: null,
  live_revision_no: null, filter_flag_reason: null, report_count: 0, author_partner: null,
}

function render(rev: RevisionContent, over: Partial<RevisionDetail> = {}): string {
  const detail: RevisionDetail = {
    revision: rev, live: null, route: { id: 'x1', slug: null, status: 'pending_review', live_revision_id: null },
    line: [], liveLine: [], diff: diffRevisions(null, rev), photoUrls: { [PHOTO]: 'https://signed/p', [COVER]: 'https://signed/c' },
    nearby: {}, promoted: {}, ...over,
  }
  const messages: IntlMessages = ptMessages
  // eslint-disable-next-line react/no-children-prop -- the provider type requires `children` in the props
  return renderToStaticMarkup(createElement(NextIntlClientProvider, {
    locale: 'pt', messages, timeZone: 'America/Sao_Paulo',
    children: createElement(RevisionReview, {
      item, detail, photoCheck: { state: 'done', byKey: {} }, busy: false, notice: null,
      onApprove: () => {}, onReject: () => {}, onPromote: () => {},
    }),
  }))
}

/** The text of the page, tags out, entities read, so a test asserts what the curator reads. */
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ')

test('#1417: a map version reads its origin, mode and measures; the travel mode is one of the columns read', () => {
  const rev = toRevisionContent(mapRow)
  assert.equal(rev.origin, 'map')
  assert.equal(rev.travel_mode, 'walk')
  assert.equal(rev.distance_m, 1840)
  assert.equal(rev.duration_s, 1500)
  assert.ok(REVISION_COLUMNS.split(', ').includes('travel_mode'))
  const diary = toRevisionContent({ ...mapRow, travel_mode: null, route_metadata: { source: 'user_trip' } })
  assert.deepEqual([diary.origin, diary.travel_mode, diary.distance_m, diary.duration_s], [null, null, null, null])
})

test('BR-ROTA-008 item 4.c (#1417): the stop keeps its point type and establishment type; a story stop has none', () => {
  const stops = normalizeStops(mapRow.stops)
  assert.deepEqual(stops.map((s) => [s.point_type, s.establishment_type, s.linked]), [
    [null, null, false],
    ['attraction', null, false],
    ['establishment', 'cafe', false],
  ])
  const linked = normalizeStops([{ ...mapRow.stops[2], linked_origin: 'curator', linked_attraction_id: POI }])
  assert.equal(linked[0].linked, true)
  const badLink = normalizeStops([{ ...mapRow.stops[2], linked_origin: 'someone', linked_attraction_id: POI }])
  assert.equal(badLink[0].linked, false)
})

test('BR-ROTA-009 item 1 and 1.e (#1417): what the approval does with each stop', () => {
  const [poi, attraction, establishment] = normalizeStops(mapRow.stops)
  assert.equal(approvalFate(poi, undefined), 'tuggi_poi')
  assert.equal(approvalFate(attraction, undefined), 'creates_poi')
  assert.equal(approvalFate(establishment, undefined), 'creates_place')
  assert.equal(approvalFate({ ...establishment, linked: true }, undefined), 'links')
  assert.equal(approvalFate(attraction, POI), 'keeps')
  assert.equal(approvalFate(establishment, POI), 'keeps')
  assert.equal(approvalFate({ ...attraction, title: null, description: '  ' }, undefined), 'none')
  assert.equal(approvalFate({ ...attraction, title: null, description: 'Só a descrição.' }, undefined), 'creates_poi')
  assert.equal(approvalFate({ ...establishment, title: ' ' }, undefined), 'none', 'an establishment needs its name')
  // a version sent before the type reads as an attraction
  assert.equal(approvalFate({ ...attraction, point_type: null }, undefined), 'creates_poi')
})

test('BR-ROTA-009 item 1.e (#1417): an establishment is never promoted to a POI by hand', () => {
  const [, attraction, establishment] = normalizeStops(mapRow.stops)
  assert.equal(canPromote(attraction), true)
  assert.equal(canPromote(establishment), false)
})

test('BR-ROTA-006 item 3 (#1417): the curator reads a map version: origin, measures, own points with type and photo, the Tuggi POI, and what becomes a POI', () => {
  const html = render(toRevisionContent(mapRow))
  const page = text(html)
  assert.ok(page.includes('Feito no mapa do portal'))
  assert.ok(page.includes('A pé · 1,8 km · 25 min'))
  assert.ok(page.includes('Pelas ruas'))
  assert.equal(page.includes('Trecho sem gravação'), false, 'a routed line has no uncovered stretch')
  assert.equal(page.split('Ponto próprio').length - 1, 3, 'two own points and the legend')
  assert.equal(page.includes('Anotação'), false)
  assert.ok(page.includes('História do Tuggi Igreja Matriz'))
  assert.ok(page.includes('Mirante do cais Atração Vira POI ao aprovar'))
  assert.ok(page.includes('Café do Largo Estabelecimento · Café Vira place ao aprovar'))
  assert.ok(page.includes('Ao aprovar: 1 ponto vira POI e 1 vira place.'))
  assert.ok(html.includes('src="https://signed/p"'), 'the photo of the own point')
  assert.ok(html.includes('alt="Capa do roteiro"') && html.includes('src="https://signed/c"'), 'the own cover')
  assert.equal(page.split('Virar POI').length - 1, 1, 'only the attraction offers "Virar POI"')
  assert.ok(page.includes('Aprovar esta versão'))
  assert.ok(page.includes('Recusar com motivo'))
})

test('#1417: an own point that already became a POI says so once; a linked establishment plays at the place', () => {
  const rev = toRevisionContent({
    ...mapRow,
    stops: [mapRow.stops[1], { ...mapRow.stops[2], linked_origin: 'creator', linked_attraction_id: POI }],
  })
  const page = text(render(rev, { promoted: { [P1]: POI } }))
  assert.equal(page.split('Já virou POI').length - 1, 1)
  assert.ok(page.includes('Toca no place já no ar'))
  assert.ok(page.includes('Ao aprovar: nenhum ponto vira POI e nenhum vira place.'))
})

test('#1417: a diary version reads as before: annotations, recorded line, no origin tag', () => {
  const rev = toRevisionContent({
    ...mapRow,
    cover_photo_key: null,
    route_metadata: { source: 'user_trip' },
    stops: [{ kind: 'annotation', ref: P3, title: 'Praia', description: 'Areia fina.', lat: 1, lng: 1, at: '2026-12-01T10:00:00Z', photo_keys: [] }],
  })
  const page = text(render(rev))
  assert.equal(page.includes('Feito no mapa do portal'), false)
  assert.ok(page.includes('Anotação'))
  assert.ok(page.includes('Gravado'))
  assert.ok(page.includes('Trecho sem gravação'))
  assert.ok(page.includes('Vira POI ao aprovar'))
  assert.equal(page.includes('Capa do roteiro'), false)
})

test('#1417: every new label exists in pt, en and es', () => {
  const keys = ['origin.map', 'origin.map_note', 'own_point', 'map_routed', 'measure_km', 'measure_min', 'cover_title', 'cover_alt',
    'point_types.attraction', 'point_types.establishment', 'establishment_types.cafe', 'establishment_types.guesthouse',
    'on_approval.summary', 'on_approval.creates_poi', 'on_approval.creates_place', 'on_approval.links', 'on_approval.keeps',
    'on_approval.none_poi', 'on_approval.none_place']
  for (const messages of [ptMessages, enMessages, esMessages]) {
    const rr = (messages as unknown as { Pages: { RouteReview: Record<string, unknown> } }).Pages.RouteReview
    for (const key of keys) {
      const value = key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], rr)
      assert.equal(typeof value, 'string', key)
      assert.ok((value as string).trim().length > 0, key)
    }
  }
})

test('#1602: the review shows the country, region and city the author gave, and says so when there is none', () => {
  assert.ok(REVISION_COLUMNS.split(', ').includes('city'))
  const placed = render(toRevisionContent({ ...mapRow, country: 'United Kingdom', region: 'England', city: 'London' }))
  assert.ok(text(placed).includes('Onde fica: London, England, United Kingdom'))
  const noRegion = text(render(toRevisionContent({ ...mapRow, country: 'Spain', region: null, city: 'Madrid' })))
  assert.ok(noRegion.includes('Onde fica: Madrid, Spain'))
  assert.ok(text(render(toRevisionContent(mapRow))).includes('Lugar não informado.'))
  for (const messages of [ptMessages, enMessages, esMessages]) {
    const rr = (messages as unknown as { Pages: { RouteReview: Record<string, string> } }).Pages.RouteReview
    assert.ok(rr.where && rr.where_none)
  }
})
