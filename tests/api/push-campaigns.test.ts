/**
 * #1318: the CMS push campaigns ("réguas de push", BR-COMUNICACAO-019 item 12, epic #1312), the
 * API doors under `/api/admin/push-campaigns`, the draft rules of the page and the copy keys.
 *
 * Pinned here: admin only, no RPC and no Edge Function call before the gate; the `core.cms_*`
 * functions of the interface fixed in #1314 run on the operator's session with the documented
 * argument names; a malformed body never reaches the database (push_kind, trigger and module are
 * not writable, hours outside 8 to 21 are refused); "translate" reuses `send-newsletter/translate`
 * and maps every string back to its place; "send me a test" goes to the logged operator only, as
 * `cms_direct`, and says why it did not arrive; the draft validation of 12.e (the ceilings the
 * database gives per variant in `limits`, 40 and 110 without variables when none comes, the inbox
 * letter of the welcome up to 600; unknown variable blocks, a lost variable only warns); the save
 * sends the whole copy of the campaign, since `cms_save_push_campaign_texts` replaces it.
 *
 * The functions do not exist in the database yet (#1315): the client is a stub.
 *
 * Run with: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --experimental-test-module-mocks --test tests/api/push-campaigns.test.ts
 */

import { test, before, beforeEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createTranslator } from 'next-intl'
import type { NextRequest } from 'next/server'

const OPERATOR_UID = 'cccccccc-2222-4333-8444-555555555555'
const CAMPAIGN_ID = 'aaaaaaaa-1111-4222-8333-444444444444'

type RpcCall = { schema: string; fn: string; args: unknown }
type FetchCall = { url: string; auth: string | null; body: unknown }
let calls: RpcCall[]
let fetches: FetchCall[]
let role: string
let answers: Record<string, { data?: unknown; error?: { code: string; message: string } }>
let edge: (url: string, body: unknown) => { status: number; json: unknown }

function client() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const c: any = {
    auth: {
      getUser: async () => ({ data: { user: { id: OPERATOR_UID, email: 'admin@tuggi.app' } }, error: null }),
      getSession: async () => ({ data: { session: { access_token: 'operator-jwt' } }, error: null }),
    },
    schema: (schema: string) => ({
      from: () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { id: 'cms-1', email: 'admin@tuggi.app', role, is_active: true }, error: null }) }
        return q
      },
      rpc: async (fn: string, args?: unknown) => {
        calls.push({ schema, fn, args })
        const a = answers[fn]
        return { data: a?.data ?? null, error: a?.error ?? null }
      },
    }),
  }
  return c
}

/* eslint-disable @typescript-eslint/no-explicit-any */
let listRoute: any
let oneRoute: any
let textsRoute: any
let activeRoute: any
let countRoute: any
let translateRoute: any
let testRoute: any
let lib: any
let labels: any
let shared: any
let draftModule: any
/* eslint-enable @typescript-eslint/no-explicit-any */

const root = resolve(import.meta.dirname, '../..')
const messages = Object.fromEntries(
  ['pt', 'en', 'es'].map((l) => [l, JSON.parse(readFileSync(resolve(root, `messages/${l}.json`), 'utf8'))])
)
const tPt = createTranslator({ locale: 'pt', messages: messages.pt, namespace: 'Pages.PushCampaigns' })

before(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://project.supabase.co'
  mock.module('next/headers', { namedExports: { cookies: async () => ({ get: () => undefined, getAll: () => [] }) } })
  mock.module('@/lib/core/supabase-client', {
    namedExports: {
      getSupabaseRouteHandler: () => client(),
      getSupabaseService: () => client(),
      getSupabase: () => client(),
    },
  })
  mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null
    const auth = new Headers(init?.headers).get('Authorization')
    fetches.push({ url, auth, body })
    const answer = edge(url, body)
    return new Response(JSON.stringify(answer.json), { status: answer.status, headers: { 'Content-Type': 'application/json' } })
  })
  listRoute = await import('@/app/api/admin/push-campaigns/route')
  oneRoute = await import('@/app/api/admin/push-campaigns/[id]/route')
  textsRoute = await import('@/app/api/admin/push-campaigns/[id]/texts/route')
  activeRoute = await import('@/app/api/admin/push-campaigns/[id]/active/route')
  countRoute = await import('@/app/api/admin/push-campaigns/audience-count/route')
  translateRoute = await import('@/app/api/admin/push-campaigns/translate/route')
  testRoute = await import('@/app/api/admin/push-campaigns/test/route')
  lib = await import('@/lib/notifications/push-campaigns')
  labels = await import('@/components/admin/push-campaigns/labels')
  shared = await import('@/components/admin/push-campaigns/shared')
  draftModule = await import('@/components/admin/push-campaigns/draft')
})

