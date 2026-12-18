/**
 * #1612 (W4 of #1607): the server side of the tips screens, on a fake client that records what the curator's session
 * and the service role are asked. The functions are the contract of `docs/contracts/portal-roteiros.md` section 17.8.
 * Run: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --experimental-test-module-mocks --test tests/api/tips-service-1612.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  approveTipsRevision,
  createTuggiOffer,
  decideOfferVersion,
  listOfferQueue,
  listTipsPackages,
  listTipsQueue,
  parseDecisions,
  parseNewOffer,
  validUntilInstant,
} from '../../lib/services/tips-service'
import { classifyReviewError } from '../../lib/services/revision-review-service'
import { packageState } from '../../lib/tips/tips-mapper'
import { destinationOf, type NewTuggiOffer } from '../../lib/tips/tips'

type Call = { op: string; [k: string]: unknown }
interface Config {
  tables?: Record<string, { data: unknown; error: { code: string } | null }>
  rpc?: Record<string, unknown | ((n: number) => unknown)>
}

/** A client that answers by table and by function, and writes down every call. */
function fakeDb(cfg: Config = {}) {
  const calls: Call[] = []
  const seen: Record<string, number> = {}
  const chain = (table: string) => {
    const c: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'is', 'in', 'limit', 'order']) c[m] = () => c
    c.update = (v: unknown) => { calls.push({ op: 'update', table, v }); return c }
    const answer = () => cfg.tables?.[table] ?? { data: [], error: null }
    c.maybeSingle = async () => answer()
    c.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(answer()).then(res, rej)
    return c
  }
  const client = {
    schema: () => ({
      from: chain,
      rpc: async (name: string, args: unknown) => {
        calls.push({ op: 'rpc', name, args })
        seen[name] = (seen[name] ?? 0) + 1
        const v = cfg.rpc?.[name]
        const data = typeof v === 'function' ? (v as (n: number) => unknown)(seen[name]) : v ?? null
        return { data, error: null }
      },
    }),
    storage: {
      from: (bucket: string) => ({
        createSignedUrls: async (keys: string[]) => ({ data: keys.map((k) => ({ path: k, signedUrl: `https://signed.test/${k}` })), error: null }),
        download: async (key: string) => { calls.push({ op: 'download', bucket, key }); return { data: new Blob(['x']), error: null } },
        upload: async (path: string) => { calls.push({ op: 'upload', bucket, path }); return { error: null } },
        getPublicUrl: (path: string) => ({ data: { publicUrl: `https://public.test/${path}` } }),
      }),
    },
  }
  return { db: client as never, calls }
}

const REV = '3c2a0000-1612-4612-8612-000000001612'
const EVENT_REF = 'aaaaaaaa-0000-4000-8000-000000000001'
const OTHER_REF = 'aaaaaaaa-0000-4000-8000-000000000002'
const EVENT_ID = 'eeeeeeee-0000-4000-8000-0000000000e1'
const PHOTO = '11111111-2222-4333-8444-555555555555'
const KEY = `owner/draft/${PHOTO}.jpg`

const eventItem = (over: Record<string, unknown> = {}) => ({
  kind: 'event', ref: EVENT_REF, title: 'Festival de Verão', description: 'Vá cedo.', photo_keys: [KEY], category: 'events', outcome: 'becomes_event',
  event_id: null, decision: null, venue_attraction_id: 'v1', venue_name: 'Praça do Peixe', lat: -22.7, lng: -41.9,
  event: { name: 'Festival de Verão', starts_at: '2027-01-14T23:00:00Z', ends_at: '2027-01-16T23:00:00Z', timezone: 'America/Sao_Paulo', is_free: false, price_min: 50, price_max: 120, currency: 'BRL', ticket_url: 'https://tickets.test/x', whatsapp: '+5522999990000' },
  similar_events: [{ event_id: 'ee000000-0000-4000-8000-000000000009', name: 'Festival de Verão 2027', starts_at: '2027-01-14T23:00:00Z' }],
  ...over,
})
const offerDoc = {
  offer_id: 'bb000000-0000-4000-8000-000000000001', owner_label: '@ana', state: 'in_review', packs_count: 0,
  pending: { name: 'Passeio de barco', benefit: '10% na compra de um passeio', seal: 'affiliate', redeem_methods: ['link', 'whatsapp'], code: null,
             link_url: 'https://barco.test/ana', phone: null, whatsapp: '+5522988887777', instruction: 'Fale com a Ana.', version_no: 2, submitted_at: '2026-12-18T10:00:00Z', valid_until: null },
  live: null,
}
const revisionDoc = (items: unknown[]) => ({ revision_id: REV, items })

