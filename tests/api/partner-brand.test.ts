/**
 * #1257 (epic #1248): the CMS doors of the Tuggi do parceiro. Contract
 * `docs/contracts/tuggi-do-parceiro.md` §3 and §5.
 *
 * Pinned here: admin only, and nothing touches the database before the gate; the logo queue reads
 * the pending rows and signs them from the private bucket `partner-logos`; a refusal without a
 * reason never reaches the database; `TGB71` comes back as `logo_not_pending` (409) with a sentence
 * in the three CMS languages; the decision names the session's user as `p_actor`, never the body's;
 * the pilot is written as the two columns together, the end after the start; a price is the amount
 * and the currency together; the settings carry the term and only the three switches of this
 * product. Nothing here calls production: every database call is a fake.
 *
 * Run with: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --experimental-test-module-mocks --test tests/api/partner-brand.test.ts
 */

import { test, before, beforeEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import sharp from 'sharp'
import { createTranslator } from 'next-intl'
import type { NextRequest } from 'next/server'

const CLIENT_ID = 'cccccccc-1111-4222-8333-444444444444'
const LOGO = `${CLIENT_ID}/dddddddd-1111-4222-8333-444444444444.png`
const APPROVED = `${CLIENT_ID}/eeeeeeee-1111-4222-8333-444444444444.png`
const SESSION_UID = 'uid-1'

interface Op {
  schema: string
  table?: string
  rpc?: string
  op: 'select' | 'insert' | 'update' | 'upsert' | 'rpc'
  payload?: unknown
  options?: unknown
  filters: [string, string, unknown][]
}

interface Answer {
  data?: unknown
  error?: { code: string; message: string } | null
}

let role: string | null
let ops: Op[]
let signed: { bucket: string; paths: string[]; ttl: number }[]
let uploads: { bucket: string; path: string; bytes: Uint8Array; options: unknown }[]
let removed: string[][]
let respond: (op: Op) => Answer

function defaultAnswer(op: Op): Answer {
  if (op.table === 'partner_brands' && op.op === 'select' && op.filters.some(([, c]) => c === 'logo_status')) {
    return {
      data: [
        { client_id: CLIENT_ID, logo_path: LOGO, logo_submitted_at: '2026-11-24T12:00:00Z', approved_logo_path: APPROVED, client: { name: 'Hotel Mar' } },
      ],
    }
  }
  if (op.table === 'partner_brands' && op.op === 'upsert') {
    const p = op.payload as Record<string, unknown>
    return { data: { pilot_starts_at: p.pilot_starts_at, pilot_ends_at: p.pilot_ends_at } }
  }
  if (op.table === 'gift_day_packages' && op.op === 'update') return { data: { days: 7, ...(op.payload as object) } }
  if (op.table === 'gift_day_packages') return { data: [{ days: 1, price_cents: null, price_currency: null }] }
  if (op.rpc === 'cms_decide_partner_logo') return { data: { logo_path: LOGO, logo_status: 'approved' } }
  if (op.rpc === 'reward_settings_map') return { data: { 'partner_brand.days': 30, 'welcome.minutes': 60 } }
  if (op.rpc === 'cms_get_trip_settings') {
    return {
      data: {
        switches: [
          { key: 'trip_reminder.enabled', is_on: true },
          { key: 'partner.gift_android_enabled', is_on: true, updated_at: null },
          { key: 'partner.brand_color_enabled', is_on: false, updated_at: null },
          { key: 'partner.gift_ios_enabled', is_on: true, updated_at: null },
        ],
        secrets: [{ name: 'whatsapp_token', last4: '1234' }],
      },
    }
  }
  return { data: null }
}

function query(schema: string, table: string) {
  const op: Op = { schema, table, op: 'select', filters: [] }
  let recorded = false
  const finish = () => {
    if (table === 'cms_users') {
      return { data: role ? { id: 'cms-1', email: 'admin@tuggi.app', role, is_active: true } : null, error: null }
    }
    if (!recorded && table !== 'audit_logs') {
      ops.push(op)
      recorded = true
    }
    const a = respond(op)
    return { data: a.data ?? null, error: a.error ?? null }
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const q: any = {
    select: () => q,
    insert: (payload: unknown) => ((op.op = 'insert'), (op.payload = payload), q),
    update: (payload: unknown) => ((op.op = 'update'), (op.payload = payload), q),
    upsert: (payload: unknown, options: unknown) => ((op.op = 'upsert'), (op.payload = payload), (op.options = options), q),
    eq: (c: string, v: unknown) => (op.filters.push(['eq', c, v]), q),
    order: () => q,
    limit: () => q,
    single: async () => finish(),
    maybeSingle: async () => finish(),
    then: (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) => Promise.resolve(finish()).then(ok, ko),
  }
  return q
}

function client() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const c: any = {
    auth: {
      getUser: async () =>
        role === null
          ? { data: { user: null }, error: { message: 'no session' } }
          : { data: { user: { id: SESSION_UID, email: 'admin@tuggi.app' } }, error: null },
    },
    schema: (schema: string) => ({
      from: (table: string) => query(schema, table),
      rpc: async (name: string, args?: unknown) => {
        const op: Op = { schema, rpc: name, op: 'rpc', payload: args, filters: [] }
        ops.push(op)
        const a = respond(op)
        return { data: a.data ?? null, error: a.error ?? null }
      },
    }),
    storage: {
      from: (bucket: string) => ({
        createSignedUrls: async (paths: string[], ttl: number) => {
          signed.push({ bucket, paths, ttl })
          return { data: paths.map((path) => ({ path, signedUrl: `https://example.supabase.co/sign/${path}?token=t` })), error: null }
        },
        upload: async (path: string, bytes: Uint8Array, options: unknown) => {
          uploads.push({ bucket, path, bytes, options })
          return { data: { path }, error: null }
        },
        remove: async (paths: string[]) => {
          removed.push(paths)
          return { data: [], error: null }
        },
        getPublicUrl: () => {
          throw new Error('the partner-logos bucket is private: getPublicUrl must not be used')
        },
      }),
    },
  }
  return c
}

/* eslint-disable @typescript-eslint/no-explicit-any */
let logosRoute: any
let settingsRoute: any
let packagesRoute: any
let brandRoute: any
let logoRoute: any
let giftRoute: any
let colorRoute: any
let lib: any
/* eslint-enable @typescript-eslint/no-explicit-any */

const root = resolve(import.meta.dirname, '../..')
const messages = Object.fromEntries(
  ['pt', 'en', 'es'].map((l) => [l, JSON.parse(readFileSync(resolve(root, `messages/${l}.json`), 'utf8'))])
)
const tPt = createTranslator({ locale: 'pt', messages: messages.pt, namespace: 'PartnerBrand' })

before(async () => {
  mock.module('next/headers', { namedExports: { cookies: async () => ({ get: () => undefined, getAll: () => [] }) } })
  mock.module('@/lib/core/supabase-client', {
    namedExports: {
      getSupabaseRouteHandler: () => client(),
      getSupabaseService: () => client(),
      getSupabase: () => client(),
    },
  })
  logosRoute = await import('@/app/api/admin/partner-brand/logos/route')
  settingsRoute = await import('@/app/api/admin/partner-brand/settings/route')
  packagesRoute = await import('@/app/api/admin/partner-brand/packages/route')
  brandRoute = await import('@/app/api/admin/clients/[clientId]/brand/route')
  logoRoute = await import('@/app/api/admin/clients/[clientId]/brand/logo/route')
  giftRoute = await import('@/app/api/admin/clients/[clientId]/brand/gift-days/route')
  colorRoute = await import('@/app/api/admin/clients/[clientId]/brand/color/route')
  lib = await import('@/lib/partner-brand/brand')
})

beforeEach(() => {
  role = 'admin'
  ops = []
  signed = []
  uploads = []
  removed = []
  respond = defaultAnswer
})

const json = (method: string, body?: unknown) =>
  new Request('http://localhost/api/admin/partner-brand', {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }) as unknown as NextRequest
const noCtx = { params: Promise.resolve({}) }
const clientCtx = { params: Promise.resolve({ clientId: CLIENT_ID }) }

// A real 1x1 PNG: the route decodes the file, so a signature with junk behind it is refused.
const PNG = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'))
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const startsWithPng = (b: Uint8Array) => PNG_SIGNATURE.every((v, i) => b[i] === v)
const upload = (bytes: Uint8Array, name = 'logo.png') => {
  const form = new FormData()
  form.append('file', new Blob([bytes as BlobPart], { type: 'image/png' }), name)
  return new Request('http://localhost/api/admin/clients/x/brand/logo', { method: 'POST', body: form }) as unknown as NextRequest
}

const APPROVE = { client_id: CLIENT_ID, logo_path: LOGO, approve: true }
const PILOT = { pilot_starts_at: '2026-12-01T03:00:00.000Z', pilot_ends_at: '2027-03-01T03:00:00.000Z' }

// ─── Gate ────────────────────────────────────────────────────────────────────────────────────

test('#1257: without a CMS admin session every partner brand door refuses, and nothing touches the database', async () => {
  const calls = async () => [
    await logosRoute.GET(json('GET'), noCtx),
    await logosRoute.POST(json('POST', APPROVE), noCtx),
    await settingsRoute.GET(json('GET'), noCtx),
    await packagesRoute.PATCH(json('PATCH', { days: 7, price_cents: 4990, price_currency: 'BRL' }), noCtx),
    await brandRoute.GET(json('GET'), clientCtx),
    await brandRoute.PATCH(json('PATCH', PILOT), clientCtx),
    await logoRoute.POST(upload(PNG), clientCtx),
    await giftRoute.PATCH(json('PATCH', { gift_days: 3 }), clientCtx),
    await colorRoute.PATCH(json('PATCH', { color: '#112233' }), clientCtx),
  ]
  for (const r of ['editor', 'viewer', 'client']) {
    role = r
    for (const res of await calls()) assert.equal(res.status, 403, r)
  }
  role = null
  for (const res of await calls()) assert.equal(res.status, 401)
  assert.deepEqual(ops, [])
  assert.deepEqual(signed, [])
  assert.deepEqual(uploads, [])
})

// ─── Logo ────────────────────────────────────────────────────────────────────────────────────

test('#1257 BR-B2B-070: the queue reads the pending logos, oldest first, and signs each file from the private bucket', async () => {
  const res = await logosRoute.GET(json('GET'), noCtx)
  assert.equal(res.status, 200)
  const [read] = ops
  assert.equal(read.schema, 'partner')
  assert.equal(read.table, 'partner_brands')
  assert.deepEqual(read.filters, [['eq', 'logo_status', 'pending']])
  assert.equal(signed.length, 1)
  assert.equal(signed[0].bucket, 'partner-logos')
  assert.deepEqual(signed[0].paths.sort(), [APPROVED, LOGO].sort())
  assert.ok(signed[0].ttl > 0 && signed[0].ttl <= 3600)
  const { logos } = await res.json()
  assert.equal(logos[0].client_name, 'Hotel Mar')
  assert.match(logos[0].logo_url, /token=/)
  assert.match(logos[0].approved_logo_url, /token=/)
})

test('#1257 BR-B2B-070: a refusal without a reason never reaches the database, and the sentence says why', async () => {
  for (const reason of [undefined, null, '', '   ']) {
    const res = await logosRoute.POST(json('POST', { ...APPROVE, approve: false, reason }), noCtx)
    assert.equal(res.status, 400, String(reason))
    assert.deepEqual((await res.json()).error, { code: 'reason_required' })
  }
  const long = await logosRoute.POST(json('POST', { ...APPROVE, approve: false, reason: 'x'.repeat(lib.LOGO_REASON_MAX + 1) }), noCtx)
  assert.deepEqual((await long.json()).error, { code: 'reason_too_long' })
  assert.deepEqual(ops, [])
  assert.equal(tPt('errors.reason_required'), 'Escreva o motivo da recusa: o parceiro lê no portal.')
})

test('#1257: a decision on a file outside the partner folder, or with a bad client, never reaches the database', async () => {
  const bad = [
    { ...APPROVE, client_id: 'not-a-uuid' },
    { ...APPROVE, logo_path: 'ffffffff-1111-4222-8333-444444444444/dddddddd-1111-4222-8333-444444444444.png' },
    { ...APPROVE, logo_path: `${CLIENT_ID}/logo.svg` },
    { ...APPROVE, logo_path: `${CLIENT_ID}/../x/dddddddd-1111-4222-8333-444444444444.png` },
    { ...APPROVE, approve: 'yes' },
  ]
  for (const body of bad) assert.equal((await logosRoute.POST(json('POST', body), noCtx)).status, 400, JSON.stringify(body))
  assert.deepEqual(ops, [])
})

test('#1257 BR-B2B-070: approving calls cms_decide_partner_logo with the session user as p_actor, never the body actor', async () => {
  const res = await logosRoute.POST(json('POST', { ...APPROVE, p_actor: 'ffffffff-1111-4222-8333-444444444444' }), noCtx)
  assert.equal(res.status, 200)
  const [call] = ops
  assert.equal(call.schema, 'partner')
  assert.equal(call.rpc, 'cms_decide_partner_logo')
  assert.deepEqual(call.payload, { p_client_id: CLIENT_ID, p_logo_path: LOGO, p_approve: true, p_reason: null, p_actor: SESSION_UID })

  ops = []
  await logosRoute.POST(json('POST', { ...APPROVE, approve: false, reason: '  O logo está cortado.  ' }), noCtx)
  assert.deepEqual(ops[0].payload, { p_client_id: CLIENT_ID, p_logo_path: LOGO, p_approve: false, p_reason: 'O logo está cortado.', p_actor: SESSION_UID })
})

test('#1257 BR-B2B-070: TGB71 (the file is not the pending one any more) comes back as logo_not_pending, 409, in the three languages', async () => {
  respond = (op) => (op.rpc === 'cms_decide_partner_logo' ? { error: { code: 'TGB71', message: 'not pending' } } : defaultAnswer(op))
  const res = await logosRoute.POST(json('POST', APPROVE), noCtx)
  assert.equal(res.status, 409)
  assert.deepEqual((await res.json()).error, { code: 'logo_not_pending' })
  assert.match(tPt('errors.logo_not_pending'), /chegou outro, ou alguém já decidiu/)
  for (const l of ['en', 'es']) assert.ok(messages[l].PartnerBrand.errors.logo_not_pending, l)
})

// ─── Pilot ───────────────────────────────────────────────────────────────────────────────────

test('#1257 BR-B2B-070: a pilot whose end is not after its start, or with one date only, never reaches the database', async () => {
  const cases: [Record<string, unknown>, string][] = [
    [{ pilot_starts_at: PILOT.pilot_ends_at, pilot_ends_at: PILOT.pilot_starts_at }, 'pilot_window'],
    [{ pilot_starts_at: PILOT.pilot_starts_at, pilot_ends_at: PILOT.pilot_starts_at }, 'pilot_window'],
    [{ pilot_starts_at: PILOT.pilot_starts_at, pilot_ends_at: null }, 'pilot_incomplete'],
    [{ pilot_starts_at: '', pilot_ends_at: PILOT.pilot_ends_at }, 'pilot_incomplete'],
    [{ pilot_starts_at: 'amanhã', pilot_ends_at: PILOT.pilot_ends_at }, 'invalid_date'],
  ]
  for (const [body, code] of cases) {
    const res = await brandRoute.PATCH(json('PATCH', body), clientCtx)
    assert.equal(res.status, 400, code)
    assert.deepEqual((await res.json()).error, { code })
  }
  assert.deepEqual(ops, [])
  assert.equal(tPt('errors.pilot_window'), 'O fim do piloto precisa vir depois do início.')
})

test('#1257 BR-B2B-070: the pilot is an upsert on client_id that writes the two pilot columns only', async () => {
  const res = await brandRoute.PATCH(json('PATCH', { ...PILOT, wifi_password: 'x', logo_status: 'approved' }), clientCtx)
  assert.equal(res.status, 200)
  const [write] = ops
  assert.equal(write.schema, 'partner')
  assert.equal(write.table, 'partner_brands')
  assert.equal(write.op, 'upsert')
  assert.deepEqual(write.payload, { client_id: CLIENT_ID, ...PILOT })
  assert.deepEqual(write.options, { onConflict: 'client_id' })

  // Clearing both is the partner leaving the product (item 9), and is allowed.
  ops = []
  assert.equal((await brandRoute.PATCH(json('PATCH', { pilot_starts_at: null, pilot_ends_at: null }), clientCtx)).status, 200)
  assert.deepEqual(ops[0].payload, { client_id: CLIENT_ID, pilot_starts_at: null, pilot_ends_at: null })

  // A client that does not exist is the foreign key, a 404.
  respond = (op) => (op.op === 'upsert' ? { error: { code: '23503', message: 'fk' } } : defaultAnswer(op))
  const missing = await brandRoute.PATCH(json('PATCH', PILOT), clientCtx)
  assert.equal(missing.status, 404)
  assert.deepEqual((await missing.json()).error, { code: 'client_not_found' })
})

test('#1257: the brand of the record never selects the Wi-Fi, and an empty record answers an empty brand', async () => {
  const res = await brandRoute.GET(json('GET'), clientCtx)
  assert.equal(res.status, 200)
  const { brand } = await res.json()
  assert.equal(brand.client_id, CLIENT_ID)
  assert.equal(brand.pilot_starts_at, null)
  assert.equal(brand.logo_status, null)
  assert.equal('wifi_password' in brand, false)
  assert.equal((await brandRoute.GET(json('GET'), { params: Promise.resolve({ clientId: 'x' }) })).status, 400)
})

// ─── Packages ────────────────────────────────────────────────────────────────────────────────

test('#1257 BR-B2B-070: a currency without an amount, or an amount without a currency, never reaches the database', async () => {
  const cases: [Record<string, unknown>, string][] = [
    [{ days: 7, price_cents: null, price_currency: 'BRL' }, 'price_incomplete'],
    [{ days: 7, price_currency: 'BRL' }, 'price_incomplete'],
    [{ days: 7, price_cents: 4990, price_currency: null }, 'price_incomplete'],
    [{ days: 7, price_cents: 4990, price_currency: '  ' }, 'price_incomplete'],
    [{ days: 7, price_cents: -1, price_currency: 'BRL' }, 'invalid_price'],
    [{ days: 7, price_cents: 49.9, price_currency: 'BRL' }, 'invalid_price'],
    [{ days: 7, price_cents: 4990, price_currency: 'REAIS' }, 'invalid_currency'],
    [{ days: 0, price_cents: 4990, price_currency: 'BRL' }, 'invalid_package'],
  ]
  for (const [body, code] of cases) {
    const res = await packagesRoute.PATCH(json('PATCH', body), noCtx)
    assert.equal(res.status, 400, JSON.stringify(body))
    assert.deepEqual((await res.json()).error, { code }, JSON.stringify(body))
  }
  assert.deepEqual(ops, [])
  assert.match(tPt('errors.price_incomplete'), /Preço e moeda vão juntos/)
})

test('#1257 BR-B2B-070: a price is written to the package with the currency in uppercase, and clearing writes both empty', async () => {
  assert.equal((await packagesRoute.PATCH(json('PATCH', { days: 7, price_cents: 4990, price_currency: 'brl' }), noCtx)).status, 200)
  assert.equal(ops[0].table, 'gift_day_packages')
  assert.deepEqual(ops[0].payload, { price_cents: 4990, price_currency: 'BRL' })
  assert.deepEqual(ops[0].filters, [['eq', 'days', 7]])

  ops = []
  assert.equal((await packagesRoute.PATCH(json('PATCH', { days: 7, price_cents: null, price_currency: null }), noCtx)).status, 200)
  assert.deepEqual(ops[0].payload, { price_cents: null, price_currency: null })

  respond = (op) => (op.table === 'gift_day_packages' ? { data: null } : defaultAnswer(op))
  assert.equal((await packagesRoute.PATCH(json('PATCH', { days: 4, price_cents: null, price_currency: null }), noCtx)).status, 404)
})

test('#1257: the money field reads the pt-BR comma and the dot, and refuses more than two decimals', () => {
  assert.equal(lib.parseMoneyInput('49,90'), 4990)
  assert.equal(lib.parseMoneyInput('49.9'), 4990)
  assert.equal(lib.parseMoneyInput(' 49 '), 4900)
  assert.equal(lib.parseMoneyInput(''), null)
  assert.ok(Number.isNaN(lib.parseMoneyInput('49,999')))
  assert.ok(Number.isNaN(lib.parseMoneyInput('R$ 49')))
  assert.equal(lib.formatMoneyInput(4990), '49,90')
  assert.equal(lib.formatMoneyInput(5), '0,05')
  assert.equal(lib.formatMoneyInput(null), '')
})

// ─── Settings ────────────────────────────────────────────────────────────────────────────────

test('#1257 BR-B2B-070: the settings carry the brand term from the database and only the three switches of this product', async () => {
  const res = await settingsRoute.GET(json('GET'), noCtx)
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.term_days, 30)
  assert.deepEqual(
    body.switches.map((s: { key: string; is_on: boolean }) => [s.key, s.is_on]),
    [
      ['partner.brand_color_enabled', false],
      ['partner.gift_ios_enabled', true],
      ['partner.gift_android_enabled', true],
    ]
  )
  assert.equal('secrets' in body, false)
  assert.deepEqual(body.packages, [{ days: 1, price_cents: null, price_currency: null }])
  // The term is the database's (item 7: no literal number in the code).
  assert.equal(lib.BRAND_TERM_KEY, 'partner_brand.days')
})

