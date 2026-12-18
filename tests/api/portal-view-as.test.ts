/**
 * #996 — "Ver como o lojista": the CMS half (`docs/contracts/places-cms.md` §11).
 *
 * `GET /api/admin/partnerships/portal-view/{id}` (admin mints the access) and `POST /api/portal/view`
 * (the portal Worker opens it and reads through it) run for real, with the real gate and the real
 * HMAC; the database is a stand-in. `core.audit_logs` keeps the primary key, because single use IS
 * that key. What these tests pin: only an admin gets an access, and only with its audit row; an
 * access opens once, within 5 minutes, unaltered and as an access; a session reads only the closed
 * list, only for its own submission, and never anything that writes.
 *
 * #1430 (BR-B2B-062 item 4): the session also saves, from the write list of its own subject, through
 * the database function that runs it as the owner with the admin of the session; a legal act of the
 * person is on no list, and the one inside a write comes back as `409` `owner_only`.
 *
 * Run with: npm run test:api
 */

import { before, beforeEach, test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { NextRequest } from 'next/server'

const VIEW_SECRET = 'view-secret-996-'.repeat(3)
const WORKER_SECRET = 'places-secret-996'
const SUBMISSION = '99699699-0996-4996-8996-996996996996'
const OTHER = '99699699-0996-4996-8996-000000000001'
const ADMIN_ID = 'a0a0a0a0-0996-4996-8996-a0a0a0a0a0a0'
const PERSON = 'c1424c14-1424-4142-8142-142414241424'
const PERSON_OWNER = 'b1424b14-1424-4142-8142-b14241424b14'
const SUBMISSION_OWNER = 'd1431d14-1431-4143-8143-d14311431d14'

interface Scenario {
  caller: { role: string; is_active: boolean } | null
  submission: { id: string; status: string; account_id?: string | null } | null
  /** #1424: the `partner.clients` row the person route reads. */
  record: { id: string; status: string; client_type: string; owner_user_id: string | null } | null
  reads: string[]
  auditDown: boolean
  audits: Record<string, unknown>[]
  rpcCalls: { fn: string; args: Record<string, unknown> }[]
  rpcAnswer: { data: unknown; error: { code: string; details?: string; hint?: string } | null }
  /** #1430: what `createSignedUploadUrl` answers, and the paths it was asked for. */
  uploadAnswer: { data: { signedUrl: string; token: string; path: string } | null; error: { statusCode: string } | null } | null
  uploads: { bucket: string; path: string }[]
  /** #1431: the admin of the session is still an active CMS admin (`core.cms_users`). */
  cmsAdmin: boolean
  /** #1431: `createSignedUrls`, each call's bucket, paths and lifetime. */
  signedReads: { bucket: string; paths: string[]; expiresIn: number }[]
  /** #1433: `storage.remove`, each call's bucket and keys. */
  removed: { bucket: string; keys: string[] }[]
}
let scenario: Scenario

function gateClient() {
  const chain: any = {
    select: () => chain,
    eq: () => chain,
    maybeSingle: async () => ({
      data: scenario.caller && scenario.caller.is_active ? { id: 'cms-1', email: 'admin@tuggi.app', ...scenario.caller } : null,
      error: null,
    }),
  }
  return {
    auth: { getUser: async () => ({ data: { user: { id: ADMIN_ID, email: 'admin@tuggi.app' } }, error: null }) },
    schema: () => ({ from: () => chain }),
  }
}

function serviceClient() {
  const chainOf = (table: string): any => {
    const chain: any = {
      select: () => chain,
      eq: () => chain,
      maybeSingle: async () => {
        scenario.reads.push(table)
        if (table === 'cms_users') return { data: scenario.cmsAdmin ? { id: 'cms-1' } : null, error: null }
        return { data: table === 'clients' ? scenario.record : scenario.submission, error: null }
      },
    }
    return chain
  }
  return {
    auth: { admin: { getUserById: async (id: string) => ({ data: { user: { id, email: 'admin@tuggi.app' } }, error: null }) } },
    storage: {
      from: (bucket: string) => ({
        createSignedUrls: async (paths: string[], expiresIn: number) => {
          scenario.signedReads.push({ bucket, paths, expiresIn })
          return { data: paths.map((path) => ({ path, signedUrl: `https://db.example/storage/v1/object/sign/${bucket}/${path}?token=rd`, error: null })), error: null }
        },
        remove: async (keys: string[]) => {
          scenario.removed.push({ bucket, keys })
          return { data: [], error: null }
        },
        createSignedUploadUrl: async (path: string) => {
          scenario.uploads.push({ bucket, path })
          return (
            scenario.uploadAnswer ?? {
              data: { signedUrl: `https://db.example/storage/v1/object/upload/sign/${bucket}/${path}?token=tk`, token: 'tk', path },
              error: null,
            }
          )
        },
      }),
    },
    schema: () => ({
      from: (table: string) => chainOf(table),
      rpc: async (fn: string, args: Record<string, unknown>) => {
        scenario.rpcCalls.push({ fn, args })
        return scenario.rpcAnswer
      },
    }),
  }
}

/** `core.audit_logs` with its primary key: a second row with the same `id` is `23505`. */
function auditClient() {
  return {
    schema: () => ({
      from: () => ({
        insert: async (row: Record<string, unknown>) => {
          if (scenario.auditDown) return { error: { code: '08006' } }
          if (row.id && scenario.audits.some((a) => a.id === row.id)) return { error: { code: '23505' } }
          scenario.audits.push(row)
          return { error: null }
        },
      }),
    }),
  }
}

let ISSUE: (req: NextRequest, ctx?: unknown) => Promise<Response>
let VIEW: (req: NextRequest) => Promise<Response>
let ISSUE_PERSON: (req: NextRequest, ctx?: unknown) => Promise<Response>
let token: typeof import('@/lib/partnerships/portal-view-token')

before(async () => {
  process.env.PORTAL_VIEW_SECRET = VIEW_SECRET
  process.env.PLACES_CMS_SECRET = WORKER_SECRET
  process.env.PLACES_PORTAL_ORIGIN = 'https://partner.tuggi.app'
  mock.module('next/headers', {
    namedExports: { cookies: async () => ({ get: () => undefined, getAll: () => [] }) },
  })
  mock.module('@/lib/core/supabase-client', {
    namedExports: {
      getSupabaseRouteHandler: () => gateClient(),
      getSupabaseService: () => serviceClient(),
      getSupabase: () => auditClient(),
    },
  })
  ISSUE = (await import('@/app/api/admin/partnerships/portal-view/[submissionId]/route')).GET as typeof ISSUE
  VIEW = (await import('@/app/api/portal/view/route')).POST as typeof VIEW
  ISSUE_PERSON = (await import('@/app/api/admin/partnerships/portal-view/partner/[clientId]/route')).GET as typeof ISSUE_PERSON
  token = await import('@/lib/partnerships/portal-view-token')
})

beforeEach(() => {
  process.env.PORTAL_VIEW_SECRET = VIEW_SECRET
  scenario = {
    caller: { role: 'admin', is_active: true },
    submission: { id: SUBMISSION, status: 'live', account_id: SUBMISSION_OWNER },
    record: { id: PERSON, status: 'approved', client_type: 'creator', owner_user_id: PERSON_OWNER },
    reads: [],
    auditDown: false,
    audits: [],
    rpcCalls: [],
    rpcAnswer: { data: [{ submission_id: SUBMISSION }], error: null },
    uploadAnswer: null,
    uploads: [],
    cmsAdmin: true,
    signedReads: [],
    removed: [],
  }
})

let ip = 0
function issue(id = SUBMISSION) {
  const req = new NextRequest(`http://localhost/api/admin/partnerships/portal-view/${id}`, {
    headers: { 'x-forwarded-for': `10.0.0.${++ip % 250}` },
  })
  return ISSUE(req, { params: Promise.resolve({ submissionId: id }) })
}

function view(body: unknown, secret: string | null = WORKER_SECRET) {
  return VIEW(
    new NextRequest('http://localhost/api/portal/view', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.1.0.${++ip % 250}`, ...(secret ? { 'x-places-secret': secret } : {}) },
      body: JSON.stringify(body),
    })
  )
}

async function issuedAccess(): Promise<string> {
  const res = await issue()
  assert.equal(res.status, 303)
  const location = new URL(res.headers.get('location') ?? '')
  return location.searchParams.get('t') ?? ''
}

async function openedSession(): Promise<string> {
  const res = await view({ action: 'open', access: await issuedAccess() })
  assert.equal(res.status, 200)
  return ((await res.json()) as { session: string }).session
}

const now = () => Math.floor(Date.now() / 1000)

// ── Issuing ─────────────────────────────────────────────────────────────────────────────

test('#996: an admin gets a 303 to the portal with the access, and the audit row says who, which submission and when', async () => {
  const res = await issue()
  assert.equal(res.status, 303)
  const location = new URL(res.headers.get('location') ?? '')
  assert.equal(location.origin, 'https://partner.tuggi.app')
  assert.equal(location.pathname, '/api/portal/view')
  assert.ok(location.searchParams.get('t'), 'the access rides in the Location header only')
  assert.equal(res.headers.get('cache-control'), 'no-store')

  assert.equal(scenario.audits.length, 1)
  const row = scenario.audits[0]
  assert.equal(row.action, 'ISSUE_PORTAL_VIEW_ACCESS')
  assert.equal(row.user_id, ADMIN_ID)
  assert.equal(row.entity_id, SUBMISSION)
  assert.match(String(row.description), /valid until/)
})

test('#996: someone who is not an admin gets 403, and no access and no row exist', async () => {
  for (const caller of [{ role: 'editor', is_active: true }, { role: 'viewer', is_active: true }, { role: 'client', is_active: true }, { role: 'admin', is_active: false }, null]) {
    scenario.caller = caller
    const res = await issue()
    assert.equal(res.status, 403, `caller ${JSON.stringify(caller)} must be refused`)
    assert.equal(res.headers.get('location'), null)
  }
  assert.equal(scenario.audits.length, 0)
})

test('#996: no audit row, no access (fails closed)', async () => {
  scenario.auditDown = true
  const res = await issue()
  assert.equal(res.status, 503)
  assert.equal(res.headers.get('location'), null)
})

test('#996: a draft or a missing submission has no /status to show', async () => {
  scenario.submission = { id: SUBMISSION, status: 'draft' }
  assert.equal((await issue()).status, 404)
  scenario.submission = null
  assert.equal((await issue()).status, 404)
  assert.equal((await issue('not-a-uuid')).status, 400)
  assert.equal(scenario.audits.length, 0)
})

test('#996: without PORTAL_VIEW_SECRET (or with a short one) the feature is off, never unsigned', async () => {
  process.env.PORTAL_VIEW_SECRET = ''
  assert.equal((await issue()).status, 503)
  process.env.PORTAL_VIEW_SECRET = 'short'
  assert.equal((await issue()).status, 503)
  assert.equal(scenario.audits.length, 0)
})

// ── Opening: once, within 5 minutes, unaltered ─────────────────────────────────────────

test('#996: the access opens a 30-minute session once, and its opening row carries the access jti as id', async () => {
  const access = await issuedAccess()
  const first = await view({ action: 'open', access })
  assert.equal(first.status, 200)
  const body = (await first.json()) as { session: string; expires_at: number; submission_id: string; client_id: unknown }
  assert.equal(body.submission_id, SUBMISSION)
  assert.equal(body.client_id, null, '#1424: the place view says it is not a person view')
  assert.ok(body.expires_at - now() <= 30 * 60 && body.expires_at - now() > 29 * 60)

  const opening = scenario.audits.find((a) => a.action === 'OPEN_PORTAL_VIEW')
  assert.ok(opening)
  assert.equal(opening.user_id, ADMIN_ID, 'the opening is attributed to the admin who asked')

  const again = await view({ action: 'open', access })
  assert.equal(again.status, 401, 'a reused access is refused')
  assert.deepEqual(await again.json(), { error: 'access_invalid' })
  assert.equal(scenario.audits.filter((a) => a.action === 'OPEN_PORTAL_VIEW').length, 1)
})

test('#996: an expired access is refused', async () => {
  const stale = token.signPortalView(VIEW_SECRET, { kind: 'access', submissionId: SUBMISSION, adminId: ADMIN_ID, nowSeconds: now() - 5 * 60 - 1 })
  const res = await view({ action: 'open', access: stale.token })
  assert.equal(res.status, 401)
  assert.equal(scenario.audits.length, 0, 'nothing is spent for a refused access')
})

test('#996: an access with a swapped submission, a forged signature or another secret is refused', async () => {
  const access = await issuedAccess()
  const [payload, signature] = access.split('.')
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
  const swapped = Buffer.from(JSON.stringify({ ...claims, s: OTHER })).toString('base64url')
  const longer = Buffer.from(JSON.stringify({ ...claims, e: claims.e + 3600 })).toString('base64url')
  const foreign = token.signPortalView('another-secret-of-32-characters!!', { kind: 'access', submissionId: SUBMISSION, adminId: ADMIN_ID, nowSeconds: now() })
  for (const forged of [`${swapped}.${signature}`, `${longer}.${signature}`, `${payload}.${signature.slice(0, -2)}AA`, foreign.token, `${payload}`, '', 42]) {
    const res = await view({ action: 'open', access: forged })
    assert.equal(res.status, 401, `forged access ${String(forged).slice(0, 20)} must be refused`)
  }
  assert.equal(scenario.audits.filter((a) => a.action === 'OPEN_PORTAL_VIEW').length, 0)
})

test('#996: a session cannot be opened as an access, and an access cannot read', async () => {
  const session = await openedSession()
  assert.equal((await view({ action: 'open', access: session })).status, 401)
  const access = await issuedAccess()
  assert.equal((await view({ action: 'read', session: access, fn: 'portal_get_submission', args: { p_submission_id: SUBMISSION } })).status, 401)
  assert.equal(scenario.rpcCalls.length, 0)
})

test('#996: without the Worker secret nothing opens and nothing reads', async () => {
  const access = await issuedAccess()
  assert.equal((await view({ action: 'open', access }, null)).status, 401)
  assert.equal((await view({ action: 'open', access }, 'wrong')).status, 401)
  assert.equal(scenario.audits.filter((a) => a.action === 'OPEN_PORTAL_VIEW').length, 0)
})

test('#996: the opening fails closed when its row cannot be written', async () => {
  const access = await issuedAccess()
  scenario.auditDown = true
  assert.equal((await view({ action: 'open', access })).status, 401)
})

// ── Reading: the closed list, this submission only ─────────────────────────────────────

test('#996: a session reads the /status of its own submission through partner.portal_view_call', async () => {
  const session = await openedSession()
  scenario.rpcAnswer = { data: [{ submission_id: SUBMISSION, status: 'live' }], error: null }
  const res = await view({ action: 'read', session, fn: 'portal_get_submission', args: { p_submission_id: SUBMISSION } })
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { data: [{ submission_id: SUBMISSION, status: 'live' }] })
  assert.deepEqual(scenario.rpcCalls, [
    { fn: 'portal_view_call', args: { p_submission_id: SUBMISSION, p_fn: 'portal_get_submission', p_args: { p_submission_id: SUBMISSION } } },
  ])
})

test('#1264 BR-COMUNICACAO-026 item 6.e: the view reads the partner message numbers of its own submission, and of no other', async () => {
  const session = await openedSession()
  const panel = { monthly_cap: 2, used_this_month: 0, messages: [] }
  scenario.rpcAnswer = { data: panel, error: null }
  const res = await view({ action: 'read', session, fn: 'portal_get_partner_messages', args: { p_submission_id: SUBMISSION } })
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { data: panel })
  assert.deepEqual(scenario.rpcCalls, [
    { fn: 'portal_view_call', args: { p_submission_id: SUBMISSION, p_fn: 'portal_get_partner_messages', p_args: { p_submission_id: SUBMISSION } } },
  ])
  scenario.rpcCalls.length = 0
  for (const args of [{ p_submission_id: OTHER }, { p_submission_id: null }, {}]) {
    const refused = await view({ action: 'read', session, fn: 'portal_get_partner_messages', args })
    assert.equal(refused.status, 403, JSON.stringify(args))
  }
  assert.equal(scenario.rpcCalls.length, 0)
})

test('#996: the owner list shows only the viewed submission', async () => {
  const session = await openedSession()
  scenario.rpcAnswer = { data: [{ submission_id: OTHER }, { submission_id: SUBMISSION }], error: null }
  const res = await view({ action: 'read', session, fn: 'portal_list_submissions' })
  assert.deepEqual(await res.json(), { data: [{ submission_id: SUBMISSION }] })
})

test('#996: a write sent as a read, and every read of another submission, is 403 and never reaches the database', async () => {
  const session = await openedSession()
  const refused: [string, Record<string, unknown>][] = [
    ['portal_save_draft', { p_submission_id: SUBMISSION, p_answers: {} }],
    ['portal_submit', { p_submission_id: SUBMISSION }],
    ['portal_update_place_profile', { p_submission_id: SUBMISSION, p_changes: {} }],
    ['portal_update_guide_profile', { p_submission_id: SUBMISSION, p_changes: {} }],
    ['portal_propose_place_change', { p_submission_id: SUBMISSION }],
    ['portal_withdraw_place_change', { p_submission_id: SUBMISSION }],
    ['portal_answer_changes_request', { p_submission_id: SUBMISSION }],
    ['portal_accept_legacy_plan', { p_submission_id: SUBMISSION }],
    ['portal_consume_generation', { p_submission_id: SUBMISSION }],
    ['portal_create_draft', {}],
    ['portal_get_guide_profile', { p_submission_id: OTHER }],
    ['portal_get_submission', { p_submission_id: OTHER }],
    ['portal_get_submission', {}],
    ['portal_list_place_charges', { p_submission_id: SUBMISSION, p_extra: 1 }],
    ['portal_quote', { p_billing_period: 3, p_voucher_code: "x'; drop" }],
  ]
  for (const [fn, args] of refused) {
    const res = await view({ action: 'read', session, fn, args })
    assert.equal(res.status, 403, `${fn} ${JSON.stringify(args)} must be refused`)
    assert.deepEqual(await res.json(), { error: 'read_only' })
  }
  assert.equal(scenario.rpcCalls.length, 0)
})

test('#996: an expired session reads nothing', async () => {
  const stale = token.signPortalView(VIEW_SECRET, { kind: 'session', submissionId: SUBMISSION, adminId: ADMIN_ID, nowSeconds: now() - 30 * 60 - 1 })
  const res = await view({ action: 'read', session: stale.token, fn: 'portal_get_submission', args: { p_submission_id: SUBMISSION } })
  assert.equal(res.status, 401)
  assert.deepEqual(await res.json(), { error: 'view_ended' })
  assert.equal(scenario.rpcCalls.length, 0)
})

test('#996: until partner.portal_view_call exists the read answers unavailable, not a login prompt', async () => {
  const session = await openedSession()
  scenario.rpcAnswer = { data: null, error: { code: 'PGRST202' } }
  const res = await view({ action: 'read', session, fn: 'portal_get_submission', args: { p_submission_id: SUBMISSION } })
  assert.equal(res.status, 502)
  assert.deepEqual(await res.json(), { error: 'unavailable' })
})

// ── #1424: the view of a person without a place, by its record (contract §11.1) ─────────

function issuePerson(id = PERSON) {
  const req = new NextRequest(`http://localhost/api/admin/partnerships/portal-view/partner/${id}`, {
    headers: { 'x-forwarded-for': `10.2.0.${++ip % 250}` },
  })
  return ISSUE_PERSON(req, { params: Promise.resolve({ clientId: id }) })
}

const payloadOf = (t: string) => JSON.parse(Buffer.from(t.split('.')[0], 'base64url').toString('utf8')) as Record<string, unknown>

async function personSession(): Promise<string> {
  const res = await issuePerson()
  assert.equal(res.status, 303)
  const access = new URL(res.headers.get('location') ?? '').searchParams.get('t') ?? ''
  const opened = await view({ action: 'open', access })
  assert.equal(opened.status, 200)
  return ((await opened.json()) as { session: string }).session
}

const PERSON_READS: [string, Record<string, unknown> | undefined][] = [
  ['portal_list_submissions', undefined],
  ['portal_my_partner_brand_v1', {}],
  ['portal_my_history_v1', {}],
  ['portal_my_document_change_terms_v1', { p_document: { document_type: 'cpf' } }],
  ['portal_get_partner_picks', {}],
  ['portal_get_partner_messages', { p_submission_id: null }],
  ['portal_search_partner_pick_candidates', { p_south: -23.1, p_west: -43.9, p_north: -22.7, p_east: -43.1, p_query: "Café d'Ana", p_limit: 20, p_submission_id: null }],
  ['portal_quote', { p_billing_period: 12, p_voucher_code: null }],
  ['portal_my_partner_v1', {}],
  ['portal_my_partner_data_v1', {}],
  ['portal_my_contract_v1', {}],
  ['portal_my_accepted_terms_v1', {}],
  ['portal_my_measures_v1', { p_month: '2026-11-01' }],
  ['portal_my_measures_v1', { p_month: null }],
  ['portal_my_measures_v1', {}],
  ['portal_my_creations_v1', {}],
  ['portal_my_guide_profile_v1', {}],
  // #1433 Roteiros (places-cms.md §11.2), the same on both lists
  ['can_publish_routes', {}],
  ['get_my_route_list', {}],
  ['get_my_route_draft', { p_draft_id: 'f1433f14-1433-4143-8143-f14331433f14' }],
  ['get_my_route_revision', { p_route_id: 'f1433f14-1433-4143-8143-f14331433f14', p_revision_no: null }],
  ['search_route_stop_pois', { p_south: -23.1, p_west: -43.9, p_north: -22.7, p_east: -43.1, p_query: null, p_limit: 100 }],
  // #1479 the route import (places-cms.md §11.3), the same on both lists
  ['get_my_route_import', { p_import_id: 'f1479f14-1479-4147-8147-f14791479f14' }],
  ['get_my_route_imports', {}],
  // #1497 (BR-ROTA-006 item 5.c.i), the same on both lists
  ['get_my_removed_routes', {}],
  ['poi_category_vocabulary', {}],
]

test('#1424: an admin gets a 303 for an approved person, the access names the record ("c", never "s"), and the audit row is of the CLIENT', async () => {
  for (const type of ['creator', 'influencer', 'driver', 'tour_guide']) {
    scenario.record = { id: PERSON, status: 'approved', client_type: type, owner_user_id: PERSON_OWNER }
    scenario.audits = []
    const res = await issuePerson()
    assert.equal(res.status, 303, type)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer')
    const location = new URL(res.headers.get('location') ?? '')
    assert.equal(location.origin, 'https://partner.tuggi.app')
    assert.equal(location.pathname, '/api/portal/view')
    const claims = payloadOf(location.searchParams.get('t') ?? '')
    assert.equal(claims.c, PERSON)
    assert.equal('s' in claims, false, 'one subject only')
    assert.equal(scenario.audits.length, 1)
    assert.equal(scenario.audits[0].action, 'ISSUE_PORTAL_VIEW_ACCESS')
    assert.equal(scenario.audits[0].entity, 'CLIENT')
    assert.equal(scenario.audits[0].entity_id, PERSON)
    assert.equal(scenario.audits[0].user_id, ADMIN_ID)
  }
  assert.ok(scenario.reads.every((table) => table === 'clients'), 'the person route never looks for a submission')
})

test('#1424: 404 for a record that is not approved, not a person, or has no account, and no access nor row exist', async () => {
  const refused = [
    { id: PERSON, status: 'pending', client_type: 'creator', owner_user_id: PERSON_OWNER },
    { id: PERSON, status: 'rejected', client_type: 'driver', owner_user_id: PERSON_OWNER },
    { id: PERSON, status: 'approved', client_type: 'restaurant', owner_user_id: PERSON_OWNER },
    { id: PERSON, status: 'approved', client_type: 'creator', owner_user_id: null },
    null,
  ]
  for (const record of refused) {
    scenario.record = record
    const res = await issuePerson()
    assert.equal(res.status, 404, JSON.stringify(record))
    assert.deepEqual(await res.json(), { error: 'not_found' })
    assert.equal(res.headers.get('location'), null)
  }
  assert.equal((await issuePerson('not-a-uuid')).status, 400)
  assert.equal(scenario.audits.length, 0)
})

test('#1424: only an admin opens the view of a person', async () => {
  for (const caller of [{ role: 'editor', is_active: true }, { role: 'client', is_active: true }, { role: 'admin', is_active: false }, null]) {
    scenario.caller = caller
    const res = await issuePerson()
    assert.equal(res.status, 403, JSON.stringify(caller))
    assert.equal(res.headers.get('location'), null)
  }
  assert.equal(scenario.audits.length, 0)
})

test('#1424: the access of a person opens once a session of the record: submission_id null, client_id the record, opening row of the CLIENT', async () => {
  const res = await issuePerson()
  const access = new URL(res.headers.get('location') ?? '').searchParams.get('t') ?? ''
  const first = await view({ action: 'open', access })
  assert.equal(first.status, 200)
  const body = (await first.json()) as { session: string; expires_at: number; submission_id: unknown; client_id: unknown }
  assert.equal(body.submission_id, null)
  assert.equal(body.client_id, PERSON)
  assert.ok(body.expires_at - now() <= 30 * 60 && body.expires_at - now() > 29 * 60)
  assert.equal(payloadOf(body.session).c, PERSON)
  assert.equal('s' in payloadOf(body.session), false)
  const opening = scenario.audits.find((a) => a.action === 'OPEN_PORTAL_VIEW')
  assert.ok(opening)
  assert.equal(opening.entity, 'CLIENT')
  assert.equal(opening.entity_id, PERSON)
  assert.equal((await view({ action: 'open', access })).status, 401, 'single use, like the place access')
})

test('#1424: an access of a person with the record swapped, turned into a submission, given both subjects or a forged signature is refused', async () => {
  const res = await issuePerson()
  const access = new URL(res.headers.get('location') ?? '').searchParams.get('t') ?? ''
  const [payload, signature] = access.split('.')
  const claims = payloadOf(access)
  const forge = (c: Record<string, unknown>) => `${Buffer.from(JSON.stringify(c)).toString('base64url')}.${signature}`
  const { c, ...withoutSubject } = claims
  const resigned = (c2: Record<string, unknown>) => {
    // Signed with the right secret: the shape alone must refuse two subjects, or none.
    const body = Buffer.from(JSON.stringify(c2)).toString('base64url')
    return `${body}.${createHmac('sha256', VIEW_SECRET).update(body, 'utf8').digest('base64url')}`
  }
  for (const forged of [
    forge({ ...claims, c: OTHER }),
    forge({ ...withoutSubject, s: c }),
    forge({ ...claims, s: SUBMISSION }),
    `${payload}.${signature.slice(0, -2)}AA`,
    resigned({ ...claims, s: SUBMISSION }),
    resigned(withoutSubject),
    resigned({ ...claims, c: 'not-a-uuid' }),
  ]) {
    assert.equal((await view({ action: 'open', access: forged })).status, 401, forged.slice(0, 30))
  }
  assert.equal(scenario.audits.filter((a) => a.action === 'OPEN_PORTAL_VIEW').length, 0)
})

test('#1424 BR-B2B-066 item 5.b: a session of a person reads PARTNER_READS through partner.portal_view_partner_call, and the answer goes as it came', async () => {
  const session = await personSession()
  const masked = { document_type: 'cpf', document_masked: '***.456.789-**' }
  scenario.rpcAnswer = { data: masked, error: null }
  for (const [fn, args] of PERSON_READS) {
    scenario.rpcCalls.length = 0
    const res = await view({ action: 'read', session, fn, args })
    assert.equal(res.status, 200, `${fn} ${JSON.stringify(args)}`)
    assert.deepEqual(await res.json(), { data: masked })
    assert.deepEqual(scenario.rpcCalls, [{ fn: 'portal_view_partner_call', args: { p_client_id: PERSON, p_fn: fn, p_args: args ?? {} } }])
  }
  // No filter on the person's list: the database already answers [] and the CMS does not second-guess it.
  scenario.rpcAnswer = { data: [{ submission_id: OTHER }], error: null }
  const list = await view({ action: 'read', session, fn: 'portal_list_submissions' })
  assert.deepEqual(await list.json(), { data: [{ submission_id: OTHER }] })
})

test('#1424: a session of a person refuses what is off its list, an extra argument and a bad month, before the database', async () => {
  const session = await personSession()
  const refused: [string, unknown][] = [
    ['portal_update_my_partner_data_v1', {}],
    ['portal_get_partner_picks', { p_submission_id: SUBMISSION }],
    ['portal_my_document_change_terms_v1', { p_document: 'cpf' }],
    ['portal_my_partner_v1', { p_client_id: OTHER }],
    ['portal_my_partner_data_v1', { p_extra: 1 }],
    ['portal_my_measures_v1', { p_month: '2026-11' }],
    ['portal_my_measures_v1', { p_month: '2026-02-30' }],
    ['portal_my_measures_v1', { p_month: 202611 }],
    ['portal_my_measures_v1', { p_month: '2026-11-01', p_extra: null }],
    ['portal_my_contract_v1', []],
    ['portal_my_contract_v1', 'x'],
    ['__proto__', {}],
  ]
  for (const [fn, args] of refused) {
    const res = await view({ action: 'read', session, fn, args })
    assert.equal(res.status, 403, `${fn} ${JSON.stringify(args)}`)
    assert.deepEqual(await res.json(), { error: 'read_only' })
  }
  assert.equal(scenario.rpcCalls.length, 0)
})

test('#1424: a session of a person never reads the list of a place, and a session of a place never reads the list of a person', async () => {
  const personal = await personSession()
  for (const [fn, args] of [
    ['portal_get_submission', { p_submission_id: SUBMISSION }],
    ['portal_get_contract', { p_submission_id: SUBMISSION }],
    ['portal_get_partner_brand', { p_submission_id: SUBMISSION }],
  ] as const) {
    assert.equal((await view({ action: 'read', session: personal, fn, args })).status, 403, fn)
  }
  const place = await openedSession()
  const onBoth = new Set(token.PORTAL_VIEW_READS as readonly string[])
  for (const [fn] of PERSON_READS.filter(([name]) => !onBoth.has(name))) {
    assert.equal((await view({ action: 'read', session: place, fn, args: {} })).status, 403, fn)
  }
  assert.equal(scenario.rpcCalls.length, 0)
  // The one name on both lists goes to its own subject's function.
  await view({ action: 'read', session: place, fn: 'portal_list_submissions' })
  await view({ action: 'read', session: personal, fn: 'portal_list_submissions' })
  assert.deepEqual(
    scenario.rpcCalls.map((c) => c.fn),
    ['portal_view_call', 'portal_view_partner_call']
  )
})

test('#1424: until partner.portal_view_partner_call exists the read of a person answers unavailable, and a 401 from the database is not a login prompt', async () => {
  const session = await personSession()
  for (const code of ['PGRST202', 'PGRST301']) {
    scenario.rpcAnswer = { data: null, error: { code } }
    const res = await view({ action: 'read', session, fn: 'portal_my_partner_v1' })
    assert.equal(res.status, 502, code)
    assert.deepEqual(await res.json(), { error: 'unavailable' })
  }
})

test('#1424 #1430 BR-B2B-062 item 4.a: PARTNER_READS is exactly the list of the contract, §11.1 item 4 and block #1430', () => {
  assert.deepEqual([...token.PORTAL_VIEW_PARTNER_READS].sort(), [...new Set(PERSON_READS.map(([fn]) => fn))].sort())
  assert.equal(token.PORTAL_VIEW_PARTNER_READS.length, 24)
})

test('#1424: the place token of #996, without "c", still signs and verifies as a submission', () => {
  const signed = token.signPortalView(VIEW_SECRET, { kind: 'session', submissionId: SUBMISSION, adminId: ADMIN_ID, nowSeconds: now() })
  assert.equal('c' in payloadOf(signed.token), false)
  const checked = token.verifyPortalView(VIEW_SECRET, signed.token, 'session', now())
  assert.ok(checked.ok)
  assert.equal(checked.ok && checked.claims.submissionId, SUBMISSION)
  assert.equal(checked.ok && checked.claims.clientId, null)
})

// ── #1430: the view saves what the partner saves, never a legal act (BR-B2B-062 item 4) ──

const ATTRACTION = 'f1430f14-1430-4143-8143-143014301430'

/** `places-cms.md` §11.2 (#1433): the writes of Roteiros, the same on both lists. */
const ROUTE_CONTRACT_WRITES: Record<string, string[]> = {
  save_route_draft: ['p_draft_id', 'p_name', 'p_description', 'p_visibility', 'p_travel_mode', 'p_stops', 'p_polyline', 'p_distance_m', 'p_duration_s', 'p_cover_photo_key', 'p_good_for', 'p_text_language', 'p_place'],
  submit_route_draft: ['p_draft_id'],
  delete_route_draft: ['p_draft_id'],
  delete_route_draft_photo: ['p_photo_id'],
  remove_my_route: ['p_route_id'],
  cancel_my_route_revision: ['p_route_id'],
  // #1479 (places-cms.md §11.3)
  mark_route_import_used: ['p_import_id', 'p_draft_id'],
  // #1497 (BR-ROTA-006 items 5.a, 5.b, 5.c.iii)
  restore_my_route: ['p_route_id'],
  pause_my_route: ['p_route_id'],
  resume_my_route: ['p_route_id'],
}

/** `places-cms.md` §11.1, block #1430: the place writes and their keys. */
const CONTRACT_WRITES: Record<string, string[]> = {
  portal_update_place_profile: ['p_submission_id', 'p_changes'],
  portal_update_guide_profile: ['p_submission_id', 'p_changes'],
  portal_update_partner_brand: ['p_submission_id', 'p_changes'],
  portal_propose_place_change: ['p_submission_id', 'p_kind', 'p_slot', 'p_photo_path', 'p_text'],
  portal_withdraw_place_change: ['p_submission_id', 'p_request_id'],
  portal_answer_changes_request: ['p_submission_id', 'p_body'],
  portal_save_draft: ['p_submission_id', 'p_answers'],
  portal_consume_generation: ['p_submission_id', 'p_kind'],
  portal_create_draft: [],
  portal_add_partner_pick: ['p_attraction_id', 'p_submission_id'],
  portal_remove_partner_pick: ['p_attraction_id', 'p_submission_id'],
  portal_reorder_partner_picks: ['p_attraction_ids', 'p_submission_id'],
  portal_suggest_partner_pick: ['p_name', 'p_latitude', 'p_longitude', 'p_note', 'p_submission_id'],
  portal_cancel_partner_pick_suggestion: ['p_suggestion_id', 'p_submission_id'],
  ...ROUTE_CONTRACT_WRITES,
}

/** `parceiro-sem-local.md` §9.13, block #1430: the person writes. */
const CONTRACT_PARTNER_WRITES = [
  'portal_update_my_partner_data_v1',
  'portal_update_my_guide_profile_v1',
  'portal_update_my_partner_brand_v1',
  'portal_create_draft',
  'portal_add_partner_pick',
  'portal_remove_partner_pick',
  'portal_reorder_partner_picks',
  'portal_suggest_partner_pick',
  'portal_cancel_partner_pick_suggestion',
  ...Object.keys(ROUTE_CONTRACT_WRITES),
]

/** Item 4.c: acceptance, payment and account link, named by the contract. On no list, read or write. */
const LEGAL_ACTS = [
  'portal_submit',
  'portal_accept_legacy_plan',
  'portal_accept_contract',
  'portal_cancel_renewal',
  'portal_request_refund',
  'portal_confirm_payout_pix_key',
  'portal_end_legacy_fee',
  'portal_withdraw',
  'portal_document_change_accept',
  'portal_claim_place',
  'portal_link_account',
]

test('#1430 BR-B2B-062 item 4.b: WRITES and PARTNER_WRITES are exactly the lists of the contract', () => {
  assert.deepEqual([...token.PORTAL_VIEW_WRITES].sort(), Object.keys(CONTRACT_WRITES).sort())
  assert.deepEqual([...token.PORTAL_VIEW_PARTNER_WRITES].sort(), [...CONTRACT_PARTNER_WRITES].sort())
  // Every contract key is taken, and none more: a call with all of them passes, with one extra it does not.
  const sample: Record<string, unknown> = {
    p_submission_id: SUBMISSION, p_changes: {}, p_answers: {}, p_kind: 'photo', p_slot: 0, p_photo_path: null, p_text: null,
    p_request_id: null, p_body: 'ok', p_attraction_id: ATTRACTION, p_attraction_ids: [ATTRACTION], p_name: null,
    p_latitude: -22.9, p_longitude: -43.2, p_note: null, p_suggestion_id: null,
    p_draft_id: ATTRACTION, p_route_id: ATTRACTION, p_photo_id: ATTRACTION, p_description: '', p_visibility: 'public',
    p_travel_mode: 'walk', p_stops: [], p_polyline: null, p_distance_m: null, p_duration_s: null, p_cover_photo_key: null,
    p_good_for: null, p_text_language: 'pt', p_place: null, p_import_id: ATTRACTION,
  }
  for (const [fn, keys] of Object.entries(CONTRACT_WRITES)) {
    const args = Object.fromEntries(keys.map((k) => [k, sample[k]]))
    assert.ok(token.portalViewWrite(fn, args, SUBMISSION), `${fn} with its contract keys`)
    assert.equal(token.portalViewWrite(fn, { ...args, p_extra: null }, SUBMISSION), null, `${fn} with a key off the list`)
  }
})

test('#1430 BR-B2B-062 item 4.c: no legal act of the person is on any list, read or write, place or person', () => {
  for (const fn of LEGAL_ACTS) {
    assert.equal(token.portalViewWrite(fn, { p_submission_id: SUBMISSION }, SUBMISSION), null, fn)
    assert.equal(token.portalViewPartnerWrite(fn, {}), null, fn)
    assert.equal(token.portalViewRead(fn, { p_submission_id: SUBMISSION }, SUBMISSION), null, fn)
    assert.equal(token.portalViewPartnerRead(fn, {}), null, fn)
  }
  // No write that accepts, pays, links or submits: the write lists hold none of those verbs. #1433: the one exception
  // is `submit_route_draft`, the send of a route to the curators, which is no legal act (places-cms.md §11.2).
  for (const list of [token.PORTAL_VIEW_WRITES, token.PORTAL_VIEW_PARTNER_WRITES]) {
    const own = (list as readonly string[]).filter((fn) => fn !== 'submit_route_draft')
    assert.ok(!own.some((fn) => /accept|pay|refund|renewal|claim|link|submit/.test(fn)), list.join())
  }
})

test('#1430 BR-B2B-062 item 2: a write of the place view takes each key of its type, and only for the viewed submission', () => {
  const ok = (fn: string, args: unknown) => token.portalViewWrite(fn, args, SUBMISSION)
  assert.ok(ok('portal_propose_place_change', { p_submission_id: SUBMISSION, p_kind: 'photo', p_slot: 2, p_photo_path: `${SUBMISSION}/changes/${ATTRACTION}.jpg`, p_text: null }))
  assert.ok(ok('portal_reorder_partner_picks', { p_submission_id: SUBMISSION, p_attraction_ids: [] }))
  assert.ok(ok('portal_create_draft', undefined))
  const refused: [string, unknown][] = [
    ['portal_update_place_profile', { p_submission_id: OTHER, p_changes: {} }],
    ['portal_update_place_profile', { p_changes: {} }],
    ['portal_update_place_profile', { p_submission_id: null, p_changes: {} }],
    ['portal_update_place_profile', { p_submission_id: SUBMISSION, p_changes: [] }],
    ['portal_update_place_profile', { p_submission_id: SUBMISSION, p_changes: null }],
    ['portal_save_draft', { p_submission_id: SUBMISSION, p_answers: 'x' }],
    ['portal_propose_place_change', { p_submission_id: SUBMISSION, p_kind: 'photo', p_slot: '2' }],
    ['portal_propose_place_change', { p_submission_id: SUBMISSION, p_kind: 'photo', p_slot: 1.5 }],
    ['portal_propose_place_change', { p_submission_id: SUBMISSION, p_kind: 7 }],
    ['portal_withdraw_place_change', { p_submission_id: SUBMISSION, p_request_id: 'not-a-uuid' }],
    ['portal_reorder_partner_picks', { p_submission_id: SUBMISSION, p_attraction_ids: [ATTRACTION, 'x'] }],
    ['portal_reorder_partner_picks', { p_submission_id: SUBMISSION, p_attraction_ids: null }],
    ['portal_reorder_partner_picks', { p_submission_id: SUBMISSION, p_attraction_ids: Array(1001).fill(ATTRACTION) }],
    ['portal_suggest_partner_pick', { p_submission_id: SUBMISSION, p_name: 'Mirante', p_latitude: '-22.9', p_longitude: -43.2 }],
    ['portal_suggest_partner_pick', { p_submission_id: SUBMISSION, p_name: 'Mirante', p_latitude: Infinity, p_longitude: -43.2 }],
    ['portal_update_place_profile', []],
    ['__proto__', {}],
  ]
  for (const [fn, args] of refused) assert.equal(ok(fn, args), null, `${fn} ${JSON.stringify(args)}`)
})

test('#1430 BR-B2B-062 item 2: a write of the person view never names a submission', () => {
  assert.ok(token.portalViewPartnerWrite('portal_add_partner_pick', { p_attraction_id: ATTRACTION }))
  assert.ok(token.portalViewPartnerWrite('portal_add_partner_pick', { p_attraction_id: ATTRACTION, p_submission_id: null }))
  assert.equal(token.portalViewPartnerWrite('portal_add_partner_pick', { p_attraction_id: ATTRACTION, p_submission_id: SUBMISSION }), null)
  assert.equal(token.portalViewPartnerWrite('portal_update_place_profile', { p_changes: {} }), null, 'a place write is not a person write')
  assert.equal(token.portalViewWrite('portal_update_my_partner_data_v1', { p_changes: {} }, SUBMISSION), null, 'and the other way round')
})

test('#1430: the reads take each key of its type: the search box is numbers, the limit an integer, the document an object', () => {
  const search = { p_south: -23.1, p_west: -43.9, p_north: -22.7, p_east: -43.1, p_query: 'praia', p_limit: 20, p_submission_id: SUBMISSION }
  assert.ok(token.portalViewRead('portal_search_partner_pick_candidates', search, SUBMISSION))
  assert.ok(token.portalViewRead('portal_search_partner_pick_candidates', { ...search, p_south: null, p_limit: null }, SUBMISSION))
  for (const bad of [{ p_south: 1000.5 }, { p_west: '-43' }, { p_limit: 2.5 }, { p_limit: 1000 }, { p_query: 3 }]) {
    assert.equal(token.portalViewRead('portal_search_partner_pick_candidates', { ...search, ...bad }, SUBMISSION), null, JSON.stringify(bad))
  }
  assert.ok(token.portalViewPartnerRead('portal_my_document_change_terms_v1', { p_document: null }))
  assert.equal(token.portalViewPartnerRead('portal_my_document_change_terms_v1', { p_document: [] }), null)
  assert.equal(token.portalViewPartnerRead('portal_quote', { p_billing_period: 1.5 }), null)
})

test('#1430 BR-B2B-062 item 4.b: a place session saves through partner.portal_view_write with the admin of the session, and the answer goes as it came', async () => {
  const session = await openedSession()
  const rows = [{ submission_id: SUBMISSION, status: 'pending' }]
  scenario.rpcAnswer = { data: rows, error: null }
  const args = { p_submission_id: SUBMISSION, p_changes: { website: 'https://example.com' } }
  const res = await view({ action: 'write', session, fn: 'portal_update_place_profile', args })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await res.json(), { data: rows })
  assert.deepEqual(scenario.rpcCalls, [
    { fn: 'portal_view_write', args: { p_submission_id: SUBMISSION, p_admin_id: ADMIN_ID, p_fn: 'portal_update_place_profile', p_args: args } },
  ])
  assert.equal(scenario.audits.filter((a) => a.action === 'PORTAL_VIEW_WRITE').length, 0, 'the database audits the save; the CMS writes no second row')
})