test('BR-ROTA-014 item 5, BR-B2B-079 item 4 (#1612): the queue shows per item what the approval does and the link, the numbers and the code of every offer and event', async () => {
  const { db, calls } = fakeDb({
    rpc: {
      list_pending_tips_revisions: [{ revision_id: REV, name: 'Búzios em 3 dicas', author_nickname: 'ana', items_count: 2, submitted_at: '2026-12-18T10:00:00Z', live_revision_id: null, filter_flag_reason: null }],
      get_tips_revision_v1: revisionDoc([
        eventItem(),
        { kind: 'annotation', ref: OTHER_REF, title: 'Barco da Ana', description: 'x', photo_keys: [], outcome: 'stays_marked', offer_id: offerDoc.offer_id, offer: offerDoc },
      ]),
    },
  })
  const res = await listTipsQueue(db)
  assert.ok(res.ok)
  const [item] = res.data
  assert.equal(item.packageName, 'Búzios em 3 dicas')
  assert.equal(item.isEdit, false)
  const [ev, place] = item.tips
  assert.equal(destinationOf(ev), 'event_new')
  assert.equal(ev.event?.photoUrl, `https://signed.test/${KEY}`)
  assert.deepEqual(ev.event?.host, { kind: 'catalog', name: 'Praça do Peixe' })
  assert.equal(ev.event?.ticketUrl, 'https://tickets.test/x')
  assert.equal(ev.event?.whatsapp, '+5522999990000')
  assert.deepEqual(ev.event?.similarEvents, [{ id: 'ee000000-0000-4000-8000-000000000009', name: 'Festival de Verão 2027' }])
  assert.equal(destinationOf(place), 'stays_marked')
  assert.equal(place.offer?.seal, 'affiliate')
  assert.deepEqual(place.offer?.contact, { code: null, link: 'https://barco.test/ana', phone: null, whatsapp: '+5522988887777' })
  assert.deepEqual(calls.filter((c) => c.op === 'rpc').map((c) => c.name), ['list_pending_tips_revisions', 'get_tips_revision_v1'])
})

test('BR-EVENTO-010 items 4.a, 5.a and 10 (#1612): the choices per event are recorded before the approval, and only for event tips', async () => {
  const { db, calls } = fakeDb({
    rpc: {
      get_tips_revision_v1: (n: number) => revisionDoc([eventItem({ event_id: n > 1 ? EVENT_ID : null }), { kind: 'city', ref: OTHER_REF, title: 'Internet', description: 'x', photo_keys: [] }]),
      approve_route_revision: [{ route_id: 'r1', revision_no: 1, status: 'active', valid_until: null, text_changed: false }],
    },
    tables: {
      custom_route_revisions: { data: { id: REV, route_id: 'r1', revision_no: 1, state: 'pending', name: 'x', stops: [] }, error: null },
      custom_route_descriptions: { data: [{ id: 'd' }], error: null },
      attractions: { data: { image_url: null }, error: null },
    },
  })
  const choices = parseDecisions([
    { itemRef: EVENT_REF, linkVenue: false, existingEventId: null },
    { itemRef: OTHER_REF, linkVenue: true, existingEventId: null },
  ])!
  const store = fakeDb()
  const res = await approveTipsRevision(db, REV, choices, null, store.db)
  assert.ok(res.ok)
  const rpcs = calls.filter((c) => c.op === 'rpc').map((c) => c.name)
  assert.deepEqual(rpcs.filter((n) => n !== 'get_tips_revision_v1'), ['set_tip_event_decision', 'approve_route_revision'], 'decision first; the city tip gets none')
  const decision = calls.find((c) => c.name === 'set_tip_event_decision')!.args
  assert.deepEqual(decision, { p_revision_id: REV, p_item_ref: EVENT_REF, p_link_venue: false, p_existing_event_id: null })
  assert.equal(res.data.posters, 'copied')
  // contract 17.8: the poster is copied to the public bucket, because the diary key stops opening when the package leaves the air
  assert.deepEqual(calls.find((c) => c.op === 'download'), { op: 'download', bucket: 'travel-diary-photos', key: KEY })
  assert.deepEqual(store.calls.find((c) => c.op === 'upload'), { op: 'upload', bucket: 'travel-app-images', path: `event-posters/${EVENT_ID}/${PHOTO}.jpg` })
  assert.deepEqual(calls.find((c) => c.op === 'update'), { op: 'update', table: 'attractions', v: { image_url: `https://public.test/event-posters/${EVENT_ID}/${PHOTO}.jpg` } })
})