test('#1257 BR-IDIOMA-001: every refusal code and every switch has a sentence in pt, en and es, and the three namespaces have the same keys', () => {
  const keys = (o: unknown, p = ''): string[] =>
    o && typeof o === 'object' ? Object.entries(o).flatMap(([k, v]) => keys(v, p ? `${p}.${k}` : k)) : [p]
  const pt = keys(messages.pt.PartnerBrand).sort()
  for (const l of ['en', 'es']) assert.deepEqual(keys(messages[l].PartnerBrand).sort(), pt, l)
  for (const c of lib.PARTNER_BRAND_ERROR_CODES) assert.ok(pt.includes(`errors.${c}`), c)
  for (const k of lib.PARTNER_SWITCH_KEYS) assert.ok(pt.includes(`switches.items.${lib.switchId(k)}.label`), k)
  for (const l of ['pt', 'en', 'es']) {
    assert.ok(messages[l].Navigation.partner_brand, l)
    assert.ok(messages[l].Clients.editor.tabs.brand, l)
  }
})

// ─── #1620: logo and gift days sent by the admin ─────────────────────────────────────────────

test('#1620 BR-B2B-070 item 2, BR-B2B-062 item 4.c: the admin logo goes to a new file of the partner folder and the row is approved in the admin name, pilot and Wi-Fi untouched', async () => {
  const res = await logoRoute.POST(upload(PNG), clientCtx)
  assert.equal(res.status, 200)
  assert.equal(uploads.length, 1)
  assert.equal(uploads[0].bucket, 'partner-logos')
  assert.ok(lib.isPartnerLogoPath(CLIENT_ID, uploads[0].path), uploads[0].path)
  assert.deepEqual(uploads[0].options, { contentType: 'image/png', upsert: false })
  const write = ops.find((o) => o.table === 'partner_brands' && o.op === 'upsert')
  assert.deepEqual(write?.options, { onConflict: 'client_id' })
  const p = write?.payload as Record<string, unknown>
  assert.equal(p.client_id, CLIENT_ID)
  assert.equal(p.logo_path, uploads[0].path)
  assert.equal(p.approved_logo_path, uploads[0].path)
  assert.equal(p.logo_status, 'approved')
  assert.equal(p.logo_decided_by, SESSION_UID)
  assert.equal(p.logo_rejection_reason, null)
  assert.ok(p.logo_submitted_at && p.logo_submitted_at === p.logo_use_accepted_at && p.logo_use_accepted_at === p.logo_decided_at)
  for (const k of ['pilot_starts_at', 'pilot_ends_at', 'gift_days', 'wifi_ssid', 'wifi_password']) assert.equal(k in p, false, k)
})

