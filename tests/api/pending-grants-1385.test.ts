/**
 * The CMS surfaces of #1385: the passes by days and the premium day on the user's record, and the
 * free tier's short on the place's record, with its regenerate.
 *
 * Run with: npm run test:api
 */

import { test, before, beforeEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { NextRequest } from 'next/server'
import { readPendingGrants } from '@/lib/credit/pending-grants'
import { regenerateFreeShort, type FreeShortRow } from '@/lib/poi/free-short-regenerate'

const ROOT = resolve(import.meta.dirname, '../..')
const USER_ID = '11111111-2222-4333-8444-555555555555'

const GRANT = {
  id: 'g1',
  source: 'day_pass',
  product_id: 'tuggi_pass_7d',
  duration_days: 7,
  status: 'pending',
  available_from: '2026-12-10T10:00:00Z',
  activated_at: null,
  created_at: '2026-12-10T10:00:00Z',
}
const ENVELOPE = { user_id: USER_ID, grants: [GRANT], premium_day_available: true }

interface RpcCall {
  client: 'operator' | 'service'
  schema: string
  fn: string
  args: Record<string, unknown>
}
let calls: RpcCall[]
let rpcAnswer: { data?: unknown; error?: { code: string; message: string } }
let logged: string[]

function createClient(kind: 'operator' | 'service') {
  return {
    auth: {
      getUser: async () => ({ data: { user: { id: 'auth-operator-1', email: 'admin@tuggi.app' } }, error: null }),
    },
    schema: (schema: string) => ({
      from: () => {
        const query: any = {
          select: () => query,
          eq: () => query,
          maybeSingle: async () => ({ data: { email: 'admin@tuggi.app', role: 'admin', is_active: true }, error: null }),
        }
        return query
      },
      rpc: async (fn: string, args: Record<string, unknown>) => {
        calls.push({ client: kind, schema, fn, args })
        return rpcAnswer.error ? { data: null, error: rpcAnswer.error } : { data: rpcAnswer.data, error: null }
      },
    }),
  }
}

let route: typeof import('@/app/api/admin/users/[userId]/pending-grants/route')

before(async () => {
  mock.module('next/headers', {
    namedExports: { cookies: async () => ({ get: () => undefined, getAll: () => [] }) },
  })
  mock.module('@/lib/core/supabase-client', {
    namedExports: {
      getSupabaseRouteHandler: () => createClient('operator'),
      getSupabaseService: () => createClient('service'),
      getSupabase: () => createClient('service'),
    },
  })
  mock.module('@/lib/services/audit-service', { namedExports: { logAuditEvent: async () => {} } })
  route = await import('@/app/api/admin/users/[userId]/pending-grants/route')
})

beforeEach(() => {
  calls = []
  rpcAnswer = { data: ENVELOPE }
  logged = []
  console.error = (...args: unknown[]) => {
    logged.push(args.map(String).join(' '))
  }
})

function get(userId: string = USER_ID) {
  const request = new Request(`http://localhost/api/admin/users/${userId}/pending-grants`) as unknown as NextRequest
  return route.GET(request, { params: Promise.resolve({ userId }) })
}

// ---------------------------------------------------------------------------
// BR-MONETIZACAO-095, BR-MONETIZACAO-094 — the route that reads the account's passes
// ---------------------------------------------------------------------------

test('BR-MONETIZACAO-095: the route reads drive.cms_get_user_pending_grants for the user in the path and nothing else', async () => {
  const response = await get()

  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), ENVELOPE)
  assert.equal(calls.length, 1)
  assert.deepEqual(
    { client: calls[0].client, schema: calls[0].schema, fn: calls[0].fn, args: calls[0].args },
    { client: 'service', schema: 'drive', fn: 'cms_get_user_pending_grants', args: { p_user_id: USER_ID } }
  )
})

test('BR-MONETIZACAO-095: personal data is never cached', async () => {
  const response = await get()
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
})

test('a malformed user id is refused before the database is touched', async () => {
  const response = await get('not-a-uuid')
  assert.equal(response.status, 400)
  assert.deepEqual(calls, [])
})

test('42501 from the platform-admin gate is a 403, and the database message never reaches the browser', async () => {
  rpcAnswer = { error: { code: '42501', message: 'forbidden: platform admin required (drive.cms_get_user_pending_grants)' } }
  const response = await get()
  const body = JSON.stringify(await response.json())

  assert.equal(response.status, 403)
  assert.ok(!body.includes('cms_get_user_pending_grants'), 'the routine name leaked')
  assert.deepEqual(logged, ['[pending-grants] read refused: 42501'], 'the log carries the SQLSTATE only')
})

test('an answer that is not the contract shape is a failure, never an empty list', async () => {
  rpcAnswer = { data: { user_id: USER_ID, grants: 'none', premium_day_available: true } }
  const response = await get()
  assert.equal(response.status, 500)
})

test('the route and the section never put the service key or the user id in a browser bundle', () => {
  const section = readFileSync(resolve(ROOT, 'components/admin/credit/PendingGrantsSection.tsx'), 'utf8')
  assert.ok(!/getSupabaseService|SERVICE_ROLE|SECRET_KEY/.test(section))
  const free = readFileSync(resolve(ROOT, 'components/poi-management/FreeShortDescriptions.tsx'), 'utf8')
  assert.ok(!/getSupabaseService|SERVICE_ROLE|SECRET_KEY/.test(free))
})