beforeEach(() => {
  calls = []
  fetches = []
  role = 'admin'
  answers = {}
  edge = () => ({ status: 500, json: { error: 'unexpected' } })
})

let ip = 0
const req = (method: string, body?: unknown, path = '') =>
  new Request(`http://localhost/api/admin/push-campaigns${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': `10.0.3.${(ip += 1) % 250}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  }) as unknown as NextRequest
const ctx = (id = CAMPAIGN_ID) => ({ params: Promise.resolve({ id }) })

const TEXTS = { default: { pt: { other: { title: 'Feriado em {{city}}', body: 'Abra o app e veja o que fazer.' } } } }
const SCHEDULE = { name: 'Feriado de novembro', variant_order: ['default'], days_of_week: [2], local_hours: [9], audience: { never_guide: true }, max_sends_per_person: null, starts_on: null, ends_on: null }

test('#1318 BR-COMUNICACAO-019 12: only an admin reaches the push campaigns, and nothing runs before the gate', async () => {
  for (const r of ['editor', 'viewer', 'client']) {
    role = r
    assert.equal((await listRoute.GET(req('GET'), ctx())).status, 403, r)
    assert.equal((await listRoute.POST(req('POST', SCHEDULE), ctx())).status, 403, r)
    assert.equal((await oneRoute.GET(req('GET'), ctx())).status, 403, r)
    assert.equal((await oneRoute.PUT(req('PUT', SCHEDULE), ctx())).status, 403, r)
    assert.equal((await textsRoute.PUT(req('PUT', { texts: TEXTS }), ctx())).status, 403, r)
    assert.equal((await activeRoute.PATCH(req('PATCH', { is_active: false }), ctx())).status, 403, r)
    assert.equal((await countRoute.POST(req('POST', { audience: {} }), ctx())).status, 403, r)
    assert.equal((await translateRoute.POST(req('POST', { other: { title: 'a', body: 'b' } }), ctx())).status, 403, r)
    assert.equal((await testRoute.POST(req('POST', { title: 'a', body: 'b' }), ctx())).status, 403, r)
  }
  assert.deepEqual(calls, [])
  assert.deepEqual(fetches, [])
})

test('#1318 BR-COMUNICACAO-019 12.k: the list reads the campaigns and the base of people with push on, on the operator session', async () => {
  answers.cms_list_push_campaigns = { data: [{ id: CAMPAIGN_ID, name: 'x', push_kind: 'trip_reminder' }] }
  answers.cms_push_campaign_audience_count = { data: 2004 }
  const res = await listRoute.GET(req('GET'), ctx())
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { campaigns: [{ id: CAMPAIGN_ID, name: 'x', push_kind: 'trip_reminder' }], base_count: 2004 })
  assert.deepEqual(calls, [
    { schema: 'core', fn: 'cms_list_push_campaigns', args: undefined },
    { schema: 'core', fn: 'cms_push_campaign_audience_count', args: { p_audience: {} } },
  ])
})

test('#1318 DS-COMPONENTE-084: a refused base count is "no data", never 0, and the list still answers', async () => {
  answers.cms_list_push_campaigns = { data: [] }
  answers.cms_push_campaign_audience_count = { error: { code: '57014', message: 'timeout' } }
  const res = await listRoute.GET(req('GET'), ctx())
  assert.equal(res.status, 200)
  assert.equal((await res.json()).base_count, null)
})

