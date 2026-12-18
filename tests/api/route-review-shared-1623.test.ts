/**
 * #1623 (epic #1607), card 2: one owner per fact in the review of tips and routes.
 * - the category of an item is the database's (BR-ROTA-014 item 6), the cap of 50 is the database's (item 7);
 * - the shared reads live in a neutral module, and the server refuses an approval that skips an event (BR-EVENTO-010 item 2.d).
 * Run: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --experimental-test-module-mocks --test tests/api/route-review-shared-1623.test.ts
 */
import test, { mock } from 'node:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { toReviewTip } from '../../lib/tips/tips-mapper'
import * as tips from '../../lib/tips/tips'

// the route and the services load after the mocks: one `db` at a time, set by each test
let current: unknown = null
mock.module('@/lib/auth-middleware', {
  namedExports: { withAuth: (_o: unknown, h: (...a: unknown[]) => unknown) => (req: unknown, ctx: unknown) => h(req, ctx, { supabase: current }) },
})
mock.module('@/lib/core/supabase-client', { namedExports: { getSupabaseService: () => current } })
async function load() {
  return {
    tipsService: await import('../../lib/services/tips-service'),
    ...(await import('../../lib/services/revision-review-service')),
    ...(await import('../../app/api/route-revisions/[revisionId]/approve/route')),
  }
}

const root = join(import.meta.dirname, '../..')
const EVENT_REF = 'aaaaaaaa-0000-4000-8000-000000001623'
const POI_REF = 'aaaaaaaa-0000-4000-8000-000000001624'
const REV = '3c2a0000-1623-4623-8623-000000001623'

// a document in the format of core.get_tips_revision_v1 (contract portal-roteiros.md 17.8)
const doc = (category: unknown, over: Record<string, unknown> = {}) => ({ kind: 'poi', ref: POI_REF, title: 'Igreja', description: 'x', photo_keys: [], outcome: 'already_poi', category, ...over })

test('BR-ROTA-014 item 6 (#1623): the category of an item is read from the database, whatever the anchor or the offer', () => {
  const no = new Map<string, string>()
  assert.equal(toReviewTip(doc('places'), no, false).category, 'places')
  assert.equal(toReviewTip(doc('events', { kind: 'event' }), no, false).category, 'events')
  assert.equal(toReviewTip(doc('misc', { kind: 'city' }), no, false).category, 'misc')
  // the database says ads for a place with an offer: the CMS does not recompute it from the anchor
  const withOffer = toReviewTip(doc('ads', { offer: { owner_label: '@ana', live: { name: 'Passeio', benefit: '10%', seal: 'paid_partnership' } } }), no, false)
  assert.equal(withOffer.category, 'ads')
  assert.equal(withOffer.anchor, 'catalog_point')
  // a value out of the closed list never becomes a label of its own
  assert.equal(toReviewTip(doc('bogus'), no, false).category, 'misc')
  assert.equal(toReviewTip(doc(undefined), no, false).category, 'misc')
})

test('BR-ROTA-014 item 6 (#1623): every category the database sends has a label in the three languages, and the CMS has no second derivation', () => {
  for (const l of ['pt', 'en', 'es']) {
    const msgs = JSON.parse(readFileSync(join(root, `messages/${l}.json`), 'utf8'))
    const labels = msgs.Pages.Tips.review.category
    assert.deepEqual(Object.keys(labels).sort(), ['ads', 'events', 'misc', 'places'], l)
  }
  assert.equal('categoryOf' in tips, false)
  assert.equal('isOfferAlone' in tips, false)
})

test('BR-ROTA-014 item 7 (#1623): the cap of items has one owner, the database; the CMS keeps no copy of the number', async () => {
  const { tipsService } = await load()
  assert.equal('PACKAGE_MAX_ITEMS' in tips, false)
  assert.equal('isOverCap' in tips, false)
  const source = readFileSync(join(root, 'lib/services/tips-service.ts'), 'utf8')
  assert.match(source, /BR-ROTA-014 item 7[^\n]*tips_pack_max_items/)
  assert.doesNotMatch(source, /length > 50/)
  const fifty = Array.from({ length: 50 }, (_, i) => ({ itemRef: `aaaaaaaa-0000-4000-8000-${String(i).padStart(12, '0')}`, linkVenue: true, existingEventId: null }))
  assert.equal(tipsService.parseDecisions(fifty)?.length, 50)
  assert.equal(tipsService.parseDecisions([...fifty, fifty[0]]), null)
})

