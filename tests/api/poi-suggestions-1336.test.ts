/**
 * #1336 (epic #1322, phase 2b): the CMS queue of suggestions for a POI that already exists.
 *
 * BR-ROTA-010 item 3: a person decides every suggestion, approving or refusing with the reason the
 * author reads. Item 4: approved, a corrected text goes as the curator wrote it (BR-ROTA-009 item 2),
 * and a photo reaches the public bucket only re-encoded, without metadata, under a name without the
 * author's id. Item 6: the push to the author follows the decision and never undoes it.
 *
 * Run: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --experimental-test-module-mocks \
 *   --test tests/api/poi-suggestions-1336.test.ts
 */

import { test, before, beforeEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import type { NextRequest } from 'next/server'
import sharp from 'sharp'
import {
  attributeChanges,
  classifySuggestionError,
  countByFilter,
  groupByEdit,
  kindOfFilter,
  parseCorrectedText,
  parseKindFilter,
  publicPhotoPath,
  type PendingSuggestionRow,
} from '@/lib/poi-suggestions/poi-suggestions'
import { reencodeWithoutMetadata } from '@/lib/poi-suggestions/photo-reencode'

const SUGGESTION = '11111111-2222-4333-8444-555555555555'
const POI = '22222222-3333-4444-8555-666666666666'
const AUTHOR = '33333333-4444-4555-8666-777777777777'
const PRIVATE_KEY = `${AUTHOR}/poi-suggestions/${SUGGESTION}.jpg`
const PUSH_PATH = '/functions/v1/firebase-push-notification/poi-suggestion'

// ── the pure part ────────────────────────────────────────────────────────────

test('#1336: the kind chip reads ?kind=, "facts" is the attributes, anything else is all', () => {
  assert.equal(parseKindFilter('facts'), 'facts')
  assert.equal(kindOfFilter('facts'), 'attributes')
  assert.equal(parseKindFilter('drop table'), 'all')
  assert.equal(kindOfFilter('all'), null)
  const rows = [{ kind: 'text' }, { kind: 'photo' }, { kind: 'attributes' }, { kind: 'text' }] as Pick<PendingSuggestionRow, 'kind'>[]
  assert.deepEqual(countByFilter(rows), { all: 4, name: 0, text: 2, photo: 1, category: 0, facts: 1 })
})

test('BR-ROTA-009 item 2, BR-ROTA-010 item 2.a (#1336): the correction is 1 to 500 after trimming; the text as sent is no correction', () => {
  assert.deepEqual(parseCorrectedText(undefined, 'Texto.'), { ok: true, text: null })
  assert.deepEqual(parseCorrectedText(null, 'Texto.'), { ok: true, text: null })
  assert.deepEqual(parseCorrectedText('  Texto.  ', 'Texto.'), { ok: true, text: null })
  assert.deepEqual(parseCorrectedText(' Texto corrigido. ', 'Texto.'), { ok: true, text: 'Texto corrigido.' })
  assert.deepEqual(parseCorrectedText('a'.repeat(500), null), { ok: true, text: 'a'.repeat(500) })
  for (const bad of ['', '   ', 'a'.repeat(501), 42]) assert.deepEqual(parseCorrectedText(bad, null), { ok: false, error: 'text_invalid' })
})

test('BR-ROTA-010 item 2.b (#1336): the public name of the photo is the POI and the suggestion, never the author', () => {
  const path = publicPhotoPath(POI, SUGGESTION, PRIVATE_KEY)
  assert.equal(path, `suggestions/${POI}/${SUGGESTION}.jpg`)
  assert.ok(!path!.includes(AUTHOR))
  assert.equal(publicPhotoPath(POI, SUGGESTION, `${AUTHOR}/poi-suggestions/${SUGGESTION}.WEBP`), `suggestions/${POI}/${SUGGESTION}.webp`)
  assert.equal(publicPhotoPath(POI, SUGGESTION, `${AUTHOR}/poi-suggestions/${SUGGESTION}.heic`), null)
  assert.equal(publicPhotoPath(POI, SUGGESTION, null), null)
})

test('#1336: the errors of the RPCs (contract, Parte 34)', () => {
  assert.deepEqual(classifySuggestionError('42501'), { status: 403, error: 'not_admin' })
  assert.deepEqual(classifySuggestionError('TGQ07', 'cancelled'), { status: 409, error: 'cancelled' })
  assert.deepEqual(classifySuggestionError('TGQ07', 'superseded'), { status: 409, error: 'cancelled' })
  assert.deepEqual(classifySuggestionError('TGQ07', 'rejected'), { status: 409, error: 'already_decided' })
  assert.deepEqual(classifySuggestionError('TGQ03', 'partner'), { status: 409, error: 'poi_blocked' })
  assert.deepEqual(classifySuggestionError('PGRST202'), { status: 503, error: 'not_available' })
  assert.deepEqual(classifySuggestionError(undefined), { status: 500, error: 'failed' })
})

test('BR-ROTA-010 item 4.c (#1336): the table of fields has only the keys the suggestion brought', () => {
  const rows = attributeChanges({ parking: 'yes', restrooms: 'no' }, { parking: null, restrooms: 'yes', wheelchair_access: 'yes' })
  assert.deepEqual(rows.map((r) => [r.key, r.before, r.after, r.changed]), [
    ['parking', null, 'yes', true],
    ['restrooms', 'yes', 'no', true],
  ])
})

// ── the photo, re-encoded for real ────────────────────────────────────────────

let photoWithExif: Buffer

before(async () => {
  photoWithExif = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#e8a33d' } })
    .jpeg()
    .withExif({ IFD0: { Make: 'AuthorCam', Copyright: 'author@example.test' }, IFD3: { GPSLatitudeRef: 'S', GPSLongitudeRef: 'W' } })
    .toBuffer()
})

test('BR-ROTA-010 item 2.b (#1336): the copy has no EXIF, keeps the picture and its format', async () => {
  assert.ok((await sharp(photoWithExif).metadata()).exif, 'the fixture carries EXIF')
  const jpeg = await reencodeWithoutMetadata(new Uint8Array(photoWithExif), 'jpeg')
  const meta = await sharp(jpeg.body).metadata()
  assert.equal(meta.exif, undefined)
  assert.equal(meta.xmp, undefined)
  assert.equal(meta.iptc, undefined)
  assert.deepEqual([meta.format, meta.width, meta.height, jpeg.contentType], ['jpeg', 64, 48, 'image/jpeg'])
  assert.ok(!jpeg.body.includes(Buffer.from('AuthorCam')))
  const webp = await reencodeWithoutMetadata(new Uint8Array(photoWithExif), 'webp')
  assert.deepEqual([(await sharp(webp.body).metadata()).format, webp.contentType], ['webp', 'image/webp'])
  await assert.rejects(reencodeWithoutMetadata(new Uint8Array(Buffer.from('not an image')), 'jpeg'))
})

// ── the routes ───────────────────────────────────────────────────────────────

type Kind = 'operator' | 'service'
interface Call { client: Kind; target: string; op: string; args: unknown }

interface Scenario {
  role: string
  calls: Call[]
  pending: Array<Record<string, unknown>>
  approve: { data: unknown; error: { code: string; details?: string } | null }
  reject: { data: unknown; error: { code: string; details?: string } | null }
  uploadError: boolean
  uploads: Array<{ path: string; body: Buffer; contentType: string | undefined }>
  efCalls: Array<{ url: string; body: unknown; auth: string | null }>
  push: { status: number; body: unknown } | 'throw'
}

let scenario: Scenario

function row(kind: 'text' | 'photo' | 'attributes', over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    suggestion_id: SUGGESTION, kind, attraction_id: POI, poi_name: 'Mirante do Pontal', city: 'Paraty', state: 'RJ',
    country: 'Brazil', poi_block: null, author_user_id: AUTHOR, author_nickname: 'anaserra',
    language: kind === 'text' ? 'pt-br' : null, proposed_text: kind === 'text' ? 'O mirante fica no fim da trilha.' : null,
    current_text: 'Do alto do morro.', current_text_language: 'pt-br', proposed_attributes: kind === 'attributes' ? { parking: 'yes' } : null,
    current_attributes: kind === 'attributes' ? { parking: null } : null, storage_key: kind === 'photo' ? PRIVATE_KEY : null,
    created_at: '2026-11-28T09:14:00Z', other_text_suggestion_ids: kind === 'text' ? [] : null, current_photos: [],
    filter_verdict: kind === 'photo' ? 'clean' : null, ...over,
  }
}