test('#1318: the writes call the core functions with the documented arguments', async () => {
  answers.cms_save_push_campaign = { data: CAMPAIGN_ID }
  answers.cms_get_push_campaign = { data: { id: CAMPAIGN_ID } }
  answers.cms_push_campaign_audience_count = { data: 12 }
  assert.equal((await listRoute.POST(req('POST', SCHEDULE), ctx())).status, 200)
  assert.equal((await oneRoute.GET(req('GET'), ctx())).status, 200)
  assert.equal((await oneRoute.PUT(req('PUT', SCHEDULE), ctx())).status, 200)
  assert.equal((await textsRoute.PUT(req('PUT', { texts: TEXTS }), ctx())).status, 200)
  assert.equal((await activeRoute.PATCH(req('PATCH', { is_active: true }), ctx())).status, 200)
  const count = await countRoute.POST(req('POST', { audience: { region: ['BR'] } }), ctx())
  assert.deepEqual(await count.json(), { count: 12 })
  assert.deepEqual(calls, [
    { schema: 'core', fn: 'cms_save_push_campaign', args: { p_payload: SCHEDULE } },
    { schema: 'core', fn: 'cms_get_push_campaign', args: { p_id: CAMPAIGN_ID } },
    { schema: 'core', fn: 'cms_save_push_campaign', args: { p_payload: { ...SCHEDULE, id: CAMPAIGN_ID } } },
    { schema: 'core', fn: 'cms_save_push_campaign_texts', args: { p_campaign_id: CAMPAIGN_ID, p_texts: TEXTS } },
    { schema: 'core', fn: 'cms_set_push_campaign_active', args: { p_campaign_id: CAMPAIGN_ID, p_active: true } },
    { schema: 'core', fn: 'cms_push_campaign_audience_count', args: { p_audience: { region: ['BR'] } } },
  ])
})

test('#1318 BR-COMUNICACAO-019 12.b: a malformed body never reaches the database; push_kind, trigger and module are not writable', async () => {
  const bad = [
    { ...SCHEDULE, push_kind: 'cms_campaign' },
    { ...SCHEDULE, trigger: 'event' },
    { ...SCHEDULE, module: 'fixed_text' },
    { ...SCHEDULE, local_hours: [22] },
    { ...SCHEDULE, local_hours: [7] },
    { ...SCHEDULE, days_of_week: [7] },
    { ...SCHEDULE, days_of_week: [1, 1] },
    { ...SCHEDULE, audience: { region: ['US'] } },
    { ...SCHEDULE, audience: { opened_within_days: 7, inactive_for_days: 14 } },
    { ...SCHEDULE, audience: { features_used: ['story'], features_not_used: ['story'] } },
    { ...SCHEDULE, audience: { opened_within_days: 0 } },
    { ...SCHEDULE, audience: { anything: true } },
    { ...SCHEDULE, max_sends_per_person: 0 },
    { ...SCHEDULE, starts_on: '2026-12-10', ends_on: '2026-12-01' },
    { ...SCHEDULE, name: 'x'.repeat(61) },
  ]
  for (const body of bad) {
    assert.equal((await oneRoute.PUT(req('PUT', body), ctx())).status, 400, JSON.stringify(body))
    assert.equal((await listRoute.POST(req('POST', body), ctx())).status, 400, JSON.stringify(body))
  }
  assert.equal((await listRoute.POST(req('POST', { ...SCHEDULE, id: CAMPAIGN_ID }), ctx())).status, 400)
  assert.equal((await oneRoute.PUT(req('PUT', { ...SCHEDULE, id: 'bbbbbbbb-1111-4222-8333-444444444444' }), ctx())).status, 400)
  assert.equal((await oneRoute.PUT(req('PUT', SCHEDULE), ctx('not-a-uuid'))).status, 400)
  assert.equal((await textsRoute.PUT(req('PUT', { texts: { default: { ru: { other: { title: 'a', body: 'b' } } } } }), ctx())).status, 400)
  assert.equal((await textsRoute.PUT(req('PUT', { texts: { default: { pt: { few: { title: 'a', body: 'b' } } } } }), ctx())).status, 400)
  assert.equal((await textsRoute.PUT(req('PUT', { texts: { default: { pt: { other: { title: 'x'.repeat(1001), body: 'b' } } } } }), ctx())).status, 400)
  assert.equal((await activeRoute.PATCH(req('PATCH', { is_active: 'yes' }), ctx())).status, 400)
  assert.deepEqual(calls, [])
})

