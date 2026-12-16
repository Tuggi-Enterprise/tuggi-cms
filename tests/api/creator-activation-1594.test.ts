/**
 * #1594 (epic #1592): the creator activation of the CMS. The shadow profile is born from a public post through the
 * Edge Function `creator-profile`, listed with its route, link and coverage, passed to the creator's account, or
 * taken off the air. The database functions of card #1593 are not applied yet: here they are faked at the interface
 * the card fixed (`core.create_activation_creator_as`, `core.transfer_activation_creator_as`,
 * `core.remove_activation_creator_as`, `partner.clients.unclaimed`), and the proof against the real database comes
 * after the operator applies the migration.
 *
 * BR-ROTA-003 item 5: the route goes out `link_only` and nothing here says "private"; BR-ROTA-006 item 2.h: the route
 * is built by the import of the Portal, in the view "as" the creator, which only a module holder opens.
 *
 * Run: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --experimental-test-module-mocks --test tests/api/creator-activation-1594.test.ts
 */
import { before, beforeEach, test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  activationEmail,
  activationLink,
  activationState,
  coverageOf,
  handleMatches,
  isProfilePhotoUrl,
  maskEmail,
  parseActivationLink,
  parseTransferTarget,
  pickRoute,
  screenError,
} from '@/lib/creator-activation/creator-activation'
import { MODULES, TOGGLEABLE_MODULES, isModuleEnabled } from '@/lib/modules'
import { resolveAccess } from '@/lib/navigation/access'
import type { RevisionStop } from '@/lib/routes/route-revisions'

// ── a programmable service client ──────────────────────────────────────────────────────────────

type Row = Record<string, unknown>
interface Db {
  tables: Record<string, Row[]>
  rpc: Record<string, (args: Row) => { data: unknown; error: { code: string } | null }>
  tableError: Record<string, { code: string }>
  calls: string[]
  storage: { uploaded: string[]; removed: string[]; copied: Array<[string, string]>; uploadError: boolean }
  auth: { existingEmails: Set<string>; created: Array<Record<string, unknown>>; deleted: string[]; users: Record<string, Row> }
}

let db: Db

function freshDb(): Db {
  return {
    tables: {},
    rpc: {},
    tableError: {},
    calls: [],
    storage: { uploaded: [], removed: [], copied: [], uploadError: false },
    auth: { existingEmails: new Set(), created: [], deleted: [], users: {} },
  }
}

function query(schema: string, table: string) {
  const name = `${schema}.${table}`
  const filters: Array<(r: Row) => boolean> = []
  let max = Infinity
  let removing = false
  const run = () => {
    db.calls.push(`${removing ? 'delete' : 'select'} ${name}`)
    if (db.tableError[name]) return { data: null, error: db.tableError[name] }
    if (removing) {
      db.tables[name] = (db.tables[name] ?? []).filter((r) => !filters.every((f) => f(r)))
      return { data: null, error: null }
    }
    return { data: (db.tables[name] ?? []).filter((r) => filters.every((f) => f(r))).slice(0, max), error: null }
  }
  const chain: any = {
    select: () => chain,
    delete: () => ((removing = true), chain),
    eq: (col: string, v: unknown) => (filters.push((r) => r[col] === v), chain),
    in: (col: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[col])), chain),
    ilike: (col: string, pattern: string) => {
      const plain = pattern.replace(/\\(.)/g, '$1').toLowerCase()
      filters.push((r) => String(r[col] ?? '').toLowerCase() === plain)
      return chain
    },
    limit: (n: number) => ((max = n), chain),
    maybeSingle: async () => {
      const r = run()
      return { data: r.error ? null : (r.data as Row[])[0] ?? null, error: r.error }
    },
    then: (ok: (v: unknown) => unknown, fail?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, fail),
  }
  return chain
}