function fresh(): Scenario {
  return {
    role: 'admin',
    calls: [],
    pending: [row('text')],
    approve: { data: [{ outcome: 'approved', suggestion_id: SUGGESTION, kind: 'text', attraction_id: POI, author_user_id: AUTHOR }], error: null },
    reject: { data: [{ outcome: 'rejected', suggestion_id: SUGGESTION, kind: 'text', attraction_id: POI, author_user_id: AUTHOR }], error: null },
    uploadError: false,
    uploads: [],
    efCalls: [],
    push: { status: 200, body: { outcome: 'sent' } },
  }
}

function query(client: Kind, table: string) {
  const resolve = () => {
    scenario.calls.push({ client, target: table, op: 'select', args: null })
    if (table === 'cms_users') return { data: { id: 'cms-1', email: 'admin@tuggi.app', role: scenario.role, is_active: true }, error: null }
    return { data: [], error: null }
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const q: any = {
    select: () => q, in: () => q, is: () => q, not: () => q, or: () => q, eq: () => q, limit: () => q,
    maybeSingle: async () => resolve(),
    single: async () => resolve(),
    then: (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(resolve()).then(ok, ko),
  }
  return q
}

function client(kind: Kind) {
  const bucket = (name: string) => ({
    createSignedUrls: async (keys: string[]) => {
      scenario.calls.push({ client: kind, target: `storage:${name}`, op: 'sign', args: keys })
      return { data: keys.map((k) => ({ path: k, signedUrl: `https://signed.test/${k}` })), error: null }
    },
    download: async (key: string) => {
      scenario.calls.push({ client: kind, target: `storage:${name}`, op: 'download', args: key })
      return { data: new Blob([new Uint8Array(photoWithExif)]), error: null }
    },
    upload: async (path: string, body: Buffer, opts?: { contentType?: string }) => {
      scenario.calls.push({ client: kind, target: `storage:${name}`, op: 'upload', args: path })
      if (scenario.uploadError) return { data: null, error: { message: 'boom' } }
      scenario.uploads.push({ path, body, contentType: opts?.contentType })
      return { data: { path }, error: null }
    },
  })
  return {
    auth: {
      getUser: async () => ({ data: { user: { id: 'auth-1', email: 'admin@tuggi.app' } }, error: null }),
      getSession: async () => ({ data: { session: { access_token: 'curator-jwt' } }, error: null }),
    },
    storage: { from: bucket },
    schema: () => ({
      from: (table: string) => query(kind, table),
      rpc: async (fn: string, args: Record<string, unknown>) => {
        scenario.calls.push({ client: kind, target: fn, op: 'rpc', args })
        if (fn === 'list_pending_poi_suggestions') return { data: scenario.pending, error: null }
        if (fn === 'approve_poi_suggestion') return scenario.approve
        if (fn === 'reject_poi_suggestion') return scenario.reject
        if (fn === 'get_attraction_credit_lines') {
          return { data: [{ attraction_id: POI, role: 'told', handle: 'caio.paraty', handle_kind: 'account' }, { attraction_id: POI, role: 'discovered', handle: 'bia', handle_kind: 'account' }], error: null }
        }
        return { data: null, error: null }
      },
    }),
  }
}

let list: typeof import('@/app/api/poi-suggestions/route')
let approve: typeof import('@/app/api/poi-suggestions/[suggestionId]/approve/route')
let reject: typeof import('@/app/api/poi-suggestions/[suggestionId]/reject/route')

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
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const auth = new Headers(init?.headers).get('authorization')
    scenario.efCalls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null, auth })
    if (scenario.push === 'throw') throw new TypeError('fetch failed')
    return new Response(JSON.stringify(scenario.push.body), { status: scenario.push.status })
  }) as typeof fetch
  list = await import('@/app/api/poi-suggestions/route')
  approve = await import('@/app/api/poi-suggestions/[suggestionId]/approve/route')
  reject = await import('@/app/api/poi-suggestions/[suggestionId]/reject/route')
})