test('#1318: database refusals map to the page answers, and an unknown id is 404', async () => {
  answers.cms_get_push_campaign = { data: null }
  assert.equal((await oneRoute.GET(req('GET'), ctx())).status, 404)
  assert.equal((await oneRoute.GET(req('GET'), ctx('nope'))).status, 404)
  answers.cms_save_push_campaign = { error: { code: '42501', message: 'not an admin' } }
  assert.equal((await oneRoute.PUT(req('PUT', SCHEDULE), ctx())).status, 403)
  answers.cms_list_push_campaigns = { error: { code: 'PGRST202', message: 'function not found' } }
  const res = await listRoute.GET(req('GET'), ctx())
  assert.equal(res.status, 503)
  assert.equal((await res.json()).error.code, 'unavailable')
})

test('#1318 BR-COMUNICACAO-019 12.e: translate reuses send-newsletter/translate with the operator JWT and maps both forms back, saving nothing', async () => {
  edge = (url, body) => {
    const { source, targetLanguages } = body as { source: { paragraphs: string[] }; targetLanguages: string[] }
    return {
      status: 200,
      json: { success: true, translations: Object.fromEntries(targetLanguages.map((l) => [l, { paragraphs: source.paragraphs.map((p) => `${l}:${p}`) }])) },
    }
  }
  const one = { title: '{{count}} dia seguido', body: 'Ouça uma história hoje.' }
  const other = { title: '{{count}} dias seguidos', body: 'Ouça uma história hoje e mantenha.' }
  const res = await translateRoute.POST(req('POST', { other, one }), ctx())
  assert.equal(res.status, 200)
  const { translations } = await res.json()
  assert.deepEqual(Object.keys(translations), ['en', 'es', 'fr', 'it', 'de'])
  assert.deepEqual(translations.de, {
    other: { title: 'de:{{count}} dias seguidos', body: 'de:Ouça uma história hoje e mantenha.' },
    one: { title: 'de:{{count}} dia seguido', body: 'de:Ouça uma história hoje.' },
  })
  assert.equal(fetches.length, 1)
  assert.equal(fetches[0].url, 'https://project.supabase.co/functions/v1/send-newsletter/translate')
  assert.equal(fetches[0].auth, 'Bearer operator-jwt')
  assert.deepEqual(fetches[0].body, {
    source: { paragraphs: [other.title, other.body, one.title, one.body] },
    targetLanguages: ['en', 'es', 'fr', 'it', 'de'],
  })
  assert.deepEqual(calls, [])
})

test('#1318: translate refuses an empty Portuguese and a broken answer, never filling half', async () => {
  assert.equal((await translateRoute.POST(req('POST', { other: { title: ' ', body: 'b' } }), ctx())).status, 400)
  assert.equal(fetches.length, 0)
  edge = () => ({ status: 200, json: { translations: { en: { paragraphs: ['a'] } } } })
  assert.equal((await translateRoute.POST(req('POST', { other: { title: 'a', body: 'b' } }), ctx())).status, 502)
  edge = () => ({ status: 500, json: { error: 'GEMINI_API_KEY ausente' } })
  assert.equal((await translateRoute.POST(req('POST', { other: { title: 'a', body: 'b' } }), ctx())).status, 502)
})

test('#1318 BR-COMUNICACAO-019 3.t: the test push goes to the logged operator only, as cms_direct, and never to a campaign', async () => {
  edge = () => ({ status: 200, json: { success: true, result: { success: 1, failure: 0 }, gate: { sent: 1 } } })
  const res = await testRoute.POST(req('POST', { title: 'Feriado em Búzios', body: 'Abra o app.', userIds: ['dddddddd-1111-4222-8333-444444444444'] }), ctx())
  assert.deepEqual(await res.json(), { outcome: 'sent' })
  assert.equal(fetches[0].url, 'https://project.supabase.co/functions/v1/firebase-push-notification/send')
  assert.equal(fetches[0].auth, 'Bearer operator-jwt')
  assert.deepEqual(fetches[0].body, {
    type: 'user',
    push_kind: 'cms_direct',
    userIds: [OPERATOR_UID],
    notification: { title: 'Feriado em Búzios', body: 'Abra o app.', data: {} },
    priority: 'high',
  })
  assert.deepEqual(calls, [], 'no campaign send is recorded')
})

