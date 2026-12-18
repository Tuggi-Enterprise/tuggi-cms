/**
 * #1623 (epic #1607): the review of a route version with event stops. The curator checks the event stop as an event tip
 * and the approval records the choice per event before it approves (BR-ROTA-006 item 2.i; BR-EVENTO-010 items 2.d, 4.a
 * and 5). The functions are the contract `docs/contracts/portal-roteiros.md` section 18.6.
 * Run: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --experimental-test-module-mocks --test tests/api/route-review-events-1623.test.ts
 */
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { NextIntlClientProvider } from 'next-intl'
import ptMessages from '../../messages/pt.json'
import { approveTipsRevision, parseDecisions } from '../../lib/services/tips-service'
import { readRouteEvents, type RouteEventsReview } from '../../lib/services/revision-review-service'
import { diffRevisions, toRevisionContent, type QueueItem } from '../../lib/routes/route-revisions'
import { RevisionReview } from '../../components/admin/route-review/RouteReviewPageContent'
import type { RevisionDetail } from '../../lib/services/route-revision-service'

type Call = { op: string; [k: string]: unknown }

/** A client that answers by function and writes down every call. */
function fakeDb(rpc: Record<string, unknown | ((n: number) => unknown)>, rpcError: Record<string, { code: string }> = {}) {
  const calls: Call[] = []
  const seen: Record<string, number> = {}
  const chain = () => {
    const c: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'is', 'in', 'limit', 'order', 'update']) c[m] = () => c
    const answer = { data: [], error: null }
    c.maybeSingle = async () => ({ data: { image_url: 'https://kept' }, error: null })
    c.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(answer).then(res, rej)
    return c
  }
  const client = {
    schema: () => ({
      from: chain,
      rpc: async (name: string, args: unknown) => {
        calls.push({ op: 'rpc', name, args })
        seen[name] = (seen[name] ?? 0) + 1
        if (rpcError[name]) return { data: null, error: rpcError[name] }
        const v = rpc[name]
        return { data: typeof v === 'function' ? (v as (n: number) => unknown)(seen[name]) : v ?? null, error: null }
      },
    }),
    storage: {
      from: () => ({
        createSignedUrls: async (keys: string[]) => ({ data: keys.map((k) => ({ path: k, signedUrl: `https://signed.test/${k}` })), error: null }),
      }),
    },
  }
  return { db: client as never, calls }
}

const REV = '3c2a0000-1623-4623-8623-000000001623'
const EVENT_REF = 'aaaaaaaa-0000-4000-8000-000000001623'
const POI_REF = 'aaaaaaaa-0000-4000-8000-000000001624'
const KEY = 'owner/draft/11111111-2222-4333-8444-555555555555.jpg'

const eventItem = {
  kind: 'event', ref: EVENT_REF, title: 'Festival de Verão', description: 'Vá cedo.', photo_keys: [KEY], outcome: 'becomes_event', event_id: null,
  decision: null, venue_attraction_id: 'v1', venue_name: 'Praça do Peixe', lat: -22.7, lng: -41.9,
  event: { name: 'Festival de Verão', starts_at: '2027-01-14T23:00:00Z', ends_at: '2099-01-16T23:00:00Z', timezone: 'America/Sao_Paulo', is_free: false, price_min: 50, currency: 'BRL', ticket_url: 'https://tickets.test/x', whatsapp: '+5522999990000' },
  similar_events: [],
}
const routeDoc = { revision_id: REV, route_kind: 'route', author_valid_until: '2027-01-20T23:00:00Z', items: [eventItem, { kind: 'poi', ref: POI_REF, title: 'Igreja', description: 'x', photo_keys: [] }] }