test('#1430 BR-B2B-062 item 4.b: a person session saves through partner.portal_view_partner_write, and never the place function', async () => {
  const session = await personSession()
  scenario.rpcAnswer = { data: { ok: true }, error: null }
  const args = { p_changes: { instagram: '@tuggi' } }
  const res = await view({ action: 'write', session, fn: 'portal_update_my_partner_data_v1', args })
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { data: { ok: true } })
  assert.deepEqual(scenario.rpcCalls, [
    { fn: 'portal_view_partner_write', args: { p_client_id: PERSON, p_admin_id: ADMIN_ID, p_fn: 'portal_update_my_partner_data_v1', p_args: args } },
  ])
})

test('#1430 BR-B2B-062 item 4.c: a legal act sent as a write is 403 read_only and never reaches the database', async () => {
  const place = await openedSession()
  const person = await personSession()
  for (const fn of LEGAL_ACTS) {
    for (const session of [place, person]) {
      const res = await view({ action: 'write', session, fn, args: session === place ? { p_submission_id: SUBMISSION } : {} })
      assert.equal(res.status, 403, fn)
      assert.deepEqual(await res.json(), { error: 'read_only' })
    }
  }
  // A read is not a write either: the write list is its own.
  assert.equal((await view({ action: 'write', session: place, fn: 'portal_get_submission', args: { p_submission_id: SUBMISSION } })).status, 403)
  assert.equal(scenario.rpcCalls.length, 0)
})

