// _shared/places-story.ts
//
// The logic of the two Edge Functions of the place story in two steps (#1507, #1505): `places-story-text` writes the
// story from the registration, `places-story-audio` checks the confirmed text and speaks it. Contract:
// `docs/contracts/places-cms.md` (workspace), section "História em dois passos". Rules: BR-B2B-051 (3 texts and 3
// audios per registration, the audio bound to the text, the check before the voice, a failure consumes nothing),
// BR-B2B-044 item 3 (the length).
//
// Called server-to-server by the portal's Worker with `x-places-secret`, AFTER the portal took a `generation_id`
// (`core.portal_consume_story_generation`, or `places-portal-draft` for the draft without login): the database
// counts, these functions count nothing. Every side effect is injected, so `tests/api/edge-places-story.test.ts`
// runs this file under Node; the `index.ts` files only wire Deno, supabase-js, Gemini and the TTS.
//
// NOTHING IS WRITTEN ON FAILURE, and that is the retry contract (BR-B2B-051 item 6): a 502 or a refused text leaves
// `output_text` null, the claim is given back, and the portal's next call gets the SAME `generation_id`.
//
// #1509: `places-story-audio` also speaks the story in another language of the app (`kind = 'story_translation'`,
// `handleStoryTranslation`). The language is the row's, the one the database counted, never the body's.

import {
  buildPlaceStoryTextPrompt,
  buildStoryCheckPrompt,
  fitStoryText,
  parseStoryCheckVerdict,
  PLACE_STORY_AUDIO_GENDER,
  PLACE_STORY_AUDIO_LANGUAGE,
  PLACE_STORY_CHECK_MAX_OUTPUT_TOKENS,
  PLACE_STORY_CHECK_MODEL,
  PLACE_STORY_CHECK_PROMPT_VERSION,
  PLACE_STORY_MODEL,
  PLACE_STORY_MODELS,
  PLACE_STORY_TEXT_MAX_OUTPUT_TOKENS,
  PLACE_STORY_TEXT_PROMPT_VERSION,
  PLACE_STORY_TEXT_THINKING,
  storyAudioCostMicros,
  storyTextCostMicros,
  storyTextObjection,
  storyTranslationCostMicros,
  storyTranslationObjection,
} from './place-story-prompt.ts';
import { DEFAULT_GEMINI_MODELS, POI_TRANSLATION_PROMPT_VERSION } from './translationUtility.ts';
import {
  claimStoryGeneration,
  type GenerationTable,
  parseStoryPreviewRequest,
  releaseStoryGeneration,
} from './place-story-preview.ts';

/** The private bucket of the owner's audio (migration `20261208220000`, D4). Written and signed by `service_role` only. */
export const PLACE_STORY_AUDIO_BUCKET = 'place-story-audios';
/** The signed URL the Worker forwards and never keeps. */
export const PLACE_STORY_AUDIO_URL_TTL_S = 3600;
export const PLACE_STORY_AUDIO_MIME = 'audio/mpeg';

/** The temperature of the story text: some variety between the 3 tries. The check runs at 0. */
const TEXT_TEMPERATURE = 0.7;

/** `<submission_id>/<generation_id>.mp3`: the only path the database CHECK accepts for this row. */
export function storyAudioPath(submissionId: string, generationId: string): string {
  return `${submissionId}/${generationId}.mp3`;
}

/**
 * A missing column says the migration is not applied: `42703` from Postgres, `PGRST204` from PostgREST's schema
 * cache. The function answers `409 not_migrated` and calls no provider.
 */
const NOT_MIGRATED_READ_CODES: ReadonlySet<string> = new Set(['42703', 'PGRST204']);

type DbError = { code?: string } | null;
type DbResult = { data: unknown; error: DbError };

/** The slice of a supabase-js query builder these functions use. */
export interface StoryQuery extends PromiseLike<DbResult> {
  select(columns: string): StoryQuery;
  update(values: Record<string, unknown>): StoryQuery;
  eq(column: string, value: string): StoryQuery;
  is(column: string, value: null): StoryQuery;
  or(filter: string): StoryQuery;
  maybeSingle(): PromiseLike<DbResult>;
}

/** The `partner` schema client, with `service_role`. */
export interface StoryDb {
  from(table: string): StoryQuery;
}

