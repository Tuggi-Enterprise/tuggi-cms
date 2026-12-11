/**
 * #1522: THE SHORT OF A CREATOR'S STOP, SERVED OR PRODUCED (BR-CONTEUDO-011 item 10, BR-ROTA-009 item 7.g.iii).
 *
 * The long of a creator's stop is his whole text, translated and voiced by the route mode of this function, in its row
 * of `core.custom_route_stop_descriptions` (one per version, stop, language and voice). The short lives in the same row
 * (db-tuggiApp `20261210223000`, contract banco-para-cms Parte 38): `short_description`, `short_audio_url`,
 * `short_prompt_version` and `short_model`, always written together, so a URL never outlives the text it voices. It is
 * written from that row's long only (step 4 of item 3): no kept facts and no search, because the short may not say
 * what his text does not. A long that changes clears the four columns (trigger `clear_short_on_description_change`).
 *
 * Same engine as the POI's short (`_shared/short-narration.ts`): the name first (item 7.b), past 15 s one rewrite
 * shorter and then not published (item 7.a), the same voice as the long (item 6). Two productions of the same short at
 * the same time write the same row, and the last one stays.
 *
 * The audio goes next to the long's, under `route-audios/<route>/stops/<revision>/`, never under `audio/`,
 * `master_audio/` or `short_audio/`: the orphan sweep (`core.find_orphan_audio_paths`) removes what those keep and this
 * table does not name. The text of a user route never goes to the log (security-reviewer, #945).
 */
import { generateAudioWithTTS } from '../_shared/ttsGenerator.ts';
import { translatePoiNameWithUsage } from '../_shared/translationUtility.ts';
import { ComposeFailure } from '../_shared/masterPackGenerator.ts';
import { GenerationFailure, GenerationFailureCode } from '../_shared/generation-failures.ts';
import { stopNarration, type StopText } from '../_shared/route-moderation.ts';
import {
  composeShortNarration,
  mp3DurationSeconds,
  opensWithName,
  type ProductionGuard,
  SHORT_PROMPT_VERSION,
  SHORT_REWRITE_SHARE,
  shortMaxChars,
  speaksPastCeiling,
  storableAudioUrl,
} from '../_shared/short-narration.ts';

export type StopRef = Pick<StopText, 'kind' | 'ref'>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The `stop` of a request: `{ kind: 'poi' | 'annotation', ref: <uuid> }`, or `null` when it is anything else. */
export function stopRefOf(value: unknown): StopRef | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { kind, ref } = value as Record<string, unknown>;
  if ((kind !== 'poi' && kind !== 'annotation') || typeof ref !== 'string' || !UUID.test(ref)) return null;
  return { kind, ref };
}

/**
 * The object of a stop's audio in `travel-app-audios`. The path carries the version, so a newer approved version never
 * overwrites the file the version on the air plays; the creator's text on a POI stop has its own name (#1495), so it
 * never shares a file with an annotation; the short ends in `-short` beside its long.
 */
export function stopAudioPath(
  routeId: string,
  revisionId: string,
  stop: StopRef,
  language: string,
  gender: string,
  variant: 'full' | 'short' = 'full',
): string {
  const name = stop.kind === 'poi' ? `poi-${stop.ref}` : stop.ref;
  return `route-audios/${routeId}/stops/${revisionId}/${name}-${language}-${gender}${variant === 'short' ? '-short' : ''}.mp3`;
}

export interface StopRow {
  id: string;
  title: string | null;
  description: string | null;
  audio_url: string | null;
  status: string | null;
  short_description: string | null;
  short_audio_url: string | null;
}

const STOP_COLUMNS = 'id, title, description, audio_url, status, short_description, short_audio_url';

export interface CreatorStopDeps {
  // deno-lint-ignore no-explicit-any
  admin: any;
  geminiKey: string;
  ttsKey: string;
}

/** The row of one stop of a version in a language and voice, or `null`. Throws on a read error. */
export async function readStopRow(
  deps: CreatorStopDeps,
  revisionId: string,
  stop: StopRef,
  language: string,
  gender: string,
): Promise<StopRow | null> {
  const key = stop.kind === 'poi' ? 'attraction_id' : 'annotation_id';
  const { data, error } = await deps.admin.schema('core').from('custom_route_stop_descriptions')
    .select(STOP_COLUMNS).eq('revision_id', revisionId).eq(key, stop.ref).eq('language', language).eq('gender', gender)
    .maybeSingle();
  if (error) throw new Error(`custom_route_stop_descriptions read failed: ${error.code ?? 'unknown'}`);
  return (data as StopRow | null) ?? null;
}

/** Is the long of this row there to be played: ready, voiced, with a text? */
export const fullIsReady = (row: StopRow | null): row is StopRow =>
  !!row && row.status === 'ready' && !!row.audio_url && !!stopNarration(row);

const unavailable = (reason: string) => new GenerationFailure(GenerationFailureCode.CONTENT_UNAVAILABLE, reason);

export interface CreatorShortRequest {
  routeId: string;
  revisionId: string;
  stop: StopRef;
  language: string;
  gender: 'male' | 'female';
  /** The row whose long is ready (`fullIsReady`). */
  row: StopRow;
  guard: ProductionGuard;
}

export interface CreatorShortAnswer {
  variant: 'short';
  description: string;
  audio_url: string;
}

/**
 * The name the short opens with (BR-CONTEUDO-011 items 2 and 7.b): the annotation's note, already in the language;
 * the POI's name in the language, from its long, or translated from its own name. `null` when there is none.
 */
