import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { getSecretKey } from '../_shared/secret-key.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { generateAudioWithTTS } from '../_shared/ttsGenerator.ts';
import { validateAuthHeader, isOwnMachineKey } from '../_shared/auth-middleware.ts';
import { createSecureHeaders } from '../_shared/security-headers.ts';
import { readPlaceStanding } from '../_shared/place-standing.ts';
import { afterAnswer, creatorTextServed, recordServedNarrations } from '../_shared/served-narrations.ts';
import {
  validateRequestBody,
  createValidationErrorResponse,
  GenerateTranslatedAudioSchema,
} from '../_shared/validation-schemas.ts';
import { createAuditLogger } from '../_shared/audit-logger.ts';
import {
  acceptsVariant,
  type ContentConfig,
  decideContentProduction,
  freeShortAudioAllowed,
  productionRequesterOf,
  createProductionRefusedResponse,
  readContentConfig,
} from '../_shared/content-production-gate.ts';
import {
  creatorShortLicensed,
  freeLanguageOf,
  isPlace,
  PLAY_POI_NARRATION,
  type ProductionGuard,
  sampleSizeOf,
  stopVariantOf,
} from '../_shared/short-narration.ts';
import {
  type CreatorStopDeps,
  failedRecently,
  fullIsReady,
  readStopRow,
  type StopRow,
  serveOrProduceCreatorShort,
  stopAudioPath,
  type StopRef,
  stopRefOf,
} from '../_shared/creator-stop-short.ts';
import { rebuildReadModel } from '../_shared/read-model.ts';
import { takeGenerationSlot } from '../_shared/generation-slot.ts';
import {
  asGenerationFailure,
  createGenerationFailureResponse,
  GenerationFailure,
  GenerationFailureCode,
} from '../_shared/generation-failures.ts';
import { pickSourceDescription, type TranslationCandidate } from '../_shared/venueComposition.ts';
import {
  isUserRoute,
  isSameLanguage,
  stopTexts,
  stopNarration,
  creatorStopPosition,
  translateUserRoute,
  screenPendingRevision,
  handleModerationBatch,
  MODERATION_BATCH_MODE,
  refuseUserRouteRequest,
  type StopText,
  type ModerationBatchDeps,
  type RouteSourceRow,
} from '../_shared/route-moderation.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-requested-with, accept, origin, referer, user-agent',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS, PUT, DELETE, PATCH',
  'Access-Control-Max-Age': '86400',
};

// Environment variables
const PROJECT_URL = Deno.env.get('PROJECT_URL') || Deno.env.get('SUPABASE_URL') || '';
const SECRET_KEY = getSecretKey();
const GEMINI_API_KEY = Deno.env.get('GOOGLE_GEMINI_API_KEY') || Deno.env.get('GEMINI_API_KEY') || '';
// Use GOOGLE_TTS_API_KEY (same as Next.js) or fallback to GOOGLE_CLOUD_API_KEY or GEMINI_API_KEY
const GOOGLE_CLOUD_API_KEY = Deno.env.get('GOOGLE_TTS_API_KEY') || Deno.env.get('GOOGLE_CLOUD_API_KEY') || Deno.env.get('GEMINI_API_KEY') || '';

// Privileged client (secret key — bypasses RLS)
const supabaseAdmin = createClient(PROJECT_URL, SECRET_KEY);
const creatorStopDeps: CreatorStopDeps = { admin: supabaseAdmin, geminiKey: GEMINI_API_KEY, ttsKey: GOOGLE_CLOUD_API_KEY };

interface RequestBody {
  // ─── POI mode (existing) ─────────────────────────────────────────────
  attractionId?: string;
  // Route mode, CMS operator or platform only (#1481): the description to translate instead of the stored one.
  originalDescription?: string;
  // POI mode: translate ONLY the POI name (no audio, preserves description).
  // Used by the app for legacy POIs that already have description+audio in the
  // target language but no translated name yet (lazy backfill, scenario 1).
  nameOnly?: boolean;

  // ─── Route mode (new) ─────────────────────────────────────────────────
  // Mutually exclusive with attractionId.
  // Translates BOTH name + description of a custom route.
  // Writes to core.custom_route_descriptions (no FK conflict with attractions).
  routeId?: string;
  // CMS operator or platform only (#1481): the name to translate instead of the stored one (route and POI mode).
  originalName?: string;
  generateAudio?: boolean;  // default: true
  // Route mode, CMS route: translate from Portuguese again over a text already `ready` in that
  // language. Only the curator's "generate" in the CMS sends it; without it the stored text is
  // kept and only narrated (#1481). Dropped for an app user, like the two texts above.
  retranslate?: boolean;

  // ─── Stop mode (#1522) ─────────────────────────────────────────────────
  // With routeId and `accepts_variant: true`: one stop of the version on the air, `{ kind, ref }`, answered with the
  // variant the server decides (BR-ROTA-009 item 7.g). Without `accepts_variant` it is ignored (the published app).
  stop?: unknown;
  accepts_variant?: unknown;
  /** Stop mode, free account: the language of the device decides (BR-MONETIZACAO-092 item 5). */
  device_language?: unknown;

  // ─── Common ───────────────────────────────────────────────────────────
  targetLanguage: string;
  voiceGender: 'male' | 'female';
}

interface GeneratedAudio {
  audioUrl: string;
  translatedText: string;
}



/**
 * The description every other language is translated from (#1336, BR-ROTA-010 item 4.a): the
 * original (`is_original`), whatever its language; without one, the most recently updated row that
 * an approved suggestion did not outdate. Before #1336 it was the most recent row of any kind, and
 * an approval leaves the outdated rows with `updated_at` null, which a descending order puts first.
 */
const getOriginalDescription = async (attractionId: string): Promise<{ description: string, language: string }> => {
  const { data } = await supabaseAdmin
    .schema('core')
    .from('attraction_descriptions')
    .select('description, language, updated_at, is_original, generation_meta')
    .eq('attraction_id', attractionId)
    // Filter out [PROCESSING] content to avoid getting a lock placeholder
    .neq('description', '[PROCESSING]')
    .order('updated_at', { ascending: false, nullsFirst: false })
    .limit(20);

  const source = pickSourceDescription(Array.isArray(data) ? (data as TranslationCandidate[]) : []);
  if (source?.description && source.language) {
    return { description: source.description, language: source.language };
  }

  throw new Error(`No description found for attraction ${attractionId}.`);
};