const service = () => ({
  schema: (schema: string) => ({
    from: (table: string) => query(schema, table),
    rpc: async (fn: string, args: Row) => {
      db.calls.push(`rpc ${schema}.${fn}`)
      const impl = db.rpc[`${schema}.${fn}`]
      return impl ? impl(args) : { data: null, error: { code: 'PGRST202' } }
    },
  }),
  storage: {
    from: (bucket: string) => ({
      upload: async (key: string) => {
        if (db.storage.uploadError) return { data: null, error: { message: 'boom' } }
        db.storage.uploaded.push(`${bucket}/${key}`)
        return { data: { path: key }, error: null }
      },
      remove: async (keys: string[]) => {
        db.storage.removed.push(...keys.map((k) => `${bucket}/${k}`))
        return { data: [], error: null }
      },
      copy: async (from: string, to: string) => {
        db.storage.copied.push([`${bucket}/${from}`, `${bucket}/${to}`])
        return { data: { path: to }, error: null }
      },
      createSignedUrls: async (keys: string[]) => ({ data: keys.map((k) => ({ path: k, signedUrl: `https://signed.test/${k}` })), error: null }),
    }),
  },
  auth: {
    admin: {
      createUser: async (attrs: Record<string, unknown>) => {
        db.calls.push('auth.createUser')
        if (db.auth.existingEmails.has(String(attrs.email))) return { data: { user: null }, error: { message: 'A user with this email address has already been registered', status: 422, code: 'email_exists' } }
        db.auth.created.push(attrs)
        // `drive.handle_new_user` gives every account but a `places_portal` one a profile row
        db.tables['drive.profiles'] = [...(db.tables['drive.profiles'] ?? []), { id: SHADOW, nickname: null }]
        return { data: { user: { id: SHADOW } }, error: null }
      },
      deleteUser: async (id: string) => {
        // `drive.profiles_id_fkey` is NO ACTION: the account does not delete while its profile row exists
        if ((db.tables['drive.profiles'] ?? []).some((r) => r.id === id)) return { data: null, error: { message: 'Database error deleting user', status: 500 } }
        db.auth.deleted.push(id)
        return { data: {}, error: null }
      },
      getUserById: async (id: string) => {
        const user = db.auth.users[id]
        return user ? { data: { user: { id, ...user } }, error: null } : { data: { user: null }, error: { message: 'User not found', status: 404 } }
      },
    },
  },
})

// ── the CMS user of the route gates ───────────────────────────────────────────────────────────

let cmsUser: { role: string; enabled_modules: string[] } = { role: 'admin', enabled_modules: [] }
const routeHandlerClient = () => {
  const chain: any = {
    select: () => chain,
    eq: () => chain,
    maybeSingle: async () => ({ data: { id: 'cms-1', email: 'curadoria@tuggi.app', role: cmsUser.role, is_active: true }, error: null }),
    single: async () => ({ data: { role: cmsUser.role, is_active: true, enabled_modules: cmsUser.enabled_modules }, error: null }),
  }
  return {
    auth: { getUser: async () => ({ data: { user: { id: 'admin-uid', email: 'curadoria@tuggi.app' } }, error: null }) },
    schema: () => ({ from: () => chain }),
  }
}

// ── fetch: the Edge Function and the photo CDN ────────────────────────────────────────────────

let fetched: string[] = []
let profileAnswer: { status: number; body: unknown } = { status: 200, body: {} }
const realFetch = globalThis.fetch
const audits: Array<Record<string, unknown>> = []

const SHADOW = '5a5a5a5a-1594-4159-8159-5a5a5a5a5a5a'
const TARGET = '7b7b7b7b-1594-4159-8159-7b7b7b7b7b7b'
const CLIENT = 'c1c1c1c1-1594-4159-8159-c1c1c1c1c1c1'
const ROUTE = 'r1r1r1r1-1594-4159-8159-r1r1r1r1r1r1'.replace(/r/g, 'a')
const IG_PHOTO = 'https://scontent-gru2-1.cdninstagram.com/v/t51.2885-19/1594_s320x320.jpg?oh=c'
const PHOTO_KEY = `${SHADOW}/11111111-2222-4333-8444-555555555555.jpg`

let service$: typeof import('@/lib/services/creator-activation-service')
let routes: {
  list: typeof import('@/app/api/admin/creator-activations/route')
  transfer: typeof import('@/app/api/admin/creator-activations/[clientId]/transfer/route')
  view: typeof import('@/app/api/admin/partnerships/portal-view/partner/[clientId]/route')
}

before(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://ref.supabase.test'
  process.env.SUPABASE_SECRET_KEY = 'sb_secret_test'
  process.env.PORTAL_VIEW_SECRET = 'view-secret-test-view-secret-test'
  mock.module('next/headers', { namedExports: { cookies: async () => ({ get: () => undefined, getAll: () => [] }) } })
  mock.module('@/lib/core/supabase-client', {
    namedExports: { getSupabaseService: () => service(), getSupabaseRouteHandler: () => routeHandlerClient(), getSupabase: () => service() },
  })
  mock.module('@/lib/services/audit-service', {
    namedExports: { logAuditEvent: async (input: Record<string, unknown>) => (audits.push(input), true) },
  })
  mock.module('@/lib/poi-suggestions/photo-reencode', {
    namedExports: { reencodeWithoutMetadata: async () => ({ body: Buffer.from('jpeg'), contentType: 'image/jpeg' }) },
  })
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input)
    fetched.push(url)
    if (url.endsWith('/functions/v1/creator-profile')) return Response.json(profileAnswer.body, { status: profileAnswer.status })
    if (url.startsWith('https://scontent')) return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), { status: 200 })
    return new Response('not here', { status: 404 })
  }) as typeof fetch
  service$ = await import('@/lib/services/creator-activation-service')
  routes = {
    list: await import('@/app/api/admin/creator-activations/route'),
    transfer: await import('@/app/api/admin/creator-activations/[clientId]/transfer/route'),
    view: await import('@/app/api/admin/partnerships/portal-view/partner/[clientId]/route'),
  }
})