test('BR-ROTA-006 item 2.i (#1623): the event stops of a route version are read as event tips, with the end of the author', async () => {
  const { db, calls } = fakeDb({ get_tips_revision_v1: routeDoc })
  const read = await readRouteEvents(db, REV)
  assert.ok(read.ok)
  const res = read.data
  assert.equal(res.events.length, 1, 'the POI stop is not an event')
  assert.equal(res.events[0].id, EVENT_REF)
  assert.equal(res.events[0].event?.photoUrl, `https://signed.test/${KEY}`)
  assert.equal(res.events[0].event?.whatsapp, '+5522999990000')
  assert.equal(res.authorValidUntil, '2027-01-20T23:00:00Z')
  assert.deepEqual(calls.map((c) => c.name), ['get_tips_revision_v1'])
})

test('BR-ROTA-006 item 2.i (#1623): a database without the function, or a version without events, leaves the review as it was', async () => {
  const missing = fakeDb({}, { get_tips_revision_v1: { code: 'PGRST202' } })
  assert.deepEqual(await readRouteEvents(missing.db, REV), { ok: true, data: { events: [], authorValidUntil: null } })
  const none = fakeDb({ get_tips_revision_v1: { ...routeDoc, items: [routeDoc.items[1]] } })
  const read = await readRouteEvents(none.db, REV)
  assert.ok(read.ok && read.data.events.length === 0)
})

test('BR-ROTA-004 item 3.b (#1623): the end the author asked for shows on a route without event stops too', async () => {
  const none = fakeDb({ get_tips_revision_v1: { ...routeDoc, items: [routeDoc.items[1]] } })
  const read = await readRouteEvents(none.db, REV)
  assert.ok(read.ok)
  assert.equal(read.data.authorValidUntil, '2027-01-20T23:00:00Z')
})

test('BR-ROTA-006 item 2.i (#1623): any failure but the missing function is a failure, never "no events"', async () => {
  for (const code of ['XX000', '57014', '42501', 'PGRST301']) {
    const down = fakeDb({}, { get_tips_revision_v1: { code } })
    const read = await readRouteEvents(down.db, REV)
    assert.equal(read.ok, false, code)
  }
  const notDoc = fakeDb({ get_tips_revision_v1: null })
  assert.equal((await readRouteEvents(notDoc.db, REV)).ok, false, 'an answer that is not a document is not "no events" either')
})

test('BR-ROTA-006 item 2.i (#1623): the detail route answers 503 when the events cannot be read, so the screen cannot approve', async () => {
  const source = readFileSync(join(import.meta.dirname, '../../app/api/route-revisions/[revisionId]/route.ts'), 'utf8')
  assert.match(source, /if \(!read\.ok\) return NextResponse\.json\(\{ error: 'events_unavailable' \}, \{ status: 503 \}\)/)
  const screen = readFileSync(join(import.meta.dirname, '../../components/admin/route-review/RouteReviewPageContent.tsx'), 'utf8')
  assert.match(screen, /KNOWN_ERRORS[^\n]*'events_unavailable'/, 'the screen knows the error and shows its own text, with the retry button')
  for (const l of ['pt', 'en', 'es']) {
    const msgs = JSON.parse(readFileSync(join(import.meta.dirname, `../../messages/${l}.json`), 'utf8'))
    assert.ok(msgs.Pages.RouteReview.errors.events_unavailable, l)
  }
})

test('BR-ROTA-006 item 2.i, BR-EVENTO-010 items 4.a and 5.a (#1623): the choice per event is recorded, then the version is approved', async () => {
  const { db, calls } = fakeDb({
    get_tips_revision_v1: routeDoc,
    approve_route_revision: [{ route_id: 'r1', revision_no: 1, status: 'active', valid_until: null, text_changed: false }],
  })
  const choices = parseDecisions([{ itemRef: EVENT_REF, linkVenue: false, existingEventId: null }, { itemRef: POI_REF, linkVenue: true, existingEventId: null }])!
  const res = await approveTipsRevision(db, REV, choices, null, fakeDb({}).db)
  assert.ok(res.ok)
  const order = calls.filter((c) => c.op === 'rpc').map((c) => c.name).filter((n) => n !== 'get_tips_revision_v1')
  assert.deepEqual(order, ['set_tip_event_decision', 'approve_route_revision'], 'the POI stop gets no decision')
  assert.deepEqual(calls.find((c) => c.name === 'set_tip_event_decision')!.args, { p_revision_id: REV, p_item_ref: EVENT_REF, p_link_venue: false, p_existing_event_id: null })
})