import {
  translateWithGemini as sharedTranslateWithGemini,
  translatePoiNameWithUsage,
  runGeminiPromptWithUsage,
  getLanguageName,
} from '../_shared/translationUtility.ts';

// Translate text using shared utility
const translateWithGemini = async (text: string, targetLanguage: string): Promise<string> => {
  return sharedTranslateWithGemini(text, targetLanguage, GEMINI_API_KEY);
};

// Translate a POI name (proper-noun aware: exonym, else transliterate).
const translatePoiName = async (
  name: string,
  targetLanguage: string,
  context?: string,
): Promise<string> => {
  const { text } = await translatePoiNameWithUsage(name, targetLanguage, GEMINI_API_KEY, context);
  return text;
};

// Fetch the canonical (original) POI name from core.attractions.
const getAttractionName = async (attractionId: string): Promise<string> => {
  const { data, error } = await supabaseAdmin
    .schema('core')
    .from('attractions')
    .select('name')
    .eq('id', attractionId)
    .maybeSingle();

  if (error || !data?.name) {
    throw new Error(`Attraction not found or missing name: ${attractionId}`);
  }
  return data.name;
};

// Persist the translated name onto EVERY existing description row for this
// (attraction_id, language) — the name does not vary by gender. Returns the
// number of rows touched (0 means no description exists yet for this language).
const updateAttractionName = async (
  attractionId: string,
  language: string,
  translatedName: string,
): Promise<number> => {
  const { data, error } = await supabaseAdmin
    .schema('core')
    .from('attraction_descriptions')
    .update({ name: translatedName, updated_at: new Date().toISOString() })
    .eq('attraction_id', attractionId)
    .eq('language', language)
    .select('id');

  if (error) throw new Error(`Failed to update POI name: ${error.message}`);
  return data?.length ?? 0;
};



// Upload audio to Supabase Storage
//
// ⚠️ O prefixo TEM que ser `master_audio/` — o mesmo que a generate-description
// usa. O app iOS não lê `attraction_descriptions.audio_url`: ele MONTA a URL por
// convenção em TuggiConstructMasterAudioUrl:
//
//   travel-app-audios/master_audio/{id}/{id}-{lang}-{gender}.mp3
//
// Enquanto esta função gravou em `audio/`, todo áudio produzido pelo botão de
// "gerar áudio multi-idioma" do CMS ficava MUDO no iOS (400 no download), embora
// funcionasse no Android, que lê a URL real do banco. Medido em jul/2026: ~6% das
// descrições com áudio estavam em `/audio/` por causa disso.
//
// As linhas já gravadas guardam a URL absoluta antiga e continuam válidas para o
// Android; elas só voltam a tocar no iOS quando o áudio for regerado por aqui.
const uploadAudioToStorage = async (
  audioBuffer: ArrayBuffer,
  attractionId: string,
  language: string,
  voiceGender: 'male' | 'female'
): Promise<string> => {
  const fileName = `${attractionId}-${language}-${voiceGender}.mp3`;
  const storagePath = `master_audio/${attractionId}/${fileName}`;

  // First try to upload, if it fails due to existing file, try to update
  const { error: uploadError } = await supabaseAdmin.storage
    .from('travel-app-audios')
    .upload(storagePath, audioBuffer, {
      contentType: 'audio/mpeg',
      duplex: 'half'
    });

  if (uploadError) {
    // If file already exists, try to update it
    if (uploadError.message.includes('already exists') || uploadError.message.includes('The resource already exists')) {
      const { error: updateError } = await supabaseAdmin.storage
        .from('travel-app-audios')
        .update(storagePath, audioBuffer, {
          contentType: 'audio/mpeg',
        });

      if (updateError) {
        throw new Error(`Failed to update audio: ${updateError.message}`);
      }
    } else {
      throw new Error(`Failed to upload audio: ${uploadError.message}`);
    }
  }

  // Get public URL
  const { data: publicUrlData } = supabaseAdmin.storage
    .from('travel-app-audios')
    .getPublicUrl(storagePath);

  return publicUrlData.publicUrl;
};

// Update or insert attraction description
const upsertAttractionDescription = async (
  attractionId: string,
  language: string,
  translatedText: string,
  audioUrl: string,
  voiceGender: 'male' | 'female',
  translatedName?: string
): Promise<void> => {
  // Use upsert with the unique constraint (attraction_id, language, gender)
  // This will either insert a new record or update existing one
  const row: Record<string, unknown> = {
    attraction_id: attractionId,
    language: language,
    description: translatedText,
    audio_url: audioUrl,
    gender: voiceGender,
    updated_at: new Date().toISOString(),
    // For new records, set defaults
    play_count: 0,
    created_at: new Date().toISOString()
  };
  // Name is gender-independent; only set it when we translated one.
  if (translatedName) row.name = translatedName;

  const { error: upsertError } = await supabaseAdmin
    .schema('core')
    .from('attraction_descriptions')
    .upsert(row, {
      onConflict: 'attraction_id,language,gender'
    });

  if (upsertError) {
    throw new Error(`Failed to upsert description: ${upsertError.message}`);
  }

  // Passo (c): tornar áudio/tradução visível ao caminho de disparo (app_poi_read) na hora.
  await rebuildReadModel(supabaseAdmin, attractionId);
};

// ─────────────────────────────────────────────────────────────────────────────
// ROUTE MODE HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Fetch route name + description from custom_routes, and whether it is a user route (#945).
 * The description may be missing on a user route (BR-ROTA-006): the caller decides. Before
 * migration 20261019110000 `owner_user_id` does not exist (42703): read without it, and no route
 * is a user route. Before 20261106130000 `live_revision_id` does not exist either: a user route
 * then has no annotation stops to translate.
 */
type RouteData = {
  name: string;
  description: string | null;
  userRoute: boolean;
  status: string | null;
  liveRevisionId: string | null;
};