test('#1620 BR-B2B-070 item 2: not a PNG by the bytes, empty or over 2 MB never reaches the bucket nor the database', async () => {
  const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')
  assert.deepEqual((await (await logoRoute.POST(upload(svg, 'logo.png'), clientCtx)).json()).error, { code: 'logo_invalid_type' })
  const big = new Uint8Array(lib.LOGO_MAX_BYTES + 1)
  big.set(PNG)
  const tooBig = await logoRoute.POST(upload(big), clientCtx)
  assert.equal(tooBig.status, 413)
  assert.deepEqual((await tooBig.json()).error, { code: 'logo_too_large' })
  assert.deepEqual((await (await logoRoute.POST(upload(new Uint8Array()), clientCtx)).json()).error, { code: 'logo_missing' })
  const bad = await logoRoute.POST(upload(PNG), { params: Promise.resolve({ clientId: 'nope' }) })
  assert.deepEqual((await bad.json()).error, { code: 'invalid_client' })
  assert.deepEqual(uploads, [])
  assert.deepEqual(ops, [])
})

test('#1620 BR-B2B-070 item 2: a valid JPG is accepted and goes to the bucket as PNG, under a .png path', async () => {
  const jpg = new Uint8Array(await sharp({ create: { width: 8, height: 8, channels: 3, background: '#cc3300' } }).jpeg().toBuffer())
  assert.equal(lib.isJpegBytes(jpg), true)
  const res = await logoRoute.POST(upload(jpg, 'logo.jpg'), clientCtx)
  assert.equal(res.status, 200)
  assert.equal(uploads.length, 1)
  assert.equal(startsWithPng(uploads[0].bytes), true)
  assert.ok(uploads[0].path.endsWith('.png') && lib.isPartnerLogoPath(CLIENT_ID, uploads[0].path), uploads[0].path)
  assert.deepEqual(uploads[0].options, { contentType: 'image/png', upsert: false })
})