beforeEach(() => { scenario = fresh() })

let seq = 0
function request(body?: unknown, method = 'POST'): NextRequest {
  seq += 1
  return new Request('http://localhost/api/x', {
    method,
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': `10.9.${Math.floor(seq / 250)}.${seq % 250}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  }) as unknown as NextRequest
}

const ctx = { params: Promise.resolve({ suggestionId: SUGGESTION }) }
const rpc = (fn: string) => scenario.calls.filter((c) => c.op === 'rpc' && c.target === fn)
const pushes = () => scenario.efCalls.filter((c) => c.url.endsWith(PUSH_PATH))

test('BR-ROTA-010 item 3 (#1336): the queue is read on the curator session, with the signed photo and who tells the POI today', async () => {
  scenario.pending = [row('text'), row('photo', { suggestion_id: '44444444-2222-4333-8444-555555555555' })]
  const res = await list.GET(request(undefined, 'GET'), { params: Promise.resolve({}) })
  assert.equal(res.status, 200)
  const { items } = await res.json()
  assert.equal(items.length, 2)
  assert.equal(rpc('list_pending_poi_suggestions')[0].client, 'operator', 'is_caller_platform_admin reads the curator JWT')
  assert.equal(items[1].photo_url, `https://signed.test/${PRIVATE_KEY}`)
  assert.deepEqual(items[0].credits.map((c: { role: string }) => c.role), ['discovered', 'told'])
  const signed = scenario.calls.find((c) => c.op === 'sign')!
  assert.equal(signed.client, 'operator')
})

test('#1336: only an admin reads or decides', async () => {
  scenario.role = 'editor'
  assert.equal((await list.GET(request(undefined, 'GET'), { params: Promise.resolve({}) })).status, 403)
  assert.equal((await approve.POST(request({}), ctx)).status, 403)
  assert.equal((await reject.POST(request({ reason: 'x' }), ctx)).status, 403)
  assert.deepEqual(scenario.calls.filter((c) => c.op === 'rpc'), [])
})

test('BR-ROTA-010 item 3 (#1336): a refusal without a reason is 400 and calls nothing', async () => {
  for (const body of [{}, { reason: '' }, { reason: '   ' }, { reason: 'a'.repeat(1001) }]) {
    assert.equal((await reject.POST(request(body), ctx)).status, 400, JSON.stringify(body))
  }
  assert.deepEqual(scenario.calls.filter((c) => c.op === 'rpc'), [])
  assert.deepEqual(pushes(), [])
})

test('BR-ROTA-010 items 3 and 6 (#1336): a refusal goes as written on the curator session, then the push with the id only', async () => {
  const res = await reject.POST(request({ reason: 'A foto está escura e a fachada não aparece.' }), ctx)
  assert.equal(res.status, 200)
  assert.deepEqual(rpc('reject_poi_suggestion')[0].args, { p_suggestion_id: SUGGESTION, p_reason: 'A foto está escura e a fachada não aparece.' })
  assert.equal(rpc('reject_poi_suggestion')[0].client, 'operator')
  assert.deepEqual(pushes().map((p) => [p.body, p.auth]), [[{ suggestionId: SUGGESTION }, 'Bearer curator-jwt']])
  assert.ok(!JSON.stringify(pushes()).includes('escura'), 'the reason never reaches the push call')
})

test('BR-ROTA-010 item 6 (#1336): a refusal that was already made answers unchanged and sends no second push', async () => {
  scenario.reject.data = [{ outcome: 'unchanged', kind: 'text' }]
  const res = await reject.POST(request({ reason: 'Outro motivo.' }), ctx)
  assert.deepEqual(await res.json(), { outcome: 'unchanged', kind: 'text' })
  assert.deepEqual(pushes(), [])
})

test('BR-ROTA-009 item 2 (#1336): approving a corrected text sends p_text; the text as sent goes with p_text null', async () => {
  await approve.POST(request({ text: 'O mirante fica no fim da trilha do Pontal.' }), ctx)
  assert.deepEqual(rpc('approve_poi_suggestion')[0].args, {
    p_suggestion_id: SUGGESTION, p_photo_object_path: null, p_as_cover: false, p_text: 'O mirante fica no fim da trilha do Pontal.', p_category: null,
  })
  scenario = fresh()
  await approve.POST(request({}), ctx)
  assert.equal((rpc('approve_poi_suggestion')[0].args as Record<string, unknown>).p_text, null)
  assert.equal(pushes().length, 1)
  assert.equal((await approve.POST(request({ text: '   ' }), ctx)).status, 400)
})

test('BR-ROTA-010 item 2.b and 4.b (#1336): a photo is downloaded on the curator session, re-encoded without EXIF and published by name without the author before the approval', async () => {
  scenario.pending = [row('photo')]
  scenario.approve.data = [{ outcome: 'approved', kind: 'photo' }]
  const res = await approve.POST(request({ text: 'ignored for a photo' }), ctx)
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()))
  const order = scenario.calls.filter((c) => c.op !== 'select').map((c) => `${c.client}:${c.op}:${c.target}`)
  assert.deepEqual(order, [
    'operator:rpc:list_pending_poi_suggestions',
    'operator:download:storage:travel-diary-photos',
    'service:upload:storage:travel-app-images',
    'operator:rpc:approve_poi_suggestion',
  ])
  const target = `suggestions/${POI}/${SUGGESTION}.jpg`
  assert.equal(scenario.uploads[0].path, target)
  assert.equal(scenario.uploads[0].contentType, 'image/jpeg')
  assert.equal((await sharp(scenario.uploads[0].body).metadata()).exif, undefined, 'the public copy carries no EXIF')
  assert.ok(!scenario.uploads[0].body.includes(Buffer.from('AuthorCam')))
  assert.deepEqual(rpc('approve_poi_suggestion')[0].args, { p_suggestion_id: SUGGESTION, p_photo_object_path: target, p_as_cover: false, p_text: null, p_category: null })
})

