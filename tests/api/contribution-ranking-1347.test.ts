/**
 * #1347 (epic #1322, phase 3c): the CMS ranking of who contributes, overall and by state, no prize.
 *
 * BR-ROTA-011 item 5: the ranking is of the whole period, from the highest total down; on a tie,
 * whoever reached the total first comes ahead; by state it sums only that state's events; the CMS
 * shows the @, read on display, the points and the level. The order is the database's
 * (`docs/contracts/banco-para-cms.md` Parte 35): the CMS keeps it, never sorts again.
 *
 * Run: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --experimental-test-module-mocks \
 *   --test tests/api/contribution-ranking-1347.test.ts
 */

import { test, before, beforeEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import type { NextRequest } from 'next/server'
import { classifyRankingError, parseSubdivision } from '@/lib/contribution-ranking/contribution-ranking'

const ANA = '11111111-2222-4333-8444-000000000001'
const BIA = '11111111-2222-4333-8444-000000000002'
const CAIO = '11111111-2222-4333-8444-000000000003'

type Kind = 'operator' | 'service'
interface Call { client: Kind; fn: string; args: unknown }
type Answer = { data: unknown; error: { code: string } | null }

interface Scenario {
  role: string
  calls: Call[]
  ranking: (args: Record<string, unknown> | undefined) => Answer
  subdivisions: Answer
}

let scenario: Scenario

// Overall, in the database order: a tie at 25 points, Caio reached it first, so he is ahead of
// Ana even though "ana" < "caio" and Ana's id is the smaller one.
const OVERALL = [
  { rank_position: 1, user_id: BIA, nickname: 'bia', points: 90, level: 3, reached_at: '2026-11-20T10:00:00Z' },
  { rank_position: 2, user_id: CAIO, nickname: 'caio.paraty', points: 25, level: 2, reached_at: '2026-11-02T09:00:00Z' },
  { rank_position: 3, user_id: ANA, nickname: 'ana', points: 25, level: 2, reached_at: '2026-11-05T09:00:00Z' },
]
// In BR-RJ only Ana's events count; her level is still the one of every state.
const RJ = [
  { rank_position: 1, user_id: ANA, nickname: null, points: 15, level: 2, reached_at: '2026-11-05T09:00:00Z' },
]
const STATES = [
  { subdivision_code: 'BR-SP', contributors: 2, points: 100 },
  { subdivision_code: 'BR-RJ', contributors: 1, points: 15 },
]

function fresh(): Scenario {
  return {
    role: 'admin',
    calls: [],
    ranking: (args) => ({ data: args?.p_subdivision_code === 'BR-RJ' ? RJ : args?.p_subdivision_code ? [] : OVERALL, error: null }),
    subdivisions: { data: STATES, error: null },
  }
}

function query(table: string) {
  const resolve = () => {
    if (table === 'cms_users') return { data: { id: 'cms-1', email: 'admin@tuggi.app', role: scenario.role, is_active: true }, error: null }
    return { data: [], error: null }
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const q: any = {
    select: () => q, in: () => q, is: () => q, eq: () => q, limit: () => q,
    maybeSingle: async () => resolve(),
    single: async () => resolve(),
    then: (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(resolve()).then(ok, ko),
  }
  return q
}

function client(kind: Kind) {
  return {
    auth: {
      getUser: async () => ({ data: { user: { id: 'auth-1', email: 'admin@tuggi.app' } }, error: null }),
      getSession: async () => ({ data: { session: { access_token: 'curator-jwt' } }, error: null }),
    },
    from: (table: string) => query(table),
    schema: () => ({
      from: (table: string) => query(table),
      rpc: async (fn: string, args?: Record<string, unknown>) => {
        scenario.calls.push({ client: kind, fn, args })
        if (fn === 'cms_contribution_ranking_v1') return scenario.ranking(args)
        if (fn === 'cms_contribution_subdivisions_v1') return scenario.subdivisions
        return { data: null, error: null }
      },
    }),
  }
}

let route: typeof import('@/app/api/contribution-ranking/route')

before(async () => {
  mock.module('next/headers', {
    namedExports: { cookies: async () => ({ get: () => undefined, getAll: () => [] }) },
  })
  mock.module('@/lib/core/supabase-client', {
    namedExports: {
      getSupabaseRouteHandler: () => client('operator'),
      getSupabaseService: () => client('service'),
      getSupabase: () => client('service'),
    },
  })
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://project.test'
  route = await import('@/app/api/contribution-ranking/route')
})

beforeEach(() => { scenario = fresh() })

let seq = 0
async function get(search = '') {
  seq += 1
  const { NextRequest: Req } = await import('next/server')
  const req = new Req(`http://localhost/api/contribution-ranking${search}`, {
    headers: { 'x-forwarded-for': `10.7.${Math.floor(seq / 250)}.${seq % 250}` },
  }) as unknown as NextRequest
  return route.GET(req, { params: Promise.resolve({}) })
}

const rankingCalls = () => scenario.calls.filter((c) => c.fn === 'cms_contribution_ranking_v1')

// ── the pure part ────────────────────────────────────────────────────────────

test('BR-ROTA-011 item 5 (#1347): the scope is overall when empty, else the ISO 3166-2 code in upper case', () => {
  assert.equal(parseSubdivision(null), null)
  assert.equal(parseSubdivision(''), null)
  assert.equal(parseSubdivision('   '), null)
  assert.equal(parseSubdivision(' br-sp '), 'BR-SP')
  assert.equal(parseSubdivision('PT-11'), 'PT-11')
})

test('#1347: the errors of the RPCs (contract, Parte 35)', () => {
  assert.deepEqual(classifyRankingError('42501'), { status: 403, error: 'not_admin' })
  assert.deepEqual(classifyRankingError('22023'), { status: 400, error: 'invalid_subdivision' })
  assert.deepEqual(classifyRankingError('PGRST202'), { status: 503, error: 'not_available' })
  assert.deepEqual(classifyRankingError('42883'), { status: 503, error: 'not_available' })
  assert.deepEqual(classifyRankingError(undefined), { status: 500, error: 'failed' })
})

// ── the route ────────────────────────────────────────────────────────────────

test('BR-ROTA-011 item 5 (#1347): the overall ranking is read on the curator session, without a scope', async () => {
  const res = await get()
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.subdivision, null)
  assert.deepEqual(rankingCalls(), [{ client: 'operator', fn: 'cms_contribution_ranking_v1', args: undefined }])
  const states = scenario.calls.find((c) => c.fn === 'cms_contribution_subdivisions_v1')!
  assert.equal(states.client, 'operator', 'is_caller_platform_admin reads the curator JWT')
  assert.equal(scenario.calls.filter((c) => c.client === 'service').length, 0, 'the service role reads nothing')
  assert.deepEqual(body.subdivisions, STATES)
})

test('BR-ROTA-011 item 5 (#1347): highest total first and, on a tie, who reached the total first, as the database answers', async () => {
  const { rows } = await (await get()).json()
  assert.deepEqual(rows.map((r: { rank_position: number; nickname: string; points: number }) => [r.rank_position, r.nickname, r.points]), [
    [1, 'bia', 90],
    [2, 'caio.paraty', 25],
    [3, 'ana', 25],
  ])
  assert.ok(rows[1].reached_at < rows[2].reached_at, 'the tie goes to whoever reached 25 first')
})

test('BR-ROTA-011 item 5 (#1347): the ranking of a state sends its code and keeps the level of every state', async () => {
  const res = await get('?subdivision=%20br-rj%20')
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.subdivision, 'BR-RJ')
  assert.deepEqual(rankingCalls().map((c) => c.args), [{ p_subdivision_code: 'BR-RJ' }])
  assert.deepEqual(body.rows.map((r: { user_id: string; points: number; level: number; nickname: string | null }) => [r.user_id, r.points, r.level, r.nickname]), [
    [ANA, 15, 2, null],
  ])
})

test('BR-ROTA-011 item 5 (#1347): a state without events answers an empty ranking, not an error', async () => {
  const res = await get('?subdivision=BR-AM')
  assert.equal(res.status, 200)
  assert.deepEqual((await res.json()).rows, [])
})

test('#1347: only an admin reads, and the RPCs are not called for anyone else', async () => {
  scenario.role = 'editor'
  assert.equal((await get()).status, 403)
  assert.deepEqual(scenario.calls, [])
})

test('#1347: a refusal of the database is the error of the page, with the reason as a code', async () => {
  const cases: Array<[string, number, string]> = [
    ['42501', 403, 'not_admin'],
    ['22023', 400, 'invalid_subdivision'],
    ['PGRST202', 503, 'not_available'],
    ['XX000', 500, 'failed'],
  ]
  for (const [code, status, error] of cases) {
    scenario = fresh()
    scenario.ranking = () => ({ data: null, error: { code } })
    const res = await get('?subdivision=BR')
    assert.equal(res.status, status, code)
    assert.deepEqual(await res.json(), { error }, code)
  }
})

test('#1347: a selector that fails fails the page too, never half a ranking', async () => {
  scenario.subdivisions = { data: null, error: { code: 'PGRST202' } }
  const res = await get()
  assert.equal(res.status, 503)
  assert.deepEqual(await res.json(), { error: 'not_available' })
})