test('#1430 BR-B2B-062 item 4.c: the consent or the brand acceptance inside a write comes back as 409 owner_only with the key', async () => {
  const session = await openedSession()
  for (const hint of ['public_contact_consent', 'logo_use_accepted']) {
    scenario.rpcAnswer = { data: null, error: { code: 'TGP10', details: 'owner_only', hint } }
    const res = await view({ action: 'write', session, fn: 'portal_update_guide_profile', args: { p_submission_id: SUBMISSION, p_changes: { public_contact_consent: true } } })
    assert.equal(res.status, 409, hint)
    assert.deepEqual(await res.json(), { error: 'owner_only', field: hint })
  }
})

test('#1430: the other refusals of a write map as a read does, with the field or the state beside them', async () => {
  const session = await openedSession()
  const cases: [{ code: string; details?: string }, number, Record<string, unknown>][] = [
    [{ code: 'TGP22', details: 'photo_path' }, 422, { error: 'invalid', field: 'photo_path' }],
    [{ code: 'TGP10', details: 'no_owner' }, 409, { error: 'status', detail: 'no_owner' }],
    [{ code: 'TGP01' }, 404, { error: 'not_found' }],
    [{ code: '42501' }, 502, { error: 'unavailable' }],
    [{ code: 'PGRST202' }, 502, { error: 'unavailable' }],
  ]
  for (const [error, status, body] of cases) {
    scenario.rpcAnswer = { data: null, error }
    const res = await view({ action: 'write', session, fn: 'portal_answer_changes_request', args: { p_submission_id: SUBMISSION, p_body: 'feito' } })
    assert.equal(res.status, status, error.code)
    assert.deepEqual(await res.json(), body, error.code)
  }
})