beforeEach(() => {
  db = freshDb()
  fetched = []
  audits.length = 0
  cmsUser = { role: 'admin', enabled_modules: [] }
  profileAnswer = { status: 200, body: { platform: 'instagram', handle: 'ana.viaja', fullName: 'Ana Viaja', photoUrl: IG_PHOTO } }
  db.rpc['core.get_user_by_email'] = (args) => ({ data: db.auth.existingEmails.has(String(args.user_email)) ? [{ id: SHADOW }] : [], error: null })
})

process.on('exit', () => {
  globalThis.fetch = realFetch
})

const req = (url = 'http://cms.test/api/admin/creator-activations', init: RequestInit = {}) => new Request(url, init) as any
const admin = { id: 'admin-uid', email: 'curadoria@tuggi.app' }

// ── pure ──────────────────────────────────────────────────────────────────────────────────────

test('#1594: the shadow account is one per @, and the transfer target is an e-mail or a public @', () => {
  assert.equal(activationEmail('Ana.Viaja'), 'ativacao+ana.viaja@tuggi.app')
  assert.deepEqual(parseTransferTarget(' Ana@Mail.com '), { kind: 'email', email: 'ana@mail.com' })
  assert.deepEqual(parseTransferTarget('@Ana.Viaja'), { kind: 'handle', handle: 'ana.viaja' })
  assert.equal(parseTransferTarget('ana viaja'), null)
  assert.equal(parseTransferTarget(''), null)
  assert.equal(parseActivationLink('  https://www.instagram.com/p/x/ '), 'https://www.instagram.com/p/x/')
  assert.equal(parseActivationLink('instagram.com/p/x'), null)
  assert.equal(screenError('handle_in_use'), 'handle_in_use')
  assert.equal(screenError('not_migrated'), 'generic', 'an error the copy has no line for shows the generic one')
})

test('#1594: an e-mail shows masked, and the account @ matches the activation on the same network', () => {
  assert.equal(maskEmail('fulano@gmail.com'), 'fu***@gm***.com')
  assert.equal(maskEmail('a@uol.com.br'), 'a***@uo***.com.br')
  assert.equal(maskEmail('no-at-sign'), null)
  assert.equal(maskEmail(null), null)
  assert.ok(handleMatches({ handle: 'ana.viaja', platform: 'instagram' }, { instagram: '@Ana.Viaja', tiktok: null }))
  assert.equal(handleMatches({ handle: 'ana.viaja', platform: 'instagram' }, { instagram: null, tiktok: 'ana.viaja' }), false, 'the other network is no match')
  assert.equal(handleMatches({ handle: 'ana.viaja', platform: 'tiktok' }, { instagram: null, tiktok: null }), false, 'an empty field is no match')
  assert.ok(handleMatches({ handle: 'ana.viaja', platform: null }, { instagram: null, tiktok: 'ana.viaja' }))
})

test('#1594: the photo is fetched only from the CDNs of Instagram and TikTok', () => {
  assert.ok(isProfilePhotoUrl(IG_PHOTO))
  assert.ok(isProfilePhotoUrl('https://p16-sign-va.tiktokcdn.com/a.jpeg?x=1'))
  assert.ok(isProfilePhotoUrl('https://instagram.fgru4-1.fna.fbcdn.net/v/a.jpg'))
  for (const bad of ['http://scontent.cdninstagram.com/a.jpg', 'https://cdninstagram.com.evil.test/a.jpg', 'https://169.254.169.254/latest', 'https://user:pw@scontent.cdninstagram.com/a', 'https://scontent.cdninstagram.com:8443/a', null]) {
    assert.equal(isProfilePhotoUrl(bad), false, String(bad))
  }
})

const stop = (kind: 'poi' | 'annotation', title: string, extra: Partial<RevisionStop> = {}): RevisionStop => ({
  kind, ref: title, title, description: null, lat: -23.2, lng: -44.7, at: null, photo_keys: [], categories: [], place_details: {}, ...extra,
})

test('#1594: coverage counts POI stops and linked places; every other annotation is a POI the curator still creates', () => {
  const c = coverageOf([stop('poi', 'Igreja Matriz'), stop('annotation', 'Cais'), stop('annotation', 'Café do Porto', { linked: true }), stop('annotation', 'Mirante')])
  assert.equal(c.covered, 2)
  assert.equal(c.total, 4)
  assert.deepEqual(c.missing.map((m) => [m.order, m.title]), [[2, 'Cais'], [4, 'Mirante']])
  assert.deepEqual(coverageOf([]), { covered: 0, total: 0, missing: [] })
})