// ── the screen ────────────────────────────────────────────────────────────────────────────────

type IntlMessages = ComponentProps<typeof NextIntlClientProvider>['messages']
const item: QueueItem = {
  revision_id: 'r1', route_id: 'x1', revision_no: 1, submitted_at: '2026-12-18T14:05:00Z', route_status: 'pending_review', slug: null,
  author_user_id: 'u1', author_nickname: 'ana.viaja', name: 'Festivais', live_revision_id: null, live_revision_no: null,
  filter_flag_reason: null, report_count: 0, author_partner: null,
}
const rev = toRevisionContent({
  id: 'r1', route_id: 'x1', revision_no: 1, state: 'pending', name: 'Festivais', description: 'Dois eventos.', visibility: 'public', cover_photo_key: null,
  uncovered_segments: [], filter_flag_reason: null, submitted_at: '2026-12-18T14:05:00Z', travel_mode: 'walk', route_metadata: { source_kind: 'map' }, stops: [],
})

async function render(withEvents: boolean, given?: RouteEventsReview): Promise<string> {
  const read = withEvents ? await readRouteEvents(fakeDb({ get_tips_revision_v1: routeDoc }).db, REV) : null
  const events = given ?? (read?.ok ? read.data : { events: [], authorValidUntil: null })
  const detail: RevisionDetail = {
    revision: rev, live: null, route: { id: 'x1', slug: null, status: 'pending_review', live_revision_id: null },
    line: [], liveLine: [], diff: diffRevisions(null, rev), photoUrls: {}, nearby: {}, promoted: {}, ...events,
  }
  const messages: IntlMessages = ptMessages
  // eslint-disable-next-line react/no-children-prop -- the provider type requires `children` in the props
  return renderToStaticMarkup(createElement(NextIntlClientProvider, {
    locale: 'pt', messages, timeZone: 'America/Sao_Paulo',
    children: createElement(RevisionReview, { item, detail, photoCheck: { state: 'done', byKey: {} }, busy: false, notice: null, onApprove: () => {}, onReject: () => {}, onPromote: () => {} }),
  }))
}
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ')

test('BR-ROTA-006 item 2.i, BR-EVENTO-010 item 2.d (#1623): the review shows the event stop with its ticket and WhatsApp, and approval waits for the WhatsApp check', async () => {
  const html = await render(true)
  const t = text(html)
  assert.match(t, /Paradas de evento/)
  assert.match(t, /Festival de Verão/)
  assert.match(t, /https:\/\/tickets\.test\/x/)
  assert.match(t, /\+5522999990000/)
  assert.match(t, /Fim pedido pelo autor/)
  assert.match(t, /Confira o WhatsApp do organizador antes de aprovar/)
  assert.match(html, /<button[^>]*disabled=""[^>]*>[^]*?Aprovar/, 'approve is disabled until the WhatsApp is checked')
})

test('BR-ROTA-006 item 3 (#1623): a version without event stops reads and approves as before', async () => {
  const html = await render(false)
  assert.doesNotMatch(text(html), /Paradas de evento/)
  assert.doesNotMatch(html, /<button[^>]*disabled=""[^>]*>[^]*?Aprovar/)
})

test('BR-ROTA-004 item 3.b (#1623): the screen shows the end the author asked for on a version without event stops', async () => {
  const none = fakeDb({ get_tips_revision_v1: { ...routeDoc, items: [routeDoc.items[1]] } })
  const read = await readRouteEvents(none.db, REV)
  assert.ok(read.ok)
  const html = await render(false, read.data)
  assert.match(text(html), /Fim pedido pelo autor/)
  assert.doesNotMatch(text(html), /Paradas de evento/)
})