test('#1620 BR-B2B-070 item 2: a corrupted JPG or PNG is refused and the bucket is not touched', async () => {
  const jpg = new Uint8Array(await sharp({ create: { width: 64, height: 64, channels: 3, background: '#003399' } }).jpeg().toBuffer())
  const cut = jpg.slice(0, Math.floor(jpg.length / 2))
  assert.deepEqual((await (await logoRoute.POST(upload(cut, 'logo.jpg'), clientCtx)).json()).error, { code: 'logo_invalid_type' })
  const onlyMagic = new Uint8Array([0xff, 0xd8, 0xff, 0, 0, 0, 0])
  assert.deepEqual((await (await logoRoute.POST(upload(onlyMagic, 'logo.jpg'), clientCtx)).json()).error, { code: 'logo_invalid_type' })
  const junkPng = new Uint8Array([...PNG_SIGNATURE, 1, 2, 3])
  assert.deepEqual((await (await logoRoute.POST(upload(junkPng), clientCtx)).json()).error, { code: 'logo_invalid_type' })
  assert.deepEqual(uploads, [])
  assert.deepEqual(ops, [])
})

test('#1620 BR-B2B-070 item 2: a PNG with extra bytes at the end leaves clean', async () => {
  const tail = new TextEncoder().encode('<script>polyglot</script>')
  const dirty = new Uint8Array(PNG.length + tail.length)
  dirty.set(PNG)
  dirty.set(tail, PNG.length)
  const res = await logoRoute.POST(upload(dirty), clientCtx)
  assert.equal(res.status, 200)
  const sent = uploads[0].bytes
  assert.equal(startsWithPng(sent), true)
  assert.equal(Buffer.from(sent).includes(Buffer.from('polyglot')), false)
})

