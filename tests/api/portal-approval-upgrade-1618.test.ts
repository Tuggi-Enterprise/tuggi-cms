/**
 * #1618, BR-B2B-044 item 5: the upgrade from the Presença to the Experiência is the SAME place changing plan.
 * The draft of the upgrade names its origin in `answers.upgrade_of`; the approval reuses the origin's place
 * and never calls `createPrefilledPlace` for it. A new place of the same CNPJ still creates its own
 * (BR-B2B-045 item 11.c: two places of one CNPJ are two places).
 *
 * The database and the POI writes are faked; what runs for real is `approvePortalSubmission`.
 * Run with: npm run test:api
 */

import { test, before, beforeEach, mock } from 'node:test'
import assert from 'node:assert/strict'

const SUB = '11111111-1111-4111-8111-111111111111'
const ORIGIN = '55555555-5555-4555-8555-555555555555'
const POI_ORIGIN = '22222222-2222-4222-8222-222222222222'
const POI_NEW = '66666666-6666-4666-8666-666666666666'
const CLIENT = '33333333-3333-4333-8333-333333333333'
const ACCOUNT = '77777777-7777-4777-8777-777777777777'
const OTHER_ACCOUNT = '88888888-8888-4888-8888-888888888888'
const CMS_OP = '44444444-4444-4444-8444-444444444444'
const NOW = new Date('2026-12-18T12:00:00.000Z')

const ANSWERS = { trade_name: 'Bar do Zé', category: 'bar_cafe', city: 'Búzios', state: 'RJ', district: 'Centro', address_street: 'Rua das Pedras', tax_id: '64539859000156' }

interface World {
  rows: Record<string, Record<string, unknown>>
  calls: string[]
  writes: { id: string; values: Record<string, unknown> }[]
}
let w: World

function reset(sub: Record<string, unknown>, origin: Record<string, unknown> | null) {
  w = { rows: { [SUB]: { id: SUB, status: 'in_review', account_id: ACCOUNT, attraction_id: null, client_id: null, ...sub } }, calls: [], writes: [] }
  if (origin) w.rows[ORIGIN] = { id: ORIGIN, account_id: ACCOUNT, attraction_id: POI_ORIGIN, ...origin }
}

function submissionsTable() {
  let id = ''
  let values: Record<string, unknown> | null = null
  const q: any = {
    select: () => q,
    or: () => q,
    eq: (_c: string, v: string) => {
      id = v
      if (values && 'attraction_id' in values) w.writes.push({ id, values })
      return q
    },
    update: (v: Record<string, unknown>) => {
      values = v
      if ('approval_claimed_at' in v) w.calls.push(v.approval_claimed_at ? 'claim' : 'release')
      return q
    },
    maybeSingle: async () => ({ data: w.rows[id] ?? null, error: null }),
    then: (resolve: (v: unknown) => unknown) =>
      resolve(values && 'approval_claimed_at' in values && values.approval_claimed_at ? { data: [{ id: SUB }], error: null } : { data: null, error: null }),
  }
  return q
}

const one = (data: unknown) => {
  const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data, error: null }) }
  return q
}

const service = {
  schema: () => ({
    from: (t: string) =>
      t === 'place_acceptances' ? one({ id: 'acc', email: 'dono@bardoze.com.br', plan_choice: 'map_and_description' }) : t === 'place_slugs' ? one({ slug: 'bar-do-ze' }) : t === 'clients' ? one({ email: 'dono@bardoze.com.br', name: 'Bar do Zé' }) : submissionsTable(),
    rpc: async (name: string, args: Record<string, unknown>) => {
      if (name === 'place_acceptance_terms_model') return { data: [{ has_commission: true, has_commitment: true }], error: null }
      w.calls.push(`transition:${args.p_to}`)
      return { data: args.p_to, error: null }
    },
  }),
}

const operator: any = { schema: () => ({ from: () => one({ partner_client_id: CLIENT }) }) }

let mod: typeof import('@/lib/services/portal-validation-service')

