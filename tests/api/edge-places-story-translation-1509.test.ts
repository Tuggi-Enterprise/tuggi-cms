/**
 * #1509: the story in another language of the app, in the Portal Locais. `places-story-audio` answers a
 * `story_translation` row (`_shared/places-story.ts`, `handleStoryTranslation`) and `places-portal-draft` forwards the
 * two draft actions (`_shared/places-portal-draft.ts`). Interface fixed in the card #1509, "Interface fixada"; rules
 * BR-B2B-051 (as amended for #1509), BR-B2B-010 item 5, BR-IDIOMA-001 item 2. Every side effect is a fake that records
 * what reached it: the database, the translation, the TTS and the bucket.
 *
 * Deno source that imports siblings with a `.ts` extension, loaded through a path built at run time: a static import
 * fails the repo's `tsc`.
 *
 * Run with: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --experimental-test-module-mocks --test tests/api/edge-places-story-translation-1509.test.ts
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
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let prompt: any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let translation: any

before(async () => {
  story = await import(pathToFileURL(resolve(FUNCTIONS, '_shared/places-story.ts')).href)
  draft = await import(pathToFileURL(resolve(FUNCTIONS, '_shared/places-portal-draft.ts')).href)
  prompt = await import(pathToFileURL(resolve(FUNCTIONS, '_shared/place-story-prompt.ts')).href)
  translation = await import(pathToFileURL(resolve(FUNCTIONS, '_shared/translationUtility.ts')).href)
})

const GEN = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const SID = '11111111-2222-4333-8444-555555555555'
const SHA = 'f'.repeat(64)
const STORY = 'Você está passando pela Cantina da Lagoa. O seu Aurélio abriu a casa em 1962, no galpão do antigo mercado de peixe.'
const GERMAN = 'Sie kommen gerade an der Cantina da Lagoa vorbei. Herr Aurélio eröffnete das Haus 1962 in der Halle des alten Fischmarkts.'
const KOREAN = '지금 칸티나 다 라고아를 지나고 있습니다. 아우렐리오 씨가 1962년 옛 생선 시장 창고에 문을 열었습니다.'
const CHINESE = '您正经过拉戈阿餐馆。奥雷利奥先生于一九六二年在旧鱼市的仓库里开了这家店。'

type Update = { values: Record<string, unknown>; filters: [string, string, unknown][] }

interface World {
  row: Record<string, unknown>
  /** The row's `language`, read on its own after the kind says translation; `undefined` = column missing. */
  language: string | undefined
  claim: 'claimed' | 'busy'
  writeRows: number
  updates: Update[]
  selects: string[]
  translateCalls: unknown[][]
  translateAnswer: string | Error
  translateModel?: string
  checkCalls: number
  ttsCalls: unknown[][]
  voice: string
  uploads: string[]
  signed: string[]
}

const translationRow = (over: Record<string, unknown> = {}) => ({
  id: GEN,
  submission_id: SID,
  kind: 'story_translation',
  input_text: STORY,
  text_sha256: SHA,
  output_text: null,
  audio_path: null,
  ...over,
})

function world(over: Partial<World> = {}): World {
  return {
    row: translationRow(),
    language: 'de-de',
    claim: 'claimed',
    writeRows: 1,
    updates: [],
    selects: [],
    translateCalls: [],
    translateAnswer: GERMAN,
    checkCalls: 0,
    ttsCalls: [],
    voice: 'de-DE-Neural2-B',
    uploads: [],
    signed: [],
    ...over,
  }
}

/** A supabase-js builder over `partner.place_generations`: the row read, the language read, the claim and the write. */
function partner(w: World) {
  return {
    from() {
      let values: Record<string, unknown> | null = null
      let columns = ''
      const filters: [string, string, unknown][] = []
      const q: Record<string, unknown> = {}
      Object.assign(q, {
        select: (c: string) => {
          if (!values) {
            columns = c
            w.selects.push(c)
          }
          return q
        },
        update: (v: Record<string, unknown>) => ((values = v), q),
        eq: (c: string, v: unknown) => (filters.push(['eq', c, v]), q),
        is: (c: string, v: unknown) => (filters.push(['is', c, v]), q),
        or: (f: string) => (filters.push(['or', f, null]), q),
        maybeSingle: async () => {
          if (columns === 'language') {
            return w.language === undefined ? { data: null, error: { code: '42703' } } : { data: { language: w.language }, error: null }
          }
          // The first read never asks for `language`: before the translation's migration it does not exist.
          return { data: w.row, error: null }
        },
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
          const v = values ?? {}
          w.updates.push({ values: v, filters })
          let out: unknown
          if ('claimed_at' in v && v.claimed_at) out = { data: w.claim === 'claimed' ? [{ id: GEN }] : [], error: null }
          else if ('claimed_at' in v) out = { data: [{ id: GEN }], error: null }
          else out = { data: Array.from({ length: w.writeRows }, () => ({ id: GEN })), error: null }
          return Promise.resolve(out).then(res, rej)
        },
      })
      return q
    },
  }
}