test('BR-ROTA-010 item 2.b (#1336): a copy that fails approves nothing and tells nobody', async () => {
  scenario.pending = [row('photo')]
  scenario.uploadError = true
  const res = await approve.POST(request({}), ctx)
  assert.equal(res.status, 502)
  assert.equal((await res.json()).error, 'photo_publish_failed')
  assert.deepEqual(rpc('approve_poi_suggestion'), [])
  assert.deepEqual(pushes(), [])
})

test('#1336: a suggestion the author cancelled while the curator looked answers 409 cancelled, and no push', async () => {
  scenario.pending = []
  scenario.approve = { data: null, error: { code: 'TGQ07', details: 'cancelled' } }
  const res = await approve.POST(request({}), ctx)
  assert.equal(res.status, 409)
  assert.equal((await res.json()).error, 'cancelled')
  assert.deepEqual(pushes(), [])
})

test('BR-ROTA-010 item 4 (#1336): a second approval answers unchanged and sends no second push', async () => {
  scenario.approve.data = [{ outcome: 'unchanged', kind: 'text' }]
  const res = await approve.POST(request({}), ctx)
  assert.equal((await res.json()).outcome, 'unchanged')
  assert.deepEqual(pushes(), [])
})

test('BR-ROTA-010 item 6 (#1336): a push that fails never undoes the decision', async () => {
  scenario.push = 'throw'
  const res = await approve.POST(request({}), ctx)
  assert.equal(res.status, 200)
  assert.equal((await res.json()).outcome, 'approved')
})