export interface GeminiResult {
  text: string;
  /** `model` is the rung of the ladder that answered: the `model` column and the price follow it. */
  usage?: { input_tokens?: number; output_tokens?: number; model?: string } | null;
}

export interface SpeechResult {
  audio: ArrayBuffer;
  voice: { name: string };
  billedCharacters: number;
}

export interface StoryDeps {
  isSecret(header: string | null): boolean;
  partner: StoryDb;
  /** `runGeminiPromptWithUsage` of `_shared/translationUtility.ts`. */
  runGemini(
    prompt: string,
    apiKey: string,
    maxOutputTokens: number,
    temperature: number,
    models: readonly string[],
    thinkingLevel?: 'minimal' | 'low',
  ): Promise<GeminiResult>;
  /**
   * `synthesizeSpeech` of `_shared/ttsGenerator.ts`, called with four arguments and NO options: the request the
   * master audio of a POI sends (`generate-description`), so the approval can publish this very file (BR-B2B-051
   * items 4.b and 5.a). A second voice setting here would be the defect that rule names.
   */
  synthesizeSpeech(text: string, language: string, gender: 'male' | 'female', apiKey: string): Promise<SpeechResult>;
  /**
   * `translateWithGeminiWithUsage` of `_shared/translationUtility.ts`: the prompt and the model ladder the app's
   * on-demand translation uses (`generate-description`), so the owner hears the translation the tourist would get.
   */
  translate(text: string, language: string, apiKey: string): Promise<GeminiResult>;
  storage: {
    /** `upload(path, bytes, { contentType: 'audio/mpeg', upsert: true })` in the private bucket. `false` = failed. */
    upload(path: string, audio: ArrayBuffer): Promise<boolean>;
    /** A signed URL valid for `PLACE_STORY_AUDIO_URL_TTL_S`, or `null`. */
    sign(path: string): Promise<string | null>;
  };
  keys: { gemini: string; tts: string };
  now(): Date;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const failed = () => json(502, { error: 'generation_failed' });

type Row = Record<string, unknown> & { id: string; submission_id: string; kind: string };

type Gate = { ok: true; generationId: string } | { ok: false; response: Response };

/** Method, secret and body, in this order, before anything else. */
async function gate(deps: StoryDeps, req: Request): Promise<Gate> {
  if (req.method !== 'POST') return { ok: false, response: json(405, { error: 'method_not_allowed' }) };
  if (!deps.isSecret(req.headers.get('x-places-secret'))) {
    return { ok: false, response: json(401, { error: 'unauthorized' }) };
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return { ok: false, response: json(400, { error: 'invalid_body' }) };
  }
  const request = parseStoryPreviewRequest(body);
  return request ? { ok: true, generationId: request.generationId } : { ok: false, response: json(400, { error: 'invalid_body' }) };
}

type Read = { ok: true; row: Row } | { ok: false; response: Response };

/** Reads the row; `kinds` are the kinds this function answers, anything else is `404`. */
async function readRow(deps: StoryDeps, id: string, kinds: readonly string[], columns: string, log: string): Promise<Read> {
  const { data, error } = await deps.partner.from('place_generations').select(columns).eq('id', id).maybeSingle();
  if (error) {
    if (error.code && NOT_MIGRATED_READ_CODES.has(error.code)) return { ok: false, response: json(409, { error: 'not_migrated' }) };
    console.error(`[${log}] generation read failed`, error.code);
    return { ok: false, response: failed() };
  }
  const row = data as Row | null;
  if (!row || !kinds.includes(row.kind)) return { ok: false, response: json(404, { error: 'not_found' }) };
  return { ok: true, row };
}

const table = (deps: StoryDeps) => deps.partner as unknown as GenerationTable;

const errorText = (e: unknown) => (e instanceof Error ? e.message.slice(0, 200) : 'unknown');

/** `POST /functions/v1/places-story-text`: the story from the registration, into the box. */
export async function handleStoryText(deps: StoryDeps, req: Request): Promise<Response> {
  const LOG = 'places-story-text';
  const g = await gate(deps, req);
  if (!g.ok) return g.response;

  const read = await readRow(deps, g.generationId, ['story_text'], 'id, submission_id, kind, input_text, output_text', LOG);
  if (!read.ok) return read.response;
  const row = read.row;
  if (row.output_text !== null) return json(409, { error: 'already_generated' });

  if (!deps.keys.gemini) {
    console.error(`[${LOG}] missing GEMINI_API_KEY`);
    return failed();
  }

  const claim = await claimStoryGeneration(table(deps), row.id, deps.now());
  if (claim === 'error') return failed();
  if (claim === 'busy') return json(409, { error: 'already_generated' });
  const giveBack = async () => {
    await releaseStoryGeneration(table(deps), row.id);
    return failed();
  };

  const submission = await deps.partner.from('place_submissions').select('answers').eq('id', row.submission_id).maybeSingle();
  if (submission.error || !submission.data) {
    console.error(`[${LOG}] submission read failed`, submission.error?.code ?? 'no_row');
    return giveBack();
  }
  const answers = ((submission.data as { answers?: unknown }).answers ?? {}) as Record<string, unknown>;
  const current = typeof row.input_text === 'string' ? row.input_text : null;
  const prompt = buildPlaceStoryTextPrompt(answers, current);
  if (!prompt) return giveBack();

  let text: string | null;
  let model = PLACE_STORY_MODEL;
  let inputTokens = 0;
  let outputTokens = 0;
  try {
    const result = await deps.runGemini(
      prompt,
      deps.keys.gemini,
      PLACE_STORY_TEXT_MAX_OUTPUT_TOKENS,
      TEXT_TEMPERATURE,
      PLACE_STORY_MODELS,
      PLACE_STORY_TEXT_THINKING,
    );
    text = fitStoryText(result.text);
    model = result.usage?.model ?? PLACE_STORY_MODEL;
    inputTokens = result.usage?.input_tokens ?? 0;
    outputTokens = result.usage?.output_tokens ?? 0;
  } catch (e) {
    console.error(`[${LOG}] provider failed`, errorText(e));
    return giveBack();
  }
  if (!text) return giveBack();

  const { data: written, error: writeError } = await deps.partner
    .from('place_generations')
    .update({
      output_text: text,
      completed_at: deps.now().toISOString(),
      model,
      prompt_version: PLACE_STORY_TEXT_PROMPT_VERSION,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      cost_usd_micros: storyTextCostMicros({ model, inputTokens, outputTokens }),
    })
    .eq('id', row.id)
    .is('output_text', null)
    .select('id');
  if (writeError) {
    console.error(`[${LOG}] write failed`, writeError.code);
    return giveBack();
  }
  if (!Array.isArray(written) || written.length === 0) return json(409, { error: 'already_generated' });
  return json(200, { text });
}

/** `extra`: what the translation adds to the answer (`language`, `text`). */
async function signed(deps: StoryDeps, path: string, reused: boolean, log: string, extra: Record<string, string> = {}): Promise<Response> {
  const url = await deps.storage.sign(path).catch(() => null);
  if (!url) {
    console.error(`[${log}] sign failed`);
    return failed();
  }
  return json(200, { audio_url: url, expires_in: PLACE_STORY_AUDIO_URL_TTL_S, mime: PLACE_STORY_AUDIO_MIME, reused, ...extra });
}

const STORY_AUDIO_LOG = 'places-story-audio';

/**
 * `POST /functions/v1/places-story-audio`: the confirmed text, checked, in the narration's voice; or, for a
 * `story_translation` row (#1509), the same text in another language of the app. The row's kind decides.
 *
 * The first read keeps the columns of `20261208220000` only: `language` comes with the translation's migration, and
 * asking for it here would answer `not_migrated` to the pt-BR audio in between.
 */
export async function handleStoryAudio(deps: StoryDeps, req: Request): Promise<Response> {
  const LOG = STORY_AUDIO_LOG;
  const g = await gate(deps, req);
  if (!g.ok) return g.response;

  const read = await readRow(
    deps,
    g.generationId,
    ['story_audio', 'story_translation'],
    'id, submission_id, kind, input_text, text_sha256, output_text, audio_path',
    LOG,
  );
  if (!read.ok) return read.response;
  const row = read.row;
  if (row.kind === 'story_translation') return handleStoryTranslation(deps, row);

  // BR-B2B-051 item 1.b: this text already has its audio. Signed again, no provider, nothing consumed.
  if (row.output_text !== null) {
    if (typeof row.audio_path !== 'string' || !row.audio_path) return failed();
    return signed(deps, row.audio_path, true, LOG);
  }

  const text = typeof row.input_text === 'string' ? row.input_text : '';
  const sha = typeof row.text_sha256 === 'string' ? row.text_sha256 : '';
  // BR-B2B-051 item 4.c, the free half: contact or price in the text never reaches a model.
  const objection = storyTextObjection(text);
  if (objection) return json(422, { error: 'text_refused', reason: objection });
  if (!sha) return failed();

  if (!deps.keys.gemini || !deps.keys.tts) {
    console.error(`[${LOG}] missing GEMINI_API_KEY or GOOGLE_TTS_API_KEY`);
    return failed();
  }

  const claim = await claimStoryGeneration(table(deps), row.id, deps.now());
  if (claim === 'error') return failed();
  if (claim === 'busy') return json(409, { error: 'already_generated' });
  const giveBack = async (response: Response = failed()) => {
    await releaseStoryGeneration(table(deps), row.id);
    return response;
  };

  // BR-B2B-051 item 4.c: the check, before any voice is paid for. A broken answer is a failure, never a refusal.
  let inputTokens = 0;
  let outputTokens = 0;
  try {
    const check = await deps.runGemini(
      buildStoryCheckPrompt(text),
      deps.keys.gemini,
      PLACE_STORY_CHECK_MAX_OUTPUT_TOKENS,
      0,
      [PLACE_STORY_CHECK_MODEL],
    );
    inputTokens = check.usage?.input_tokens ?? 0;
    outputTokens = check.usage?.output_tokens ?? 0;
    const verdict = parseStoryCheckVerdict(check.text);
    if (!verdict) return giveBack();
    if (!verdict.ok) return giveBack(json(422, { error: 'text_refused', reason: verdict.reason }));
  } catch (e) {
    console.error(`[${LOG}] check failed`, errorText(e));
    return giveBack();
  }

  let speech: SpeechResult;
  try {
    speech = await deps.synthesizeSpeech(text, PLACE_STORY_AUDIO_LANGUAGE, PLACE_STORY_AUDIO_GENDER, deps.keys.tts);
  } catch (e) {
    console.error(`[${LOG}] voice failed`, errorText(e));
    return giveBack();
  }

  const path = storyAudioPath(row.submission_id, row.id);
  if (!(await deps.storage.upload(path, speech.audio).catch(() => false))) {
    console.error(`[${LOG}] upload failed`);
    return giveBack();
  }

  const ttsCharacters = speech.billedCharacters;
  const { data: written, error: writeError } = await deps.partner
    .from('place_generations')
    .update({
      output_text: text,
      audio_path: path,
      completed_at: deps.now().toISOString(),
      model: `${PLACE_STORY_CHECK_MODEL}+${speech.voice.name}`,
      prompt_version: PLACE_STORY_CHECK_PROMPT_VERSION,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      tts_characters: ttsCharacters,
      cost_usd_micros: storyAudioCostMicros({ model: PLACE_STORY_CHECK_MODEL, inputTokens, outputTokens, ttsCharacters }),
    })
    .eq('id', row.id)
    .is('output_text', null)
    .eq('text_sha256', sha)
    .select('id');
  if (writeError) {
    console.error(`[${LOG}] write failed`, writeError.code);
    return giveBack();
  }
  // The person changed the text meanwhile (the pending row now carries another hash). The file stays at the same
  // path and is overwritten by the next try.
  if (!Array.isArray(written) || written.length === 0) return giveBack(json(409, { error: 'text_changed' }));

  return signed(deps, path, false, LOG);
}

/** The shape of a language tag of the app's content catalog (`de-de`, `cmn-cn`). The database holds the list. */
const LANGUAGE_TAG = /^[a-z]{2,3}-[a-z]{2}$/;

/**
 * The story in another language of the app (#1509, BR-B2B-051 as amended for #1509, BR-IDIOMA-001 item 2): the pt-BR
 * text of the row (`input_text`, whose pt-BR audio passed the check, or the database would not have counted it)
 * translated by the app's prompt, refused automatically when the answer is not a translation of it, and spoken by the
 * app's male voice of that language with the master request (four arguments, no options), so the approval can
 * publish this very file (BR-B2B-010 item 5).
 *
 * The language is read from the row, the one the database counted: the body carries only the `generation_id`.
 */
async function handleStoryTranslation(deps: StoryDeps, base: Row): Promise<Response> {
  const LOG = STORY_AUDIO_LOG;
  const lang = await deps.partner.from('place_generations').select('language').eq('id', base.id).maybeSingle();
  if (lang.error) {
    if (lang.error.code && NOT_MIGRATED_READ_CODES.has(lang.error.code)) return json(409, { error: 'not_migrated' });
    console.error(`[${LOG}] language read failed`, lang.error.code);
    return failed();
  }
  const language = (lang.data as { language?: unknown } | null)?.language;
  if (typeof language !== 'string' || !LANGUAGE_TAG.test(language) || language === PLACE_STORY_AUDIO_LANGUAGE) {
    console.error(`[${LOG}] translation without a language`, base.id);
    return failed();
  }

  // This text already has its audio in this language: signed again, no provider, nothing consumed.
  if (base.output_text !== null) {
    if (typeof base.audio_path !== 'string' || !base.audio_path || typeof base.output_text !== 'string') return failed();
    return signed(deps, base.audio_path, true, LOG, { language, text: base.output_text });
  }

  const source = typeof base.input_text === 'string' ? base.input_text : '';
  const sha = typeof base.text_sha256 === 'string' ? base.text_sha256 : '';
  if (!source.trim() || !sha) return failed();

  if (!deps.keys.gemini || !deps.keys.tts) {
    console.error(`[${LOG}] missing GEMINI_API_KEY or GOOGLE_TTS_API_KEY`);
    return failed();
  }

  const claim = await claimStoryGeneration(table(deps), base.id, deps.now());
  if (claim === 'error') return failed();
  if (claim === 'busy') return json(409, { error: 'already_generated' });
  const giveBack = async (response: Response = failed()) => {
    await releaseStoryGeneration(table(deps), base.id);
    return response;
  };

  let text: string;
  let model = DEFAULT_GEMINI_MODELS[0];
  let inputTokens = 0;
  let outputTokens = 0;
  try {
    const result = await deps.translate(source, language, deps.keys.gemini);
    text = (result.text ?? '').trim();
    model = result.usage?.model ?? model;
    inputTokens = result.usage?.input_tokens ?? 0;
    outputTokens = result.usage?.output_tokens ?? 0;
  } catch (e) {
    console.error(`[${LOG}] translation failed`, errorText(e));
    return giveBack();
  }
  const objection = storyTranslationObjection(source, text, language);
  if (objection) {
    // The id, the language and the reason only: neither text reaches the log.
    console.error(`[${LOG}] translation refused`, base.id, language, objection);
    return giveBack();
  }

  let speech: SpeechResult;
  try {
    speech = await deps.synthesizeSpeech(text, language, PLACE_STORY_AUDIO_GENDER, deps.keys.tts);
  } catch (e) {
    console.error(`[${LOG}] voice failed`, errorText(e));
    return giveBack();
  }

  const path = storyAudioPath(base.submission_id, base.id);
  if (!(await deps.storage.upload(path, speech.audio).catch(() => false))) {
    console.error(`[${LOG}] upload failed`);
    return giveBack();
  }

  const ttsCharacters = speech.billedCharacters;
  const { data: written, error: writeError } = await deps.partner
    .from('place_generations')
    .update({
      output_text: text,
      audio_path: path,
      completed_at: deps.now().toISOString(),
      model: `${model}+${speech.voice.name}`,
      prompt_version: POI_TRANSLATION_PROMPT_VERSION,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      tts_characters: ttsCharacters,
      cost_usd_micros: storyTranslationCostMicros({ model, inputTokens, outputTokens, ttsCharacters, voiceName: speech.voice.name }),
    })
    .eq('id', base.id)
    .is('output_text', null)
    .eq('text_sha256', sha)
    .eq('language', language)
    .select('id');
  if (writeError) {
    console.error(`[${LOG}] write failed`, writeError.code);
    return giveBack();
  }
  // The pending row was taken again for another text or language meanwhile: this voice is not of it.
  if (!Array.isArray(written) || written.length === 0) return giveBack(json(409, { error: 'text_changed' }));

  return signed(deps, path, false, LOG, { language, text });
}