test('#1430 BR-B2B-062 caso de borda: an expired session saves nothing', async () => {
  const stale = token.signPortalView(VIEW_SECRET, { kind: 'session', submissionId: SUBMISSION, adminId: ADMIN_ID, nowSeconds: now() - 30 * 60 - 1 })
  const res = await view({ action: 'write', session: stale.token, fn: 'portal_answer_changes_request', args: { p_submission_id: SUBMISSION, p_body: 'x' } })
  assert.equal(res.status, 401)
  assert.deepEqual(await res.json(), { error: 'view_ended' })
  const access = await issuedAccess()
  assert.equal((await view({ action: 'write', session: access, fn: 'portal_create_draft' })).status, 401, 'an access is not a session')
  assert.equal(scenario.rpcCalls.length, 0)
})

test('#1430: upload_url signs one upload to place-submission-photos at <submission_id>/changes/<uuid>.<ext>, the path the propose write accepts', async () => {
  const session = await openedSession()
  for (const ext of ['jpg', 'jpeg', 'png', 'webp']) {
    scenario.uploads = []
    const res = await view({ action: 'upload_url', session, ext })
    assert.equal(res.status, 200, ext)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    const body = (await res.json()) as { path: string; token: string; signed_url: string }
    assert.match(body.path, new RegExp(`^${SUBMISSION}/changes/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.${ext}$`))
    assert.equal(body.token, 'tk')
    assert.ok(body.signed_url.includes(body.path))
    assert.deepEqual(scenario.uploads, [{ bucket: 'place-submission-photos', path: body.path }])
  }
  // The path proposes as a write of the same session.
  scenario.rpcAnswer = { data: [], error: null }
  const path = `${SUBMISSION}/changes/${ATTRACTION}.png`
  const proposed = await view({ action: 'write', session, fn: 'portal_propose_place_change', args: { p_submission_id: SUBMISSION, p_kind: 'photo', p_slot: 0, p_photo_path: path, p_text: null } })
  assert.equal(proposed.status, 200)
})

