/**
 * #1507 (#1505): the story in two steps of the Portal Locais, against `docs/contracts/places-cms.md` (workspace),
 * section "História em dois passos". `places-story-text` and `places-story-audio` (`_shared/places-story.ts`) and the
 * two draft actions of `places-portal-draft` (`_shared/places-portal-draft.ts`) run here under Node with every side
 * effect injected: the database, Gemini, the TTS and the bucket are fakes that record what reached them.
 *
 * Deno source that imports siblings with a `.ts` extension, loaded through a path built at run time: a static import
 * fails the repo's `tsc`.
 *
 * Run with: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --experimental-test-module-mocks --test tests/api/edge-places-story-1507.test.ts
 */

import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const FUNCTIONS = resolve(import.meta.dirname, '../../supabase/functions')

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let story: any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let draft: any

before(async () => {
  story = await import(pathToFileURL(resolve(FUNCTIONS, '_shared/places-story.ts')).href)
  draft = await import(pathToFileURL(resolve(FUNCTIONS, '_shared/places-portal-draft.ts')).href)
})

const GEN = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const SID = '11111111-2222-4333-8444-555555555555'
const SHA = 'f'.repeat(64)
const STORY = 'Você está passando pela Cantina da Lagoa. O seu Aurélio abriu a casa em 1962, no galpão do antigo mercado de peixe.'
const ANSWERS = { trade_name: 'Cantina da Lagoa', category: 'restaurant', city: 'Saquarema', story_founder: 'Aurélio, em 1962' }

type Update = { table: string; values: Record<string, unknown>; filters: [string, string, unknown][] }

interface World {
  row: Record<string, unknown> | null
  readError: { code: string } | null
  submissionError: { code: string } | null
  claim: 'claimed' | 'busy' | 'error'
  writeRows: number
  writeError: { code: string } | null
  updates: Update[]
  geminiCalls: unknown[][]
  geminiAnswers: (string | Error)[]
  /** The rung of the ladder that answered, as `runGeminiPromptWithUsage` reports it; absent = not reported. */
  geminiModel?: string
  ttsCalls: unknown[][]
  ttsFails: boolean
  uploads: string[]
  uploadOk: boolean
  signed: string[]
}

function world(over: Partial<World> = {}): World {
  return {
    row: null,
    readError: null,
    submissionError: null,
    claim: 'claimed',
    writeRows: 1,
    writeError: null,
    updates: [],
    geminiCalls: [],
    geminiAnswers: [],
    ttsCalls: [],
    ttsFails: false,
    uploads: [],
    uploadOk: true,
    signed: [],
    ...over,
  }
}

/** A supabase-js builder that answers by table and operation, and records every UPDATE with its filters. */
function partner(w: World) {
  return {
    from(table: string) {
      let values: Record<string, unknown> | null = null
      const filters: [string, string, unknown][] = []
      const q: Record<string, unknown> = {}
      Object.assign(q, {
        select: () => q,
        update: (v: Record<string, unknown>) => {
          values = v
          return q
        },
        eq: (c: string, v: unknown) => (filters.push(['eq', c, v]), q),
        is: (c: string, v: unknown) => (filters.push(['is', c, v]), q),
        or: (f: string) => (filters.push(['or', f, null]), q),
        maybeSingle: async () =>
          table === 'place_submissions'
            ? { data: w.submissionError ? null : { answers: ANSWERS }, error: w.submissionError }
            : { data: w.readError ? null : w.row, error: w.readError },
        then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => {
          const v = values ?? {}
          w.updates.push({ table, values: v, filters })
          let out: unknown
          if ('claimed_at' in v && v.claimed_at) {
            out = w.claim === 'error' ? { data: null, error: { code: 'XX000' } } : { data: w.claim === 'claimed' ? [{ id: GEN }] : [], error: null }
          } else if ('claimed_at' in v) {
            out = { data: [{ id: GEN }], error: null }
          } else {
            out = w.writeError ? { data: null, error: w.writeError } : { data: Array.from({ length: w.writeRows }, () => ({ id: GEN })), error: null }
          }
          return Promise.resolve(out).then(resolve, reject)
        },
      })
      return q
    },
  }
}