test('#1620: when the row is refused the new file is removed from the bucket, and the client that does not exist is 404', async () => {
  respond = (op) => (op.table === 'partner_brands' && op.op === 'upsert' ? { error: { code: '23503', message: 'fk' } } : defaultAnswer(op))
  const res = await logoRoute.POST(upload(PNG), clientCtx)
  assert.equal(res.status, 404)
  assert.deepEqual(removed, [[uploads[0].path]])
})

test('#1620 BR-B2B-071 item 1: gift days are one of the packages of the database or none, and only that column is written', async () => {
  respond = (op) => {
    if (op.table === 'gift_day_packages') return { data: [{ days: 1 }, { days: 3 }, { days: 5 }] }
    if (op.table === 'partner_brands' && op.op === 'upsert') return { data: { gift_days: (op.payload as { gift_days: number | null }).gift_days } }
    return defaultAnswer(op)
  }
  const ok = await giftRoute.PATCH(json('PATCH', { gift_days: 3 }), clientCtx)
  assert.deepEqual(await ok.json(), { gift_days: 3 })
  const write = ops.find((o) => o.table === 'partner_brands' && o.op === 'upsert')
  assert.deepEqual(write?.payload, { client_id: CLIENT_ID, gift_days: 3 })

  ops = []
  const none = await giftRoute.PATCH(json('PATCH', { gift_days: null }), clientCtx)
  assert.deepEqual(await none.json(), { gift_days: null })
  assert.deepEqual(ops.find((o) => o.op === 'upsert')?.payload, { client_id: CLIENT_ID, gift_days: null })

  ops = []
  for (const body of [{ gift_days: 4 }, { gift_days: 0 }, { gift_days: '3' }, { gift_days: 2.5 }, { gift_days: 3 * 100000 }]) {
    const res = await giftRoute.PATCH(json('PATCH', body), clientCtx)
    assert.equal(res.status, 400, JSON.stringify(body))
    assert.deepEqual((await res.json()).error, { code: 'invalid_package' })
  }
  assert.equal(ops.some((o) => o.op === 'upsert'), false)
})