const getRouteData = async (routeId: string): Promise<RouteData> => {
  const read = (columns: string) => supabaseAdmin
    .schema('core')
    .from('custom_routes')
    .select(columns)
    .eq('id', routeId)
    .eq('is_active', true)
    .maybeSingle();

  let { data, error } = await read('name, description, metadata, owner_user_id, status, live_revision_id');
  if (error?.code === '42703') ({ data, error } = await read('name, description, metadata, owner_user_id, status'));
  if (error?.code === '42703') ({ data, error } = await read('name, description, metadata'));

  if (error || !data) {
    throw new Error(`Route not found or inactive: ${routeId}`);
  }
  const row = data as unknown as RouteSourceRow & { status?: string | null; live_revision_id?: string | null };
  return {
    name: row.name,
    description: row.description || null,
    userRoute: isUserRoute(row),
    status: row.status ?? null,
    liveRevisionId: row.live_revision_id ?? null,
  };
};

/**
 * The stops of one version, the language its text was written in (`core.custom_route_revisions`,
 * `text_language` since #1334; null for a version sent before) and when it was sent (`submitted_at`, the date of
 * BR-CONTEUDO-011 item 10.g), service role. Throws on a read error.
 */
const getRevisionText = async (
  revisionId: string,
): Promise<{ stops: unknown[]; textLanguage: string | null; submittedAt: string | null }> => {
  const read = (columns: string) => supabaseAdmin
    .schema('core')
    .from('custom_route_revisions')
    .select(columns)
    .eq('id', revisionId)
    .maybeSingle();
  let { data, error } = await read('stops, text_language, submitted_at');
  if (error?.code === '42703') ({ data, error } = await read('stops, submitted_at'));
  if (error) throw new Error(`custom_route_revisions read failed: ${error.code}`);
  const row = data as { stops?: unknown; text_language?: unknown; submitted_at?: unknown } | null;
  return {
    stops: Array.isArray(row?.stops) ? row.stops : [],
    textLanguage: typeof row?.text_language === 'string' && row.text_language ? row.text_language : null,
    submittedAt: typeof row?.submitted_at === 'string' && row.submitted_at ? row.submitted_at : null,
  };
};

/** Upload route audio with a route-specific storage path (includes gender, mirrors POI pattern) */
const uploadRouteAudioToStorage = async (
  audioBuffer: ArrayBuffer,
  routeId: string,
  language: string,
  gender: 'male' | 'female',
): Promise<string> => {
  const fileName    = `${routeId}-${language}-${gender}.mp3`;
  const storagePath = `route-audios/${routeId}/${fileName}`;

  const { error: uploadError } = await supabaseAdmin.storage
    .from('travel-app-audios')
    .upload(storagePath, audioBuffer, { contentType: 'audio/mpeg', duplex: 'half' });

  if (uploadError) {
    if (uploadError.message.includes('already exists') || uploadError.message.includes('The resource already exists')) {
      const { error: updateError } = await supabaseAdmin.storage
        .from('travel-app-audios')
        .update(storagePath, audioBuffer, { contentType: 'audio/mpeg' });
      if (updateError) throw new Error(`Failed to update route audio: ${updateError.message}`);
    } else {
      throw new Error(`Failed to upload route audio: ${uploadError.message}`);
    }
  }

  const { data: publicUrlData } = supabaseAdmin.storage
    .from('travel-app-audios')
    .getPublicUrl(storagePath);

  return publicUrlData.publicUrl;
};

/** Upsert translated content into custom_route_descriptions */
const upsertRouteDescription = async (
  routeId: string,
  language: string,
  gender: 'male' | 'female',
  translatedName: string,
  translatedText: string | null,
  audioUrl: string | null,
): Promise<void> => {
  const { error } = await supabaseAdmin
    .schema('core')
    .from('custom_route_descriptions')
    .upsert({
      route_id:    routeId,
      language,
      gender,
      name:        translatedName,
      description: translatedText,
      audio_url:   audioUrl,
      status:      'ready',
      updated_at:  new Date().toISOString(),
    }, { onConflict: 'route_id,language,gender' });

  if (error) throw new Error(`Failed to upsert route description: ${error.message}`);
};

/** What the lock writes in `description` while a translation runs; never a text to keep. */
const GENERATING_PLACEHOLDER = '[GENERATING]';

/**
 * #1481, BR-CONTEUDO-001: a CMS route that already has its text in the language (a `ready` row
 * with name and description, written by the pipeline or reviewed by hand) keeps that text; asking
 * for the audio narrates it and never translates over it, so the name and the slug of the site do
 * not move. The row of the asked voice first, then the other one (the text does not change with
 * the voice). `null` when there is nothing to keep.
 */
const getReadyRouteText = async (
  routeId: string,
  language: string,
  gender: 'male' | 'female',
): Promise<{ name: string; description: string; sameGender: boolean } | null> => {
  const { data, error } = await supabaseAdmin
    .schema('core')
    .from('custom_route_descriptions')
    .select('gender, name, description')
    .eq('route_id', routeId)
    .eq('language', language)
    .eq('status', 'ready');
  if (error) throw new Error(`custom_route_descriptions read failed: ${error.code}`);
  const rows = (Array.isArray(data) ? data : []) as Array<{ gender: string; name: unknown; description: unknown }>;
  const usable = rows.filter((r) =>
    typeof r.name === 'string' && r.name.trim() !== '' &&
    typeof r.description === 'string' && r.description.trim() !== '' && r.description !== GENERATING_PLACEHOLDER
  );
  const row = usable.find((r) => r.gender === gender) ?? usable[0];
  return row ? { name: row.name as string, description: row.description as string, sameGender: row.gender === gender } : null;
};

/** Set route translation status (for optimistic locking) */
const setRouteTranslationStatus = async (
  routeId: string,
  language: string,
  gender: 'male' | 'female',
  status: 'generating' | 'failed',
): Promise<void> => {
  await supabaseAdmin
    .schema('core')
    .from('custom_route_descriptions')
    .upsert({
      route_id:    routeId,
      language,
      gender,
      status,
      description: status === 'generating' ? GENERATING_PLACEHOLDER : null,
      updated_at:  new Date().toISOString(),
    }, { onConflict: 'route_id,language,gender' });
};

/** Annotations narrated at the same time inside one call: one TTS each. */
const STOP_AUDIO_CONCURRENCY = 3;

/**
 * Audio of a stop of a version: an annotation (BR-ROTA-008 item 5) or the creator's text on a POI
 * stop (BR-ROTA-009 item 7.c, #1495). The path carries the version, so a newer approved version never
 * overwrites the file the version still on the air plays.
 */