function deps(w: World, secretOk = true) {
  return {
    isSecret: (h: string | null) => secretOk && h === 's3cret',
    partner: partner(w),
    runGemini: async (...args: unknown[]) => {
      w.geminiCalls.push(args)
      const next = w.geminiAnswers.shift()
      if (next === undefined || next instanceof Error) throw next ?? new Error('no answer')
      return { text: next, usage: { input_tokens: 400, output_tokens: 8, ...(w.geminiModel ? { model: w.geminiModel } : {}) } }
    },
    synthesizeSpeech: async (...args: unknown[]) => {
      w.ttsCalls.push(args)
      if (w.ttsFails) throw new Error('Google TTS API error')
      return { audio: new Uint8Array([1, 2, 3]).buffer, voice: { name: 'pt-BR-Neural2-B' }, billedCharacters: 160 }
    },
    storage: {
      upload: async (path: string) => {
        w.uploads.push(path)
        return w.uploadOk
      },
      sign: async (path: string) => {
        w.signed.push(path)
        return `https://signed.example/${path}`
      },
    },
    keys: { gemini: 'g', tts: 't' },
    now: () => new Date('2026-12-08T23:00:00.000Z'),
  }
}

const post = (body: unknown, secret = 's3cret', method = 'POST') =>
  new Request('https://x.supabase.co/functions/v1/places-story', {
    method,
    headers: { 'x-places-secret': secret, 'Content-Type': 'application/json' },
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  })

const call = async (handler: string, w: World, body: unknown = { generation_id: GEN }, secretOk = true) => {
  const res: Response = await story[handler](deps(w, secretOk), post(body))
  return { status: res.status, body: await res.json() }
}

const textRow = (over: Record<string, unknown> = {}) => ({ id: GEN, submission_id: SID, kind: 'story_text', input_text: null, output_text: null, ...over })
const audioRow = (over: Record<string, unknown> = {}) => ({
  id: GEN,
  submission_id: SID,
  kind: 'story_audio',
  input_text: STORY,
  text_sha256: SHA,
  output_text: null,
  audio_path: null,
  ...over,
})

const finalWrites = (w: World) => w.updates.filter((u) => 'output_text' in u.values)
const released = (w: World) => w.updates.some((u) => 'claimed_at' in u.values && u.values.claimed_at === null)

// ── The gate, shared by the two ──────────────────────────────────────────────────────────────────────────────────

for (const handler of ['handleStoryText', 'handleStoryAudio']) {
  test(`#1507 ${handler}: only POST, only with the secret, only a generation_id; nothing reaches the database before`, async () => {
    const w = world({ row: textRow() })
    const get: Response = await story[handler](deps(w), post(null, 's3cret', 'GET'))
    assert.equal(get.status, 405)
    assert.deepEqual(await call(handler, w, { generation_id: GEN }, false), { status: 401, body: { error: 'unauthorized' } })
    assert.deepEqual(await call(handler, w, { generation_id: 'not-a-uuid' }), { status: 400, body: { error: 'invalid_body' } })
    assert.equal(w.updates.length, 0)
    assert.equal(w.geminiCalls.length, 0)
  })

  test(`BR-B2B-051 item 6 · ${handler}: the migration not applied (42703, PGRST204) answers 409 not_migrated and calls no provider`, async () => {
    for (const code of ['42703', 'PGRST204']) {
      const w = world({ readError: { code } })
      assert.deepEqual(await call(handler, w), { status: 409, body: { error: 'not_migrated' } })
      assert.equal(w.geminiCalls.length + w.ttsCalls.length + w.updates.length, 0)
    }
  })
}

// ── places-story-text ─────────────────────────────────────────────────────────────────────────────────────────────

test('BR-B2B-051 item 1.a #1508 · the text: the model ladder with the box text in the prompt, written once with its cost, answered as text', async () => {
  const w = world({ row: textRow({ input_text: 'Texto que o dono escreveu.' }), geminiAnswers: [STORY], geminiModel: 'gemini-3.5-flash-lite' })
  const r = await call('handleStoryText', w)
  assert.deepEqual(r, { status: 200, body: { text: STORY } })
  const [prompt, , maxTokens, temperature, models, thinking] = w.geminiCalls[0] as [string, string, number, number, string[], string]
  assert.match(prompt, /<texto_atual>Texto que o dono escreveu\.<\/texto_atual>/)
  assert.equal(maxTokens, 1024)
  assert.equal(temperature, 0.7)
  assert.deepEqual(models, ['gemini-3.5-flash-lite', 'gemini-2.5-flash-lite'])
  assert.equal(thinking, 'minimal')
  const [write] = finalWrites(w)
  assert.equal(write.values.output_text, STORY)
  assert.equal(write.values.prompt_version, 'place-story-text-v2')
  assert.equal(write.values.model, 'gemini-3.5-flash-lite')
  assert.equal(write.values.cost_usd_micros, Math.ceil(400 * 0.3 + 8 * 2.5))
  assert.deepEqual(write.filters.filter((f) => f[0] === 'is'), [['is', 'output_text', null]])
  assert.equal(w.ttsCalls.length, 0)
})