// ── #1495: the suggestion born from a route, and the category ────────────────

function routeRow(kind: 'text' | 'photo' | 'category', over: Record<string, unknown> = {}): Record<string, unknown> {
  return row(kind === 'category' ? 'text' : kind, {
    kind, origin: 'route', route_id: '55555555-6666-4777-8888-999999999999', route_name: 'Orla de Paraty',
    categories: kind === 'category' ? ['viewpoint', 'historic_site'] : null,
    current_category: kind === 'category' ? 'attraction' : null,
    proposed_text: kind === 'text' ? 'Subi cedo e vi o sol nascer.' : null,
    ...over,
  })
}

test('BR-ROTA-010 item 10 (#1495): the queue carries the origin, the route and, for a category, the suggested and the current one', async () => {
  scenario.pending = [routeRow('category')]
  const res = await list.GET(request(undefined, 'GET'), { params: Promise.resolve({}) })
  const { items } = await res.json()
  assert.deepEqual(
    [items[0].kind, items[0].origin, items[0].route_name, items[0].categories, items[0].current_category],
    ['category', 'route', 'Orla de Paraty', ['viewpoint', 'historic_site'], 'attraction'],
  )
  assert.deepEqual(countByFilter(items), { all: 1, name: 0, text: 0, photo: 0, category: 1, facts: 0 })
  assert.equal(kindOfFilter(parseKindFilter('category')), 'category')
})