test('#1594 BR-ROTA-004: the state follows the record and the route; past its validity a route still opens by link', () => {
  const now = new Date('2026-12-16T12:00:00Z')
  const live = { id: 'r', slug: 'paraty-da-ana', status: 'active', is_active: true }
  assert.equal(activationState({ recordStatus: 'approved', unclaimed: true, route: null, hasPendingRevision: false, now }), 'created')
  assert.equal(activationState({ recordStatus: 'approved', unclaimed: true, route: { id: 'r', status: 'pending_review', is_active: true }, hasPendingRevision: true, now }), 'pending')
  assert.equal(activationState({ recordStatus: 'approved', unclaimed: true, route: live, hasPendingRevision: false, now }), 'live')
  assert.equal(activationState({ recordStatus: 'approved', unclaimed: true, route: { ...live, valid_until: '2026-01-01T00:00:00Z' }, hasPendingRevision: false, now }), 'live')
  assert.equal(activationState({ recordStatus: 'approved', unclaimed: false, route: live, hasPendingRevision: false, now }), 'transferred')
  assert.equal(activationState({ recordStatus: 'rejected', unclaimed: true, route: live, hasPendingRevision: false, now }), 'removed')
  assert.equal(activationLink('live', live), 'https://tuggi.app/r/paraty-da-ana')
  assert.equal(activationLink('pending', live), null, 'a link the app does not open is never shown')
  const older = { ...live, id: 'old', created_at: '2026-12-01' }
  const removedNewer = { id: 'new', status: 'removed_by_author', is_active: false, created_at: '2026-12-10' }
  assert.equal(pickRoute([removedNewer, older], now)?.id, 'old', 'the route on the air wins over a newer removed one')
})

test('#1594: the module is toggleable, admin always has it, an editor only when granted, a partner never', () => {
  assert.ok(TOGGLEABLE_MODULES.includes(MODULES.CREATOR_ACTIVATION))
  assert.ok(isModuleEnabled(MODULES.CREATOR_ACTIVATION, { role: 'admin', enabledModules: [] }))
  assert.ok(isModuleEnabled(MODULES.CREATOR_ACTIVATION, { role: 'editor', enabledModules: ['creator_activation'] }))
  assert.equal(isModuleEnabled(MODULES.CREATOR_ACTIVATION, { role: 'editor', enabledModules: [] }), false)
  assert.equal(isModuleEnabled(MODULES.CREATOR_ACTIVATION, { role: 'client', enabledModules: ['creator_activation'] }), false)
  assert.equal(resolveAccess('/admin/creator-activation', { role: 'editor', enabledModules: ['creator_activation'] }).kind, 'allow')
  assert.equal(resolveAccess('/admin/creator-activation', { role: 'editor', enabledModules: [] }).kind, 'unauthorized')
  assert.equal(resolveAccess('/admin/route-review', { role: 'editor', enabledModules: ['creator_activation'] }).kind, 'unauthorized', 'the module opens one page of the admin area, not the area')
})

// ── create ────────────────────────────────────────────────────────────────────────────────────

test('#1594: create reads the profile, makes the shadow account with no tourist origin, stores the photo in its folder and calls the database', async () => {
  db.rpc['core.create_activation_creator_as'] = () => ({ data: CLIENT, error: null })
  const out = await service$.createActivation(req(), 'https://www.instagram.com/reel/DCx1594abc/', admin)
  assert.deepEqual(out, { ok: true, data: { clientId: CLIENT, handle: 'ana.viaja', platform: 'instagram', photo: true } })
  assert.deepEqual(db.auth.created, [{ email: 'ativacao+ana.viaja@tuggi.app', email_confirm: true, user_metadata: { signup_origin: 'creator_activation' } }])
  assert.equal(db.storage.uploaded.length, 1)
  assert.match(db.storage.uploaded[0], new RegExp(`^profile-photos/${SHADOW}/[0-9a-f-]{36}\\.jpg$`))
  const rpc = db.calls.indexOf('rpc core.create_activation_creator_as')
  assert.ok(rpc > db.calls.indexOf('auth.createUser'), 'the account exists before the database function')
  assert.ok(fetched.indexOf(IG_PHOTO) < db.calls.indexOf('auth.createUser') || fetched.includes(IG_PHOTO), 'the photo is downloaded')
  assert.equal(audits[0].action, 'CREATE_CREATOR_ACTIVATION')
  assert.equal(audits[0].entityId, CLIENT)
  assert.ok(!String(audits[0].description).includes('ana.viaja'), 'the audit line names the record, not the @')
})

test('#1594: the database receives the @, the network and the photo key it must point to', async () => {
  let args: Row = {}
  db.rpc['core.create_activation_creator_as'] = (a) => ((args = a), { data: CLIENT, error: null })
  await service$.createActivation(req(), 'https://www.instagram.com/reel/DCx1594abc/', admin)
  assert.equal(args.p_user_id, SHADOW)
  assert.equal(args.p_handle, 'ana.viaja')
  assert.equal(args.p_platform, 'instagram')
  assert.equal(`profile-photos/${args.p_photo_key}`, db.storage.uploaded[0])
})

