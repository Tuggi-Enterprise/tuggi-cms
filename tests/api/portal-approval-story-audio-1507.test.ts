/**
 * #1507 (#1505 item 9): the approval of a Portal Locais submission publishes the audio the owner heard when the
 * story is approved unchanged. `approvePortalSubmission` → REAL `applyPartnerPlaceDescription` (stateful fake of the
 * pt/male row, `setup/fake-description-db.ts`) → REAL `publishOwnerStoryAudio`, against a fake service client that
 * holds `partner.place_story_audio_for_text`, the two buckets and the `audio_url` write. Contract:
 * `docs/contracts/places-cms.md` (workspace), "O áudio guardado e a aprovação". Nothing touches a real database.
 *
 * Run with: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --experimental-test-module-mocks --test tests/api/portal-approval-story-audio-1507.test.ts
 */

import { test, before, beforeEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import { createDescriptionOperator, freshDescWorld, type DescWorld } from './setup/fake-description-db'

const SUB = '11111111-1111-4111-8111-111111111111'
const POI = '22222222-2222-4222-8222-222222222222'
const CLIENT = '33333333-3333-4333-8333-333333333333'
const CMS_OP = '44444444-4444-4444-8444-444444444444'
const GEN = '55555555-5555-4555-8555-555555555555'
const NOW = new Date('2026-12-08T23:00:00.000Z')
const STORY = 'Você está passando pela Cantina da Lagoa. O seu Aurélio abriu a casa em 1962.'
const MASTER = `master_audio/${POI}/${POI}-pt-br-male.mp3`
const PUBLIC_URL = `https://project.supabase.co/storage/v1/object/public/travel-app-audios/${MASTER}`

let d: DescWorld
let transitioned: string[]
let operator: unknown
/** What `place_story_audio_for_text` answers: a row, no row, or an error code. */
let audioForText: { data?: unknown; error?: { code: string } }
let lookups: Record<string, unknown>[]
let downloads: string[]
let uploads: { bucket: string; path: string; contentType?: string; upsert?: boolean }[]
let audioWrites: { values: Record<string, unknown>; filters: [string, unknown][] }[]
let readModel: unknown[]
let downloadFails: boolean

function reset(over: { story?: string } = {}) {
  d = freshDescWorld({ partnerClientId: null })
  transitioned = []
  answers = { trade_name: 'Cantina da Lagoa', category: 'bar_cafe', city: 'Saquarema', state: 'RJ', district: 'Itaúna', address_street: 'Rua da Lagoa', story_script: `  ${over.story ?? STORY}  ` }
  audioForText = { data: [{ generation_id: GEN, audio_path: `${SUB}/${GEN}.mp3` }] }
  lookups = []
  downloads = []
  uploads = []
  audioWrites = []
  readModel = []
  downloadFails = false
  operator = createDescriptionOperator(d, () => {
    const q: Record<string, unknown> = {}
    Object.assign(q, { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { partner_client_id: d.partnerClientId }, error: null }) })
    return q
  })
}
let answers: Record<string, unknown> = {}

function submissionsTable() {
  let update: Record<string, unknown> | null = null
  const q: Record<string, unknown> = {}
  Object.assign(q, {
    select: () => q,
    eq: () => q,
    or: () => q,
    update: (values: Record<string, unknown>) => ((update = values), q),
    maybeSingle: async () => ({ data: { id: SUB, status: 'in_review', answers, attraction_id: POI }, error: null }),
    then: (resolve: (v: unknown) => unknown) =>
      resolve(update && 'approval_claimed_at' in update && update.approval_claimed_at ? { data: [{ id: SUB }], error: null } : { data: null, error: null }),
  })
  return q
}

/** `core.attraction_descriptions` under the service role: only the `audio_url` write, which lands on the fake row. */
function audioUrlTable() {
  let values: Record<string, unknown> = {}
  const filters: [string, unknown][] = []
  const q: Record<string, unknown> = {}
  Object.assign(q, {
    update: (v: Record<string, unknown>) => ((values = v), q),
    eq: (c: string, v: unknown) => (filters.push([c, v]), q),
    select: () => q,
    then: (resolve: (v: unknown) => unknown) => {
      audioWrites.push({ values, filters })
      const row = d.row
      const holds =
        !!row &&
        filters.every(([c, v]) =>
          c === 'description' ? row.description === v : c === 'language' ? (row.language ?? 'pt-br') === v : c === 'gender' ? (row.gender ?? 'male') === v : c === 'attraction_id' ? v === POI : true
        )
      if (holds) d.row = { ...row!, ...(values as { audio_url: string }) }
      return resolve({ data: holds ? [{ id: 'row-1' }] : [], error: null })
    },
  })
  return q
}