const uploadStopAudioToStorage = async (
  audioBuffer: ArrayBuffer,
  routeId: string,
  revisionId: string,
  stop: Pick<StopText, 'kind' | 'ref'>,
  language: string,
  gender: 'male' | 'female',
): Promise<string> => {
  const storagePath = stopAudioPath(routeId, revisionId, stop, language, gender);
  const { error } = await supabaseAdmin.storage
    .from('travel-app-audios')
    .upload(storagePath, audioBuffer, { contentType: 'audio/mpeg', duplex: 'half', upsert: true });
  if (error) throw new Error('Failed to upload stop audio');
  return supabaseAdmin.storage.from('travel-app-audios').getPublicUrl(storagePath).data.publicUrl;
};

/**
 * One row of `core.custom_route_stop_descriptions` (#1105 D13), service role. An annotation is keyed
 * by `annotation_id`; the creator's text on a POI stop by `attraction_id` (#1495, db-tuggiApp
 * 20261208110000: exactly one of the two, unique index `(revision_id, attraction_id, language, gender)`).
 */
const upsertStopDescription = async (
  stop: Pick<StopText, 'kind' | 'ref'>,
  row: {
    revision_id: string;
    language: string;
    gender: 'male' | 'female';
    title: string | null;
    description: string | null;
    audio_url: string | null;
    status: 'ready' | 'failed';
  },
): Promise<void> => {
  const key = stop.kind === 'poi' ? 'attraction_id' : 'annotation_id';
  const { error } = await supabaseAdmin
    .schema('core')
    .from('custom_route_stop_descriptions')
    .upsert({ ...row, [key]: stop.ref, updated_at: new Date().toISOString() }, { onConflict: `revision_id,${key},language,gender` });
  if (error) throw new Error(`Failed to upsert stop description: ${error.code}`);
};

/**
 * Narrates and stores the translated stops of the version on the air: annotations and the creator's
 * text on POI stops (#1495). One stop that fails is stored `failed` and the others go on: the reader
 * then hears the original text of that stop, never a missing one. Returns how many failed.
 */
const produceStopDescriptions = async (
  requestId: string,
  routeId: string,
  revisionId: string,
  stops: StopText[],
  targetLanguage: string,
  voiceGender: 'male' | 'female',
  generateAudio: boolean,
): Promise<number> => {
  let failed = 0;
  const one = async (stop: StopText) => {
    const base = { revision_id: revisionId, language: targetLanguage, gender: voiceGender };
    try {
      const narration = stopNarration(stop);
      let audioUrl: string | null = null;
      if (generateAudio && narration) {
        const audio = await generateAudioWithTTS(narration, targetLanguage, voiceGender, GOOGLE_CLOUD_API_KEY);
        audioUrl = await uploadStopAudioToStorage(audio, routeId, revisionId, stop, targetLanguage, voiceGender);
      }
      await upsertStopDescription(stop, { ...base, title: stop.title, description: stop.description, audio_url: audioUrl, status: 'ready' });
    } catch {
      failed++;
      await upsertStopDescription(stop, { ...base, title: null, description: null, audio_url: null, status: 'failed' }).catch(() => {});
    }
  };
  for (let i = 0; i < stops.length; i += STOP_AUDIO_CONCURRENCY) {
    await Promise.all(stops.slice(i, i + STOP_AUDIO_CONCURRENCY).map(one));
  }
  console.log(`[${requestId}] Route stops narrated: ${stops.length - failed}/${stops.length}`);
  return failed;
};

/**
 * The per-route path: translation + audio + persistence (route mode). For a user route (#1106,
 * BR-ROTA-006 item 3) it translates the version on the air, name, description and the text of each
 * annotation stop, and nothing stops it: a person approved that text, and the text filter only
 * signals, on the pending version (batch mode). Throws when the production failed (lock -> failed).
 */
type RouteProduction = {
  name: string;
  description: string | null;
  audioUrl: string | null;
  stops: number;
  stopsFailed: number;
};