test('BR-EVENTO-010 item 5.a (#1612): the tip tied to an event the catalog had, and the activation account, copy no poster', async () => {
  for (const [tiedTo, eventId] of [[EVENT_ID, EVENT_ID], [null, null]] as const) {
    const { db, calls } = fakeDb({
      rpc: {
        get_tips_revision_v1: () => revisionDoc([eventItem({ event_id: eventId, decision: tiedTo ? { link_venue: true, existing_event_id: tiedTo } : null, outcome: tiedTo ? 'becomes_event' : 'no_event' })]),
        approve_route_revision: [{ route_id: 'r1', revision_no: 1, status: 'active', valid_until: null, text_changed: false }],
      },
      tables: {
        custom_route_revisions: { data: { id: REV, route_id: 'r1', revision_no: 1, state: 'pending', name: 'x', stops: [] }, error: null },
        custom_route_descriptions: { data: [{ id: 'd' }], error: null },
      },
    })
    const store = fakeDb()
    const res = await approveTipsRevision(db, REV, [], null, store.db)
    assert.ok(res.ok)
    assert.equal(res.data.posters, 'none')
    assert.equal(calls.some((c) => c.op === 'download') || store.calls.some((c) => c.op === 'upload'), false)
  }
})

test('BR-EVENTO-010 (#1612): an out-of-shape body of the approval is refused, never half-applied', () => {
  assert.deepEqual(parseDecisions(undefined), [])
  assert.equal(parseDecisions([{ itemRef: 'x', linkVenue: true, existingEventId: null }]), null)
  assert.equal(parseDecisions([{ itemRef: EVENT_REF, linkVenue: 'yes', existingEventId: null }]), null)
  assert.equal(parseDecisions([{ itemRef: EVENT_REF, linkVenue: true, existingEventId: 'nope' }]), null)
  assert.equal(parseDecisions('x'), null)
})

test('BR-B2B-079 item 8 (#1612): the offer queue carries the link, the phone and the WhatsApp the owner published', async () => {
  const { db } = fakeDb({ rpc: { list_pending_offer_versions: [{ ...offerDoc, pending_version_id: 'cc000000-0000-4000-8000-000000000001' }] } })
  const res = await listOfferQueue(db)
  assert.ok(res.ok)
  assert.equal(res.data[0].ownerLabel, '@ana')
  assert.equal(res.data[0].isEdit, true)
  assert.deepEqual(res.data[0].contact, { code: null, link: 'https://barco.test/ana', phone: null, whatsapp: '+5522988887777' })
  assert.deepEqual(res.data[0].redeem, ['link', 'whatsapp'])
})

test('BR-B2B-079 item 8 (#1612): the decision of an offer version goes to core.decide_offer_version with the reason on a refusal', async () => {
  const { db, calls } = fakeDb({ rpc: { decide_offer_version: {} } })
  assert.ok((await decideOfferVersion(db, 'cc000000-0000-4000-8000-000000000001', false, 'Link não é do local')).ok)
  assert.deepEqual(calls[0].args, { p_version_id: 'cc000000-0000-4000-8000-000000000001', p_approve: false, p_reason: 'Link não é do local' })
})