test('#1508 · the text: when the reserve model answered, the row says so and is priced on it', async () => {
  const w = world({ row: textRow(), geminiAnswers: [STORY], geminiModel: 'gemini-2.5-flash-lite' })
  assert.equal((await call('handleStoryText', w)).status, 200)
  const [write] = finalWrites(w)
  assert.equal(write.values.model, 'gemini-2.5-flash-lite')
  assert.equal(write.values.cost_usd_micros, Math.ceil(400 * 0.1 + 8 * 0.4))
})

test('#1508 · the text: an answer that does not report its model is recorded and priced as the first rung', async () => {
  const w = world({ row: textRow(), geminiAnswers: [STORY] })
  assert.equal((await call('handleStoryText', w)).status, 200)
  const [write] = finalWrites(w)
  assert.equal(write.values.model, 'gemini-3.5-flash-lite')
  assert.equal(write.values.cost_usd_micros, Math.ceil(400 * 0.3 + 8 * 2.5))
})

test('BR-B2B-051 item 6 · the text: a provider failure writes nothing, gives the claim back and answers 502 (the retry takes the same id)', async () => {
  const w = world({ row: textRow(), geminiAnswers: [new Error('Gemini 503') as unknown as string] })
  assert.deepEqual(await call('handleStoryText', w), { status: 502, body: { error: 'generation_failed' } })
  assert.equal(finalWrites(w).length, 0)
  assert.ok(released(w))
})

test('BR-B2B-051 item 6 · the text: an answer with no sentence end that fits is a failure, not a cut story', async () => {
  const w = world({ row: textRow(), geminiAnswers: ['a'.repeat(900)] })
  assert.equal((await call('handleStoryText', w)).status, 502)
  assert.equal(finalWrites(w).length, 0)
  assert.ok(released(w))
})

test('#1507 the text: a done row is 409 already_generated, a row of the other kind 404, a held claim 409 without Gemini', async () => {
  assert.deepEqual(await call('handleStoryText', world({ row: textRow({ output_text: STORY }) })), { status: 409, body: { error: 'already_generated' } })
  assert.deepEqual(await call('handleStoryText', world({ row: audioRow() })), { status: 404, body: { error: 'not_found' } })
  const busy = world({ row: textRow(), claim: 'busy', geminiAnswers: [STORY] })
  assert.deepEqual(await call('handleStoryText', busy), { status: 409, body: { error: 'already_generated' } })
  assert.equal(busy.geminiCalls.length, 0)
})

// ── places-story-audio ────────────────────────────────────────────────────────────────────────────────────────────

test('BR-B2B-051 items 1.b and 4.b · the audio: checked, spoken with the master request (4 arguments, no options), kept at <submission>/<generation>.mp3, signed for 1 h', async () => {
  const w = world({ row: audioRow(), geminiAnswers: ['{"ok":true}'] })
  const r = await call('handleStoryAudio', w)
  assert.deepEqual(r, {
    status: 200,
    body: { audio_url: `https://signed.example/${SID}/${GEN}.mp3`, expires_in: 3600, mime: 'audio/mpeg', reused: false },
  })
  assert.equal(w.geminiCalls[0][3], 0, 'the check runs at temperature 0')
  assert.deepEqual(w.geminiCalls[0][4], ['gemini-2.5-flash-lite'], 'the check keeps its own model (#1508)')
  assert.equal(w.ttsCalls.length, 1)
  assert.deepEqual(w.ttsCalls[0], [STORY, 'pt-br', 'male', 't'])
  assert.deepEqual(w.uploads, [`${SID}/${GEN}.mp3`])
  const [write] = finalWrites(w)
  assert.equal(write.values.output_text, STORY)
  assert.equal(write.values.audio_path, `${SID}/${GEN}.mp3`)
  assert.equal(write.values.model, 'gemini-2.5-flash-lite+pt-BR-Neural2-B')
  assert.equal(write.values.prompt_version, 'place-story-check-v1')
  assert.equal(write.values.tts_characters, 160)
  assert.equal(write.values.cost_usd_micros, Math.ceil(400 * 0.1 + 8 * 0.4 + 160 * 16))
  // The write is bound to the text read: a text changed meanwhile never gets this voice.
  assert.ok(write.filters.some((f) => f[0] === 'eq' && f[1] === 'text_sha256' && f[2] === SHA))
  assert.ok(write.filters.some((f) => f[0] === 'is' && f[1] === 'output_text'))
})