const produceRouteTranslation = async (
  requestId: string,
  routeId: string,
  targetLanguage: string,
  voiceGender: 'male' | 'female',
  opts: {
    generateAudio: boolean;
    originalName?: string;
    originalDescription?: string;
    /** Already read by the caller (route mode reads it to refuse before the lock). */
    routeData?: RouteData;
    /** The CMS curator asked to translate again over the stored text (#1481). */
    retranslate?: boolean;
  },
): Promise<RouteProduction> => {
  // Step 1: Fetch route name + description (or use overrides from body)
  const routeData = opts.routeData ?? await getRouteData(routeId);

  // #1481: a CMS route keeps the text it already has in the language. A user route always reads the
  // version on the air (its annotation stops are translated with it), and a body override is a text
  // the caller wants translated.
  const kept = !routeData.userRoute && !opts.retranslate &&
      opts.originalName === undefined && opts.originalDescription === undefined
    ? await getReadyRouteText(routeId, targetLanguage, voiceGender)
    : null;
  if (kept && !opts.generateAudio) {
    // nothing to produce: the stored row stays as it is, audio included
    return { name: kept.name, description: kept.description, audioUrl: null, stops: 0, stopsFailed: 0 };
  }
  // The lock writes a placeholder over the row of this voice; it never goes over the text being kept.
  const lock = !kept?.sameGender;

  // Optimistic lock
  if (lock) await setRouteTranslationStatus(routeId, targetLanguage, voiceGender, 'generating');

  try {
    let translatedName: string;
    let translatedText: string | null;
    let stops: StopText[] = [];

    if (kept) {
      translatedName = kept.name;
      translatedText = kept.description;
      console.log(`[${requestId}] Kept the ${targetLanguage} text already ready (same voice: ${kept.sameGender})`);
    } else if (routeData.userRoute) {
      // #1106, BR-ROTA-006 item 3 and BR-ROTA-008 item 5: the stored text of the version on the air,
      // never a body override (nobody approves one text and publishes another). No description:
      // the name alone is translated (BR-ROTA-006, edge case "rota sem descrição").
      const live = routeData.liveRevisionId ? await getRevisionText(routeData.liveRevisionId) : null;
      const source = {
        name: routeData.name,
        description: routeData.description,
        stops: live ? stopTexts(live.stops) : [],
      };
      // #1334, #1336 (BR-ROTA-009 item 2, BR-ROTA-008 item 5): the version records the language the
      // author wrote in. That language is the text itself, voiced as written: no model call.
      const translated = isSameLanguage(live?.textLanguage ?? null, targetLanguage)
        ? source
        : await translateUserRoute(
          source,
          getLanguageName(targetLanguage),
          targetLanguage,
          async (prompt) => (await runGeminiPromptWithUsage(prompt, GEMINI_API_KEY, 8192, 0.2)).text,
        );
      translatedName = translated.name;
      translatedText = translated.description;
      stops = translated.stops;
    } else {
      const sourceName        = opts.originalName        ?? routeData.name;
      const sourceDescription = opts.originalDescription ?? routeData.description;
      if (!sourceDescription) {
        throw new Error(`Route ${routeId} has no description to translate.`);
      }
      console.log(`[${requestId}] Source: name="${sourceName?.slice(0, 40)}" desc=${sourceDescription.length}chars`);

      // Step 2: Translate name + description in parallel
      [translatedName, translatedText] = await Promise.all([
        translateWithGemini(sourceName, targetLanguage),
        translateWithGemini(sourceDescription, targetLanguage),
      ]);
      // CMS route only: the text of a user route never goes to the log (security-reviewer, #945).
      console.log(`[${requestId}] Translated name="${translatedName.slice(0, 40)}" desc=${translatedText?.length ?? 0}chars`);
    }

    // Step 3: Generate audio (optional, default true)
    let audioUrl: string | null = null;
    if (opts.generateAudio && translatedText) {
      const audioBuffer = await generateAudioWithTTS(translatedText, targetLanguage, voiceGender, GOOGLE_CLOUD_API_KEY);
      audioUrl = await uploadRouteAudioToStorage(audioBuffer, routeId, targetLanguage, voiceGender);
      console.log(`[${requestId}] Route audio uploaded: ${audioUrl}`);
    }

    // Step 4: the annotation stops (BR-ROTA-008 item 5) and the POI stops with the creator's text
    // (BR-ROTA-009 item 7.c, #1495) of the version on the air
    const stopsFailed = stops.length && routeData.liveRevisionId
      ? await produceStopDescriptions(requestId, routeId, routeData.liveRevisionId, stops, targetLanguage, voiceGender, opts.generateAudio)
      : 0;

    // Step 5: Persist (includes gender — mirrors attraction_descriptions pattern)
    await upsertRouteDescription(routeId, targetLanguage, voiceGender, translatedName, translatedText, audioUrl);
    console.log(`[${requestId}] Route description saved (status=ready, gender=${voiceGender})`);
    return { name: translatedName, description: translatedText, audioUrl, stops: stops.length, stopsFailed };
  } catch (routeError) {
    // Release lock with failed status; a kept text of this voice was never locked and stays ready
    if (lock) await setRouteTranslationStatus(routeId, targetLanguage, voiceGender, 'failed').catch(() => {});
    throw routeError;
  }
};

/** The text of the version waiting for the curator, or `null` when nothing is pending (#1106). */
const getPendingRevisionText = async (routeId: string): Promise<{ name: string; description: string | null; stops: StopText[] } | null> => {
  const { data, error } = await supabaseAdmin
    .schema('core')
    .from('custom_route_revisions')
    .select('name, description, stops')
    .eq('route_id', routeId)
    .eq('state', 'pending')
    .maybeSingle();
  if (error) throw new Error(`custom_route_revisions read failed: ${error.code}`);
  if (!data) return null;
  return { name: data.name, description: data.description || null, stops: stopTexts(data.stops) };
};

/**
 * Database side of the batch mode (#945). The queue is the database's: `core.claim_user_routes_for_moderation`
 * picks the routes owed a verdict, oldest first, SKIP LOCKED, and spends the attempt before the
 * model is called (the ceiling lives in `core.route_revision_needs_text_filter`, per pending version, since #1111). Nothing is filtered or
 * counted here. Since #1106 a route only has its PENDING version screened (BR-ROTA-006 item 3): no
 * translation, no audio, and the verdict is a signal for the curator.
 */
const moderationBatchDeps = (): ModerationBatchDeps => ({
  claim: async (limit) => {
    const { data, error } = await supabaseAdmin
      .schema('core')
      .rpc('claim_user_routes_for_moderation', { p_limit: limit });
    if (error) throw new Error(`claim_user_routes_for_moderation: ${error.code}`);
    return (data ?? []) as Array<{ id: string; attempt: number }>;
  },
  screenRoute: async (routeId) => {
    const pending = await getPendingRevisionText(routeId);
    if (!pending) return { flagged: false };
    return screenPendingRevision(pending, {
      runPrompt: async (prompt) => (await runGeminiPromptWithUsage(prompt, GEMINI_API_KEY, 256, 0)).text,
      setModerationResult: async (flagged, reason) => {
        const { error } = await supabaseAdmin.schema('core').rpc('set_route_moderation_result', {
          p_route_id: routeId, p_flagged: flagged, p_reason: reason,
        });
        if (error) throw new Error(`set_route_moderation_result failed: ${error.code}`);
      },
    });
  },
});

/**
 * #1522, STOP MODE: ONE STOP OF A CREATOR'S ROUTE, WITH THE VARIANT THE SERVER DECIDES (BR-ROTA-009 item 7.g,
 * BR-MONETIZACAO-092 item 9, BR-CONTEUDO-011 item 10). The answer has the shape of `generate-description`:
 * `{ variant: 'full' | 'short' | null, description, audio_url, reason? }`. `variant: null` plays nothing, except
 * `reason: 'play_poi_narration'`: the stop plays what it plays outside the route, which the app asks of
 * `generate-description` (7.g.i, and the place with a plan after the sample, 7.g.iv).
 *
 * The long of a stop is the row the route mode writes; when it is missing in the language and voice, the route mode
 * runs once here, under one slot of the account's day (BR-CONTEUDO-010), and the row is read again.
 */
interface StopVariantRequest {
  requestId: string;
  routeId: string;
  stop: StopRef;
  language: string;
  gender: 'male' | 'female';
  /** The free account, let through by `content.free_short_audio`; `null` config for whoever pays. */
  free: boolean;
  config: ContentConfig | null;
  guard: ProductionGuard;
}