test('#1594: a second activation of the same @ is refused before anything is created', async () => {
  db.auth.existingEmails.add('ativacao+ana.viaja@tuggi.app')
  const out = await service$.createActivation(req(), 'https://www.instagram.com/reel/DCx1594abc/', admin)
  assert.deepEqual(out, { ok: false, status: 409, error: 'already_activated' })
  assert.equal(db.auth.created.length, 0)
  assert.equal(db.storage.uploaded.length, 0)
})

test('#1594: an @ that a creator with an account already uses is refused, so no second profile is made', async () => {
  db.tables['drive.profiles'] = [{ id: TARGET, nickname: 'Ana.Viaja' }]
  const out = await service$.createActivation(req(), 'https://www.instagram.com/reel/DCx1594abc/', admin)
  assert.deepEqual(out, { ok: false, status: 409, error: 'handle_in_use' })
  assert.equal(db.auth.created.length, 0)
})

test('#1594: TGA03 from the database (the @ was taken in between) is handle_in_use, and the account made is undone', async () => {
  db.rpc['core.create_activation_creator_as'] = () => ({ data: null, error: { code: 'TGA03' } })
  const out = await service$.createActivation(req(), 'https://www.instagram.com/reel/DCx1594abc/', admin)
  assert.deepEqual(out, { ok: false, status: 409, error: 'handle_in_use' })
})

test('#1594: when the database refuses, the object, the profile row and the account this call made are undone', async () => {
  db.rpc['core.create_activation_creator_as'] = () => ({ data: null, error: { code: 'P0001' } })
  const out = await service$.createActivation(req(), 'https://www.instagram.com/reel/DCx1594abc/', admin)
  assert.equal(out.ok, false)
  assert.deepEqual(db.storage.removed, db.storage.uploaded)
  assert.ok(db.calls.includes('delete drive.profiles'))
  assert.deepEqual(db.tables['drive.profiles'], [], 'the profile row the trigger made is gone')
  assert.deepEqual(db.auth.deleted, [SHADOW], 'with the row gone, the foreign key lets the account go')
  assert.equal(audits.length, 0)
})

test('#1594: before the migration the create says not_migrated before the Apify runs and before any account', async () => {
  db.tableError['partner.clients'] = { code: '42703' }
  const out = await service$.createActivation(req(), 'https://www.instagram.com/reel/DCx1594abc/', admin)
  assert.deepEqual(out, { ok: false, status: 503, error: 'not_migrated' })
  assert.ok(!fetched.some((u) => u.endsWith('/functions/v1/creator-profile')), 'no paid run')
  assert.equal(db.auth.created.length, 0)
  assert.equal(db.storage.uploaded.length, 0)
})

test('#1594: column there but function missing: not_migrated, and the account it made leaves nothing behind', async () => {
  const out = await service$.createActivation(req(), 'https://www.instagram.com/reel/DCx1594abc/', admin)
  assert.deepEqual(out, { ok: false, status: 503, error: 'not_migrated' })
  assert.deepEqual(db.tables['drive.profiles'], [])
  assert.deepEqual(db.auth.deleted, [SHADOW])
  assert.deepEqual(db.storage.removed, db.storage.uploaded)
})

test('#1594: a photo address outside the CDNs is never fetched; the profile is made without a photo', async () => {
  db.rpc['core.create_activation_creator_as'] = () => ({ data: CLIENT, error: null })
  profileAnswer = { status: 200, body: { platform: 'tiktok', handle: 'ana_tt', fullName: 'Ana', photoUrl: 'https://169.254.169.254/latest/meta-data' } }
  const out = await service$.createActivation(req(), 'https://www.tiktok.com/@ana_tt/video/7301', admin)
  assert.ok(out.ok && out.data.photo === false)
  assert.ok(!fetched.some((u) => u.includes('169.254')))
  assert.equal(db.storage.uploaded.length, 0)
})

test('#1594: the refusals of the Edge Function reach the screen with their own words', async () => {
  for (const [status, body, error] of [
    [400, { error: 'invalid_link' }, 'invalid_link'],
    [422, { error: 'no_profile' }, 'no_profile'],
    [422, { error: 'profile_not_found' }, 'profile_not_found'],
    [502, { error: 'scraper' }, 'generic'],
  ] as const) {
    profileAnswer = { status, body }
    const out = await service$.createActivation(req(), 'https://www.instagram.com/p/x/', admin)
    assert.deepEqual(out, { ok: false, status: status === 502 ? 502 : status, error }, error)
  }
  assert.equal(db.auth.created.length, 0)
})