function deps(w: World) {
  return {
    isSecret: (h: string | null) => h === 's3cret',
    partner: partner(w),
    runGemini: async () => {
      w.checkCalls += 1
      return { text: '{"ok":true}', usage: { input_tokens: 400, output_tokens: 8 } }
    },
    translate: async (...args: unknown[]) => {
      w.translateCalls.push(args)
      if (w.translateAnswer instanceof Error) throw w.translateAnswer
      return { text: w.translateAnswer, usage: { input_tokens: 430, output_tokens: 180, ...(w.translateModel ? { model: w.translateModel } : {}) } }
    },
    synthesizeSpeech: async (...args: unknown[]) => {
      w.ttsCalls.push(args)
      return { audio: new Uint8Array([1, 2, 3]).buffer, voice: { name: w.voice }, billedCharacters: 560 }
    },
    storage: {
      upload: async (path: string) => (w.uploads.push(path), true),
      sign: async (path: string) => (w.signed.push(path), `https://signed.example/${path}`),
    },
    keys: { gemini: 'g', tts: 't' },
    now: () => new Date('2026-12-09T12:00:00.000Z'),
  }
}

const call = async (w: World, body: unknown = { generation_id: GEN }) => {
  const req = new Request('https://x.supabase.co/functions/v1/places-story-audio', {
    method: 'POST',
    headers: { 'x-places-secret': 's3cret', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const res: Response = await story.handleStoryAudio(deps(w), req)
  return { status: res.status, body: await res.json() }
}

const finalWrites = (w: World) => w.updates.filter((u) => 'output_text' in u.values)
const released = (w: World) => w.updates.some((u) => 'claimed_at' in u.values && u.values.claimed_at === null)
const has = (u: Update, kind: string, column: string, value: unknown) => u.filters.some((f) => f[0] === kind && f[1] === column && f[2] === value)

// ── places-story-audio, story_translation ────────────────────────────────────────────────────────────────────────

test('BR-B2B-051 (#1509) BR-B2B-010 item 5 · the translation: the app prompt, the male voice of the language with the master request, kept privately, signed with the language and the text', async () => {
  const w = world()
  const r = await call(w)
  assert.deepEqual(r, {
    status: 200,
    body: { audio_url: `https://signed.example/${SID}/${GEN}.mp3`, expires_in: 3600, mime: 'audio/mpeg', reused: false, language: 'de-de', text: GERMAN },
  })
  assert.deepEqual(w.translateCalls, [[STORY, 'de-de', 'g']], 'the pt-BR text of the row, the language of the row')
  assert.equal(w.checkCalls, 0, 'no second model check: the pt-BR audio of this text already passed it')
  assert.deepEqual(w.ttsCalls, [[GERMAN, 'de-de', 'male', 't']], 'four arguments, no options')
  assert.deepEqual(w.uploads, [`${SID}/${GEN}.mp3`])
  const [write] = finalWrites(w)
  assert.equal(write.values.output_text, GERMAN)
  assert.equal(write.values.audio_path, `${SID}/${GEN}.mp3`)
  assert.equal(write.values.model, 'gemini-2.5-flash-lite+de-DE-Neural2-B', 'no model reported = the first rung of the ladder')
  assert.equal(write.values.prompt_version, translation.POI_TRANSLATION_PROMPT_VERSION)
  assert.equal(write.values.tts_characters, 560)
  assert.equal(write.values.cost_usd_micros, Math.ceil(430 * 0.1 + 180 * 0.4 + 560 * 16))
  assert.ok(has(write, 'is', 'output_text', null))
  assert.ok(has(write, 'eq', 'text_sha256', SHA), 'bound to the text read')
  assert.ok(has(write, 'eq', 'language', 'de-de'), 'bound to the language read')
  assert.ok(!w.selects[0].includes('language'), 'the first read works before the translation migration')
})

test('#1509 · the cost follows the voice and the rung: WaveNet at 4 micro-USD a character, the reserve rung on its own price', async () => {
  const w = world({ language: 'pt-pt', voice: 'pt-PT-Wavenet-B', translateAnswer: 'Está a passar pela Cantina da Lagoa. O senhor Aurélio abriu a casa em 1962, no armazém do antigo mercado do peixe.', translateModel: 'gemini-3.1-flash-lite' })
  assert.equal((await call(w)).status, 200)
  const [write] = finalWrites(w)
  assert.equal(write.values.model, 'gemini-3.1-flash-lite+pt-PT-Wavenet-B')
  assert.equal(write.values.cost_usd_micros, Math.ceil(430 * 0.25 + 180 * 1.5 + 560 * 4))
})

test('BR-B2B-051 item 1.b (#1509) · the translation already made of this text and language is signed again: no provider, no upload, no write', async () => {
  const w = world({ row: translationRow({ output_text: GERMAN, audio_path: `${SID}/${GEN}.mp3` }) })
  const r = await call(w)
  assert.equal(r.status, 200)
  assert.equal(r.body.reused, true)
  assert.equal(r.body.language, 'de-de')
  assert.equal(r.body.text, GERMAN)
  assert.deepEqual(w.signed, [`${SID}/${GEN}.mp3`])
  assert.equal(w.translateCalls.length + w.ttsCalls.length + w.uploads.length + w.updates.length, 0)
})

test('#1509 · the language is the row one: a language in the body is ignored, the database counted the row', async () => {
  const w = world({ language: 'it-it', translateAnswer: 'State passando davanti alla Cantina da Lagoa. Il signor Aurélio aprì la casa nel 1962, nel capannone del vecchio mercato del pesce.' })
  const r = await call(w, { generation_id: GEN, language: 'fr-fr' })
  assert.equal(r.status, 200)
  assert.equal(r.body.language, 'it-it')
  assert.equal(w.translateCalls[0][1], 'it-it')
  assert.equal(w.ttsCalls[0][1], 'it-it')
})

for (const [label, over] of [
  ['an empty answer', { translateAnswer: '   ' }],
  ['the source sent back', { translateAnswer: `  ${STORY.toUpperCase()} ` }],
  ['a cut answer (length under 0.4 of the source)', { translateAnswer: 'Sie kommen vorbei.' }],
  ['a padded answer (length over 2.5 of the source)', { translateAnswer: GERMAN.repeat(3) }],
  ['Korean without Hangul', { language: 'ko-kr', voice: 'ko-KR-Neural2-C', translateAnswer: 'Jigeum kantina da lagoareul jinago itseumnida. Aurellio ssiga 1962nyeon mun-eul yeoreotseumnida.' }],
  ['Mandarin without Han', { language: 'cmn-cn', voice: 'cmn-CN-Wavenet-B', translateAnswer: 'Nin zheng jingguo Lagoa canguan. Aoleiliao xiansheng yu 1962 nian kaile zhe jia dian.' }],
] as const) {
  test(`BR-B2B-051 item 6 (#1509) · automatic refusal, ${label}: 502, the claim given back, no voice, no upload, nothing written`, async () => {
    const w = world(over as Partial<World>)
    assert.deepEqual(await call(w), { status: 502, body: { error: 'generation_failed' } })
    assert.equal(w.ttsCalls.length + w.uploads.length, 0)
    assert.equal(finalWrites(w).length, 0)
    assert.ok(released(w))
  })
}

test('#1509 · Korean in Hangul and Mandarin in Han pass, though they are much shorter than the Portuguese source', async () => {
  for (const [language, text, voice] of [
    ['ko-kr', KOREAN, 'ko-KR-Neural2-C'],
    ['cmn-cn', CHINESE, 'cmn-CN-Wavenet-B'],
  ]) {
    const w = world({ language, translateAnswer: text, voice })
    const r = await call(w)
    assert.equal(r.status, 200, language)
    assert.equal(r.body.text, text, language)
  }
  assert.ok(CHINESE.length / STORY.length < 0.4, 'the Mandarin sample is under the Latin floor')
})

test('BR-B2B-051 item 6 (#1509) · the translation provider failing writes nothing: 502, the claim given back', async () => {
  const w = world({ translateAnswer: new Error('All Gemini translation models failed') })
  assert.deepEqual(await call(w), { status: 502, body: { error: 'generation_failed' } })
  assert.equal(w.ttsCalls.length, 0)
  assert.ok(released(w))
})

test('BR-B2B-051 item 1.b (#1509) · the pending row taken for another text or language meanwhile: 409 text_changed, nothing signed', async () => {
  const w = world({ writeRows: 0 })
  assert.deepEqual(await call(w), { status: 409, body: { error: 'text_changed' } })
  assert.equal(w.signed.length, 0)
  assert.ok(released(w))
})

test('#1509 · a held claim is 409 without a provider; a row without a usable language is 502 without a provider', async () => {
  const busy = world({ claim: 'busy' })
  assert.deepEqual(await call(busy), { status: 409, body: { error: 'already_generated' } })
  assert.equal(busy.translateCalls.length, 0)
  for (const language of ['pt-br', 'xx', '']) {
    const w = world({ language })
    assert.equal((await call(w)).status, 502, language)
    assert.equal(w.translateCalls.length + w.updates.length, 0, language)
  }
})

test('#1509 · a story_text row is still 404 here, and a story_audio row still takes the pt-BR path', async () => {
  assert.deepEqual(await call(world({ row: translationRow({ kind: 'story_text' }) })), { status: 404, body: { error: 'not_found' } })
  const w = world({ row: translationRow({ kind: 'story_audio' }), voice: 'pt-BR-Neural2-B' })
  const r = await call(w)
  assert.equal(r.status, 200)
  assert.equal(r.body.language, undefined)
  assert.equal(w.checkCalls, 1)
  assert.equal(w.translateCalls.length, 0)
  assert.deepEqual(w.ttsCalls[0], [STORY, 'pt-br', 'male', 't'])
  assert.equal(w.selects.length, 1, 'the pt-BR path never reads the language')
})

test('#1509 · the refusal rules on their own', () => {
  assert.equal(prompt.storyTranslationObjection(STORY, GERMAN, 'de-de'), null)
  assert.equal(prompt.storyTranslationObjection(STORY, '', 'de-de'), 'empty')
  assert.equal(prompt.storyTranslationObjection(STORY, STORY.replace(/ /g, '  '), 'en-us'), 'same_as_source')
  assert.equal(prompt.storyTranslationObjection(STORY, 'x'.repeat(Math.ceil(STORY.length * 0.39)), 'en-us'), 'length')
  assert.equal(prompt.storyTranslationObjection(STORY, 'x'.repeat(Math.floor(STORY.length * 0.41)), 'en-us'), null)
  assert.equal(prompt.storyTranslationObjection(STORY, 'x'.repeat(Math.ceil(STORY.length * 2.51)), 'en-us'), 'length')
  assert.equal(prompt.storyTranslationObjection(STORY, CHINESE, 'cmn-cn'), null)
  assert.equal(prompt.storyTranslationObjection(STORY, KOREAN, 'ko-kr'), null)
  assert.equal(prompt.storyTranslationObjection(STORY, CHINESE, 'ko-kr'), 'script')
  assert.equal(prompt.ttsMicrosPerCharacter('cmn-CN-Wavenet-B'), 4)
  assert.equal(prompt.ttsMicrosPerCharacter('en-US-Neural2-J'), 16)
  assert.equal(prompt.ttsMicrosPerCharacter('x-Unknown-1'), 16, 'unknown voice priced as the dearer')
})

test('#1509 · the Deno wiring passes the app translation and the master voice request unchanged', () => {
  const src = readFileSync(resolve(FUNCTIONS, 'places-story-audio/index.ts'), 'utf8')
  assert.match(src, /translate: \(text, language, apiKey\) => translateWithGeminiWithUsage\(text, language, apiKey\)/)
  assert.match(src, /synthesizeSpeech\(text, language, gender, apiKey\)/)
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

test('BR-B2B-051 (#1509) · draft consume_story_translation: the fixed function with the text and the language; reused comes back', async () => {
  const f = draftDeps({ portal_draft_consume_story_translation: { data: [{ generation_id: GEN, used: 1, remaining: 2, reused: false }] } })
  const r = await draft.handle(f.deps, { action: 'consume_story_translation', token_sha256: TOKEN, text: STORY, language: 'de-de' }, '')
  assert.deepEqual(r, { status: 200, body: { generation_id: GEN, used: 1, remaining: 2, reused: false } })
  assert.deepEqual(f.calls, [{ fn: 'portal_draft_consume_story_translation', args: { p_token_sha256: TOKEN, p_text: STORY, p_language: 'de-de' } }])
  assert.ok(draft.DRAFT_RPCS.includes('portal_draft_consume_story_translation'))
  assert.ok(draft.DRAFT_RPCS.includes('portal_draft_story_translations'))
})

test('#1509 · draft consume_story_translation: no text, no language or a language out of shape is 400 without touching the database', async () => {
  for (const [body, field] of [
    [{ action: 'consume_story_translation', token_sha256: TOKEN, language: 'de-de' }, 'text'],
    [{ action: 'consume_story_translation', token_sha256: TOKEN, text: STORY }, 'language'],
    [{ action: 'consume_story_translation', token_sha256: TOKEN, text: STORY, language: "de-de'; drop" }, 'language'],
    [{ action: 'story_translations', token_sha256: TOKEN, text: 42 }, 'text'],
  ] as const) {
    const f = draftDeps()
    assert.deepEqual(await draft.handle(f.deps, body, ''), { status: 400, body: { error: 'invalid', field } })
    assert.equal(f.calls.length, 0)
  }
})

test('BR-B2B-051 item 6 (#1509) · draft: the translation functions missing (PGRST202, 42883) answer 409 not_migrated in both actions', async () => {
  for (const code of ['PGRST202', '42883']) {
    for (const [action, fn] of [
      ['consume_story_translation', 'portal_draft_consume_story_translation'],
      ['story_translations', 'portal_draft_story_translations'],
    ]) {
      const f = draftDeps({ [fn]: { error: { code } } })
      const r = await draft.handle(f.deps, { action, token_sha256: TOKEN, text: STORY, language: 'de-de' }, '')
      assert.deepEqual(r, { status: 409, body: { error: 'not_migrated' } }, `${action} ${code}`)
    }
  }
})

test('BR-B2B-051 (#1509) · draft: the 3 translations used are 429 quota, no pt-BR audio of the text is 422 source_audio; the state gives counts, languages and ready', async () => {
  const quota = draftDeps({ portal_draft_consume_story_translation: { error: { code: 'TGP29', details: 'story_translation' } } })
  assert.deepEqual(
    await draft.handle(quota.deps, { action: 'consume_story_translation', token_sha256: TOKEN, text: STORY, language: 'fr-fr' }, ''),
    { status: 429, body: { error: 'quota', detail: 'story_translation' } }
  )
  const source = draftDeps({ portal_draft_consume_story_translation: { error: { code: 'TGP22', details: 'source_audio' } } })
  assert.deepEqual(
    await draft.handle(source.deps, { action: 'consume_story_translation', token_sha256: TOKEN, text: STORY, language: 'fr-fr' }, ''),
    { status: 422, body: { error: 'invalid', field: 'source_audio' } }
  )
  const languages = ['en-us', 'en-gb', 'es-es', 'it-it', 'pt-pt', 'fr-fr', 'de-de', 'ko-kr', 'cmn-cn']
  const state = draftDeps({
    portal_draft_story_translations: { data: [{ translations_used: 1, translations_limit: 3, languages, ready: { 'de-de': GEN } }] },
  })
  const r = await draft.handle(state.deps, { action: 'story_translations', token_sha256: TOKEN, text: STORY }, '')
  assert.deepEqual(r, { status: 200, body: { translations_used: 1, translations_limit: 3, languages, ready: { 'de-de': GEN } } })
  assert.deepEqual(state.calls[0].args, { p_token_sha256: TOKEN, p_text: STORY })
  const noText = draftDeps({ portal_draft_story_translations: { data: [{ translations_used: 0, translations_limit: 3, languages, ready: null }] } })
  const empty = await draft.handle(noText.deps, { action: 'story_translations', token_sha256: TOKEN }, '')
  assert.deepEqual(empty.body.ready, {})
  assert.deepEqual(noText.calls[0].args, { p_token_sha256: TOKEN, p_text: null })
})