before(async () => {
  mock.module('@/lib/core/supabase-client', { namedExports: { getSupabaseService: () => service } })
  mock.module('@/lib/services/partner-place-provisioning', {
    namedExports: {
      createPrefilledPlace: async () => (w.calls.push('create_poi'), { status: 'created', attractionId: POI_NEW }),
      applyPlacePrefill: async (id: string) => (w.calls.push(`apply:${id}`), { status: 'created', attractionId: id }),
      applyPrefillDescription: async (id: string) => (w.calls.push(`describe:${id}`), { status: 'created', attractionId: id }),
    },
  })
  mock.module('@/lib/services/partner-proposal-admin-service', {
    namedExports: { findClientByTaxId: async () => null, createPromotedClient: async () => ({ ok: true, clientId: CLIENT, created: true }) },
  })
  mock.module('@/lib/services/client-service', { namedExports: { ClientService: { approveClient: async (...a: unknown[]) => ({ id: a[0] }) } } })
  mod = await import('@/lib/services/portal-validation-service')
})

beforeEach(() => reset({ answers: ANSWERS }, null))

test('BR-B2B-044 item 5 (#1618): the upgrade draft reuses the place of its approved origin and creates none', async () => {
  reset({ answers: { ...ANSWERS, upgrade_of: ORIGIN } }, {})
  const out = await mod.approvePortalSubmission(SUB, operator, 'op', CMS_OP, NOW)
  assert.deepEqual(out, { ok: true, status: 'approved', attractionId: POI_ORIGIN, clientId: CLIENT })
  assert.ok(!w.calls.includes('create_poi'), 'a second place was created')
  assert.ok(w.calls.includes(`apply:${POI_ORIGIN}`) && w.calls.includes(`describe:${POI_ORIGIN}`))
  assert.deepEqual(w.writes, [{ id: SUB, values: { attraction_id: POI_ORIGIN } }], 'the draft keeps the place it approved')
})

test('BR-B2B-045 item 11.c (#1618): a new place of the same CNPJ, with no origin, still creates its own place', async () => {
  const out = await mod.approvePortalSubmission(SUB, operator, 'op', CMS_OP, NOW)
  assert.equal(out.ok && out.attractionId, POI_NEW)
  assert.ok(w.calls.includes('create_poi'))
})

test('BR-B2B-044 item 5 (#1618): an origin still in validation blocks the upgrade, before the claim and with no place created', async () => {
  reset({ answers: { ...ANSWERS, upgrade_of: ORIGIN } }, { attraction_id: null, status: 'in_review' })
  const out = await mod.approvePortalSubmission(SUB, operator, 'op', CMS_OP, NOW)
  assert.deepEqual(out, { ok: false, httpStatus: 409, error: 'upgrade_origin_not_approved' })
  assert.deepEqual(w.calls, [])
})

test('BR-B2B-044 item 5, security (#1618): an origin of another account is refused; the key is a claim, not a fact', async () => {
  reset({ answers: { ...ANSWERS, upgrade_of: ORIGIN } }, { account_id: OTHER_ACCOUNT })
  const out = await mod.approvePortalSubmission(SUB, operator, 'op', CMS_OP, NOW)
  assert.deepEqual(out, { ok: false, httpStatus: 422, error: 'upgrade_origin_invalid' })
  assert.deepEqual(w.calls, [])
})

test('BR-B2B-044 item 5 (#1618): an origin that does not exist, or that is the draft itself, is refused', async () => {
  reset({ answers: { ...ANSWERS, upgrade_of: ORIGIN } }, null)
  assert.equal((await mod.approvePortalSubmission(SUB, operator, 'op', CMS_OP, NOW)).ok, false)
  reset({ answers: { ...ANSWERS, upgrade_of: SUB } }, null)
  const self = await mod.approvePortalSubmission(SUB, operator, 'op', CMS_OP, NOW)
  assert.deepEqual(self, { ok: false, httpStatus: 422, error: 'upgrade_origin_invalid' })
  assert.ok(!w.calls.includes('create_poi'))
})