test('#1318: a test that did not arrive says why: no device with push on, or failed', async () => {
  edge = () => ({ status: 200, json: { success: true, result: { success: 0, failure: 0 }, gate: { not_delivered: 1 } } })
  assert.deepEqual(await (await testRoute.POST(req('POST', { title: 'a', body: 'b' }), ctx())).json(), { outcome: 'no_device' })
  edge = () => ({ status: 200, json: { success: true, result: { success: 0, failure: 0 }, gate: { denied: 1 } } })
  assert.deepEqual(await (await testRoute.POST(req('POST', { title: 'a', body: 'b' }), ctx())).json(), { outcome: 'no_device' })
  edge = () => ({ status: 200, json: { success: true, result: { success: 0, failure: 1 }, gate: { failed: 1 } } })
  assert.deepEqual(await (await testRoute.POST(req('POST', { title: 'a', body: 'b' }), ctx())).json(), { outcome: 'failed' })
  edge = () => ({ status: 500, json: {} })
  const res = await testRoute.POST(req('POST', { title: 'a', body: 'b' }), ctx())
  assert.equal(res.status, 502)
  assert.deepEqual(await res.json(), { outcome: 'failed' })
  assert.equal((await testRoute.POST(req('POST', { title: '', body: 'b' }), ctx())).status, 400)
})

// ── The draft of the page ────────────────────────────────────────────────────────────────────

function draft(over: Record<string, unknown> = {}) {
  return {
    name: 'Feriado',
    isNew: false,
    isCmsCampaign: true,
    trigger: 'schedule',
    module: 'fixed_text',
    variants: ['default'],
    texts: { default: { pt: { other: { title: 'Feriado em {{city}}', body: 'Abra o app.' } } } },
    forms: { default: ['other'] },
    variables: { default: ['city'] },
    days_of_week: [2],
    local_hours: [9],
    audience: {},
    openedDaysInput: '7',
    inactiveDaysInput: '14',
    opensMode: 'any',
    regions: ['BR', 'EU', 'OTHER'],
    maxSendsInput: '',
    limitMode: 'none',
    starts_on: '',
    ends_on: '',
    ...over,
  }
}
const TODAY = '2026-11-27'
const codes = (d: ReturnType<typeof draft>) => lib.validateDraft(d, TODAY).problems.map((p: { code: string }) => p.code)
const pt = (title: string, body = 'Abra o app.') => ({ default: { pt: { other: { title, body } } } })

test('#1318 BR-COMUNICACAO-019 12.e: the title holds 40 and the body 110 characters, variables not counted', () => {
  assert.deepEqual(codes(draft({ texts: pt('x'.repeat(40)) })), [])
  assert.deepEqual(codes(draft({ texts: pt('x'.repeat(41)) })), ['title_too_long'])
  assert.deepEqual(codes(draft({ texts: pt(`{{city}} ${'x'.repeat(39)}`) })), [])
  assert.deepEqual(codes(draft({ texts: pt('Título', 'y'.repeat(111)) })), ['body_too_long'])
  assert.equal(lib.PUSH_TITLE_MAX, 40)
  assert.equal(lib.PUSH_BODY_MAX, 110)
})