test('#1430: upload_url refuses a person session, another extension and a dead session, and a Storage failure is unavailable', async () => {
  const person = await personSession()
  assert.equal((await view({ action: 'upload_url', session: person, ext: 'jpg' })).status, 403)
  const place = await openedSession()
  for (const ext of ['gif', 'JPG', 'jpg/../x', null, 1]) {
    const res = await view({ action: 'upload_url', session: place, ext })
    assert.equal(res.status, 400, String(ext))
    assert.deepEqual(await res.json(), { error: 'bad_request' })
  }
  assert.equal((await view({ action: 'upload_url', session: 'x.y', ext: 'jpg' })).status, 401)
  assert.equal(scenario.uploads.length, 0)
  scenario.uploadAnswer = { data: null, error: { statusCode: '500' } }
  const failed = await view({ action: 'upload_url', session: place, ext: 'jpg' })
  assert.equal(failed.status, 502)
  assert.deepEqual(await failed.json(), { error: 'unavailable' })
})

// ── #1431: the account functions and the private thumbnails of the view ────────────────

const PHOTO_ID = 'e1431e14-1431-4143-8143-e14311431e14'
const FN_URL = 'https://project.example'

/** `fetch` replaced for one test: every call, and the order it happened in against the audit rows. */
function stubFunctions(answer: { status: number; body: unknown } = { status: 200, body: { saved: true } }) {
  const calls: { url: string; headers: Record<string, string>; body: unknown; auditsBefore: number }[] = []
  const real = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(input),
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: JSON.parse(String(init?.body ?? 'null')),
      auditsBefore: scenario.audits.length,
    })
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return { calls, restore: () => (globalThis.fetch = real) }
}

const lastAudit = () => scenario.audits[scenario.audits.length - 1] ?? {}

function withFunctionEnv<T>(run: () => Promise<T>): Promise<T> {
  process.env.NEXT_PUBLIC_SUPABASE_URL = FN_URL
  process.env.SUPABASE_SECRET_KEY = 'sb_secret_cms_test'
  return run()
}

const identity = (session: string, fields: Record<string, string>) =>
  view({ action: 'call_function', session, fn: 'public-identity-save', body: { mode: 'save', fields } })

test('#1431 BR-B2B-062 items 4.b and 4.d: a place view saves the bio as the submission owner, audited with the field names before the call', async () => {
  await withFunctionEnv(async () => {
    const session = await openedSession()
    const auditsAtOpen = scenario.audits.length
    const fns = stubFunctions({ status: 200, body: { saved: true, written: ['bio'], results: { bio: { ok: true } } } })
    try {
      const res = await identity(session, { bio: 'Guia em Búzios desde 2010' })
      assert.equal(res.status, 200)
      assert.deepEqual(await res.json(), { saved: true, written: ['bio'], results: { bio: { ok: true } } })
      assert.equal(fns.calls.length, 1)
      const call = fns.calls[0]
      assert.equal(call.url, `${FN_URL}/functions/v1/public-identity-save`)
      assert.equal(call.headers.authorization, 'Bearer sb_secret_cms_test')
      assert.equal(call.headers['x-tuggi-view-as'], SUBMISSION_OWNER, 'the owner comes from the submission, never from the body')
      assert.deepEqual(call.body, { mode: 'save', fields: { bio: 'Guia em Búzios desde 2010' } })
      assert.equal(call.auditsBefore, auditsAtOpen + 1, 'the audit row is written before the function runs')
      const row = scenario.audits[auditsAtOpen]
      assert.equal(row.action, 'PORTAL_VIEW_WRITE')
      assert.equal(row.entity, 'PARTNER_PROPOSAL')
      assert.equal(row.entity_id, SUBMISSION)
      assert.equal(row.user_id, ADMIN_ID)
      assert.match(String(row.description), /public-identity-save .* fields: bio$/)
      assert.ok(!String(row.description).includes('Búzios'), 'no value in the audit row')
    } finally {
      fns.restore()
    }
  })
})