test('BR-B2B-079 items 2.c, 4.b and 8, BR-B2B-080 item 2 (#1612): an offer of the Tuggi is saved with the seal chosen, the way to redeem and the instruction up to 160', async () => {
  const offer: NewTuggiOffer = {
    name: 'eSIM Airalo', benefit: '10% no primeiro eSIM', seal: 'affiliate', redeem: 'spoken_code', code: ' TUGGI10 ', link: 'https://ignored.test',
    phone: '', whatsapp: '', instruction: 'x'.repeat(160), validUntil: '2027-03-31',
  }
  assert.equal(parseNewOffer(offer).ok, true)
  assert.equal(parseNewOffer({ ...offer, instruction: 'x'.repeat(161) }).ok, false)
  assert.equal(parseNewOffer({ ...offer, seal: 'paid_partnership' }).ok, false, 'the Tuggi is affiliate or own service')
  assert.equal(parseNewOffer({ ...offer, redeem: 'app_card' }).ok, false, 'app_card is closed until #1617')
  const { db, calls } = fakeDb({ rpc: { cms_save_tuggi_offer_v1: { offer_id: 'bb000000-0000-4000-8000-000000000002', state: 'live', pending: null, live: { name: 'eSIM Airalo', benefit: '10%', seal: 'affiliate', redeem_methods: ['spoken_code'], code: 'TUGGI10' } } } })
  const res = await createTuggiOffer(db, offer, 'bb000000-0000-4000-8000-000000000002')
  assert.ok(res.ok)
  const payload = (calls[0].args as { p_offer: Record<string, unknown> }).p_offer
  assert.deepEqual(payload.redeem_methods, ['spoken_code'])
  assert.equal(payload.code, 'TUGGI10')
  assert.equal(payload.link_url, null, 'only the field of the chosen way goes')
  assert.equal(payload.valid_until, '2027-03-31T23:59:59-03:00')
  assert.equal(validUntilInstant(null), null)
})

test('portal-roteiros.md 17 (#1612): the codes of the database become the answer the screen reads', () => {
  assert.equal(classifyReviewError({ code: '42501' }).status, 403)
  assert.equal(classifyReviewError({ code: 'TGW18' }).error, 'already_decided')
  assert.deepEqual(classifyReviewError({ code: 'TGK04', details: 'instruction' }), { ok: false, status: 400, error: 'invalid', field: 'instruction' })
  assert.equal(classifyReviewError({ code: 'TGK06' }).error, 'state_refused')
  assert.equal(classifyReviewError({ code: 'PGRST202' }).error, 'not_available', 'the migration is not applied')
  assert.equal(classifyReviewError({ code: 'XX000' }).status, 500)
})

test('BR-ROTA-006 items 5 and 6, BR-ROTA-014 item 8 (#1612): the list of packs counts the tips and the offers of the version that counts, and links the page only when it is on the air', async () => {
  const { db } = fakeDb({
    tables: {
      custom_routes: { data: [
        { id: 'r1', name: 'Búzios', slug: 'buzios-ana', status: 'active', owner_user_id: 'u1', live_revision_id: 'x1' },
        { id: 'r2', name: 'Paraty', slug: 'paraty', status: 'pending_review', owner_user_id: 'u1', live_revision_id: null },
      ], error: null },
      custom_route_revisions: { data: [{ id: 'x1', route_id: 'r1', stops: [{ kind: 'poi' }, { kind: 'poi', offer_id: 'o1' }] }], error: null },
      profiles: { data: [{ id: 'u1', nickname: 'ana' }], error: null },
    },
  })
  const res = await listTipsPackages(db, { search: '', state: 'all', withOffer: false }, db)
  assert.ok(res.ok)
  assert.deepEqual(res.data.map((r) => [r.id, r.state, r.tipCount, r.offerCount, r.publicUrl, r.authorHandle]), [
    ['r1', 'live', 2, 1, 'https://tuggi.app/t/buzios-ana', 'ana'],
    ['r2', 'in_review', 0, 0, null, 'ana'],
  ])
  const withOffer = await listTipsPackages(db, { search: '', state: 'all', withOffer: true }, db)
  assert.ok(withOffer.ok)
  assert.deepEqual(withOffer.data.map((r) => r.id), ['r1'])
  assert.equal(packageState('removed_by_moderation'), 'removed')
})