async function openerOf(deps: CreatorStopDeps, req: CreatorShortRequest, log: string): Promise<string | null> {
  if (req.stop.kind === 'annotation') return req.row.title?.trim() || null;
  const { data: named } = await deps.admin.schema('core').from('attraction_descriptions')
    .select('name').eq('attraction_id', req.stop.ref).eq('language', req.language).not('name', 'is', null).limit(1);
  const translated = (named as { name?: unknown }[] | null)?.[0]?.name;
  if (typeof translated === 'string' && translated.trim()) return translated.trim();
  const { data: poi } = await deps.admin.schema('core').from('attractions').select('name').eq('id', req.stop.ref).maybeSingle();
  const own = typeof (poi as { name?: unknown } | null)?.name === 'string' ? (poi as { name: string }).name.trim() : '';
  if (!own) return null;
  try {
    req.guard.paying();
    return (await translatePoiNameWithUsage(own, req.language, deps.geminiKey)).text?.trim() || own;
  } catch (e) {
    console.warn(`${log} name translation skipped: ${e instanceof Error ? e.message : String(e)}`);
    return own;
  }
}

/**
 * Serves the short of a creator's stop, or writes, voices and keeps it. Throws `GenerationFailure`:
 * `content_unavailable` (no text, no name, a short refused by item 7), `generation_limit_reached` (from the guard),
 * `audio_synthesis_failed`, `generation_locked` (the long changed while the short was written: the app retries).
 */
export async function serveOrProduceCreatorShort(deps: CreatorStopDeps, req: CreatorShortRequest): Promise<CreatorShortAnswer> {
  const log = `[Stop::${req.stop.kind}:${req.stop.ref}][short]`;
  const { row } = req;
  if (row.short_description && row.short_audio_url) {
    console.log(`${log} served (${req.language}/${req.gender})`);
    return { variant: 'short', description: row.short_description, audio_url: row.short_audio_url };
  }
  const long = stopNarration(row);
  if (!long) throw unavailable('stop_without_text');

  // From here this request produces: one slot of the account's day (BR-CONTEUDO-010), before the first paid call.
  await req.guard.claim();
  const opener = await openerOf(deps, req, log);
  if (!opener) {
    console.log(`${log} no name to open the short with (BR-CONTEUDO-011 item 7.b)`);
    throw unavailable('stop_without_name');
  }

  let rewritesLeft = 1;
  let maxChars = shortMaxChars(req.language);
  let model: string | null = null;
  const write = async (): Promise<string> => {
    for (;;) {
      req.guard.paying();
      let composed;
      try {
        composed = await composeShortNarration(opener, req.language, deps.geminiKey, { narration: long, language: req.language }, maxChars);
      } catch (e) {
        if (e instanceof ComposeFailure) throw unavailable('compose_failed');
        throw e;
      }
      model = composed.modelVersion ?? composed.model;
      if (opensWithName(composed.description, [opener])) return composed.description;
      console.warn(`${log} the short does not open with the name of the place (BR-CONTEUDO-011 item 7.b)`);
      if (rewritesLeft-- <= 0) throw unavailable('short_rejected');
    }
  };
  const speak = async (text: string) => {
    req.guard.paying();
    try {
      const audio = await generateAudioWithTTS(text, req.language, req.gender, deps.ttsKey);
      return { audio, seconds: mp3DurationSeconds(audio) };
    } catch (e) {
      console.error(`${log} TTS failed: ${e instanceof Error ? e.message : String(e)}`);
      throw new GenerationFailure(GenerationFailureCode.AUDIO_SYNTHESIS_FAILED, 'tts_failed');
    }
  };

  // A short is only ever written here with its voice, so a row without both is written whole again.
  let text = await write();
  let spoken = await speak(text);
  while (speaksPastCeiling(spoken.seconds)) {
    console.warn(`${log} the short speaks ${spoken.seconds?.toFixed(1)} s, past the ceiling (BR-CONTEUDO-011 item 7.a)`);
    if (rewritesLeft-- <= 0) throw unavailable('short_too_long');
    maxChars = Math.floor(maxChars * SHORT_REWRITE_SHARE);
    text = await write();
    spoken = await speak(text);
  }

  const path = stopAudioPath(req.routeId, req.revisionId, req.stop, req.language, req.gender, 'short');
  const bucket = deps.admin.storage.from('travel-app-audios');
  const { error: uploadError } = await bucket.upload(path, spoken.audio, { contentType: 'audio/mpeg', upsert: true });
  if (uploadError) {
    console.error(`${log} upload failed: ${uploadError.message}`);
    throw new GenerationFailure(GenerationFailureCode.AUDIO_SYNTHESIS_FAILED, 'storage_upload_failed');
  }
  const audioUrl = storableAudioUrl(bucket.getPublicUrl(path).data.publicUrl);

  // The four columns together, and only on the long this short was written from.
  const update = deps.admin.schema('core').from('custom_route_stop_descriptions').update({
    short_description: text,
    short_audio_url: audioUrl,
    short_prompt_version: SHORT_PROMPT_VERSION,
    short_model: model,
  }).eq('id', row.id);
  const { data, error } = await (row.description === null ? update.is('description', null) : update.eq('description', row.description))
    .select('id');
  if (error) throw new GenerationFailure(GenerationFailureCode.DESCRIPTION_WRITE_FAILED, error.code ?? 'short_write_failed');
  if (!data?.length) throw new GenerationFailure(GenerationFailureCode.GENERATION_LOCKED, 'source_changed');
  console.log(`${log} published (${spoken.seconds?.toFixed(1)} s, ${text.length} chars)`);
  return { variant: 'short', description: text, audio_url: audioUrl };
}
