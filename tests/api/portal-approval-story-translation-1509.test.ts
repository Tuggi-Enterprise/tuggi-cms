/**
 * #1509: the approval of a Portal Locais submission publishes, for each language the owner generated of the story,
 * the translation and its audio when the curation approves the pt-BR text unchanged. `approvePortalSubmission` → REAL
 * `applyPartnerPlaceDescription` (stateful fake of the pt/male row, `setup/fake-description-db.ts`) → REAL
 * `publishOwnerStoryAudio` and `publishOwnerStoryTranslations`, against a fake service client that holds
 * `partner.place_story_translations_for_text`, `partner.place_apply_story_translation` (simulated with the guards of
 * the interface fixed in the card), the two buckets and the `audio_url` writes. Rules: BR-B2B-010 item 5, BR-B2B-051
 * (as amended for #1509). Nothing touches a real database.
 *
 * Run with: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --experimental-test-module-mocks --test tests/api/portal-approval-story-translation-1509.test.ts
 */

import { test, before, beforeEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import { createDescriptionOperator, freshDescWorld, type DescWorld } from './setup/fake-description-db'

const SUB = '11111111-1111-4111-8111-111111111111'
const POI = '22222222-2222-4222-8222-222222222222'
const CLIENT = '33333333-3333-4333-8333-333333333333'
const CMS_OP = '44444444-4444-4444-8444-444444444444'
const GEN_DE = '55555555-5555-4555-8555-555555555555'
const GEN_EN = '66666666-6666-4666-8666-666666666666'
const NOW = new Date('2026-12-09T12:00:00.000Z')
const STORY = 'Você está passando pela Cantina da Lagoa. O seu Aurélio abriu a casa em 1962.'
const GERMAN = 'Sie kommen gerade an der Cantina da Lagoa vorbei. Herr Aurélio eröffnete das Haus 1962.'
const ENGLISH = 'You are passing by Cantina da Lagoa. Mr. Aurélio opened the house in 1962.'
const publicUrl = (path: string) => `https://project.supabase.co/storage/v1/object/public/travel-app-audios/${path}`
const master = (lang: string) => `master_audio/${POI}/${POI}-${lang}-male.mp3`

type Translation = { generation_id: string; language: string; translated_text: string; audio_path: string }
type Row = { description: string; audio_url: string | null; kind: string }

let d: DescWorld
let answers: Record<string, unknown> = {}
let operator: unknown
let transitioned: string[]
/** The owner's translations, all made from `STORY`: what `place_story_translations_for_text` holds. */
let made: Translation[]
let forTextError: { code: string } | null
/** Forced answers of `place_apply_story_translation` by generation; absent = the simulated guards decide. */
let applyAnswer: Record<string, { data?: unknown; error?: { code: string } }>
let applied: Record<string, unknown>[]
/** `core.attraction_descriptions` rows of other languages, male, by language. */
let rows: Record<string, Row>
let downloads: string[]
let uploads: { bucket: string; path: string; contentType?: string; upsert?: boolean }[]
let audioWrites: { values: Record<string, unknown>; filters: [string, unknown][] }[]
let readModel: unknown[]
let failDownloadOf: string | null
/** Text written on a translated row between the apply and the `audio_url` write (a concurrent writer). */
let raceText: string | null

function reset(over: { story?: string } = {}) {
  d = freshDescWorld({ partnerClientId: null })
  transitioned = []
  answers = { trade_name: 'Cantina da Lagoa', category: 'bar_cafe', city: 'Saquarema', state: 'RJ', district: 'Itaúna', address_street: 'Rua da Lagoa', story_script: `  ${over.story ?? STORY}  ` }
  made = [
    { generation_id: GEN_DE, language: 'de-de', translated_text: GERMAN, audio_path: `${SUB}/${GEN_DE}.mp3` },
    { generation_id: GEN_EN, language: 'en-us', translated_text: ENGLISH, audio_path: `${SUB}/${GEN_EN}.mp3` },
  ]
  forTextError = null
  applyAnswer = {}
  applied = []
  rows = {}
  downloads = []
  uploads = []
  audioWrites = []
  readModel = []
  failDownloadOf = null
  raceText = null
  operator = createDescriptionOperator(d, () => {
    const q: Record<string, unknown> = {}
    Object.assign(q, { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { partner_client_id: d.partnerClientId }, error: null }) })
    return q
  })
}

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