test('BR-ROTA-010 item 4.d (#1495): a category is approved with the one the curator chose among the suggested, sent as p_category', async () => {
  scenario.pending = [routeRow('category')]
  scenario.approve.data = [{ outcome: 'approved', kind: 'category' }]
  scenario.push = { status: 409, body: { outcome: 'no_copy' } }
  const errors = mock.method(console, 'error', () => {})
  try {
    const res = await approve.POST(request({ category: 'historic_site' }), ctx)
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { outcome: 'approved', kind: 'category' })
    assert.deepEqual(rpc('approve_poi_suggestion')[0].args, {
      p_suggestion_id: SUGGESTION, p_photo_object_path: null, p_as_cover: false, p_text: null, p_category: 'historic_site',
    })
    assert.equal(pushes().length, 1, 'the sender is called; it answers 409 until the copy writes the variant (notificacoes §22)')
    assert.equal(errors.mock.callCount(), 0, 'the 409 of an approved category is expected, never logged as a failure')
  } finally {
    errors.mock.restore()
  }
})

test('BR-ROTA-010 item 4.d (#1495): a category outside the suggested ones, a missing one, or one on another kind is 400 and approves nothing', async () => {
  for (const [pending, body] of [
    [routeRow('category'), { category: 'museum' }],
    [routeRow('category'), {}],
    [routeRow('category'), { category: ['viewpoint'] }],
    [routeRow('text'), { category: 'viewpoint' }],
    [row('photo'), { category: 'viewpoint' }],
  ] as const) {
    scenario = fresh()
    scenario.pending = [pending]
    const res = await approve.POST(request(body), ctx)
    assert.equal(res.status, 400, JSON.stringify(body))
    assert.equal((await res.json()).error, 'category_invalid')
    assert.deepEqual(rpc('approve_poi_suggestion'), [])
    assert.deepEqual(scenario.uploads, [])
    assert.deepEqual(pushes(), [])
  }
})

test('#1495: TGQ04 DETAIL category is category_invalid; TGQ04 DETAIL text stays text_invalid', () => {
  assert.deepEqual(classifySuggestionError('TGQ04', 'category'), { status: 400, error: 'category_invalid' })
  assert.deepEqual(classifySuggestionError('TGQ04', 'text'), { status: 400, error: 'text_invalid' })
})

test('BR-ROTA-010 item 10.c (#1495): not promoting a route suggestion closes it with p_reason null, answers closed and sends no push', async () => {
  scenario.pending = [routeRow('text')]
  scenario.reject.data = [{ outcome: 'closed', kind: 'text' }]
  const res = await reject.POST(request({ close: true }), ctx)
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { outcome: 'closed', kind: 'text' })
  assert.deepEqual(rpc('reject_poi_suggestion')[0].args, { p_suggestion_id: SUGGESTION, p_reason: null })
  assert.deepEqual(pushes(), [], 'closed is no decision the author hears of')
})

test('BR-ROTA-010 item 3 (#1495): closing a suggestion of the app is refused by the database (TGQ08), no push', async () => {
  scenario.reject = { data: null, error: { code: 'TGQ08' } }
  const res = await reject.POST(request({ close: true }), ctx)
  assert.equal(res.status, 400)
  assert.equal((await res.json()).error, 'reason_invalid')
  assert.deepEqual(pushes(), [])
})

// ── #1496: the edit of a discovered place, from the list of places of the portal ──

const EDIT_A = '77777777-8888-4999-8aaa-bbbbbbbbbbbb'
const EDIT_B = '88888888-9999-4aaa-8bbb-cccccccccccc'

function placesRow(kind: 'name' | 'text' | 'photo', over: Record<string, unknown> = {}): Record<string, unknown> {
  return row(kind === 'name' ? 'text' : kind, {
    kind, origin: 'places', edit_id: EDIT_A, route_id: null, route_name: null, poi_block: 'not_live',
    ...(kind === 'name' ? { proposed_text: 'Mirante do Pontal Velho', current_text: 'Mirante do Pontal', language: null, current_text_language: null } : {}),
    ...over,
  })
}

test('BR-ROTA-010 items 4.d and 11.c (#1496): the suggestions of one edit are one group, where its first one stood; app and route stay alone', () => {
  const items = [
    { suggestion_id: 'a', edit_id: null },
    { suggestion_id: 'b', edit_id: EDIT_A },
    { suggestion_id: 'c', edit_id: EDIT_B },
    { suggestion_id: 'd', edit_id: EDIT_A },
    { suggestion_id: 'e' },
  ]
  assert.deepEqual(groupByEdit(items).map((g) => [g.editId, g.items.map((i) => i.suggestion_id)]), [
    [null, ['a']],
    [EDIT_A, ['b', 'd']],
    [EDIT_B, ['c']],
    [null, ['e']],
  ])
})