test('#1620: the brand read also carries the packages of the database for the select', async () => {
  const res = await brandRoute.GET(json('GET'), clientCtx)
  assert.deepEqual((await res.json()).packages, [{ days: 1, price_cents: null, price_currency: null }])
})

// ─── Brand color (#1620) ─────────────────────────────────────────────────────────────────────

const COLOR_OK = { brand_color: '#112233', brand_ink: '#FFFFFF', brand_color_refusal: null }
const colorRpc = () => ops.filter((o) => o.rpc === 'cms_set_partner_brand_color')

test('#1620 BR-B2B-070 item 2 DS-MARCA-002: the color goes by the function with the session user as actor, and the route does not audit twice', async () => {
  respond = (op) => (op.rpc === 'cms_set_partner_brand_color' ? { data: [COLOR_OK] } : defaultAnswer(op))
  const res = await colorRoute.PATCH(json('PATCH', { color: '#112233', p_actor: 'someone-else' }), clientCtx)
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), COLOR_OK)
  assert.deepEqual(colorRpc().map((o) => [o.schema, o.payload]), [['partner', { p_client_id: CLIENT_ID, p_color: '#112233', p_actor: SESSION_UID }]])
  assert.equal(ops.some((o) => o.table === 'audit_logs'), false)

  ops = []
  const cleared = await colorRoute.PATCH(json('PATCH', { color: null }), clientCtx)
  assert.equal(cleared.status, 200)
  assert.deepEqual((colorRpc()[0].payload as { p_color: unknown }).p_color, null)
})