type StopVariantAnswer =
  | { status: 422; body: { error: string } }
  | { status: 200; body: { success: true; data: Record<string, unknown> } };

const answerStopVariant = async (req: StopVariantRequest): Promise<StopVariantAnswer> => {
  const log = `[${req.requestId}][stop ${req.stop.kind}:${req.stop.ref}]`;
  const routeData = await getRouteData(req.routeId);
  const refusal = refuseUserRouteRequest(routeData);
  if (refusal) return { status: 422, body: { error: refusal } };

  // BR-ROTA-009 item 7.g.v: the position among the stops with the creator's text, in the version on the air. A CMS
  // route has no creator text and no sample: every stop plays what it plays outside the route.
  const revisionId = routeData.userRoute ? routeData.liveRevisionId : null;
  const live = revisionId ? await getRevisionText(revisionId) : null;
  const creatorPosition = live ? creatorStopPosition(stopTexts(live.stops), req.stop) : null;

  // BR-ROTA-009 item 8.f, the predicate of core.route_stop_availability: a POI stop is open while its POI is approved
  // and active. `partner_client_id` is the place with a plan (BR-CONTEUDO-011 item 4, `isSingleVersion`); with the
  // places' switch on, the free account reads the plan in force instead (#1527, 7.g.iv), since the column outlives it.
  let closed = false;
  let partnerPlace = false;
  if (req.stop.kind === 'poi') {
    const { data: poi, error } = await supabaseAdmin.schema('core').from('attractions')
      .select('approved, is_active, partner_client_id, entity_kind').eq('id', req.stop.ref).maybeSingle();
    if (error) throw new Error(`attractions read failed: ${error.code ?? 'unknown'}`);
    const row = poi as { approved?: unknown; is_active?: unknown; partner_client_id?: unknown; entity_kind?: unknown } | null;
    closed = !(row?.approved === true && row?.is_active === true);
    partnerPlace = !!row?.partner_client_id;
    if (req.free && req.config?.free_short_place === true && !closed && isPlace(row)) {
      const standing = await readPlaceStanding(supabaseAdmin, req.stop.ref, 'Generate-Translated-Audio');
      if (standing) partnerPlace = standing.planInForce;
    }
  }

  const decision = stopVariantOf({
    entitled: !req.free,
    closed,
    creatorPosition,
    // Only the free account reads the sample; the caller refused a free request whose size could not be read.
    sampleSize: req.free ? sampleSizeOf(req.config?.creator_route_full_stops) ?? 0 : 0,
    partnerPlace,
    creatorSwitchOn: req.config?.free_short_creator === true,
    creatorLicensed: creatorShortLicensed(live?.submittedAt ?? null),
  });
  const noVariant = (reason: string): StopVariantAnswer =>
    ({ status: 200, body: { success: true, data: { variant: null, description: null, audio_url: null, reason } } });
  if (decision.variant === null) {
    console.log(`${log} no variant (${decision.reason}, free=${req.free})`);
    return noVariant(decision.reason);
  }

  /** Both variants stand on the long of the stop in this language and voice; throws `stop_not_produced` without it. */
  const longOfStop = async (): Promise<StopRow> => {
    let row = await readStopRow(creatorStopDeps, revisionId!, req.stop, req.language, req.gender);
    // A stop the route mode stored `failed` a short while ago is not produced again on every request: the route mode
    // translates and voices the whole route, and the same text would fail the same way (negative cache, as in #1378).
    if (failedRecently(row, Date.now())) {
      console.log(`${log} the long of the stop failed recently in ${req.language}/${req.gender}, not produced again`);
      throw new GenerationFailure(GenerationFailureCode.CONTENT_UNAVAILABLE, 'stop_not_produced');
    }
    if (!fullIsReady(row)) {
      await req.guard.claim();
      await produceRouteTranslation(req.requestId, req.routeId, req.language, req.gender, { generateAudio: true, routeData });
      row = await readStopRow(creatorStopDeps, revisionId!, req.stop, req.language, req.gender);
    }
    if (!fullIsReady(row)) {
      console.log(`${log} the long of the stop was not produced in ${req.language}/${req.gender}`);
      throw new GenerationFailure(GenerationFailureCode.CONTENT_UNAVAILABLE, 'stop_not_produced');
    }
    return row;
  };

  if (decision.variant === 'full') {
    const row = await longOfStop();
    console.log(`${log} full (free=${req.free})`);
    return { status: 200, body: { success: true, data: { variant: 'full', description: stopNarration(row), audio_url: row.audio_url } } };
  }
  // The creator's short that cannot be given (its long or itself not produced, the daily lock, a supplier down) is
  // never silence: the stop plays what it plays outside the route (operator, 2026-12-10, #1522). A failure that is not
  // a generation failure (a read of the database) stays an error, as everywhere.
  try {
    const short = await serveOrProduceCreatorShort(creatorStopDeps, {
      routeId: req.routeId, revisionId: revisionId!, stop: req.stop, language: req.language, gender: req.gender,
      row: await longOfStop(), guard: req.guard,
    });
    return { status: 200, body: { success: true, data: { ...short } } };
  } catch (e) {
    if (!(e instanceof GenerationFailure)) throw e;
    console.log(`${log} creator short unavailable (${e.code}${e.reason ? `: ${e.reason}` : ''}), the stop plays the POI narration`);
    return noVariant(PLAY_POI_NARRATION);
  }
};

// ─────────────────────────────────────────────────────────────────────────────

