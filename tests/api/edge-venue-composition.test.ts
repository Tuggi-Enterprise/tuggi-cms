/**
 * #138 — `supabase/functions/_shared/venueComposition.ts`, the three decisions that
 * make the composed narration of BR-EVENTO-002 possible inside
 * `generate-description`.
 *
 * The module is Deno source (`.ts` specifiers), so it is loaded through a path built
 * at run time — a static import would end in `.ts` and fail `npm run type-check` for
 * the whole repo. It is pure, so no `Deno` global is needed here.
 *
 * Run with: npm run test:api
 */

import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

interface VenueDescriptionRow {
  language?: string | null
  name?: string | null
  description?: string | null
}

interface VenueCompositionModule {
  linkedVenueId: (
    entityKind: unknown,
    eventDetails: { venue_attraction_id?: string | null } | null | undefined
  ) => string | null
  resolveVenueContext: (
    canonicalName: string,
    language: string,
    rows: VenueDescriptionRow[]
  ) => { name: string; facts: string | null; factsLanguage: string | null }
  venueCompositionMeta: (
    venueId: string,
    factsLanguage: string | null,
    composed: boolean
  ) => Record<string, unknown>
  isComposedWithVenue: (generationMeta: unknown, venueId: string) => boolean
  selectTranslationSource: <T extends TranslationCandidate>(
    candidates: T[],
    language: string,
    venueId: string | null
  ) => T | null
  pickSourceDescription: <T extends TranslationCandidate>(rows: T[]) => T | null
  isAuthorOriginal: (row: { is_original?: boolean | null; generation_kind?: string | null }) => boolean
  VENUE_META_KEY: string
}

interface TranslationCandidate {
  language?: string | null
  description?: string | null
  generation_meta?: unknown
  is_original?: boolean | null
}

const MODULE_PATH = resolve(
  import.meta.dirname,
  '../../supabase/functions/_shared/venueComposition.ts'
)

// Loaded in `before` and not at the top level: the runner transpiles this file to
// CJS, where top-level await is a build error.
let mod: VenueCompositionModule

before(async () => {
  mod = await import(pathToFileURL(MODULE_PATH).href)
})

const CHURCH = '81ca65b4-9d5b-4c2a-8d43-37c9c4ec5f89'
const OTHER_VENUE = '00000000-0000-0000-0000-0000000000ff'

// ── 1. The gate: who is a linked event, and who must not change at all ────────

test('BR-EVENTO-002: an event carrying venue_attraction_id is a linked event', () => {
  assert.equal(mod.linkedVenueId('event', { venue_attraction_id: CHURCH }), CHURCH)
})

test('BR-EVENTO-002: the autonomous event narrates on its own and is not composed', () => {
  // "Não se aplica a: evento autônomo, que narra por conta própria."
  assert.equal(mod.linkedVenueId('event', { venue_attraction_id: null }), null)
  assert.equal(mod.linkedVenueId('event', {}), null)
  assert.equal(mod.linkedVenueId('event', null), null)
  assert.equal(mod.linkedVenueId('event', undefined), null)
})

test('BR-EVENTO-002: a POI or a place is never composed, even carrying a link', () => {
  // core.attractions holds POI, event and place in one table; a stray link on a
  // non-event must not turn its narration into someone else's.
  assert.equal(mod.linkedVenueId('poi', { venue_attraction_id: CHURCH }), null)
  assert.equal(mod.linkedVenueId('place', { venue_attraction_id: CHURCH }), null)
  assert.equal(mod.linkedVenueId(undefined, { venue_attraction_id: CHURCH }), null)
})

// ── 2. Host name and host facts, per language (BR-CONTEUDO-001) ───────────────