test('#1620 DS-MARCA-002: a refused color comes back 200 with the reason, and the ink is the database\'s', async () => {
  respond = (op) =>
    op.rpc === 'cms_set_partner_brand_color' ? { data: [{ brand_color: '#777777', brand_ink: null, brand_color_refusal: 'contrast' }] } : defaultAnswer(op)
  const res = await colorRoute.PATCH(json('PATCH', { color: '#777777' }), clientCtx)
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { brand_color: '#777777', brand_ink: null, brand_color_refusal: 'contrast' })
})

test('#1620: a bad color never reaches the database (422), TGP22 from the function is 422, an unknown client is 404', async () => {
  for (const body of [{ color: 'red' }, { color: '#12345' }, { color: '#GG0000' }, { color: 5 }]) {
    const res = await colorRoute.PATCH(json('PATCH', body), clientCtx)
    assert.equal(res.status, 422, JSON.stringify(body))
    assert.deepEqual((await res.json()).error, { code: 'invalid_color' })
  }
  assert.equal((await colorRoute.PATCH(json('PATCH', {}), clientCtx)).status, 400)
  assert.equal(colorRpc().length, 0)

  respond = (op) => (op.rpc ? { error: { code: 'TGP22', message: 'x' } } : defaultAnswer(op))
  assert.equal((await colorRoute.PATCH(json('PATCH', { color: '#112233' }), clientCtx)).status, 422)
  respond = (op) => (op.rpc ? { error: { code: '22023', message: 'x', details: 'client' } as never } : defaultAnswer(op))
  assert.equal((await colorRoute.PATCH(json('PATCH', { color: '#112233' }), clientCtx)).status, 404)
  respond = (op) => (op.rpc ? { error: { code: '42501', message: 'x' } } : defaultAnswer(op))
  assert.equal((await colorRoute.PATCH(json('PATCH', { color: '#112233' }), clientCtx)).status, 500)
})