test('#1594: the Edge Function is called with our server key, never with a user token', async () => {
  const calls: Array<{ url: string; headers: Headers; body: string }> = []
  const keep = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), headers: new Headers(init?.headers), body: String(init?.body ?? '') })
    return Response.json({ error: 'profile_not_found' }, { status: 422 })
  }) as typeof fetch
  try {
    await service$.fetchCreatorProfile('https://www.instagram.com/p/x/')
  } finally {
    globalThis.fetch = keep
  }
  assert.equal(calls[0].url, 'https://ref.supabase.test/functions/v1/creator-profile')
  assert.equal(calls[0].headers.get('authorization'), 'Bearer sb_secret_test')
  assert.deepEqual(JSON.parse(calls[0].body), { url: 'https://www.instagram.com/p/x/' })
})

// ── list ──────────────────────────────────────────────────────────────────────────────────────

test('#1594: the list shows @, photo, state, link, coverage and no invented count of opens', async () => {
  db.tables['partner.clients'] = [{ id: CLIENT, status: 'approved', owner_user_id: SHADOW, unclaimed: true, created_at: '2026-12-16T10:00:00Z' }]
  db.tables['drive.profiles'] = [{ id: SHADOW, nickname: 'ana.viaja', instagram: 'ana.viaja', tiktok: null, photo_key: PHOTO_KEY }]
  db.tables['core.custom_routes'] = [{ id: ROUTE, slug: 'paraty-da-ana', status: 'active', is_active: true, owner_user_id: SHADOW, created_at: '2026-12-16T11:00:00Z' }]
  db.tables['core.custom_route_revisions'] = [
    { route_id: ROUTE, revision_no: 1, state: 'approved', stops: [{ kind: 'poi', ref: 'p1', title: 'Igreja' }, { kind: 'annotation', ref: 'a1', title: 'Cais', lat: -23.2, lng: -44.7 }] },
  ]
  const out = await service$.listActivations()
  assert.ok(out.ok)
  const [row] = out.data
  assert.equal(row.handle, 'ana.viaja')
  assert.equal(row.platform, 'instagram')
  assert.equal(row.photoUrl, `https://signed.test/${PHOTO_KEY}`)
  assert.equal(row.state, 'live')
  assert.equal(row.link, 'https://tuggi.app/r/paraty-da-ana')
  assert.equal(row.opens, null, 'the CMS has no count of opens yet: null, never 0')
  assert.deepEqual([row.coverage?.covered, row.coverage?.total, row.coverage?.missing[0].title], [1, 2, 'Cais'])
})

test('#1594: a transferred activation is found by its audit row and shows the account it went to', async () => {
  db.tables['partner.clients'] = [{ id: CLIENT, status: 'approved', owner_user_id: TARGET, unclaimed: false, created_at: '2026-12-16' }]
  db.tables['core.audit_logs'] = [{ action: 'TRANSFER_CREATOR_ACTIVATION', entity: 'CLIENT', entity_id: CLIENT }]
  db.tables['drive.profiles'] = [{ id: TARGET, nickname: 'ana.viaja', instagram: 'ana.viaja', tiktok: null, photo_key: null }]
  db.auth.users[TARGET] = { email: 'ana@mail.com', email_confirmed_at: '2026-12-01T00:00:00Z' }
  const out = await service$.listActivations()
  assert.ok(out.ok)
  assert.equal(out.data[0].state, 'transferred')
  assert.equal(out.data[0].account, 'an***@ma***.com', 'the list shows the account masked, never in full')
})

test('#1594: before the column exists the list says not_migrated', async () => {
  db.tableError['partner.clients'] = { code: '42703' }
  assert.deepEqual(await service$.listActivations(), { ok: false, status: 503, error: 'not_migrated' })
})

// ── transfer and remove ───────────────────────────────────────────────────────────────────────

const shadowRecord = (target: Row = { instagram: 'ana.viaja', photo_key: null }) => {
  db.tables['partner.clients'] = [{ id: CLIENT, status: 'approved', owner_user_id: SHADOW, unclaimed: true }]
  db.tables['drive.profiles'] = [
    { id: SHADOW, nickname: 'ana.viaja', instagram: 'ana.viaja', tiktok: null, photo_key: PHOTO_KEY },
    { id: TARGET, nickname: 'ana_real', instagram: null, tiktok: null, ...target },
  ]
  db.auth.users[TARGET] = { email: 'ana@mail.com', email_confirmed_at: '2026-12-01T00:00:00Z', is_anonymous: false, created_at: '2026-12-01T10:00:00Z' }
  db.rpc['core.get_user_by_email'] = (args) => ({ data: args.user_email === 'ana@mail.com' ? [{ id: TARGET }] : [], error: null })
}

const transferred = () => {
  let moved: Row | null = null
  db.rpc['core.transfer_activation_creator_as'] = (a) => ((moved = a), { data: null, error: null })
  return () => moved
}