test('BR-ROTA-010 item 11 (#1496): the queue carries the origin places, the edit and no route; the name has its chip', async () => {
  scenario.pending = [placesRow('name'), placesRow('text', { suggestion_id: '44444444-2222-4333-8444-555555555555' })]
  const res = await list.GET(request(undefined, 'GET'), { params: Promise.resolve({}) })
  const { items } = await res.json()
  assert.deepEqual(items.map((i: Record<string, unknown>) => [i.kind, i.origin, i.edit_id, i.route_id, i.route_name]), [
    ['name', 'places', EDIT_A, null, null],
    ['text', 'places', EDIT_A, null, null],
  ])
  assert.deepEqual(countByFilter(items), { all: 2, name: 1, text: 1, photo: 0, category: 0, facts: 0 })
  assert.equal(kindOfFilter(parseKindFilter('name')), 'name')
})

test('BR-ROTA-010 item 2.e (#1496): a name is approved with p_text, as sent or as the curator corrected it; its push 409 no_copy is expected', async () => {
  scenario.pending = [placesRow('name')]
  scenario.approve.data = [{ outcome: 'approved', kind: 'name' }]
  scenario.push = { status: 409, body: { outcome: 'no_copy' } }
  const errors = mock.method(console, 'error', () => {})
  try {
    const res = await approve.POST(request({ text: ' Mirante do Pontal Velho de Paraty ' }), ctx)
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { outcome: 'approved', kind: 'name' })
    assert.deepEqual(rpc('approve_poi_suggestion')[0].args, {
      p_suggestion_id: SUGGESTION, p_photo_object_path: null, p_as_cover: false, p_text: 'Mirante do Pontal Velho de Paraty', p_category: null,
    })
    assert.deepEqual(pushes().map((p) => p.body), [{ suggestionId: SUGGESTION }], 'the approval of a name tells the author like the app (item 11.b)')
    assert.equal(errors.mock.callCount(), 0, 'the 409 of an approved name without its variant is not a failure')
  } finally {
    errors.mock.restore()
  }
  scenario = fresh()
  scenario.pending = [placesRow('name')]
  await approve.POST(request({}), ctx)
  assert.equal((rpc('approve_poi_suggestion')[0].args as Record<string, unknown>).p_text, null, 'as sent')
})

test('BR-ROTA-010 item 2.e (#1496): a name over 60 characters is 400 name_invalid before any call; TGQ04 DETAIL name is name_invalid', async () => {
  scenario.pending = [placesRow('name')]
  const res = await approve.POST(request({ text: 'a'.repeat(61) }), ctx)
  assert.equal(res.status, 400)
  assert.equal((await res.json()).error, 'name_invalid')
  assert.deepEqual(rpc('approve_poi_suggestion'), [])
  assert.deepEqual(pushes(), [])
  assert.deepEqual(classifySuggestionError('TGQ04', 'name'), { status: 400, error: 'name_invalid' })
  assert.deepEqual(parseCorrectedText('a'.repeat(60), null, 60), { ok: true, text: 'a'.repeat(60) })
})

test('BR-ROTA-010 items 3, 6 and 11.b (#1496): a places suggestion is refused with the reason and tells the author; closing it is refused by the database (TGQ08)', async () => {
  scenario.pending = [placesRow('name')]
  scenario.reject.data = [{ outcome: 'rejected', kind: 'name' }]
  const res = await reject.POST(request({ reason: 'O nome tem o telefone do lugar.' }), ctx)
  assert.equal(res.status, 200)
  assert.deepEqual(rpc('reject_poi_suggestion')[0].args, { p_suggestion_id: SUGGESTION, p_reason: 'O nome tem o telefone do lugar.' })
  assert.deepEqual(pushes().map((p) => p.body), [{ suggestionId: SUGGESTION }])
  assert.ok(!JSON.stringify(pushes()).includes('telefone'))

  scenario = fresh()
  scenario.pending = [placesRow('name')]
  scenario.reject = { data: null, error: { code: 'TGQ08' } }
  const closed = await reject.POST(request({ close: true }), ctx)
  assert.equal(closed.status, 400)
  assert.deepEqual(pushes(), [])
})