test('#1620: while the function is not in the database the door answers 503 color_unavailable', async () => {
  for (const code of ['42883', 'PGRST202']) {
    respond = (op) => (op.rpc ? { error: { code, message: 'missing' } } : defaultAnswer(op))
    const res = await colorRoute.PATCH(json('PATCH', { color: '#112233' }), clientCtx)
    assert.equal(res.status, 503, code)
    assert.deepEqual((await res.json()).error, { code: 'color_unavailable' })
  }
})

test('#1620: the brand read carries the color, the ink and the refusal; the new errors have a sentence in pt, en and es', async () => {
  respond = (op) =>
    op.table === 'partner_brands' && op.op === 'select'
      ? { data: { client_id: CLIENT_ID, logo_path: null, approved_logo_path: null, brand_color: '#112233', brand_ink: '#FFFFFF', brand_color_refusal: null } }
      : defaultAnswer(op)
  const { brand } = await (await brandRoute.GET(json('GET'), clientCtx)).json()
  assert.equal(brand.brand_color, '#112233')
  assert.equal(brand.brand_ink, '#FFFFFF')
  for (const l of ['pt', 'en', 'es']) {
    for (const k of ['invalid_color', 'color_unavailable']) assert.ok(messages[l].PartnerBrand.errors[k], `${l} ${k}`)
    for (const k of ['contrast', 'too_close_to_tuggi']) assert.ok(messages[l].PartnerBrand.color.refusal[k], `${l} ${k}`)
  }
})