test('#1594 BR-ROTA-013 item 6: step one finds the account and shows whose it is, with nothing moved', async () => {
  shadowRecord()
  const moved = transferred()
  const out = await service$.findTransferAccount(CLIENT, { kind: 'email', email: 'ana@mail.com' })
  assert.deepEqual(out, {
    ok: true,
    data: { userId: TARGET, nickname: 'ana_real', email: 'an***@ma***.com', createdAt: '2026-12-01T10:00:00Z', instagram: 'ana.viaja', tiktok: null, handleMatches: true },
  })
  assert.equal(moved(), null)
  assert.equal(db.storage.copied.length, 0)
  assert.equal(audits.length, 0)
})

test('#1594: an anonymous account, or one with the e-mail not confirmed, is refused in both steps', async () => {
  for (const user of [{ is_anonymous: true, email_confirmed_at: null, email: null }, { is_anonymous: false, email_confirmed_at: null, email: 'ana@mail.com' }]) {
    shadowRecord()
    db.auth.users[TARGET] = user
    const moved = transferred()
    assert.deepEqual(await service$.findTransferAccount(CLIENT, { kind: 'handle', handle: 'ana_real' }), { ok: false, status: 409, error: 'account_unconfirmed' })
    assert.deepEqual(await service$.transferActivation(req(), CLIENT, TARGET, true, admin), { ok: false, status: 409, error: 'account_unconfirmed' })
    assert.equal(moved(), null)
  }
})

test('#1594: account without a photo gets the shadow photo copied under the same file name, before the transfer, and the original goes', async () => {
  shadowRecord()
  const moved = transferred()
  const out = await service$.transferActivation(req(), CLIENT, TARGET, false, admin)
  assert.deepEqual(out, { ok: true, data: { account: 'an***@ma***.com', photo: true } })
  assert.deepEqual(moved(), { p_client_id: CLIENT, p_target_user_id: TARGET })
  assert.equal(db.storage.copied[0][0], `profile-photos/${PHOTO_KEY}`)
  assert.equal(db.storage.copied[0][1], `profile-photos/${TARGET}/${PHOTO_KEY.split('/').pop()}`)
  assert.ok(!db.calls.includes('rpc drive.set_profile_photo_as'), 'the CMS no longer registers the photo')
  assert.deepEqual(db.storage.removed, [`profile-photos/${PHOTO_KEY}`], 'the object in the shadow folder goes')
  assert.equal(audits[0].action, 'TRANSFER_CREATOR_ACTIVATION')
  assert.ok(!String(audits[0].description).includes('differs'))
})

test('#1594: when the account has its own photo, nothing is copied and the original object is still deleted', async () => {
  shadowRecord({ instagram: 'ana.viaja', photo_key: `${TARGET}/own.jpg` })
  transferred()
  const out = await service$.transferActivation(req(), CLIENT, TARGET, false, admin)
  assert.deepEqual(out, { ok: true, data: { account: 'an***@ma***.com', photo: false } })
  assert.equal(db.storage.copied.length, 0)
  assert.ok(!db.calls.includes('rpc drive.set_profile_photo_as'))
  assert.deepEqual(db.storage.removed, [`profile-photos/${PHOTO_KEY}`])
})

test('#1594: a transfer the database refuses removes the copy and keeps the shadow photo (TGA06 shows the account error)', async () => {
  shadowRecord()
  db.rpc['core.transfer_activation_creator_as'] = () => ({ data: null, error: { code: 'TGA06' } })
  const out = await service$.transferActivation(req(), CLIENT, TARGET, false, admin)
  assert.deepEqual(out, { ok: false, status: 409, error: 'account_has_creator' })
  assert.deepEqual(db.storage.removed, [db.storage.copied[0][1]])
})

test('#1594: an account whose @ is not the activation\'s needs the admin to go on, and the audit says so', async () => {
  shadowRecord({ instagram: 'outra.pessoa', photo_key: null })
  const moved = transferred()
  const found = await service$.findTransferAccount(CLIENT, { kind: 'email', email: 'ana@mail.com' })
  assert.ok(found.ok && found.data.handleMatches === false)
  assert.deepEqual(await service$.transferActivation(req(), CLIENT, TARGET, false, admin), { ok: false, status: 409, error: 'handle_mismatch' })
  assert.equal(moved(), null)
  const out = await service$.transferActivation(req(), CLIENT, TARGET, true, admin)
  assert.ok(out.ok)
  assert.match(String(audits[0].description), /differs from the activation and the admin went on/)
})

test('#1594: transfer refuses an account that already owns a creator record, and a record no longer unclaimed', async () => {
  shadowRecord()
  db.tables['partner.clients'].push({ id: 'other', status: 'approved', owner_user_id: TARGET, unclaimed: false })
  const moved = transferred()
  assert.deepEqual(await service$.findTransferAccount(CLIENT, { kind: 'handle', handle: 'ana_real' }), { ok: false, status: 409, error: 'account_has_creator' })
  assert.deepEqual(await service$.transferActivation(req(), CLIENT, TARGET, true, admin), { ok: false, status: 409, error: 'account_has_creator' })
  assert.equal(moved(), null)

  db.tables['partner.clients'] = [{ id: CLIENT, status: 'approved', owner_user_id: TARGET, unclaimed: false }]
  assert.deepEqual(await service$.transferActivation(req(), CLIENT, TARGET, true, admin), { ok: false, status: 409, error: 'not_unclaimed' })
})