/** The `audio_url` write: lands on the row of its language only where every filter holds. */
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
      const lang = String(filters.find(([c]) => c === 'language')?.[1])
      const row = lang === 'pt-br' ? d.row && { description: d.row.description, audio_url: d.row.audio_url ?? null, kind: 'pt' } : rows[lang]
      const holds =
        !!row &&
        filters.every(([c, v]) => (c === 'description' ? row.description === v : c === 'gender' ? v === 'male' : c === 'attraction_id' ? v === POI : true))
      if (holds && lang === 'pt-br') d.row = { ...d.row!, audio_url: values.audio_url as string }
      else if (holds) rows[lang] = { ...row!, audio_url: values.audio_url as string }
      return resolve({ data: holds ? [{ id: `row-${lang}` }] : [], error: null })
    },
  })
  return q
}

/**
 * `partner.place_apply_story_translation`, with the guards of the interface: the pt-br row holds the text the
 * translation was made from (approved unchanged), and the target row is absent or a translation. Writes the text
 * with `audio_url` null.
 */
function apply(args: Record<string, unknown>): { data: unknown; error: unknown } {
  applied.push(args)
  const id = String(args.p_generation_id)
  if (applyAnswer[id]) return { data: applyAnswer[id].data ?? null, error: applyAnswer[id].error ?? null }
  const t = made.find((m) => m.generation_id === id)
  if (!t || args.p_attraction_id !== POI) return { data: 'not_found', error: null }
  if (d.row?.description !== STORY) return { data: 'text_changed', error: null }
  const target = rows[t.language]
  if (target && target.kind !== 'translation') return { data: 'blocked', error: null }
  if (target?.description === t.translated_text) return { data: 'unchanged', error: null }
  rows[t.language] = { description: raceText ?? t.translated_text, audio_url: null, kind: 'translation' }
  return { data: 'written', error: null }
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
      // The pt-BR audio of #1507: none here, so the translations stand alone.
      if (n === 'place_story_audio_for_text') return { data: [], error: null }
      if (n === 'place_story_translations_for_text') {
        if (forTextError) return { data: null, error: forTextError }
        return { data: args.p_text === STORY && args.p_submission_id === SUB ? made : [], error: null }
      }
      if (n === 'place_apply_story_translation') return apply(args)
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
        return path === failDownloadOf ? { data: null, error: { message: 'not found' } } : { data: new Blob([new Uint8Array([1, 2, 3])]), error: null }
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

test('BR-B2B-010 item 5 · BR-B2B-051 (#1509) · approved unchanged: each language the owner made goes on air with its translation and its file, no new generation', async () => {
  const out = await approve()
  assert.deepEqual(out, { ok: true, status: 'approved', attractionId: POI, clientId: CLIENT })
  assert.deepEqual(applied, [
    { p_generation_id: GEN_DE, p_attraction_id: POI },
    { p_generation_id: GEN_EN, p_attraction_id: POI },
  ])
  assert.deepEqual(downloads, [`place-story-audios/${SUB}/${GEN_DE}.mp3`, `place-story-audios/${SUB}/${GEN_EN}.mp3`])
  assert.deepEqual(uploads, [
    { bucket: 'travel-app-audios', path: master('de-de'), contentType: 'audio/mpeg', upsert: true },
    { bucket: 'travel-app-audios', path: master('en-us'), contentType: 'audio/mpeg', upsert: true },
  ])
  assert.deepEqual(rows['de-de'], { description: GERMAN, audio_url: publicUrl(master('de-de')), kind: 'translation' })
  assert.deepEqual(rows['en-us'], { description: ENGLISH, audio_url: publicUrl(master('en-us')), kind: 'translation' })
  assert.deepEqual(audioWrites[0].filters, [
    ['attraction_id', POI],
    ['language', 'de-de'],
    ['gender', 'male'],
    ['description', GERMAN],
  ])
  assert.deepEqual(readModel, [{ p_ids: [POI] }], 'one rebuild at the end')
  assert.ok(transitioned.includes('approved'))
})

test('BR-B2B-010 item 5 · BR-B2B-051 (#1509) · the curation changed the text: no translation of the new text exists, nothing is applied, copied or pointed', async () => {
  reset({ story: 'Texto que a curadoria reescreveu antes de aprovar.' })
  const out = await approve()
  assert.equal(out.ok, true)
  assert.equal(applied.length + downloads.length + uploads.length, 0)
  assert.deepEqual(rows, {})
  assert.ok(transitioned.includes('approved'))
})

test('BR-B2B-010 item 5 (#1509) · the database answers text_changed, blocked, unchanged or not_found: the file never follows', async () => {
  for (const answer of ['text_changed', 'blocked', 'unchanged', 'not_found']) {
    reset()
    applyAnswer = { [GEN_DE]: { data: answer }, [GEN_EN]: { data: answer } }
    const out = await approve()
    assert.equal(out.ok, true, answer)
    assert.equal(downloads.length + uploads.length + audioWrites.length, 0, answer)
    assert.equal(readModel.length, 0, `${answer}: nothing written, no rebuild`)
  }
})

test('BR-B2B-016 5th edge case (#1509) · a curated text standing in the language is blocked by the database and keeps its audio', async () => {
  reset()
  rows['de-de'] = { description: 'Kuratierter Text.', audio_url: 'https://x/curated-de.mp3', kind: 'operator_edit' }
  await approve()
  assert.deepEqual(rows['de-de'], { description: 'Kuratierter Text.', audio_url: 'https://x/curated-de.mp3', kind: 'operator_edit' })
  assert.deepEqual(uploads.map((u) => u.path), [master('en-us')])
})

test('BR-B2B-051 item 6 (#1509) · before the migration (PGRST202, 42883) the approval is the one of before: approved, nothing applied', async () => {
  for (const code of ['PGRST202', '42883']) {
    reset()
    forTextError = { code }
    const out = await approve()
    assert.equal(out.ok, true, code)
    assert.equal(applied.length + uploads.length + audioWrites.length, 0, code)
    assert.ok(transitioned.includes('approved'), code)
  }
})

test('#1509 · the apply function missing or failing for one language never fails the approval, and the other language still goes', async () => {
  applyAnswer = { [GEN_DE]: { error: { code: '42883' } } }
  const out = await approve()
  assert.equal(out.ok, true)
  assert.deepEqual(uploads.map((u) => u.path), [master('en-us')])
  assert.ok(transitioned.includes('approved'))
})

test('#1509 · a failed copy keeps the translated text without audio (the app voices it on demand) and the approval goes on', async () => {
  failDownloadOf = `${SUB}/${GEN_DE}.mp3`
  const out = await approve()
  assert.equal(out.ok, true)
  assert.deepEqual(rows['de-de'], { description: GERMAN, audio_url: null, kind: 'translation' })
  assert.equal(rows['en-us'].audio_url, publicUrl(master('en-us')))
  assert.deepEqual(readModel, [{ p_ids: [POI] }])
})

test('#1509 · the row holds another text when the audio_url is written: the voice is not paired with it', async () => {
  raceText = 'Ein anderer Text, gleichzeitig geschrieben.'
  await approve()
  assert.equal(rows['de-de'].audio_url, null)
  assert.equal(rows['en-us'].audio_url, null)
})

test('#1509 · a row whose path is not <submission>/<generation>.mp3 is neither applied nor published', async () => {
  made[0] = { ...made[0], audio_path: `outro/${GEN_DE}.mp3` }
  const out = await approve()
  assert.equal(out.ok, true)
  assert.deepEqual(applied, [{ p_generation_id: GEN_EN, p_attraction_id: POI }])
  assert.deepEqual(uploads.map((u) => u.path), [master('en-us')])
})
