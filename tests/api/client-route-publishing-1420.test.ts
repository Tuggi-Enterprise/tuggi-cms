/**
 * #1420: the switch "can publish itineraries" lives on the partner record (BR-ROTA-006 item 1).
 *
 * Pinned here: the partner sheet writes `partner.clients.can_publish_routes` with service_role and
 * answers the value the database kept, an admin is the only one who reaches it, a refusal of the
 * database (TGP41 or any other) is never a success, and the user sheet only reads the copy and
 * names the record that gives it, with no write door left.
 *
 * Run with: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --experimental-test-module-mocks --test tests/api/client-route-publishing-1420.test.ts
 */

import { test, before, beforeEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import type { NextRequest } from 'next/server'

const CLIENT_ID = '11111111-2222-4333-8444-555555555555'
const PLACE_ID = '22222222-3333-4444-8555-666666666666'
const USER_ID = '99999999-8888-4777-8666-555555555555'

type DbError = { code: string; message: string }

interface Call {
  schema: string
  table: string
  op: string
  args?: unknown
  filters: string[]
}

interface Scenario {
  role: string
  calls: Call[]
  audit: Array<{ action: string; entity: string; entityId: string }>
  /** What `partner.clients` keeps after an update: `null` = the value asked. */
  keeps: boolean | null
  clientError: DbError | null
  clientFound: boolean
  stored: boolean
  profile: { data: unknown; error: DbError | null }
  records: Array<{ id: string; name: string | null; owner_user_id: string | null }>
}

let scenario: Scenario

function fresh(): Scenario {
  return {
    role: 'admin',
    calls: [],
    audit: [],
    keeps: null,
    clientError: null,
    clientFound: true,
    stored: false,
    profile: { data: { can_publish_routes: true, client_id: null }, error: null },
    records: [],
  }
}

function query(schema: string, table: string) {
  let op = 'select'
  let payload: unknown
  const filters: string[] = []
  const resolve = () => {
    scenario.calls.push({ schema, table, op, args: payload, filters })
    if (table === 'cms_users') {
      return { data: { id: 'cms-1', email: 'admin@tuggi.app', role: scenario.role, is_active: true }, error: null }
    }
    if (schema === 'partner' && table === 'clients') {
      if (scenario.clientError) return { data: null, error: scenario.clientError }
      if (op === 'update') {
        if (!scenario.clientFound) return { data: null, error: null }
        const asked = (payload as { can_publish_routes: boolean }).can_publish_routes
        scenario.stored = scenario.keeps ?? asked
        return { data: { can_publish_routes: scenario.stored }, error: null }
      }
      if (filters.some((f) => f.startsWith('or:'))) return { data: scenario.records, error: null }
      return { data: scenario.clientFound ? { can_publish_routes: scenario.stored } : null, error: null }
    }
    if (schema === 'drive' && table === 'profiles') return scenario.profile
    return { data: null, error: null }
  }
  const q: any = {
    select: () => q,
    eq: (column: string, value: unknown) => { filters.push(`eq:${column}=${String(value)}`); return q },
    or: (expr: string) => { filters.push(`or:${expr}`); return q },
    update: (values: unknown) => { op = 'update'; payload = values; return q },
    insert: (values: unknown) => { op = 'insert'; payload = values; return q },
    maybeSingle: async () => resolve(),
    single: async () => resolve(),
    then: (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(resolve()).then(ok, ko),
  }
  return q
}

function client() {
  return {
    auth: { getUser: async () => ({ data: { user: { id: 'auth-1', email: 'admin@tuggi.app' } }, error: null }) },
    from: (table: string) => query('public', table),
    schema: (schema: string) => ({ from: (table: string) => query(schema, table) }),
  }
}

let clientSwitch: typeof import('@/app/api/admin/clients/[clientId]/route-publishing/route')
let userRead: typeof import('@/app/api/admin/users/[userId]/route-publishing/route')

before(async () => {
  mock.module('next/headers', {
    namedExports: { cookies: async () => ({ get: () => undefined, getAll: () => [] }) },
  })
  mock.module('@/lib/core/supabase-client', {
    namedExports: {
      getSupabaseRouteHandler: () => client(),
      getSupabaseService: () => client(),
      getSupabase: () => client(),
    },
  })
  mock.module('@/lib/services/audit-service', {
    namedExports: {
      logAuditEvent: async (input: { action: string; entity: string; entityId: string }) => {
        scenario.audit.push({ action: input.action, entity: input.entity, entityId: input.entityId })
        return true
      },
    },
  })
  clientSwitch = await import('@/app/api/admin/clients/[clientId]/route-publishing/route')
  userRead = await import('@/app/api/admin/users/[userId]/route-publishing/route')
})

beforeEach(() => { scenario = fresh() })

let ip = 0
function request(method: string, body?: unknown): NextRequest {
  // A fresh address per request: the rate limit of the route is per IP and outlives a test.
  ip += 1
  return new Request('http://localhost/api/x', {
    method,
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': `10.0.${Math.floor(ip / 250)}.${ip % 250}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  }) as unknown as NextRequest
}

const clientCtx = { params: Promise.resolve({ clientId: CLIENT_ID }) }
const userCtx = { params: Promise.resolve({ userId: USER_ID }) }

const clientWrites = () => scenario.calls.filter((c) => c.schema === 'partner' && c.table === 'clients' && c.op === 'update')
const profileWrites = () => scenario.calls.filter((c) => c.table === 'profiles' && c.op !== 'select')

// ---------------------------------------------------------------------------
// /api/admin/clients/[clientId]/route-publishing
// ---------------------------------------------------------------------------

test('BR-ROTA-006 item 1: the admin turns the record on and off in partner.clients and gets the value read back', async () => {
  const on = await clientSwitch.PATCH(request('PATCH', { enabled: true }), clientCtx)
  assert.equal(on.status, 200)
  assert.deepEqual(await on.json(), { available: true, can_publish_routes: true })

  const off = await clientSwitch.PATCH(request('PATCH', { enabled: false }), clientCtx)
  assert.equal(off.status, 200)
  assert.deepEqual(await off.json(), { available: true, can_publish_routes: false })

  const writes = clientWrites()
  assert.deepEqual(writes.map((w) => w.args), [{ can_publish_routes: true }, { can_publish_routes: false }])
  assert.ok(writes.every((w) => w.filters.includes(`eq:id=${CLIENT_ID}`)))
  assert.equal(profileWrites().length, 0, 'the profile is a copy only the database writes')
  assert.deepEqual(scenario.audit, [
    { action: 'SET_ROUTE_PUBLISHING', entity: 'CLIENT', entityId: CLIENT_ID },
    { action: 'SET_ROUTE_PUBLISHING', entity: 'CLIENT', entityId: CLIENT_ID },
  ])
})

test('BR-ROTA-006 item 1: GET reads the record', async () => {
  scenario.stored = true
  const res = await clientSwitch.GET(request('GET'), clientCtx)
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { available: true, can_publish_routes: true })
})

test('BR-ROTA-006 item 1: only an admin reaches the switch of the record', async () => {
  for (const role of ['client', 'curator', 'editor']) {
    scenario = fresh()
    scenario.role = role
    const write = await clientSwitch.PATCH(request('PATCH', { enabled: true }), clientCtx)
    assert.ok(write.status === 401 || write.status === 403, `${role} got ${write.status}`)
    const read = await clientSwitch.GET(request('GET'), clientCtx)
    assert.ok(read.status === 401 || read.status === 403, `${role} got ${read.status}`)
    assert.ok(!scenario.calls.some((c) => c.table === 'clients'), `${role} reached partner.clients`)
    assert.equal(scenario.audit.length, 0)
  }
})

test('BR-ROTA-006 item 1: a TGP41 refusal is a visible error, never a success', async () => {
  scenario.clientError = { code: 'TGP41', message: 'account x, value of the partner record false' }
  const res = await clientSwitch.PATCH(request('PATCH', { enabled: true }), clientCtx)
  assert.equal(res.status, 409)
  const body = await res.json()
  assert.equal(body.error.code, 'copy_refused')
  assert.equal(body.can_publish_routes, undefined)
  assert.equal(scenario.audit.length, 0)
})

test('BR-ROTA-006 item 1: any other database error is a 500, never a success', async () => {
  scenario.clientError = { code: '42501', message: 'permission denied' }
  const res = await clientSwitch.PATCH(request('PATCH', { enabled: false }), clientCtx)
  assert.equal(res.status, 500)
  assert.equal((await res.json()).error.code, 'write_failed')
  assert.equal(scenario.audit.length, 0)
})

test('BR-ROTA-006 item 1: when the database keeps the other value the answer is 409 with what it kept', async () => {
  scenario.keeps = false
  const res = await clientSwitch.PATCH(request('PATCH', { enabled: true }), clientCtx)
  assert.equal(res.status, 409)
  const body = await res.json()
  assert.equal(body.error.code, 'not_applied')
  assert.equal(body.can_publish_routes, false)
})

test('#1420: a record that does not exist is a 404, and nothing is audited', async () => {
  scenario.clientFound = false
  const res = await clientSwitch.PATCH(request('PATCH', { enabled: true }), clientCtx)
  assert.equal(res.status, 404)
  assert.equal(scenario.audit.length, 0)
})

test('#1420: enabled must be a boolean and the id a uuid', async () => {
  const bad = await clientSwitch.PATCH(request('PATCH', { enabled: 'yes' }), clientCtx)
  assert.equal(bad.status, 400)
  const badId = await clientSwitch.PATCH(request('PATCH', { enabled: true }), { params: Promise.resolve({ clientId: 'x' }) })
  assert.equal(badId.status, 400)
  assert.equal(clientWrites().length, 0)
})

test('#1420: before the migration the column is absent and the switch is hidden, not an error', async () => {
  scenario.clientError = { code: '42703', message: 'column clients.can_publish_routes does not exist' }
  const res = await clientSwitch.GET(request('GET'), clientCtx)
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { available: false, can_publish_routes: false })
})

// ---------------------------------------------------------------------------
// /api/admin/users/[userId]/route-publishing: read only
// ---------------------------------------------------------------------------

test('BR-ROTA-006 item 1: the user sheet has no write door left', () => {
  assert.equal((userRead as Record<string, unknown>).PATCH, undefined)
  assert.equal((userRead as Record<string, unknown>).PUT, undefined)
  assert.equal((userRead as Record<string, unknown>).POST, undefined)
})

test('BR-ROTA-006 item 1: the user sheet reads the copy and names the place the account is linked to first', async () => {
  scenario.profile = { data: { can_publish_routes: true, client_id: PLACE_ID }, error: null }
  scenario.records = [
    { id: CLIENT_ID, name: 'Criador', owner_user_id: USER_ID },
    { id: PLACE_ID, name: 'Pousada', owner_user_id: null },
  ]
  const res = await userRead.GET(request('GET'), userCtx)
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { available: true, can_publish_routes: true, partner: { id: PLACE_ID, name: 'Pousada' } })
  const or = scenario.calls.find((c) => c.table === 'clients')?.filters.find((f) => f.startsWith('or:'))
  assert.equal(or, `or:owner_user_id.eq.${USER_ID},id.eq.${PLACE_ID}`)
  assert.equal(profileWrites().length + clientWrites().length, 0)
})

test('BR-ROTA-006 item 1: the owner of a record gets that record', async () => {
  scenario.records = [{ id: CLIENT_ID, name: 'Guia', owner_user_id: USER_ID }]
  const res = await userRead.GET(request('GET'), userCtx)
  assert.deepEqual((await res.json()).partner, { id: CLIENT_ID, name: 'Guia' })
})

test('BR-ROTA-006 item 1: an account without a record answers partner null', async () => {
  scenario.profile = { data: { can_publish_routes: false, client_id: null }, error: null }
  const res = await userRead.GET(request('GET'), userCtx)
  assert.deepEqual(await res.json(), { available: true, can_publish_routes: false, partner: null })
})

test('#1420: a failed read of the records is an error, not "no partner"', async () => {
  scenario.clientError = { code: '42501', message: 'permission denied' }
  const res = await userRead.GET(request('GET'), userCtx)
  assert.equal(res.status, 500)
})

test('#1420: only an admin reads the user sheet door', async () => {
  scenario.role = 'curator'
  const res = await userRead.GET(request('GET'), userCtx)
  assert.ok(res.status === 401 || res.status === 403)
  assert.ok(!scenario.calls.some((c) => c.table === 'profiles'))
})