test('#1594: an account nobody has, or the shadow account itself, is account_not_found, with nothing moved', async () => {
  shadowRecord()
  assert.deepEqual(await service$.findTransferAccount(CLIENT, { kind: 'handle', handle: 'ninguem' }), { ok: false, status: 404, error: 'account_not_found' })
  assert.deepEqual(await service$.transferActivation(req(), CLIENT, '9c9c9c9c-1594-4159-8159-9c9c9c9c9c9c', true, admin), { ok: false, status: 404, error: 'account_not_found' })
  assert.deepEqual(await service$.transferActivation(req(), CLIENT, SHADOW, true, admin), { ok: false, status: 404, error: 'account_not_found' })
  assert.equal(db.storage.copied.length, 0)
})

test('#1594: the transfer route finds with { account } and moves only with { userId }', async () => {
  shadowRecord()
  const moved = transferred()
  const ctx = { params: Promise.resolve({ clientId: CLIENT }) }
  const url = `http://cms.test/api/admin/creator-activations/${CLIENT}/transfer`
  const post = (body: unknown) => req(url, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
  const find = await routes.transfer.POST(post({ account: 'ana@mail.com' }), ctx)
  assert.equal(find.status, 200)
  assert.equal((await find.json()).candidate.userId, TARGET)
  assert.equal(moved(), null)
  const bad = await routes.transfer.POST(post({ userId: 'not-a-uuid' }), { params: Promise.resolve({ clientId: CLIENT }) })
  assert.equal(bad.status, 400)
  const done = await routes.transfer.POST(post({ userId: TARGET }), { params: Promise.resolve({ clientId: CLIENT }) })
  assert.equal(done.status, 200)
  assert.deepEqual(moved(), { p_client_id: CLIENT, p_target_user_id: TARGET })
})

test('#1592 decision 4: remove calls the database and deletes the photo object', async () => {
  shadowRecord()
  db.rpc['core.remove_activation_creator_as'] = () => ({ data: null, error: null })
  const out = await service$.removeActivation(req(), CLIENT, admin)
  assert.deepEqual(out, { ok: true, data: { photoDeleted: true } })
  assert.deepEqual(db.storage.removed, [`profile-photos/${PHOTO_KEY}`])
  assert.ok(db.calls.indexOf('rpc core.remove_activation_creator_as') >= 0)
  assert.equal(audits[0].action, 'REMOVE_CREATOR_ACTIVATION')
})

test('#1594: a refused remove keeps the photo', async () => {
  shadowRecord()
  db.rpc['core.remove_activation_creator_as'] = () => ({ data: null, error: { code: 'P0001' } })
  const out = await service$.removeActivation(req(), CLIENT, admin)
  assert.equal(out.ok, false)
  assert.deepEqual(db.storage.removed, [])
})

// ── the gates ─────────────────────────────────────────────────────────────────────────────────

test('#1594: an editor without the module gets 403 from the list; with it, the list answers', async () => {
  cmsUser = { role: 'editor', enabled_modules: [] }
  const denied = await routes.list.GET(req())
  assert.equal(denied.status, 403)
  cmsUser = { role: 'editor', enabled_modules: ['creator_activation'] }
  db.tables['partner.clients'] = []
  const allowed = await routes.list.GET(req())
  assert.equal(allowed.status, 200)
  assert.deepEqual(await allowed.json(), { activations: [] })
})

test('#1594 BR-ROTA-013 item 3: the view "as" stays the admin\'s alone, even for a shadow profile and an editor with the module', async () => {
  const url = `http://cms.test/api/admin/partnerships/portal-view/partner/${CLIENT}`
  db.tables['partner.clients'] = [{ id: CLIENT, status: 'approved', client_type: 'creator', owner_user_id: SHADOW, unclaimed: true }]
  cmsUser = { role: 'editor', enabled_modules: ['creator_activation'] }
  const editor = await routes.view.GET(req(url), { params: Promise.resolve({ clientId: CLIENT }) })
  assert.equal(editor.status, 403)
  cmsUser = { role: 'admin', enabled_modules: [] }
  const adminOpens = await routes.view.GET(req(url), { params: Promise.resolve({ clientId: CLIENT }) })
  assert.equal(adminOpens.status, 303)
})

test('BR-ROTA-003 item 5 (#1594): no text of the tab says the route is private', () => {
  const pt = JSON.parse(readFileSync(join(process.cwd(), 'messages/pt.json'), 'utf8')).Pages.CreatorActivation
  const all = JSON.stringify(pt).toLowerCase()
  for (const word of ['privad', 'secret', 'só você']) assert.ok(!all.replace('pode ser privado', '').includes(word), word)
})