test('BR-CONTEUDO-001: the host name comes in the listener language when it exists', () => {
  const ctx = mod.resolveVenueContext('Igreja Matriz da Nossa Senhora da Assunção', 'en-us', [
    { language: 'pt-br', name: 'Igreja Matriz de Nossa Senhora da Assunção', description: 'Esta igreja colonial…' },
    { language: 'en-us', name: 'Mother Church of Our Lady of the Assumption', description: 'This colonial church…' },
  ])
  assert.equal(ctx.name, 'Mother Church of Our Lady of the Assumption')
  assert.equal(ctx.facts, 'This colonial church…')
  assert.equal(ctx.factsLanguage, 'en-us')
})

test('BR-CONTEUDO-001: a same-base-language name is accepted (pt-pt serves pt-br)', () => {
  const ctx = mod.resolveVenueContext('Igreja Matriz', 'pt-br', [
    { language: 'pt-pt', name: 'Igreja Matriz da Assunção', description: 'A igreja…' },
  ])
  assert.equal(ctx.name, 'Igreja Matriz da Assunção')
})

test('BR-CONTEUDO-001: a name in an unrelated language is never delivered', () => {
  // Silêncio é preferível a idioma errado: opening a ja-JP narration with an
  // en-us name is the wrong language; the canonical local proper noun is not.
  const ctx = mod.resolveVenueContext('Igreja Matriz', 'ja-JP', [
    { language: 'en-us', name: 'Mother Church', description: 'This colonial church…' },
  ])
  assert.equal(ctx.name, 'Igreja Matriz')
  // Facts are INPUT to the generator, never delivered text — any language serves.
  assert.equal(ctx.facts, 'This colonial church…')
  assert.equal(ctx.factsLanguage, 'en-us')
})

test('BR-CONTEUDO-001: facts fall back exact → base → en → any', () => {
  const rows: VenueDescriptionRow[] = [
    { language: 'de-de', description: 'Die Kirche…' },
    { language: 'en-us', description: 'This church…' },
    { language: 'pt-pt', description: 'A igreja…' },
    { language: 'pt-br', description: 'Esta igreja…' },
  ]
  assert.equal(mod.resolveVenueContext('X', 'pt-br', rows).factsLanguage, 'pt-br')
  assert.equal(mod.resolveVenueContext('X', 'pt-ao', rows).factsLanguage, 'pt-pt')
  assert.equal(mod.resolveVenueContext('X', 'fr-fr', rows).factsLanguage, 'en-us')
  assert.equal(
    mod.resolveVenueContext('X', 'fr-fr', [{ language: 'de-de', description: 'Die Kirche…' }])
      .factsLanguage,
    'de-de'
  )
})

test('BR-CONTEUDO-002: a host with no description in any language still composes, by name', () => {
  // "POI de área sem descrição recebe conteúdo gerado como qualquer outro" — the
  // host is not blocked and is not written to from here; the narration grounds the
  // listener by NAME, which is what BR-EVENTO-002 item 2 requires.
  const ctx = mod.resolveVenueContext('Igreja Matriz da Nossa Senhora da Assunção', 'pt-br', [])
  assert.equal(ctx.name, 'Igreja Matriz da Nossa Senhora da Assunção')
  assert.equal(ctx.facts, null)
  assert.equal(ctx.factsLanguage, null)
})

test('BR-CONTEUDO-001: a host row locked or half-written does not become the name', () => {
  const ctx = mod.resolveVenueContext('Igreja Matriz', 'pt-br', [
    { language: 'pt-br', name: null, description: null },
    { language: 'pt-br', name: '', description: 'Esta igreja…' },
  ])
  assert.equal(ctx.name, 'Igreja Matriz')
  assert.equal(ctx.facts, 'Esta igreja…')
})

test('the listener language may be missing entirely without throwing', () => {
  const ctx = mod.resolveVenueContext('Igreja Matriz', '', [
    { language: 'pt-br', name: 'Igreja Matriz da Assunção', description: 'Esta igreja…' },
  ])
  assert.equal(ctx.name, 'Igreja Matriz')
  assert.equal(ctx.facts, 'Esta igreja…')
})

// ── 3. The mark that proves item 2 held (BR-EVENTO-002) ───────────────────────

