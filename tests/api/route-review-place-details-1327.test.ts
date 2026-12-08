/**
 * #1327: the review of a user route version shows, per annotation, "o que tem no local" and the
 * tips, and the "bom para quem" of the route, before a person approves it.
 *
 * BR-ROTA-006 item 3 and BR-ROTA-008 item 4: nothing goes to the air without a curator reading it;
 * the tips are free text that reaches the public route and the promoted POI. BR-ROTA-008 item 4.a:
 * `unknown` is not shown. BR-USUARIO-043 item 8: `good_for` reads the travel party labels.
 *
 * Run with: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --experimental-test-module-mocks --test tests/api/route-review-place-details-1327.test.ts
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement, type ComponentProps, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { NextIntlClientProvider } from 'next-intl'
import ptMessages from '../../messages/pt.json'
import enMessages from '../../messages/en.json'
import esMessages from '../../messages/es.json'
import {
  diffRevisions,
  normalizePlaceDetails,
  PLACE_DETAIL_ORDER,
  REVISION_COLUMNS,
  toRevisionContent,
  type PlaceDetails,
  type RevisionContent,
  type RevisionStop,
} from '@/lib/routes/route-revisions'
import { RevisionReview } from '@/components/admin/route-review/RouteReviewPageContent'
import { PlaceDetailsList } from '@/components/admin/route-review/PlaceDetails'
import type { RevisionDetail } from '@/lib/services/route-revision-service'
import type { QueueItem } from '@/lib/routes/route-revisions'

const EVERY_KEY: PlaceDetails = {
  wheelchair_access: 'partial',
  parking: 'yes',
  restrooms: 'no',
  rest_areas: 'yes',
  pet_friendly: 'yes',
  photogenic_rating: 'high',
  activities: ['sunset', 'swim'],
  tips: ['Chegue cedo, <script>alert(1)</script>\nsegunda linha', 'Leve água'],
  good_for: ['family', 'friends'],
  best_time: ['morning', 'sunset'],
  entrance_fee: 'free',
  suggested_minutes: 45,
  crowd_level: 'low',
}

const ALL_UNKNOWN = {
  wheelchair_access: 'unknown', parking: 'unknown', restrooms: 'unknown', rest_areas: 'unknown', pet_friendly: 'unknown',
  photogenic_rating: 'unknown', activities: [], tips: [], good_for: [], best_time: [], entrance_fee: 'unknown',
  suggested_minutes: null, crowd_level: 'unknown',
}

const stop = (over: Partial<RevisionStop>): RevisionStop => ({
  kind: 'annotation', ref: 'a', title: 'Mirante', description: 'Vista da baía.', lat: null, lng: null, at: null,
  photo_keys: [], categories: [], place_details: {}, ...over,
})

const revision = (stops: RevisionStop[], goodFor: string[]): RevisionContent => ({
  id: 'r1', route_id: 'x1', revision_no: 1, state: 'pending', name: 'Búzios a pé', description: 'Três praias.',
  visibility: 'public', cover_photo_key: null, stops, uncovered_segments: [], filter_flag_reason: null,
  submitted_at: '2026-11-29T10:00:00Z', good_for: goodFor,
})

const item: QueueItem = {
  revision_id: 'r1', route_id: 'x1', revision_no: 1, submitted_at: '2026-11-29T10:00:00Z', route_status: 'pending_review',
  slug: null, author_user_id: 'u1', author_nickname: 'ana.viaja', name: 'Búzios a pé', live_revision_id: null,
  live_revision_no: null, filter_flag_reason: null, report_count: 0, author_partner: null,
}

function renderReview(rev: RevisionContent, messages: IntlMessages = ptMessages): string {
  const detail: RevisionDetail = {
    revision: rev, live: null, route: { id: 'x1', slug: null, status: 'pending_review', live_revision_id: null },
    line: [], liveLine: [], diff: diffRevisions(null, rev), photoUrls: {}, nearby: {}, promoted: {},
  }
  return inIntl(createElement(RevisionReview, {
    item, detail, photoCheck: { state: 'done', byKey: {} }, busy: false, notice: null,
    onApprove: () => {}, onReject: () => {}, onPromote: () => {},
  }), messages)
}

function inIntl(child: ReactElement, messages: IntlMessages = ptMessages): string {
  // eslint-disable-next-line react/no-children-prop -- the provider type requires `children` in the props
  return renderToStaticMarkup(createElement(NextIntlClientProvider, { locale: 'pt', messages, timeZone: 'America/Sao_Paulo', children: child }))
}

type IntlMessages = ComponentProps<typeof NextIntlClientProvider>['messages']

const count = (html: string, text: string) => html.split(text).length - 1

test('BR-ROTA-008 item 4.a: unknown, null, blank and empty lists are dropped; what is known stays', () => {
  assert.deepEqual(normalizePlaceDetails(ALL_UNKNOWN), {})
  assert.deepEqual(normalizePlaceDetails(null), {})
  assert.deepEqual(normalizePlaceDetails(['parking']), {})
  assert.deepEqual(
    normalizePlaceDetails({ parking: 'yes', tips: ['  ', 'Leve água', 7], activities: ['unknown', 'dive'], suggested_minutes: 30 }),
    { parking: 'yes', tips: ['Leve água'], activities: ['dive'], suggested_minutes: 30 },
  )
})

test('#1327: the review reads route_metadata and each stop keeps its place_details', () => {
  assert.match(REVISION_COLUMNS, /\broute_metadata\b/)
  const rev = toRevisionContent({
    id: 'r1', route_id: 'x1', revision_no: 2, state: 'pending', name: 'n', visibility: 'public', submitted_at: 's',
    route_metadata: { good_for: ['couple', 'family'] },
    stops: [
      { kind: 'annotation', ref: 'a1', title: 't', place_details: { parking: 'yes', restrooms: 'unknown' } },
      { kind: 'poi', ref: 'p1', title: 'story' },
    ],
  })
  assert.deepEqual(rev.good_for, ['couple', 'family'])
  assert.deepEqual(rev.stops[0].place_details, { parking: 'yes' })
  assert.deepEqual(rev.stops[1].place_details, {})
  assert.deepEqual(toRevisionContent({ id: 'r', route_id: 'x', stops: [] }).good_for, [])
})

test('BR-ROTA-006 item 3: the curator reads every attribute, the tips and who the route is good for', () => {
  const html = renderReview(revision([
    stop({ ref: 'a1', place_details: EVERY_KEY }),
    stop({ ref: 'a2', title: 'Quiosque', place_details: normalizePlaceDetails(ALL_UNKNOWN) }),
  ], ['couple', 'family']))

  // Labels the CMS already had (RouteEditorModal, travel party) and the new ones
  for (const text of [
    'Cadeirante', 'Parcial', 'Estacionamento', 'Banheiros', 'Descanso', 'Fotogênica', 'Incrível', 'Aceita pet',
    'Atividades', 'Pôr do sol, Banho', 'Dicas', 'Leve água', 'Em família, Com amigos', 'Melhor Período',
    'Manhã, Pôr do Sol', 'Entrada', 'Gratuita', 'Tempo sugerido', '45 min', 'Movimento', 'Tranquilo',
  ]) assert.ok(html.includes(text), `missing ${text}`)

  // The route good_for, in the header
  assert.match(html, /Bom para quem:<\/span> Em casal, Em família/)
  // A stop with only unknown shows nothing: one "o que tem no local", the first stop's
  assert.equal(count(html, 'O que tem no local'), 1)
  // No raw key reaches the screen when every key has a label
  for (const key of PLACE_DETAIL_ORDER) assert.ok(!html.includes(`>${key}<`), `raw key ${key}`)
})

test('#1327: the tips are plain text, escaped, with the line break kept', () => {
  const html = inIntl(createElement(PlaceDetailsList, { details: { tips: ['Chegue cedo, <script>alert(1)</script>\nsegunda linha'] }, stop: 1 }))
  assert.ok(!html.includes('<script>'), 'tip rendered as HTML')
  assert.ok(html.includes('Chegue cedo, &lt;script&gt;alert(1)&lt;/script&gt;\nsegunda linha'))
  assert.match(html, /<li class="whitespace-pre-line">/)
})

test('BR-ROTA-006 item 3: a key or value with no label still shows, as stored', () => {
  const html = inIntl(createElement(PlaceDetailsList, { details: { shade: 'lots', activities: ['surf'] }, stop: 1 }))
  assert.ok(html.includes('>shade<') && html.includes('>lots<') && html.includes('>surf<'))
})

test('BR-ROTA-006 item 3: no route good_for and no known attribute show nothing extra', () => {
  const html = renderReview(revision([stop({ place_details: {} })], []))
  assert.ok(!html.includes('Bom para quem'))
  assert.ok(!html.includes('O que tem no local'))
})

test('#1327: every key and value has a label in pt, en and es', () => {
  for (const [lang, messages] of [['pt', ptMessages], ['en', enMessages], ['es', esMessages]] as const) {
    const html = renderReview(revision([stop({ place_details: EVERY_KEY })], ['solo', 'couple', 'family', 'friends', 'group']), messages)
    const shown = [
      ...[...html.matchAll(/<d[td][^>]*>([^<]*)<\/d[td]>/g)].flatMap((m) => m[1].split(', ')),
      ...(html.match(/Bom para quem:<\/span> ([^<]*)|Good for:<\/span> ([^<]*)|Ideal para:<\/span> ([^<]*)/)?.slice(1).filter(Boolean)[0]?.split(', ') ?? []),
    ]
    assert.ok(shown.length >= 25, `${lang}: ${shown.length} labels read`)
    const raws = new Set<string>([...PLACE_DETAIL_ORDER, 'yes', 'no', 'partial', 'high', 'low', 'sunset', 'swim', 'family', 'friends', 'solo', 'couple', 'group', 'morning', 'free'])
    for (const text of shown) assert.ok(!raws.has(text.trim()), `${lang}: raw ${text}`)
  }
})

test('BR-ROTA-006 item 10: a change only in what the place has or in the tips is an edit', () => {
  const live = revision([stop({ place_details: { tips: ['Leve água'] } })], [])
  const sameAgain = revision([stop({ place_details: { tips: ['Leve água'] } })], [])
  const newTip = revision([stop({ place_details: { tips: ['Leve água', 'Cuidado com a maré'] } })], [])
  assert.equal(diffRevisions(live, sameAgain).stops[0].change, 'same')
  assert.equal(diffRevisions(live, newTip).stops[0].change, 'edited')
})