test('BR-B2B-051 item 1.b · the audio already made of this text is signed again: no check, no voice, no upload, no write', async () => {
  const w = world({ row: audioRow({ output_text: STORY, audio_path: `${SID}/${GEN}.mp3` }) })
  const r = await call('handleStoryAudio', w)
  assert.equal(r.status, 200)
  assert.equal(r.body.reused, true)
  assert.deepEqual(w.signed, [`${SID}/${GEN}.mp3`])
  assert.equal(w.geminiCalls.length + w.ttsCalls.length + w.uploads.length + w.updates.length, 0)
})

test('BR-B2B-051 item 4.c · a text with a phone is refused before any model: 422 personal_data, no claim, nothing spent', async () => {
  const w = world({ row: audioRow({ input_text: 'Ligue para (22) 99999-8888 e reserve a sua mesa na Cantina.' }) })
  assert.deepEqual(await call('handleStoryAudio', w), { status: 422, body: { error: 'text_refused', reason: 'personal_data' } })
  assert.equal(w.geminiCalls.length + w.ttsCalls.length + w.updates.length, 0)
})

test('BR-B2B-051 item 4.c · a text the check refuses never becomes audio: 422 with the reason, no voice, nothing written, claim given back', async () => {
  const w = world({ row: audioRow(), geminiAnswers: ['{"ok":false,"reason":"offensive"}'] })
  assert.deepEqual(await call('handleStoryAudio', w), { status: 422, body: { error: 'text_refused', reason: 'offensive' } })
  assert.equal(w.ttsCalls.length, 0)
  assert.equal(w.uploads.length, 0)
  assert.equal(finalWrites(w).length, 0)
  assert.ok(released(w))
})

test('BR-B2B-051 item 6 · a broken check answer is a failure (502), never a refusal, and nothing is spoken', async () => {
  const w = world({ row: audioRow(), geminiAnswers: ['sem json aqui'] })
  assert.deepEqual(await call('handleStoryAudio', w), { status: 502, body: { error: 'generation_failed' } })
  assert.equal(w.ttsCalls.length, 0)
  assert.ok(released(w))
})

test('BR-B2B-051 item 6 · the voice failing writes nothing and uploads nothing: 502, claim given back, the retry is free', async () => {
  const w = world({ row: audioRow(), geminiAnswers: ['{"ok":true}'], ttsFails: true })
  assert.deepEqual(await call('handleStoryAudio', w), { status: 502, body: { error: 'generation_failed' } })
  assert.equal(w.uploads.length, 0)
  assert.equal(finalWrites(w).length, 0)
  assert.ok(released(w))
})

test('BR-B2B-051 item 6 · the bucket refusing the file writes nothing: 502, claim given back', async () => {
  const w = world({ row: audioRow(), geminiAnswers: ['{"ok":true}'], uploadOk: false })
  assert.deepEqual(await call('handleStoryAudio', w), { status: 502, body: { error: 'generation_failed' } })
  assert.equal(finalWrites(w).length, 0)
  assert.ok(released(w))
})

test('BR-B2B-051 item 1.b · the text changed during the generation (the conditional write touched nothing): 409 text_changed, nothing signed', async () => {
  const w = world({ row: audioRow(), geminiAnswers: ['{"ok":true}'], writeRows: 0 })
  assert.deepEqual(await call('handleStoryAudio', w), { status: 409, body: { error: 'text_changed' } })
  assert.equal(w.signed.length, 0)
  assert.ok(released(w))
})