test('BR-EVENTO-002 item 2: the mark written is the mark read', () => {
  const meta = mod.venueCompositionMeta(CHURCH, 'pt-br', true)
  assert.equal(mod.isComposedWithVenue(meta, CHURCH), true)
  assert.equal(meta.venue_facts_language, 'pt-br')
  assert.equal(meta.venue_composed, true)
})

test('BR-EVENTO-002 item 2: a dangling link is still marked, or it regenerates forever', () => {
  const meta = mod.venueCompositionMeta(CHURCH, null, false)
  assert.equal(mod.isComposedWithVenue(meta, CHURCH), true)
  assert.equal(meta.venue_composed, false)
})

test('BR-EVENTO-002 item 2: a description composed before the link answers false', () => {
  // The real shape read from production on 2026-08-08 for the pt-br Festa da
  // Padroeira: composed by hand, outside this path, with no venue mark.
  const preLink = {
    kind: 'master_2step',
    models: 'retrieve:gemini-2.5-flash compose:gemini-2.5-flash',
    sources: 8,
    grounded: true,
    safe_mode: false,
  }
  assert.equal(mod.isComposedWithVenue(preLink, CHURCH), false)
})

test('BR-EVENTO-002 item 2: a translation of an uncomposed source answers false', () => {
  const translated = { kind: 'translation', grounded: null, source_language: 'pt-br' }
  assert.equal(mod.isComposedWithVenue(translated, CHURCH), false)
})

test('#1577 BR-EVENTO-002: a story composed host first (no composition version) answers false', () => {
  const hostFirst = { kind: 'master_2step', venue_attraction_id: CHURCH, venue_composed: true, venue_facts_language: 'pt-br' }
  assert.equal(mod.isComposedWithVenue(hostFirst, CHURCH), false)
  assert.equal(mod.selectTranslationSource([{ language: 'pt-br', description: 'x', generation_meta: hostFirst }], 'en-us', CHURCH), null)
})

test('BR-EVENTO-002 item 2: composed with ANOTHER host answers false', () => {
  const meta = mod.venueCompositionMeta(OTHER_VENUE, 'pt-br', true)
  assert.equal(mod.isComposedWithVenue(meta, CHURCH), false)
})

test('BR-EVENTO-002 item 2: an absent or unreadable trail fails closed', () => {
  for (const value of [null, undefined, '', 'venue_attraction_id', 42, []]) {
    assert.equal(mod.isComposedWithVenue(value, CHURCH), false)
  }
})

// ── 4. Which description a missing language is translated FROM ────────────────

const composedPtBr = {
  language: 'pt-br',
  description: 'Igreja Matriz da Nossa Senhora da Assunção. …e de 13 a 17 acontece aqui a Festa da Padroeira.',
  // #1577: composed the current way (event first), so the mark carries the composition version.
  generation_meta: {
    kind: 'master_2step',
    venue_attraction_id: CHURCH,
    venue_composed: true,
    venue_composition: 'event-first-1577',
  },
}
const preLinkPtBr = {
  language: 'pt-br',
  description: 'A Festa da Padroeira é uma tradição que remonta a 1615.',
  generation_meta: { kind: 'master_2step', grounded: true },
}

test('BR-CONTEUDO-001 modo 1: sem vínculo, traduz de outro idioma, pt-br na frente', () => {
  const picked = mod.selectTranslationSource(
    [{ language: 'de-de', description: 'Die Kirche…' }, preLinkPtBr],
    'en-us',
    null
  )
  assert.equal(picked?.language, 'pt-br')
})

test('BR-CONTEUDO-001 modo 1: a fonte nunca é o próprio idioma-alvo', () => {
  const picked = mod.selectTranslationSource([preLinkPtBr], 'pt-br', null)
  assert.equal(picked, null)
})

test('BR-EVENTO-002 item 2: evento vinculado não traduz de fonte não composta', () => {
  // Sem este filtro o defeito quebra uma vez e depois se copia: cada idioma novo
  // sai de uma fonte que nunca nomeia o POI anfitrião.
  const picked = mod.selectTranslationSource([preLinkPtBr], 'en-us', CHURCH)
  assert.equal(picked, null, 'sem fonte utilizável, o chamador gera fresco e compõe')
})