test('#1318 BR-COMUNICACAO-019 12.e: an unknown variable and the old single braces block; a lost variable only warns', () => {
  assert.deepEqual(codes(draft({ texts: pt('Oi {{foo}}') })), ['unknown_variable'])
  assert.deepEqual(codes(draft({ texts: pt('Oi {city}') })), ['single_braces'])
  const lost = draft({
    texts: { default: { pt: { other: { title: 'Feriado em {{city}}', body: 'Abra.' } }, de: { other: { title: 'Feiertag', body: 'Öffnen.' } } } },
  })
  const result = lib.validateDraft(lost, TODAY)
  assert.deepEqual(result.problems, [])
  assert.deepEqual(result.warnings.map((w: { code: string; values: unknown }) => [w.code, w.values]), [['variable_missing', { variable: '{{city}}' }]])
})

test('#1318: Portuguese is required, and a language is all or nothing in both forms', () => {
  assert.deepEqual(codes(draft({ texts: {} })), ['title_required', 'body_required'])
  const half = draft({ texts: { default: { pt: { other: { title: 'Oi', body: 'Abra.' } }, en: { other: { title: 'Hi', body: '' } } } } })
  assert.deepEqual(codes(half), ['body_required'])
  const plural = draft({
    forms: { default: ['one', 'other'] },
    variables: { default: ['count'] },
    texts: { default: { pt: { other: { title: '{{count}} dias', body: 'Siga.' } } } },
  })
  assert.deepEqual(codes(plural), ['title_required', 'body_required'])
})

// The welcome of contract Part 32: the push and the inbox letter of the Correio (268 characters on
// 2026-11-27), with the limits core.cms_get_push_campaign gives (drive.push_text_max).
const LETTER = 'L'.repeat(268)
const WELCOME_LIMITS = { push: { title: 40, body: 110 }, inbox: { title: 40, body: 600 } }
const welcome = (texts: Record<string, unknown>, over: Record<string, unknown> = {}) =>
  draft({
    isCmsCampaign: false,
    trigger: 'event',
    module: 'account_welcome',
    variants: ['push', 'inbox'],
    forms: { push: ['other'], inbox: ['other'] },
    variables: { push: [], inbox: [] },
    limits: WELCOME_LIMITS,
    texts,
    ...over,
  })
const PUSH_PT = { pt: { other: { title: 'Boas-vindas ao Tuggi', body: 'Sua conta está criada.' } } }

test('#1318 BR-COMUNICACAO-019 12.e: each variant takes the ceilings the database gives, and the 268-character letter of the welcome saves', () => {
  assert.deepEqual(codes(welcome({ push: PUSH_PT, inbox: { pt: { other: { title: 'Boas-vindas ao Tuggi', body: LETTER } } } })), [])
  assert.deepEqual(codes(welcome({ push: PUSH_PT, inbox: { pt: { other: { title: 'Boas-vindas', body: 'L'.repeat(601) } } } })), ['body_too_long'])
  const pushTooLong = lib.validateDraft(welcome({ push: { pt: { other: { title: 'Oi', body: 'y'.repeat(111) } } }, inbox: { pt: { other: { title: 'Oi', body: LETTER } } } }), TODAY)
  assert.deepEqual(pushTooLong.problems.map((p: { code: string; variant: string; values: unknown }) => [p.code, p.variant, p.values]), [['body_too_long', 'push', { max: 110 }]])
  // without limits (a new campaign, or a database before Part 32) the letter falls to 40 and 110
  assert.deepEqual(codes(welcome({ push: PUSH_PT, inbox: { pt: { other: { title: 'Oi', body: LETTER } } } }, { limits: undefined })), ['body_too_long'])
  assert.deepEqual(lib.limitsOf(WELCOME_LIMITS, 'inbox'), { title: 40, body: 600 })
  assert.deepEqual(lib.limitsOf({ push: { title: 0, body: '600' } }, 'push'), { title: 40, body: 110 }, 'a broken limit falls back, never opens the field')
})

test('#1318 BR-COMUNICACAO-019 12.e: a variant without Portuguese blocks the save, even when another variant is complete', () => {
  const result = lib.validateDraft(welcome({ push: PUSH_PT, inbox: { en: { other: { title: 'Welcome', body: 'Your account is ready.' } } } }), TODAY)
  assert.deepEqual(result.problems.map((p: { code: string; variant: string }) => [p.code, p.variant]), [['title_required', 'inbox'], ['body_required', 'inbox']])
})