test('BR-B2B-051 item 4.b · the Deno wiring passes the master request unchanged: four arguments, no voice name of its own', () => {
  const src = readFileSync(resolve(FUNCTIONS, 'places-story-audio/index.ts'), 'utf8')
  assert.match(src, /synthesizeSpeech\(text, language, gender, apiKey\)/)
  assert.doesNotMatch(src, /fullVoiceName|Neural2|Standard-/)
  for (const fn of ['places-story-text', 'places-story-audio']) {
    assert.match(readFileSync(resolve(FUNCTIONS, `${fn}/index.ts`), 'utf8'), /isPlacesSecret/, `${fn} gate`)
  }
})

// ── places-portal-draft: the two actions of the draft without login ──────────────────────────────────────────────

const TOKEN = 'a'.repeat(64)

function draftDeps(answers: Record<string, { data?: unknown; error?: unknown }> = {}) {
  const calls: { fn: string; args: Record<string, unknown> }[] = []
  return {
    calls,
    deps: {
      rpc: async (fn: string, args: Record<string, unknown>) => {
        calls.push({ fn, args })
        const a = answers[fn] ?? {}
        return { data: a.data ?? null, error: a.error ?? null }
      },
    },
  }
}

test('BR-B2B-051 item 1 · draft consume_story_generation: the fixed function, the kind and the text of the box; reused comes back', async () => {
  const f = draftDeps({ portal_draft_consume_story_generation: { data: [{ generation_id: GEN, used: 1, remaining: 2, reused: false }] } })
  const r = await draft.handle(f.deps, { action: 'consume_story_generation', token_sha256: TOKEN, kind: 'story_audio', text: STORY }, '')
  assert.deepEqual(r, { status: 200, body: { generation_id: GEN, used: 1, remaining: 2, reused: false } })
  assert.deepEqual(f.calls, [{ fn: 'portal_draft_consume_story_generation', args: { p_token_sha256: TOKEN, p_kind: 'story_audio', p_text: STORY } }])
  assert.ok(draft.DRAFT_RPCS.includes('portal_draft_consume_story_generation'))
  assert.ok(draft.DRAFT_RPCS.includes('portal_draft_story_state'))
})

test('#1507 draft consume_story_generation: another kind or a text that is not a string is 400 without touching the database', async () => {
  for (const body of [
    { action: 'consume_story_generation', token_sha256: TOKEN, kind: 'story_preview' },
    { action: 'consume_story_generation', token_sha256: TOKEN, kind: 'story_text', text: 42 },
    { action: 'story_state', token_sha256: TOKEN, text: 'x'.repeat(2001) },
  ]) {
    const f = draftDeps()
    assert.equal((await draft.handle(f.deps, body, '')).status, 400)
    assert.equal(f.calls.length, 0)
  }
})

test('BR-B2B-051 item 6 · draft: the story functions missing (PGRST202, 42883) answer 409 not_migrated in both actions', async () => {
  for (const code of ['PGRST202', '42883']) {
    for (const [action, fn] of [
      ['consume_story_generation', 'portal_draft_consume_story_generation'],
      ['story_state', 'portal_draft_story_state'],
    ]) {
      const f = draftDeps({ [fn]: { error: { code } } })
      const r = await draft.handle(f.deps, { action, token_sha256: TOKEN, kind: 'story_text' }, '')
      assert.deepEqual(r, { status: 409, body: { error: 'not_migrated' } }, `${action} ${code}`)
    }
  }
})

test('BR-B2B-051 item 1 · draft: the 3 audios used answer 429 quota with the kind; story_state gives the counts and the audio of the text', async () => {
  const quota = draftDeps({ portal_draft_consume_story_generation: { error: { code: 'TGP29', details: 'story_audio' } } })
  assert.deepEqual(
    await draft.handle(quota.deps, { action: 'consume_story_generation', token_sha256: TOKEN, kind: 'story_audio', text: STORY }, ''),
    { status: 429, body: { error: 'quota', detail: 'story_audio' } }
  )
  const state = draftDeps({
    portal_draft_story_state: { data: [{ texts_used: 2, texts_limit: 3, audios_used: 1, audios_limit: 3, audio_generation_id: GEN }] },
  })
  const r = await draft.handle(state.deps, { action: 'story_state', token_sha256: TOKEN, text: STORY }, '')
  assert.deepEqual(r, { status: 200, body: { texts_used: 2, texts_limit: 3, audios_used: 1, audios_limit: 3, audio_generation_id: GEN } })
  assert.deepEqual(state.calls[0].args, { p_token_sha256: TOKEN, p_text: STORY })
})