test('BR-EVENTO-002 item 2: evento vinculado traduz de fonte composta com o MESMO anfitrião', () => {
  const picked = mod.selectTranslationSource([preLinkPtBr, composedPtBr], 'en-us', CHURCH)
  assert.equal(picked?.generation_meta, composedPtBr.generation_meta)
})

test('BR-EVENTO-002 item 2: fonte composta com OUTRO anfitrião não serve', () => {
  const other = {
    language: 'pt-br',
    description: 'texto',
    generation_meta: { venue_attraction_id: OTHER_VENUE },
  }
  assert.equal(mod.selectTranslationSource([other], 'en-us', CHURCH), null)
})

test('uma linha sem texto nunca é escolhida como fonte de tradução', () => {
  const picked = mod.selectTranslationSource(
    [{ language: 'pt-br', description: null }, { language: 'de-de', description: 'Die Kirche…' }],
    'en-us',
    null
  )
  assert.equal(picked?.language, 'de-de')
})

test('uma lista vazia ou ausente devolve null sem lançar', () => {
  assert.equal(mod.selectTranslationSource([], 'en-us', null), null)
  assert.equal(
    mod.selectTranslationSource(undefined as unknown as TranslationCandidate[], 'en-us', CHURCH),
    null
  )
})

// ── 5. #1336, BR-ROTA-010 item 4.a: the original is the source, an outdated row never is ──

const OUTDATED = { outdated_by_suggestion: '11111111-2222-4333-8444-555555555555' }

test('BR-ROTA-010 item 4.a (#1336): the original in another language wins over a current pt-br', () => {
  const picked = mod.selectTranslationSource(
    [
      { language: 'pt-br', description: 'Texto em português.', is_original: false },
      { language: 'en-us', description: 'The author text.', is_original: true },
    ],
    'fr-fr',
    null
  )
  assert.equal(picked?.language, 'en-us')
})

test('BR-ROTA-010 item 4.a (#1336): a row an approved suggestion outdated is never the source', () => {
  const picked = mod.selectTranslationSource(
    [
      { language: 'pt-br', description: 'Texto velho.', generation_meta: OUTDATED },
      { language: 'de-de', description: 'Alter Text.', generation_meta: OUTDATED },
    ],
    'fr-fr',
    null
  )
  assert.equal(picked, null, 'without a current source the caller generates, never narrates the old text')
})

test('BR-ROTA-010 item 4.a (#1336): the original of the asked language is not its own source', () => {
  const picked = mod.selectTranslationSource([{ language: 'en-us', description: 'x', is_original: true }], 'en-us', null)
  assert.equal(picked, null)
})

test('BR-ROTA-010 item 4.a (#1336): the full package translates from the original, else the newest current row', () => {
  const newestOutdated = { language: 'pt-br', description: 'Velho.', generation_meta: OUTDATED }
  const original = { language: 'es-es', description: 'Texto del autor.', is_original: true }
  const current = { language: 'de-de', description: 'Aktuell.' }
  assert.equal(mod.pickSourceDescription([newestOutdated, current, original]), original)
  assert.equal(mod.pickSourceDescription([newestOutdated, current]), current)
  assert.equal(mod.pickSourceDescription([newestOutdated]), null)
  assert.equal(mod.pickSourceDescription([]), null)
})

test('BR-ROTA-009 item 2 (#1336): only an original written by an author is kept from generation', () => {
  assert.equal(mod.isAuthorOriginal({ is_original: true, generation_kind: 'author_text' }), true)
  assert.equal(mod.isAuthorOriginal({ is_original: false, generation_kind: 'author_text' }), false)
  assert.equal(mod.isAuthorOriginal({ is_original: true, generation_kind: 'master_2step' }), false)
  assert.equal(mod.isAuthorOriginal({}), false)
})