test('#1318: the save sends the whole copy, every variant with every filled language, since the database replaces it', () => {
  const campaign = {
    id: CAMPAIGN_ID,
    name: 'Boas-vindas da conta',
    push_kind: 'account_welcome',
    trigger: 'event',
    module: 'account_welcome',
    variant_order: ['push'],
    days_of_week: [],
    local_hours: [],
    audience: {},
    max_sends_per_person: null,
    starts_on: null,
    ends_on: null,
    is_active: true,
    is_requested: false,
    updated_at: null,
    texts: {
      push: { ...PUSH_PT, en: { other: { title: 'Welcome to Tuggi', body: 'Your account is ready.' } } },
      inbox: { pt: { other: { title: 'Boas-vindas ao Tuggi', body: LETTER } } },
    },
    variables: { push: [], inbox: [], extra: [] },
    limits: WELCOME_LIMITS,
  }
  const meta = draftModule.metaOf(campaign)
  const d = draftModule.draftOf(campaign)
  assert.deepEqual(d.variantOrder, ['push', 'inbox', 'extra'], 'every variant the sender reads is on the page, text or not')
  assert.deepEqual(meta.limits, WELCOME_LIMITS)
  // the operator fills Spanish on the letter only; the empty French of the push stays out (it falls back)
  d.texts = { ...d.texts, inbox: { ...d.texts.inbox, es: { other: { title: 'Bienvenida', body: 'Tu cuenta está lista.' } } }, push: { ...d.texts.push, fr: { other: { title: ' ', body: '' } } } }
  const sent = draftModule.textsPayloadOf(meta, d)
  assert.deepEqual(Object.keys(sent), ['push', 'inbox'])
  assert.deepEqual(Object.keys(sent.push), ['pt', 'en'])
  assert.deepEqual(Object.keys(sent.inbox), ['pt', 'es'])
  assert.equal(sent.inbox.pt.other.body, LETTER)
  // "extra" has no Portuguese: the page refuses the save before the texts call
  assert.deepEqual(lib.validateDraft(draftModule.validationDraft(meta, d), TODAY).problems.map((p: { variant: string }) => p.variant), ['extra', 'extra'])
})

test('#1318 BR-COMUNICACAO-019 5.a and 12.d: a scheduled campaign needs a day, an hour and a region; act campaigns have none of it', () => {
  assert.deepEqual(codes(draft({ days_of_week: [], local_hours: [], regions: [] })), ['days_required', 'hours_required', 'region_required'])
  assert.deepEqual(codes(draft({ trigger: 'event', days_of_week: [], local_hours: [], regions: [] })), [])
  assert.deepEqual(codes(draft({ module: 'trip_question', days_of_week: [] })), [], 'the first Sunday is the module day')
  assert.deepEqual(codes(draft({ opensMode: 'opened', openedDaysInput: 'abc' })), ['days_invalid'])
  assert.deepEqual(codes(draft({ limitMode: 'max', maxSendsInput: '0' })), ['max_invalid'])
  assert.deepEqual(codes(draft({ starts_on: '2026-12-10', ends_on: '2026-12-01' })), ['ends_before_start'])
  assert.deepEqual(lib.validateDraft(draft({ ends_on: '2026-11-26' }), TODAY).warnings.map((w: { code: string }) => w.code), ['ended_in_past'])
  assert.deepEqual([...lib.SEND_HOURS], [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21])
})

test('#1318 BR-COMUNICACAO-019 12.d: the saved audience carries only the keys that filter', () => {
  assert.deepEqual(lib.audienceOfDraft(draft()), {})
  assert.deepEqual(
    lib.audienceOfDraft(draft({ audience: { never_guide: true, features_used: ['story'], features_not_used: ['passport'] }, opensMode: 'inactive', regions: ['EU'] })),
    { never_guide: true, inactive_for_days: 14, region: ['EU'], features_used: ['story'], features_not_used: ['passport'] }
  )
})