test('#1431: a person view writes as the record owner, and a user id in the body never reaches the header', async () => {
  await withFunctionEnv(async () => {
    const session = await personSession()
    const fns = stubFunctions()
    try {
      const res = await view({ action: 'call_function', session, fn: 'public-identity-save', body: { mode: 'save', fields: { bio: 'b' }, user_id: OTHER } })
      assert.equal(res.status, 400, 'a key outside the call is out of shape')
      await identity(session, { bio: 'b' })
      assert.equal(fns.calls.length, 1)
      assert.equal(fns.calls[0].headers['x-tuggi-view-as'], PERSON_OWNER)
      assert.equal(scenario.audits[scenario.audits.length - 1]?.entity, 'CLIENT')
      assert.equal(scenario.audits[scenario.audits.length - 1]?.entity_id, PERSON)
    } finally {
      fns.restore()
    }
  })
})

test('#1431 BR-B2B-062 item 4.c.iii: marking the public consent is 409 owner_only before the audit and before the call; withdrawing goes', async () => {
  await withFunctionEnv(async () => {
    const session = await openedSession()
    const audits = scenario.audits.length
    const fns = stubFunctions()
    try {
      const marked = await identity(session, { display_consent: 'true' })
      assert.equal(marked.status, 409)
      assert.deepEqual(await marked.json(), { error: 'owner_only', field: 'public_contact_consent' })
      assert.equal(fns.calls.length, 0)
      assert.equal(scenario.audits.length, audits)
      for (const variant of ['TRUE', ' true', 'True '])
        assert.equal((await identity(session, { display_consent: variant })).status, 409, variant)
      assert.equal(fns.calls.length, 0)
      assert.equal((await identity(session, { display_consent: 'false' })).status, 200)
      assert.equal(fns.calls.length, 1)
    } finally {
      fns.restore()
    }
  })
})

test('#1431 BR-B2B-062 item 4.d: no audit row, no call (503 audit_failed)', async () => {
  await withFunctionEnv(async () => {
    const session = await openedSession()
    const fns = stubFunctions()
    try {
      scenario.auditDown = true
      const res = await identity(session, { bio: 'b' })
      assert.equal(res.status, 503)
      assert.deepEqual(await res.json(), { error: 'audit_failed' })
      assert.equal(fns.calls.length, 0)
    } finally {
      fns.restore()
    }
  })
})

test('#1431: an admin no longer active ends the view, a dead session and an unknown function are refused, nothing called', async () => {
  await withFunctionEnv(async () => {
    const session = await openedSession()
    const fns = stubFunctions()
    try {
      scenario.cmsAdmin = false
      assert.equal((await identity(session, { bio: 'b' })).status, 401)
      scenario.cmsAdmin = true
      assert.equal((await identity('x.y', { bio: 'b' })).status, 401)
      assert.equal((await view({ action: 'call_function', session, fn: 'public-identity-report', body: {} })).status, 400)
      assert.equal((await view({ action: 'call_function', session, fn: 'public-identity-save', body: { mode: 'check', field: 'bio', value: 'b' } })).status, 400)
      assert.equal((await identity(session, { user_id: OTHER })).status, 400)
      scenario.submission = { id: SUBMISSION, status: 'live', account_id: null }
      assert.equal((await identity(session, { bio: 'b' })).status, 404, 'a submission without an owner account')
      assert.equal(fns.calls.length, 0)
    } finally {
      fns.restore()
    }
  })
})

test('#1431: the photo registers as the owner, only for a key of the owner folder; a 401 of the function is unavailable, never relogin', async () => {
  await withFunctionEnv(async () => {
    const session = await openedSession()
    const key = `${SUBMISSION_OWNER}/${PHOTO_ID}.jpg`
    let fns = stubFunctions({ status: 200, body: { photoKey: key } })
    try {
      const res = await view({ action: 'call_function', session, fn: 'register-profile-photo', body: { storageKey: key } })
      assert.equal(res.status, 200)
      assert.deepEqual(await res.json(), { photoKey: key })
      assert.equal(fns.calls[0].url, `${FN_URL}/functions/v1/register-profile-photo`)
      assert.equal(fns.calls[0].headers['x-tuggi-view-as'], SUBMISSION_OWNER)
      assert.match(String(scenario.audits[scenario.audits.length - 1]?.description), /register-profile-photo .* fields: profile_photo$/)
      for (const other of [`${PERSON_OWNER}/${PHOTO_ID}.jpg`, `${SUBMISSION_OWNER}/../${PERSON_OWNER}/${PHOTO_ID}.jpg`, `${SUBMISSION_OWNER}/${PHOTO_ID}.png`]) {
        assert.equal((await view({ action: 'call_function', session, fn: 'register-profile-photo', body: { storageKey: other } })).status, 400, other)
      }
      assert.equal(fns.calls.length, 1)
    } finally {
      fns.restore()
    }
    fns = stubFunctions({ status: 422, body: { error: 'photo_refused', categories: ['adult'] } })
    try {
      const refused = await view({ action: 'call_function', session, fn: 'register-profile-photo', body: { storageKey: key } })
      assert.equal(refused.status, 422, "the function's own answer passes as it came")
    } finally {
      fns.restore()
    }
    fns = stubFunctions({ status: 401, body: { error: 'unauthorized' } })
    try {
      const misconfigured = await identity(session, { bio: 'b' })
      assert.equal(misconfigured.status, 502)
      assert.deepEqual(await misconfigured.json(), { error: 'unavailable' })
    } finally {
      fns.restore()
    }
  })
})

test('#1431: upload_url with target profile_photo signs <owner>/<uuid>.jpg in profile-photos, for either view, jpg only', async () => {
  for (const [session, owner] of [
    [await openedSession(), SUBMISSION_OWNER],
    [await personSession(), PERSON_OWNER],
  ] as const) {
    scenario.uploads = []
    const res = await view({ action: 'upload_url', session, ext: 'jpg', target: 'profile_photo' })
    assert.equal(res.status, 200)
    const body = (await res.json()) as { path: string }
    assert.match(body.path, new RegExp(`^${owner}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.jpg$`))
    assert.deepEqual(scenario.uploads, [{ bucket: 'profile-photos', path: body.path }])
  }
  const place = await openedSession()
  assert.equal((await view({ action: 'upload_url', session: place, ext: 'png', target: 'profile_photo' })).status, 400)
  assert.equal((await view({ action: 'upload_url', session: place, ext: 'jpg', target: 'logo' })).status, 400, 'the logo stays out')
})

test('#1431 BR-B2B-062 item 4.a: read_urls signs 10-minute reads of the viewed record thumbnails only', async () => {
  const place = await openedSession()
  const change = `${SUBMISSION}/changes/${PHOTO_ID}.webp`
  const guide = `${SUBMISSION_OWNER}/${PHOTO_ID}.jpg`
  let res = await view({ action: 'read_urls', session: place, bucket: 'place-submission-photos', paths: [change] })
  assert.equal(res.status, 200)
  assert.deepEqual(Object.keys(((await res.json()) as { urls: Record<string, string> }).urls), [change])
  res = await view({ action: 'read_urls', session: place, bucket: 'profile-photos', paths: [guide] })
  assert.equal(res.status, 200)
  assert.deepEqual(scenario.signedReads.map((r) => [r.bucket, r.paths, r.expiresIn]), [
    ['place-submission-photos', [change], 600],
    ['profile-photos', [guide], 600],
  ])

  const strangers: [string, string[]][] = [
    ['place-submission-photos', [change, `${OTHER}/changes/${PHOTO_ID}.jpg`]],
    ['place-submission-photos', [`${SUBMISSION}/changes/../../${OTHER}/changes/${PHOTO_ID}.jpg`]],
    ['profile-photos', [`${PERSON_OWNER}/${PHOTO_ID}.jpg`]],
    ['partner-logos', [`${SUBMISSION_OWNER}/${PHOTO_ID}.png`]],
    ['profile-photos', Array.from({ length: 21 }, () => guide)],
    ['profile-photos', []],
  ]
  for (const [bucket, paths] of strangers) {
    const refused = await view({ action: 'read_urls', session: place, bucket, paths })
    assert.equal(refused.status, 403, `${bucket} ${paths[0] ?? 'empty'}`)
  }
  const person = await personSession()
  assert.equal((await view({ action: 'read_urls', session: person, bucket: 'place-submission-photos', paths: [change] })).status, 403, 'a person view has no submission folder')
  assert.equal((await view({ action: 'read_urls', session: person, bucket: 'profile-photos', paths: [`${PERSON_OWNER}/${PHOTO_ID}.jpg`] })).status, 200)
  assert.equal(scenario.signedReads.length, 3)
})

// ── #1433: Roteiros in the view (places-cms.md §11.2, BR-ROTA-006 item 1, BR-B2B-062 item 4) ──

const DRAFT = 'f1433f14-1433-4143-8143-f14331433f14'
const POINT = 'f1433f14-1433-4143-8143-000000000001'
const ownerDraftPhoto = (owner: string, photo = PHOTO_ID) => `${owner}/route-drafts/${DRAFT}/${photo}.jpg`

const saveArgs = (over: Record<string, unknown> = {}) => ({
  p_draft_id: DRAFT, p_name: 'Centro a pé', p_description: 'Três paradas', p_visibility: 'public', p_travel_mode: 'drive',
  p_stops: [{ kind: 'poi', attraction_id: ATTRACTION }, { kind: 'point', lat: -22.9, lng: -43.2, name: 'Mirante' }],
  p_polyline: '_p~iF~ps|U', p_distance_m: 1_250_000, p_duration_s: 54_000, p_cover_photo_key: null, p_good_for: ['family'],
  p_text_language: 'pt', p_place: { country_code: 'gb', country: 'United Kingdom', region: 'England', city: 'London', lat: 51.5, lng: -0.12 }, ...over,
})