const service = {
  schema: (name: string) => ({
    from: (table: string) => {
      if (name === 'core' && table === 'attraction_descriptions') return audioUrlTable()
      if (table === 'place_acceptances') {
        const q: Record<string, unknown> = {}
        Object.assign(q, {
          select: () => q,
          eq: () => q,
          maybeSingle: async () => ({ data: { id: 'acc-1', email: 'dono@cantina.com.br', plan_choice: 'map_and_description' }, error: null }),
        })
        return q
      }
      if (table === 'clients') {
        const q: Record<string, unknown> = {}
        Object.assign(q, { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { email: 'x', name: 'Cantina' }, error: null }) })
        return q
      }
      return submissionsTable()
    },
    rpc: async (n: string, args: Record<string, unknown>) => {
      if (n === 'place_acceptance_terms_model') return { data: [{ has_commission: false, has_commitment: false }], error: null }
      if (n === 'place_story_audio_for_text') {
        lookups.push(args)
        return { data: audioForText.data ?? null, error: audioForText.error ?? null }
      }
      if (n === 'app_poi_read_build') {
        readModel.push(args)
        return { data: null, error: null }
      }
      transitioned.push(String(args.p_to))
      return { data: args.p_to, error: null }
    },
  }),
  storage: {
    from: (bucket: string) => ({
      download: async (path: string) => {
        downloads.push(`${bucket}/${path}`)
        return downloadFails ? { data: null, error: { message: 'not found' } } : { data: new Blob([new Uint8Array([1, 2, 3])]), error: null }
      },
      upload: async (path: string, _file: unknown, opts: { contentType?: string; upsert?: boolean }) => {
        uploads.push({ bucket, path, ...opts })
        return { data: { path }, error: null }
      },
      getPublicUrl: (path: string) => ({ data: { publicUrl: `https://project.supabase.co/storage/v1/object/public/${bucket}/${path}` } }),
    }),
  },
}

let mod: typeof import('@/lib/services/portal-validation-service')

before(async () => {
  mock.module('@/lib/core/supabase-client', {
    namedExports: {
      getSupabaseService: () => ({ ...service, auth: { admin: { getUserById: async () => ({ data: null, error: null }) } } }),
    },
  })
  mock.module('@/lib/core/place-service', {
    namedExports: {
      placeService: {
        create: async () => POI,
        updateAttraction: async (_id: string, patch: Record<string, unknown>) => {
          if (patch.partner_client_id) d.partnerClientId = String(patch.partner_client_id)
        },
        upsertDetails: async () => undefined,
        setCoordinate: async () => undefined,
      },
    },
  })
  mock.module('@/lib/services/partner-proposal-admin-service', {
    namedExports: {
      findClientByTaxId: async () => null,
      findPromotedSubmission: async () => null,
      createPromotedClient: async () => ({ ok: true, clientId: CLIENT, created: true }),
    },
  })
  mock.module('@/lib/services/client-service', {
    namedExports: { ClientService: { approveClient: async (...a: unknown[]) => ({ id: a[0], status: 'approved' }) } },
  })
  mod = await import('@/lib/services/portal-validation-service')
})

beforeEach(() => reset())

const approve = () => mod.approvePortalSubmission(SUB, operator as never, 'op', CMS_OP, NOW)

test('BR-B2B-051 item 5.a · approved unchanged: the owner file becomes the pt-br master audio, audio_url points to it only where the row holds this text', async () => {
  const out = await approve()
  assert.deepEqual(out, { ok: true, status: 'approved', attractionId: POI, clientId: CLIENT })
  assert.deepEqual(lookups, [{ p_submission_id: SUB, p_text: STORY }], 'the trimmed story, the text the row holds')
  assert.deepEqual(downloads, [`place-story-audios/${SUB}/${GEN}.mp3`])
  assert.deepEqual(uploads, [{ bucket: 'travel-app-audios', path: MASTER, contentType: 'audio/mpeg', upsert: true }])
  assert.equal(d.row?.description, STORY)
  assert.equal(d.row?.audio_url, PUBLIC_URL)
  assert.deepEqual(audioWrites[0].filters, [
    ['attraction_id', POI],
    ['language', 'pt-br'],
    ['gender', 'male'],
    ['description', STORY],
  ])
  assert.deepEqual(readModel, [{ p_ids: [POI] }])
  assert.ok(transitioned.includes('approved'))
})

test('BR-B2B-051 item 5.a · no audio of this text (the curation changed it, or the owner never listened): nothing is copied, audio_url stays null, approved', async () => {
  audioForText = { data: [] }
  const out = await approve()
  assert.equal(out.ok, true)
  assert.equal(lookups.length, 1)
  assert.equal(downloads.length + uploads.length + audioWrites.length, 0)
  assert.equal(d.row?.audio_url, null)
  assert.ok(transitioned.includes('approved'))
})

test('BR-B2B-051 item 6 · before the migration (PGRST202, 42883) the approval is the one of before: approved, no copy, no audio_url', async () => {
  for (const code of ['PGRST202', '42883']) {
    reset()
    audioForText = { error: { code } }
    const out = await approve()
    assert.equal(out.ok, true, code)
    assert.equal(uploads.length + audioWrites.length, 0, code)
    assert.equal(d.row?.audio_url, null, code)
    assert.ok(transitioned.includes('approved'), code)
  }
})

test('BR-B2B-051 item 5.a · a failed copy never fails the approval: approved, audio_url null, generate-description voices it later', async () => {
  downloadFails = true
  const out = await approve()
  assert.equal(out.ok, true)
  assert.equal(uploads.length + audioWrites.length, 0)
  assert.equal(d.row?.audio_url, null)
  assert.ok(transitioned.includes('approved'))
})

test("BR-B2B-016 5th edge case · a description the policy did not write (blocked) is not voiced with the owner's file", async () => {
  d.row = { description: 'Texto do curador.', audio_url: 'https://x/curated.mp3', generation_meta: { kind: 'operator_edit' } }
  const out = await approve()
  assert.equal(out.ok, true)
  assert.equal(lookups.length, 0)
  assert.equal(uploads.length, 0)
  assert.equal(d.row?.audio_url, 'https://x/curated.mp3')
})

test('#1507 a path that is not <submission>/<generation>.mp3 is not published', async () => {
  audioForText = { data: [{ generation_id: GEN, audio_path: `outro/${GEN}.mp3` }] }
  const out = await approve()
  assert.equal(out.ok, true)
  assert.equal(downloads.length + uploads.length, 0)
})