// ---------------------------------------------------------------------------
// The shape check
// ---------------------------------------------------------------------------

test('BR-MONETIZACAO-094: the premium day row (no product) and a revoked pass are both valid rows', () => {
  const premiumDay = { ...GRANT, id: 'g2', source: 'premium_day', product_id: null, duration_days: 1, status: 'active', activated_at: '2026-12-10T11:00:00Z' }
  const revoked = { ...GRANT, id: 'g3', status: 'revoked' }
  const parsed = readPendingGrants({ ...ENVELOPE, grants: [GRANT, premiumDay, revoked], premium_day_available: false })
  assert.equal(parsed?.grants.length, 3)
  assert.equal(parsed?.premium_day_available, false)
})

test('the shape check refuses what the contract does not describe', () => {
  assert.equal(readPendingGrants(null), null)
  assert.equal(readPendingGrants({ ...ENVELOPE, premium_day_available: 'yes' }), null)
  assert.equal(readPendingGrants({ ...ENVELOPE, grants: [{ ...GRANT, status: 'expired' }] }), null)
  assert.equal(readPendingGrants({ ...ENVELOPE, grants: [{ ...GRANT, source: 'gift' }] }), null)
})

// ---------------------------------------------------------------------------
// BR-CONTEUDO-011 — regenerating the short
// ---------------------------------------------------------------------------

const ROW: FreeShortRow = { id: 'row-1', attraction_id: 'poi-1', language: 'pt-br', gender: 'female' }

function deps(over: Partial<{ removed: number; deleteError: { message: string } | null; fnError: Error | undefined; fnData: unknown }> = {}) {
  const order: string[] = []
  const bodies: Record<string, unknown>[] = []
  return {
    order,
    bodies,
    api: {
      deleteRow: async (id: string) => {
        order.push(`delete:${id}`)
        return { removed: over.removed ?? 1, error: over.deleteError ?? null }
      },
      callFunction: async (name: string, body: Record<string, unknown>) => {
        order.push(`call:${name}`)
        bodies.push(body)
        return { data: over.fnData ?? { success: true, data: { variant: 'short' } }, error: over.fnError }
      },
    },
  }
}

test('BR-CONTEUDO-011: regenerating deletes the row first and then asks for variant short, in the row language and voice', async () => {
  const d = deps()
  const outcome = await regenerateFreeShort(ROW, d.api)

  assert.deepEqual(outcome, { ok: true })
  assert.deepEqual(d.order, ['delete:row-1', 'call:generate-description'])
  assert.deepEqual(d.bodies[0], { poi_id: 'poi-1', language: 'pt-br', gender: 'female', variant: 'short' })
})

test('a DELETE that RLS filtered out (zero rows, no error) stops before the function is called', async () => {
  const d = deps({ removed: 0 })
  const outcome = await regenerateFreeShort(ROW, d.api)

  assert.equal(outcome.ok, false)
  assert.equal(!outcome.ok && outcome.stage, 'delete')
  assert.deepEqual(d.order, ['delete:row-1'], 'the old text would have been served back as "regenerated"')
})

test('a failed delete never reaches the function', async () => {
  const d = deps({ deleteError: { message: 'boom' } })
  const outcome = await regenerateFreeShort(ROW, d.api)

  assert.equal(!outcome.ok && outcome.stage, 'delete')
  assert.deepEqual(d.order, ['delete:row-1'])
})

test('a function that answers variant null or an error is a generate failure, not success', async () => {
  const empty = await regenerateFreeShort(ROW, deps({ fnData: { success: true, data: { variant: null } } }).api)
  assert.equal(!empty.ok && empty.stage, 'generate')

  const failed = await regenerateFreeShort(ROW, deps({ fnError: new Error('503') }).api)
  assert.equal(!failed.ok && failed.stage, 'generate')
})

test('an unknown voice is not sent: the server decides the default', async () => {
  const d = deps()
  await regenerateFreeShort({ ...ROW, gender: 'other' }, d.api)
  assert.ok(!('gender' in d.bodies[0]))
})

// ---------------------------------------------------------------------------
// i18n: the three locales carry the same keys, so the surface never prints a bare key
// ---------------------------------------------------------------------------

function keysOf(node: unknown, prefix = ''): string[] {
  if (!node || typeof node !== 'object') return [prefix]
  return Object.entries(node as Record<string, unknown>).flatMap(([k, v]) => keysOf(v, prefix ? `${prefix}.${k}` : k))
}

test('#1385: pending and FreeShortDescriptions have the same keys in pt, en and es', () => {
  const load = (l: string) => JSON.parse(readFileSync(resolve(ROOT, `messages/${l}.json`), 'utf8'))
  const pick = (m: any) => ({ pending: m.Pages.AppUsers.credit.pending, free: m.Modals.FreeShortDescriptions })
  const pt = keysOf(pick(load('pt'))).sort()
  assert.ok(pt.length > 30)
  assert.deepEqual(keysOf(pick(load('en'))).sort(), pt)
  assert.deepEqual(keysOf(pick(load('es'))).sort(), pt)
})