test('#1433 BR-ROTA-006 item 1: the reads and writes of Roteiros are on both lists, by name and never by a portal_ prefix', () => {
  const reads = ['can_publish_routes', 'get_my_route_list', 'get_my_route_draft', 'get_my_route_revision', 'search_route_stop_pois', 'get_my_route_import', 'get_my_route_imports', 'get_my_removed_routes', 'poi_category_vocabulary']
  for (const list of [token.PORTAL_VIEW_READS, token.PORTAL_VIEW_PARTNER_READS]) {
    for (const fn of reads) assert.ok((list as readonly string[]).includes(fn), fn)
  }
  for (const list of [token.PORTAL_VIEW_WRITES, token.PORTAL_VIEW_PARTNER_WRITES]) {
    for (const fn of Object.keys(ROUTE_CONTRACT_WRITES)) assert.ok((list as readonly string[]).includes(fn), fn)
  }
  // A drive name off the list is refused like any other.
  assert.equal(token.portalViewRead('get_my_trips', {}, SUBMISSION), null)
  // #1479: the list of the owner's imports takes no argument, so none reaches another account's.
  const otherImport = { p_import_id: 'f1479f14-1479-4147-8147-f14791479f14' }
  assert.equal(token.portalViewRead('get_my_route_imports', otherImport, SUBMISSION), null)
  assert.equal(token.portalViewPartnerRead('get_my_route_imports', otherImport), null)
  assert.equal(token.portalViewPartnerWrite('add_route_draft_photo_as', {}), null, 'the photo RPC skips the filter: never on a list')
})

test('#1433: each argument of Roteiros is checked by its type, and save_route_draft takes the 13 of the Portal', () => {
  const ok = (fn: string, args: unknown) => token.portalViewWrite(fn, args, SUBMISSION) !== null && token.portalViewPartnerWrite(fn, args) !== null
  assert.ok(ok('save_route_draft', saveArgs()), 'a car route past 1000 km passes')
  assert.ok(ok('save_route_draft', saveArgs({ p_stops: { anything: 'the function judges it' }, p_good_for: null, p_distance_m: null })))
  assert.ok(token.portalViewRead('get_my_route_revision', { p_route_id: DRAFT, p_revision_no: 3 }, SUBMISSION))
  const refused: [string, Record<string, unknown>][] = [
    ['save_route_draft', saveArgs({ p_distance_m: 2_147_483_648 })],
    ['save_route_draft', saveArgs({ p_duration_s: 1.5 })],
    ['save_route_draft', saveArgs({ p_good_for: [1] })],
    ['save_route_draft', saveArgs({ p_good_for: 'family' })],
    ['save_route_draft', saveArgs({ p_name: 7 })],
    ['save_route_draft', saveArgs({ p_draft_id: 'x' })],
    ['save_route_draft', saveArgs({ p_user_id: OTHER })],
    ['delete_route_draft_photo', { p_photo_id: 'not-a-uuid' }],
    ['remove_my_route', { p_route_id: DRAFT, p_submission_id: SUBMISSION }],
  ]
  for (const [fn, args] of refused) assert.equal(token.portalViewPartnerWrite(fn, args), null, `${fn} ${JSON.stringify(args).slice(0, 60)}`)
  assert.equal(token.portalViewRead('get_my_route_revision', { p_route_id: DRAFT, p_revision_no: 1.5 }, SUBMISSION), null)
})

test('#1433 BR-B2B-062 item 4.a: a read of Roteiros runs as the owner of each view and leaves no audit row', async () => {
  const place = await openedSession()
  const person = await personSession()
  const audits = scenario.audits.length
  scenario.rpcAnswer = { data: true, error: null }
  let res = await view({ action: 'read', session: place, fn: 'can_publish_routes', args: {} })
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { data: true })
  res = await view({ action: 'read', session: person, fn: 'get_my_route_list' })
  assert.equal(res.status, 200)
  assert.deepEqual(
    scenario.rpcCalls.map((c) => [c.fn, c.args.p_fn]),
    [['portal_view_call', 'can_publish_routes'], ['portal_view_partner_call', 'get_my_route_list']]
  )
  assert.equal(scenario.audits.length, audits, 'a read is not audited')
})

test('#1433 BR-B2B-062 item 4.b: a write of Roteiros goes to the database view with the admin, and the CMS writes no second audit row', async () => {
  const session = await personSession()
  const audits = scenario.audits.length
  scenario.rpcAnswer = { data: [{ route_id: DRAFT, status: 'pending_review', revision_no: 1, revision_state: 'pending' }], error: null }
  const res = await view({ action: 'write', session, fn: 'submit_route_draft', args: { p_draft_id: DRAFT } })
  assert.equal(res.status, 200)
  assert.deepEqual(scenario.rpcCalls[0], { fn: 'portal_view_partner_write', args: { p_client_id: PERSON, p_admin_id: ADMIN_ID, p_fn: 'submit_route_draft', p_args: { p_draft_id: DRAFT } } })
  assert.equal(scenario.audits.length, audits)
})

test('#1433: a refusal of Roteiros keeps its code and DETAIL (422 route), for the sentence the owner would read', async () => {
  const session = await openedSession()
  const cases: [string, string, Record<string, unknown>, { code: string; details?: string }][] = [
    ['write', 'save_route_draft', saveArgs(), { code: 'TGW17', details: 'stop:2' }],
    ['write', 'submit_route_draft', { p_draft_id: DRAFT }, { code: 'TGW01' }],
    ['read', 'get_my_route_draft', { p_draft_id: DRAFT }, { code: 'TGW19' }],
  ]
  for (const [action, fn, args, error] of cases) {
    scenario.rpcAnswer = { data: null, error }
    const res = await view({ action, session, fn, args })
    assert.equal(res.status, 422, fn)
    assert.deepEqual(await res.json(), { error: 'route', code: error.code, ...(error.details ? { detail: error.details } : {}) })
  }
  // The view's own refusals keep their mapping, and a portal_ function never borrows the route answer.
  scenario.rpcAnswer = { data: null, error: { code: 'TGP22', details: 'p_args' } }
  assert.deepEqual(await (await view({ action: 'write', session, fn: 'remove_my_route', args: { p_route_id: DRAFT } })).json(), { error: 'invalid', field: 'p_args' })
  scenario.rpcAnswer = { data: null, error: { code: 'TGW01' } }
  const portal = await view({ action: 'write', session, fn: 'portal_update_place_profile', args: { p_submission_id: SUBMISSION, p_changes: {} } })
  assert.equal(portal.status, 502)
})

test('#1433 (reservation of #1431): the photos a write released are deleted only inside the owner route-draft folder', async () => {
  const place = await openedSession()
  const mine = ownerDraftPhoto(SUBMISSION_OWNER)
  const strangers = [ownerDraftPhoto(PERSON_OWNER), `${SUBMISSION_OWNER}/${PHOTO_ID}.jpg`, `${SUBMISSION_OWNER}/route-drafts/../${PHOTO_ID}.jpg`, 42]
  scenario.rpcAnswer = { data: { draft_id: DRAFT, deletable_storage_keys: [mine, ...strangers, mine] }, error: null }
  assert.equal((await view({ action: 'write', session: place, fn: 'save_route_draft', args: saveArgs() })).status, 200)
  assert.deepEqual(scenario.removed, [{ bucket: 'travel-diary-photos', keys: [mine] }])

  scenario.removed = []
  const person = await personSession()
  const theirs = ownerDraftPhoto(PERSON_OWNER)
  scenario.rpcAnswer = { data: [{ deleted: true, deletable_storage_keys: [theirs, mine] }], error: null }
  assert.equal((await view({ action: 'write', session: person, fn: 'delete_route_draft', args: { p_draft_id: DRAFT } })).status, 200)
  assert.deepEqual(scenario.removed, [{ bucket: 'travel-diary-photos', keys: [theirs] }], 'the owner of a person view is the record owner')

  scenario.removed = []
  scenario.rpcAnswer = { data: [{ deleted: true, deletable_storage_keys: [] }], error: null }
  await view({ action: 'write', session: person, fn: 'delete_route_draft_photo', args: { p_photo_id: PHOTO_ID } })
  scenario.rpcAnswer = { data: [{ route_id: DRAFT, deletable_storage_keys: [theirs] }], error: null }
  await view({ action: 'write', session: person, fn: 'cancel_my_route_revision', args: { p_route_id: DRAFT } })
  assert.deepEqual(scenario.removed, [], 'nothing released, and only the three releasing writes delete')
})

test('#1433: upload_url with target route_draft_photo signs <owner>/route-drafts/<draft>/<uuid>.jpg in travel-diary-photos, either view', async () => {
  for (const [session, owner] of [
    [await openedSession(), SUBMISSION_OWNER],
    [await personSession(), PERSON_OWNER],
  ] as const) {
    scenario.uploads = []
    const res = await view({ action: 'upload_url', session, ext: 'jpg', target: 'route_draft_photo', draft_id: DRAFT })
    assert.equal(res.status, 200)
    const body = (await res.json()) as { path: string }
    assert.match(body.path, new RegExp(`^${owner}/route-drafts/${DRAFT}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.jpg$`))
    assert.deepEqual(scenario.uploads, [{ bucket: 'travel-diary-photos', path: body.path }])
  }
  const place = await openedSession()
  for (const bad of [{ ext: 'png', draft_id: DRAFT }, { ext: 'jpg', draft_id: 'x' }, { ext: 'jpg' }, { ext: 'jpg', draft_id: `${DRAFT}/../x` }]) {
    assert.equal((await view({ action: 'upload_url', session: place, target: 'route_draft_photo', ...bad })).status, 400, JSON.stringify(bad))
  }
})

test('#1433 BR-B2B-062 item 4.a: read_urls signs the owner route-draft photos in travel-diary-photos, and nobody else', async () => {
  const person = await personSession()
  const theirs = ownerDraftPhoto(PERSON_OWNER)
  const res = await view({ action: 'read_urls', session: person, bucket: 'travel-diary-photos', paths: [theirs] })
  assert.equal(res.status, 200)
  assert.deepEqual(scenario.signedReads, [{ bucket: 'travel-diary-photos', paths: [theirs], expiresIn: 600 }])
  for (const paths of [[ownerDraftPhoto(SUBMISSION_OWNER)], [`${PERSON_OWNER}/${PHOTO_ID}.jpg`], [theirs, `${PERSON_OWNER}/trips/${PHOTO_ID}.jpg`]]) {
    assert.equal((await view({ action: 'read_urls', session: person, bucket: 'travel-diary-photos', paths })).status, 403, paths.join())
  }
})

const diaryBody = (owner: string, over: Record<string, unknown> = {}) => ({
  photoId: PHOTO_ID, draftId: DRAFT, pointId: POINT, storageKey: ownerDraftPhoto(owner), takenAt: '2026-12-04T14:01:00.000Z', ...over,
})