test('#1318: an ended campaign never reads "On", and the weekly volume is days times hours', () => {
  assert.deepEqual(lib.campaignStatus({ is_active: true, ends_on: '2026-11-26' }, TODAY), { kind: 'ended', date: '2026-11-26' })
  assert.deepEqual(lib.campaignStatus({ is_active: true, starts_on: '2026-12-02' }, TODAY), { kind: 'starts', date: '2026-12-02' })
  assert.deepEqual(lib.campaignStatus({ is_active: true, ends_on: TODAY }, TODAY), { kind: 'on' })
  assert.deepEqual(lib.campaignStatus({ is_active: false }, TODAY), { kind: 'off' })
  assert.equal(lib.weeklySends([1, 3], [9, 12, 18]), 6)
  assert.deepEqual([...lib.ORDERED_MODULES], ['nearby_event_or_place', 'nearby_route'])
  assert.equal(lib.variantOrderHint('yesterday_summary'), 'by_fact_hint')
  assert.equal(lib.variantOrderHint('hours_expiring'), 'split_hint')
})

// ── Copy ─────────────────────────────────────────────────────────────────────────────────────

function flat(node: Record<string, unknown>, prefix = ''): string[] {
  return Object.entries(node).flatMap(([k, v]) => (v && typeof v === 'object' ? flat(v as Record<string, unknown>, `${prefix}${k}.`) : [`${prefix}${k}`]))
}

test('#1318: Pages.PushCampaigns has the same keys in pt, en and es, the menu item is renamed, and WeeklyPush is gone', () => {
  const keys = (l: string) => flat(messages[l].Pages.PushCampaigns).sort()
  assert.deepEqual(keys('en'), keys('pt'))
  assert.deepEqual(keys('es'), keys('pt'))
  for (const l of ['pt', 'en', 'es']) {
    assert.equal(messages[l].Pages.WeeklyPush, undefined, l)
    assert.equal(messages[l].Navigation.weekly_push, undefined, l)
    assert.equal(typeof messages[l].Navigation.push_campaigns, 'string', l)
  }
})

test('#1318: when it goes out is built from the copy, one day spelled out, two or more abbreviated', () => {
  const row = (days: number[], hours: number[], module = 'fixed_text') => ({ trigger: 'schedule', module, push_kind: 'cms_campaign', days_of_week: days, local_hours: hours })
  assert.equal(labels.triggerText(tPt, 'pt', row([4], [18])), 'Quinta às 18h')
  assert.equal(labels.triggerText(tPt, 'pt', row([5, 1, 3], [18, 9])), 'Seg, Qua e Sex às 9h e 18h')
  assert.equal(labels.triggerText(tPt, 'pt', row([0, 1, 2, 3, 4, 5, 6], [8])), 'Todo dia às 8h')
  assert.equal(labels.triggerText(tPt, 'pt', row([0], [19], 'trip_question')), '1º domingo do mês às 19h')
  assert.equal(labels.triggerText(tPt, 'pt', { trigger: 'event', module: 'account_welcome', push_kind: 'account_welcome' }), 'A pessoa cria a conta')
  assert.equal(labels.campaignName(tPt, { name: 'trip_reminder', push_kind: 'trip_reminder' }), 'Lembrete da viagem')
  assert.equal(labels.campaignName(tPt, { name: 'Feriado', push_kind: 'cms_campaign' }), 'Feriado')
})

test('#1318: every draft problem resolves to a sentence of the copy, in the three languages', () => {
  const problems = ['name_required', 'title_required', 'body_required', 'title_too_long', 'body_too_long', 'unknown_variable', 'single_braces', 'days_required', 'hours_required', 'region_required', 'days_invalid', 'max_invalid', 'ends_before_start']
  for (const l of ['pt', 'en', 'es']) {
    const t = createTranslator({ locale: l, messages: messages[l], namespace: 'Pages.PushCampaigns' })
    for (const code of problems) {
      const key = shared.problemKey({ field: 'x', code })
      assert.ok(t.has(key), `${l}: ${key}`)
      assert.doesNotMatch(t(key, { max: 40, variable: '{{foo}}', fixed: '{{name}}' }), /Pages\.PushCampaigns/)
    }
  }
  assert.equal(tPt('variables.nickname.label'), 'Apelido do amigo, sem o @. Escreva @{{nickname}}.')
})