test('BR-ROTA-006 item 2.i (#1623): the reads shared by the two reviews are in a neutral module, and the event box is in a neutral folder', async () => {
  const { tipsService } = await load()
  assert.equal('readRouteEvents' in tipsService, false, 'a route read does not live in the service of the tips')
  assert.ok(existsSync(join(root, 'lib/services/revision-review-service.ts')))
  assert.ok(existsSync(join(root, 'components/admin/review/EventBox.tsx')))
  const tipsReview = readFileSync(join(root, 'components/admin/tips/TipsReview.tsx'), 'utf8')
  assert.doesNotMatch(tipsReview, /export function EventBox/)
  assert.match(tipsReview, /from '@\/components\/admin\/review\/EventBox'/)
  const routeReview = readFileSync(join(root, 'components/admin/route-review/RouteReviewPageContent.tsx'), 'utf8')
  assert.match(routeReview, /from '@\/components\/admin\/review\/EventBox'/)
  assert.doesNotMatch(routeReview, /admin\/tips\//, 'the route review imports nothing from the tips folder')
})

test('BR-EVENTO-010 item 2.d (#1623): an event stop with no decision in the body is found', async () => {
  const { eventsWithoutDecision } = await load()
  const ev = [{ id: EVENT_REF.toUpperCase() }, { id: 'bbbbbbbb-0000-4000-8000-000000000001' }] as never
  assert.deepEqual(eventsWithoutDecision(ev, []), [EVENT_REF.toUpperCase(), 'bbbbbbbb-0000-4000-8000-000000000001'])
  assert.deepEqual(eventsWithoutDecision(ev, [{ itemRef: EVENT_REF }]), ['bbbbbbbb-0000-4000-8000-000000000001'])
  assert.deepEqual(eventsWithoutDecision([], []), [])
})

// ── the approval route, called for real ───────────────────────────────────────────────────────

const eventItem = {
  kind: 'event', ref: EVENT_REF, title: 'Festival', description: '', photo_keys: [], outcome: 'becomes_event', category: 'events', event_id: null, decision: null,
  event: { name: 'Festival', starts_at: '2027-01-14T23:00:00Z', ends_at: '2099-01-16T23:00:00Z', is_free: true, ticket_url: null, whatsapp: null }, similar_events: [],
}

function fakeDb(revision: unknown, error: { code: string } | null = null) {
  const calls: string[] = []
  const db = {
    auth: { getSession: async () => ({ data: { session: { access_token: 't' } } }) },
    schema: () => ({
      from: () => {
        const c: Record<string, unknown> = {}
        for (const m of ['select', 'eq', 'is', 'in', 'limit', 'order', 'update']) c[m] = () => c
        c.maybeSingle = async () => ({ data: { image_url: 'https://kept' }, error: null })
        c.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res, rej)
        return c
      },
      rpc: async (name: string) => {
        calls.push(name)
        if (name === 'get_tips_revision_v1') return error ? { data: null, error } : { data: revision, error: null }
        if (name === 'approve_route_revision') return { data: [{ route_id: 'r1', revision_no: 1, status: 'active', valid_until: null, text_changed: false }], error: null }
        return { data: null, error: null }
      },
    }),
    storage: { from: () => ({ createSignedUrls: async () => ({ data: [], error: null }) }) },
  }
  return { db, calls }
}

async function approve(db: unknown, body: unknown) {
  current = db
  const { POST } = await load()
  const req = new Request('http://t.test/x', { method: 'POST', body: JSON.stringify(body) })
  return (POST as unknown as (r: Request, c: unknown) => Promise<Response>)(req, { params: Promise.resolve({ revisionId: REV }) })
}

test('BR-EVENTO-010 item 2.d (#1623): a direct call that approves a version with an event stop and no decision is refused with 409', async () => {
  const { db, calls } = fakeDb({ revision_id: REV, route_kind: 'route', items: [eventItem, doc('places')] })
  const res = await approve(db, {})
  assert.equal(res.status, 409)
  assert.deepEqual(await res.json(), { error: 'event_decision_missing' })
  assert.equal(calls.includes('approve_route_revision'), false, 'nothing was approved')
  const partial = await approve(fakeDb({ revision_id: REV, items: [eventItem] }).db, { decisions: [{ itemRef: POI_REF, linkVenue: true, existingEventId: null }] })
  assert.equal(partial.status, 409, 'a decision for another stop does not cover the event')
})

test('BR-ROTA-006 item 2.i (#1623): when the events cannot be read the approval answers 503, never as if there were none', async () => {
  const { db, calls } = fakeDb(null, { code: 'XX000' })
  const res = await approve(db, {})
  assert.equal(res.status, 503)
  assert.deepEqual(await res.json(), { error: 'events_unavailable' })
  assert.equal(calls.includes('approve_route_revision'), false)
})

test('BR-EVENTO-010 item 2.d (#1623): with the decision of every event the version is approved; a version without event goes as before', async () => {
  const withEvent = fakeDb({ revision_id: REV, items: [eventItem, doc('places')] })
  const ok = await approve(withEvent.db, { decisions: [{ itemRef: EVENT_REF, linkVenue: false, existingEventId: null }] })
  assert.equal(ok.status, 200)
  assert.deepEqual(withEvent.calls.filter((n) => n !== 'get_tips_revision_v1'), ['set_tip_event_decision', 'approve_route_revision'])
  const plain = fakeDb({ revision_id: REV, items: [doc('places')] })
  assert.equal((await approve(plain.db, {})).status, 200)
  assert.ok(plain.calls.includes('approve_route_revision'))
})