test('#1433 BR-B2B-062 items 4.b and 4.d: register-diary-photo runs as the owner, audited with the field name before the call', async () => {
  await withFunctionEnv(async () => {
    const session = await openedSession()
    const audits = scenario.audits.length
    const fns = stubFunctions({ status: 200, body: { photoId: PHOTO_ID, created: true, replacedStorageKeys: [] } })
    try {
      const res = await view({ action: 'call_function', session, fn: 'register-diary-photo', body: diaryBody(SUBMISSION_OWNER) })
      assert.equal(res.status, 200)
      assert.equal(fns.calls.length, 1)
      const call = fns.calls[0]
      assert.equal(call.url, `${FN_URL}/functions/v1/register-diary-photo`)
      assert.equal(call.headers['x-tuggi-view-as'], SUBMISSION_OWNER)
      assert.deepEqual(call.body, diaryBody(SUBMISSION_OWNER))
      assert.equal(call.auditsBefore, audits + 1)
      const row = scenario.audits[audits]
      assert.equal(row.action, 'PORTAL_VIEW_WRITE')
      assert.match(String(row.description), /register-diary-photo .* fields: route_draft_photo$/)
      assert.ok(!String(row.description).includes(DRAFT), 'no value in the audit row')
    } finally {
      fns.restore()
    }
  })
})

test('#1433: register-diary-photo in the view takes only a draft photo at the key the CMS signed, in the owner folder', async () => {
  await withFunctionEnv(async () => {
    const session = await openedSession()
    const audits = scenario.audits.length
    const fns = stubFunctions()
    try {
      const refused: Record<string, unknown>[] = [
        diaryBody(PERSON_OWNER),
        diaryBody(SUBMISSION_OWNER, { storageKey: `${SUBMISSION_OWNER}/route-drafts/${DRAFT}/${POINT}.jpg` }),
        { photoId: PHOTO_ID, annotationId: POINT, storageKey: `${SUBMISSION_OWNER}/${PHOTO_ID}.jpg`, takenAt: '2026-12-04T14:01:00Z' },
        diaryBody(SUBMISSION_OWNER, { userId: OTHER }),
        diaryBody(SUBMISSION_OWNER, { takenAt: 'yesterday' }),
        diaryBody(SUBMISSION_OWNER, { pointId: 'x' }),
      ]
      for (const body of refused) {
        assert.equal((await view({ action: 'call_function', session, fn: 'register-diary-photo', body })).status, 400, JSON.stringify(body).slice(0, 80))
      }
      assert.equal(fns.calls.length, 0)
      assert.equal(scenario.audits.length, audits)
      scenario.cmsAdmin = false
      assert.equal((await view({ action: 'call_function', session, fn: 'register-diary-photo', body: diaryBody(SUBMISSION_OWNER) })).status, 401)
      assert.equal(fns.calls.length, 0)
      scenario.cmsAdmin = true
      // The draft's own cover goes with pointId null.
      assert.equal((await view({ action: 'call_function', session, fn: 'register-diary-photo', body: diaryBody(SUBMISSION_OWNER, { pointId: null }) })).status, 200)
      assert.equal((fns.calls[0].body as { pointId: unknown }).pointId, null)
    } finally {
      fns.restore()
    }
  })
})

test('#1433: route-preview runs as the owner and saves nothing, so it leaves no audit row; its answer comes back as it came', async () => {
  await withFunctionEnv(async () => {
    const session = await personSession()
    const audits = scenario.audits.length
    const preview = { polyline: '_p~iF~ps|U', distance_m: 1234, duration_s: 1004 }
    const fns = stubFunctions({ status: 200, body: preview })
    try {
      const body = { waypoints: [{ lat: -22.74, lng: -41.88 }, { lat: -22.75, lng: -41.89 }], travel_mode: 'walk' }
      const res = await view({ action: 'call_function', session, fn: 'route-preview', body })
      assert.equal(res.status, 200)
      assert.deepEqual(await res.json(), preview)
      assert.equal(fns.calls[0].headers['x-tuggi-view-as'], PERSON_OWNER)
      assert.deepEqual(fns.calls[0].body, body)
      assert.equal(scenario.audits.length, audits)
      for (const bad of [
        { ...body, travel_mode: 'boat' },
        { ...body, waypoints: [body.waypoints[0]] },
        { ...body, waypoints: [...body.waypoints, { lat: 91, lng: 0 }] },
        { ...body, user_id: OTHER },
        { ...body, waypoints: Array.from({ length: 51 }, () => body.waypoints[0]) },
      ]) {
        assert.equal((await view({ action: 'call_function', session, fn: 'route-preview', body: bad })).status, 400, JSON.stringify(bad).slice(0, 60))
      }
      assert.equal(fns.calls.length, 1)
    } finally {
      fns.restore()
    }
  })
})

// ── #1484: the import of a route, as the owner ───────────────────────────────────────────

const IMPORT_ID = 'f1484f14-1484-4148-8148-f14841484f14'
const importBody = (source: Record<string, unknown>, over: Record<string, unknown> = {}) => ({ importId: IMPORT_ID, ownContent: true, source, ...over })
const pastedRoute = { kind: 'text', text: 'Praia de Geribá, depois o Mirante do Forno.' }

test('#1484 BR-B2B-062 items 4.b and 4.d: import-route-draft runs as the owner, audited with the field name before the call', async () => {
  await withFunctionEnv(async () => {
    for (const [open, owner] of [[openedSession, SUBMISSION_OWNER], [personSession, PERSON_OWNER]] as const) {
      const session = await open()
      const audits = scenario.audits.length
      const fns = stubFunctions({ status: 202, body: { importId: IMPORT_ID, state: 'queued' } })
      try {
        const res = await view({ action: 'call_function', session, fn: 'import-route-draft', body: importBody(pastedRoute) })
        assert.equal(res.status, 202)
        assert.deepEqual(await res.json(), { importId: IMPORT_ID, state: 'queued' })
        assert.equal(fns.calls.length, 1)
        const call = fns.calls[0]
        assert.equal(call.url, `${FN_URL}/functions/v1/import-route-draft`)
        assert.equal(call.headers['x-tuggi-view-as'], owner, 'the owner comes from the session, never from the body')
        assert.equal(call.headers.authorization, 'Bearer sb_secret_cms_test')
        assert.deepEqual(call.body, importBody(pastedRoute))
        assert.equal(call.auditsBefore, audits + 1)
        const row = scenario.audits[audits]
        assert.equal(row.action, 'PORTAL_VIEW_WRITE')
        assert.equal(row.user_id, ADMIN_ID)
        assert.match(String(row.description), /import-route-draft .* fields: route_import$/)
        assert.ok(!String(row.description).includes('Geribá'), 'nothing of the source in the audit row')
      } finally {
        fns.restore()
      }
    }
  })
})

test('#1484: import-route-draft in the view takes only the body of contract §13.11; out of shape is 400, with no audit and no call', async () => {
  await withFunctionEnv(async () => {
    const session = await openedSession()
    const audits = scenario.audits.length
    const fns = stubFunctions()
    try {
      const refused: unknown[] = [
        importBody(pastedRoute, { ownContent: false }),
        importBody(pastedRoute, { ownContent: 'true' }),
        importBody(pastedRoute, { importId: 'abc' }),
        importBody(pastedRoute, { userId: OTHER }),
        importBody(pastedRoute, { intent: 'offers' }),
        { ownContent: true, source: pastedRoute },
        importBody({ kind: 'text', text: 'x', url: 'https://www.tiktok.com/@a/video/1' }),
        importBody({ kind: 'url', text: 'x' }),
        importBody({ kind: 'video', url: 'https://www.tiktok.com/@a/video/1' }),
        importBody({ kind: 'pdf', pdfBase64: 42 }),
        importBody({ kind: 'text', text: 'x'.repeat(token.IMPORT_VIEW_BODY_MAX_BYTES) }),
        { importId: IMPORT_ID, ownContent: true, source: 'text' },
      ]
      for (const body of refused) {
        const res = await view({ action: 'call_function', session, fn: 'import-route-draft', body })
        assert.equal(res.status, 400, JSON.stringify(body).slice(0, 90))
      }
      assert.equal(fns.calls.length, 0)
      assert.equal(scenario.audits.length, audits)
      // Each source kind with its own field goes, rebuilt: the id in lower case, nothing else added.
      for (const source of [{ kind: 'url', url: 'https://www.instagram.com/p/C1484/' }, { kind: 'pdf', pdfBase64: 'JVBERi0xLjQK' }, pastedRoute]) {
        const res = await view({ action: 'call_function', session, fn: 'import-route-draft', body: importBody(source, { importId: IMPORT_ID.toUpperCase() }) })
        assert.equal(res.status, 200, source.kind)
      }
      assert.deepEqual(fns.calls.map((c) => c.body), [
        importBody({ kind: 'url', url: 'https://www.instagram.com/p/C1484/' }),
        importBody({ kind: 'pdf', pdfBase64: 'JVBERi0xLjQK' }),
        importBody(pastedRoute),
      ])
      // #1612: the optional intent of the import goes through, and only the three the function knows
      const tips = await view({ action: 'call_function', session, fn: 'import-route-draft', body: importBody(pastedRoute, { intent: 'tips' }) })
      assert.equal(tips.status, 200)
      assert.deepEqual(fns.calls[fns.calls.length - 1]?.body, importBody(pastedRoute, { intent: 'tips' }))
    } finally {
      fns.restore()
    }
  })
})

test("#1484 BR-ROTA-006 item 2.h.viii: the function's refusals come back as the owner would read them; its 401 is unavailable; a lapsed admin calls nothing", async () => {
  await withFunctionEnv(async () => {
    const session = await openedSession()
    let fns = stubFunctions({ status: 429, body: { error: 'limit', reason: 'daily_limit', daily_imports: 10 } })
    try {
      const capped = await view({ action: 'call_function', session, fn: 'import-route-draft', body: importBody(pastedRoute) })
      assert.equal(capped.status, 429)
      assert.deepEqual(await capped.json(), { error: 'limit', reason: 'daily_limit', daily_imports: 10 })
    } finally {
      fns.restore()
    }
    fns = stubFunctions({ status: 401, body: { error: 'unauthorized' } })
    try {
      const refused = await view({ action: 'call_function', session, fn: 'import-route-draft', body: importBody(pastedRoute) })
      assert.equal(refused.status, 502)
      assert.deepEqual(await refused.json(), { error: 'unavailable' })
      scenario.cmsAdmin = false
      const before = fns.calls.length
      assert.equal((await view({ action: 'call_function', session, fn: 'import-route-draft', body: importBody(pastedRoute) })).status, 401)
      assert.equal(fns.calls.length, before)
    } finally {
      scenario.cmsAdmin = true
      fns.restore()
    }
  })
})

test("#1484: the CMS ceiling of an import body is the function's own IMPORT_BODY_MAX_BYTES", async () => {
  const { resolve } = await import('node:path')
  const { pathToFileURL } = await import('node:url')
  const shared = resolve(import.meta.dirname, '../../supabase/functions/_shared/route-import.ts')
  const fn = (await import(pathToFileURL(shared).href)) as { IMPORT_BODY_MAX_BYTES: number }
  assert.equal(token.IMPORT_VIEW_BODY_MAX_BYTES, fn.IMPORT_BODY_MAX_BYTES)
})