serve(async (req) => {
  const requestId = crypto.randomUUID();
  console.log(`[${requestId}] Generate translated audio function request received:`, req.method);

  // Handle CORS preflight requests
  if (req.method === 'OPTIONS') {
    return new Response(null, {
      status: 200,
      headers: createSecureHeaders(corsHeaders)
    });
  }

  // ✅ VALIDAR AUTENTICAÇÃO
  const authResult = await validateAuthHeader(req)
  if (!authResult.valid) {
    console.warn(`[Generate-Translated-Audio] ❌ Unauthorized: ${authResult.error}`)
    return new Response(
      JSON.stringify({ error: 'Unauthorized', detail: authResult.error }),
      { status: 401, headers: createSecureHeaders(corsHeaders) }
    )
  }
  console.log(`[Generate-Translated-Audio] ✅ Authorized (ID: ${authResult.userId})`)

  // The body is read once, here: the batch mode (#945) is decided before the per-request limit.
  const parsedBody = await req.json().catch(() => null) as (RequestBody & { mode?: unknown }) | null;
  if (!parsedBody || typeof parsedBody !== 'object') {
    return new Response(
      JSON.stringify({ error: 'invalid_json' }),
      { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  // ✅ #945, BR-ROTA-006 — SCREENING OF THE PENDING VERSIONS OF USER ROUTES, in batch (a signal for
  // the curator since #1106; its cron is unscheduled by 20261106130000). Machine key only (401
  // otherwise). Out of the per-request limit: one call screens up to `limit` routes.
  // The production gate below (BR-CONTEUDO-003) answers not_applicable to the machine key anyway.
  if (parsedBody.mode === MODERATION_BATCH_MODE) {
    const bearer = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '';
    const isServiceRole = isOwnMachineKey(bearer);
    if (isServiceRole && !GEMINI_API_KEY) {
      return new Response(
        JSON.stringify({ error: "Missing required API keys" }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
    const batch = await handleModerationBatch(isServiceRole, parsedBody as unknown as Record<string, unknown>, moderationBatchDeps());
    console.log(`[${requestId}] Batch ${MODERATION_BATCH_MODE}: ${JSON.stringify(batch.body)}`);
    return new Response(
      JSON.stringify(batch.body),
      { status: batch.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  // #1522: the stop mode is a route request with `accepts_variant: true` and a `stop`.
  const stopMode = !!parsedBody.routeId && acceptsVariant(parsedBody) && parsedBody.stop !== undefined

  // No per-hour limit (operator, 2026-12-10, #1522): a valid session of the app is the entry. What holds an account
  // back is the daily lock of BR-CONTEUDO-010, taken only by a request that produces.

  // ✅ BR-CONTEUDO-003 item 5 — GATE DE PRODUÇÃO, NO CORPO DA FUNÇÃO.
  // Every path below this line spends LLM (translation, POI name) and/or TTS:
  // route mode, POI name-only mode and the full POI package. None of them
  // short-circuits on content that already exists, so there is no idempotent
  // request to protect here — whoever gets past this point spends money.
  // Refused in the instant: no queue, no promise, nothing produced later.
  const productionGate = await decideContentProduction(authResult, 'Generate-Translated-Audio')
  // #1522: only the stop mode lets the free account through, with `content.free_short_audio` on (the free account has
  // no guide without it, BR-MONETIZACAO-092 item 1); every other free request gets the refusal of today. Switches or a
  // sample that cannot be read: 503, never a decision.
  let freeStop = false
  let contentConfig: ContentConfig | null = null
  if (!productionGate.allowed) {
    if (stopMode && productionGate.refusal === 'not_entitled') {
      contentConfig = await readContentConfig('Generate-Translated-Audio')
      const unreadable = !contentConfig ||
        (freeShortAudioAllowed(productionGate, parsedBody, contentConfig) && sampleSizeOf(contentConfig.creator_route_full_stops) === null)
      if (unreadable) {
        console.error('[Generate-Translated-Audio] BR-ROTA-009 item 7.g: switches or sample unreadable, nothing decided')
        return createProductionRefusedResponse(
          { ...productionGate, state: 'unresolved', refusal: 'entitlement_unavailable' },
          createSecureHeaders(corsHeaders),
        )
      }
      freeStop = freeShortAudioAllowed(productionGate, parsedBody, contentConfig)
    }
    if (!freeStop) {
      console.log(`[Generate-Translated-Audio] ⛔ production refused (refusal=${productionGate.refusal}, state=${productionGate.state})`)
      return createProductionRefusedResponse(productionGate, createSecureHeaders(corsHeaders))
    }
    console.log('[Generate-Translated-Audio] free account, stop of a creator route (BR-ROTA-009 item 7.g)')
  }

  try {
    // Check authorization (already validated above)
    const authHeader = req.headers.get('authorization');
    if (!authHeader) {
      return new Response(
        JSON.stringify({ error: "Missing authorization header" }),
        {
          status: 401,
          headers: {
            ...corsHeaders,
            'Content-Type': 'application/json'
          }
        }
      );
    }

    // Validate environment variables
    if (!GEMINI_API_KEY || !GOOGLE_CLOUD_API_KEY) {
      return new Response(
        JSON.stringify({ error: "Missing required API keys" }),
        {
          status: 500,
          headers: {
            ...corsHeaders,
            'Content-Type': 'application/json'
          }
        }
      );
    }

    const body = parsedBody as RequestBody;
    const { attractionId, routeId, targetLanguage, voiceGender } = body;
    // #1481 (security-reviewer): a text handed in the body, and the order to translate again over the stored one,
    // come from the CMS operator or the platform only. A paying tourist passes the gate above, and a text of his
    // would be stored as the language's ready text of a CMS route or POI, read by every tourist and by the site.
    // The app never sends these fields; for an app user they are dropped, as if absent.
    const fromOperator = productionRequesterOf(authResult) !== 'app_user';
    // #1378, BR-CONTEUDO-010: every mode below produces (nothing here serves what exists), so an app account takes one
    // slot of its UTC day per request, after the request is known to be valid and before the first paid call. The CMS
    // operator and the platform take none (item 6).
    const takeSlot = () =>
      fromOperator ? Promise.resolve() : takeGenerationSlot(supabaseAdmin, authResult.userId!, 'Generate-Translated-Audio');
    const callerText = fromOperator
      ? { originalName: body.originalName, originalDescription: body.originalDescription, retranslate: body.retranslate === true }
      : { originalName: undefined, originalDescription: undefined, retranslate: false };

    // Validate: need either attractionId (POI mode) or routeId (route mode)
    if (!attractionId && !routeId) {
      return new Response(
        JSON.stringify({ error: 'Either attractionId (POI mode) or routeId (route mode) is required' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
    if (!targetLanguage || !voiceGender) {
      return new Response(
        JSON.stringify({ error: 'targetLanguage and voiceGender are required' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
    if (!['male', 'female'].includes(voiceGender)) {
      return new Response(
        JSON.stringify({ error: 'voiceGender must be either "male" or "female"' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // ── STOP MODE (#1522) ─────────────────────────────────────────────────────
    if (stopMode) {
      const stop = stopRefOf(body.stop);
      if (!stop) {
        return new Response(
          JSON.stringify({ error: 'stop must be { kind: "poi" | "annotation", ref: <uuid> }' }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
      let slotTaken = false;
      const answer = await answerStopVariant({
        requestId,
        routeId: routeId!,
        stop,
        language: freeStop ? freeLanguageOf(body.device_language, targetLanguage) : targetLanguage,
        gender: voiceGender,
        free: freeStop,
        config: contentConfig,
        guard: {
          // The request produces from here: one slot of the day (BR-CONTEUDO-010), once, before the first paid call.
          // Serving what exists never gets here (BR-ROTA-009 item 7.g.ii).
          claim: async () => {
            if (slotTaken) return;
            slotTaken = true;
            await takeSlot();
          },
          paying: () => {},
        },
      });
      // #1531, BR-AUDIO-033 items 12 and 13: the creator's text this stop served with a voice to an app account,
      // recorded after the answer. `play_poi_narration` records nothing here: the app asks generate-description.
      const served = !fromOperator && answer.status === 200 ? creatorTextServed(stop.ref, routeId!, answer.body.data) : null;
      if (served) {
        afterAnswer(recordServedNarrations(supabaseAdmin, authResult.userId!, [served], 'Generate-Translated-Audio'));
      }
      return new Response(
        JSON.stringify(answer.body),
        { status: answer.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // ── ROUTE MODE ────────────────────────────────────────────────────────────
    if (routeId) {
      console.log(`[${requestId}] ROUTE MODE: routeId=${routeId} targetLanguage=${targetLanguage}`);
      const routeData = await getRouteData(routeId);
      // #945, #1106, BR-ROTA-006 item 3: a user route is translated only once a person approved it.
      // Still in review or removed, whoever asks gets 422 before any LLM or lock.
      const refusal = refuseUserRouteRequest(routeData);
      if (refusal) {
        return new Response(
          JSON.stringify({ error: refusal }),
          { status: 422, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
      await takeSlot();
      const produced = await produceRouteTranslation(requestId, routeId, targetLanguage, voiceGender, {
        generateAudio: body.generateAudio !== false,
        originalName: callerText.originalName,
        originalDescription: callerText.originalDescription,
        routeData,
        retranslate: callerText.retranslate,
      });
      return new Response(
        JSON.stringify({ success: true, data: {
          name: produced.name, description: produced.description, audioUrl: produced.audioUrl,
          stops: produced.stops, stopsFailed: produced.stopsFailed,
        } }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // ── POI MODE: NAME-ONLY (lazy backfill, scenario 1) ──────────────────────
    // Legacy POI already has description+audio in the target language but no
    // translated name. Translate just the name and stamp it onto the existing
    // rows. No audio, no description rewrite.
    if (attractionId && body.nameOnly === true) {
      console.log(`[${requestId}] POI NAME-ONLY: attractionId=${attractionId} language=${targetLanguage}`);

      const originalName = callerText.originalName ?? await getAttractionName(attractionId);
      await takeSlot();

      // Use the existing translated description (if any) as disambiguation context.
      let nameContext: string | undefined;
      try {
        const { description } = await getOriginalDescription(attractionId);
        nameContext = description.slice(0, 200);
      } catch {
        nameContext = undefined; // no description yet — name still translatable
      }

      const translatedName = await translatePoiName(originalName, targetLanguage, nameContext);
      const rowsUpdated = await updateAttractionName(attractionId, targetLanguage, translatedName);
      console.log(`[${requestId}] Name translated="${translatedName}" rowsUpdated=${rowsUpdated}`);

      return new Response(
        JSON.stringify({ success: true, data: { name: translatedName, rowsUpdated } }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // ── POI MODE (full package: description + audio + name) ───────────────────
    console.log(`[${requestId}] POI MODE: attractionId=${attractionId} language=${targetLanguage} gender=${voiceGender}`);

    // Step 1: Fetch original description (any language)
    const { description: sourceText, language: sourceLang } = await getOriginalDescription(attractionId!);
    console.log(`[${requestId}] Fetched source description in ${sourceLang} (${sourceText.length} chars)`);

    // Step 2: Translate description + name in parallel.
    // Name always localizes to the target language (proper-noun aware), even
    // when the source description already matches the target language.
    const originalName = callerText.originalName ?? await getAttractionName(attractionId!);
    await takeSlot();
    const needsDescTranslation = sourceLang.toLowerCase() !== targetLanguage.toLowerCase();

    const [translatedText, translatedName] = await Promise.all([
      needsDescTranslation
        ? translateWithGemini(sourceText, targetLanguage)
        : Promise.resolve(sourceText),
      translatePoiName(originalName, targetLanguage, sourceText.slice(0, 200)),
    ]);
    console.log(`[${requestId}] Translated name="${translatedName}" desc=${translatedText.length}chars (descTranslated=${needsDescTranslation})`);

    // Step 3: Generate audio using Google TTS
    const audioBuffer = await generateAudioWithTTS(translatedText, targetLanguage, voiceGender, GOOGLE_CLOUD_API_KEY);
    console.log(`[${requestId}] Audio generated (${audioBuffer.byteLength} bytes)`);

    // Step 4: Upload audio to storage
    const audioUrl = await uploadAudioToStorage(audioBuffer, attractionId!, targetLanguage, voiceGender);
    console.log(`[${requestId}] Audio uploaded to: ${audioUrl}`);

    // Step 5: Update database (includes translated name)
    await upsertAttractionDescription(attractionId!, targetLanguage, translatedText, audioUrl, voiceGender, translatedName);
    console.log(`[${requestId}] Database updated successfully`);

    const result: GeneratedAudio & { name: string } = {
      audioUrl,
      translatedText,
      name: translatedName,
    };

    return new Response(
      JSON.stringify({ success: true, data: result }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (error) {
    console.error(`[${requestId}] Error in generate-translated-audio function:`, error);
    // A typed failure (the generation slot of BR-CONTEUDO-010) answers its own status and code.
    const failure = asGenerationFailure(error);
    if (failure) return createGenerationFailureResponse(failure, { ...corsHeaders });
    return new Response(
      JSON.stringify({
        error: error instanceof Error ? error.message : 'Unknown error occurred'
      }),
      {
        status: 500,
        headers: {
          ...corsHeaders,
          'Content-Type': 'application/json'
        }
      }
    );
  }
}); 