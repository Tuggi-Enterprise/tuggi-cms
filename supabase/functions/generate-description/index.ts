import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { getSecretKey } from '../_shared/secret-key.ts';
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { generateMasterPack } from "../_shared/masterPackGenerator.ts";
import { readGroundingFacts, saveGroundingFacts } from "../_shared/grounding-facts.ts";
import { takeGenerationSlot } from "../_shared/generation-slot.ts";
import {
    contentKindOf,
    creatorShortLicensed,
    freeLanguageOf,
    freeOutcomeOf,
    freeVariantOutsideRoute,
    isPlace,
    NAME_VARIANT,
    type NameReason,
    onceGuard,
    placeStoryOf,
    type PlaceStory,
    originOf,
    shortFailureFallsToName,
} from "../_shared/short-narration.ts";
import {
    type ProductionGuard,
    serveOrProducePlaceShort,
    serveOrProduceName,
    serveOrProduceShort,
    type ShortDeps,
} from "./short-variant.ts";
import { readPlaceStanding } from "../_shared/place-standing.ts";
import {
    afterAnswer,
    creatorTextServed,
    pointNarrationServed,
    recordServedNarrations,
    type ServedNarration,
} from "../_shared/served-narrations.ts";
import { type CreatorStory, creatorStoryOf, findCreatorStoryStop } from "./creator-place-story.ts";
import {
    generatePartnerPack,
    type PartnerPackInput,
} from "../_shared/partnerPackGenerator.ts";
import { translateWithGeminiWithUsage, translatePoiNameWithUsage } from "../_shared/translationUtility.ts";

type GenerationKind = "master" | "translation";
interface CallUsage {
    input_tokens: number;
    output_tokens: number;
    model: string;
    kind: GenerationKind;
}
import { generateAudioWithTTS } from "../_shared/ttsGenerator.ts";
import { calculateHeuristicScore } from "../_shared/scoring.ts";
import {
    corsHeaders as getAuthCorsHeaders,
    validateAuthHeader,
} from "../_shared/auth-middleware.ts";
import { createSecureHeaders } from "../_shared/security-headers.ts";
// Validation schemas removidos - aceitamos qualquer idioma agora
import { createAuditLogger } from "../_shared/audit-logger.ts";
import { rebuildReadModel } from "../_shared/read-model.ts";
import {
    asGenerationFailure,
    createGenerationFailureResponse,
    GenerationFailure,
    GenerationFailureCode,
} from "../_shared/generation-failures.ts";
import {
    acceptsVariant,
    type ContentConfig,
    freeShortAudioAllowed,
    readContentConfig,
    classifyProductionRequester,
    createGuideSampleRefusedResponse,
    decideContentProduction,
    createProductionRefusedResponse,
    GuideSampleRefusal,
    type GuideSampleRequest,
    guideSampleRequestOf,
    curationAsksOf,
    offlineDownloadMayUsePendingPass,
    offlineDownloadSkipsSlot,
    provenOfflineDownload,
    pendingPassOfflineDecision,
} from "../_shared/content-production-gate.ts";
import {
    AUTHOR_TEXT_KIND,
    isAuthorOriginal,
    carriedVenueMark,
    isComposedWithVenue,
    linkedVenueId,
    resolveVenueContext,
    selectTranslationSource,
    venueCompositionMeta,
} from "../_shared/venueComposition.ts";

// --- Types ---
/**
 * Who asked for this description. No e-mail on purpose (#1014): the row is readable with the
 * public key, and an e-mail next to a POI and a timestamp is a trail of where a tourist was.
 */
interface GeneratedByInfo {
    user_id: string;
    source: "app_user" | "cms_admin" | "system";
}

interface SingleRequest {
    poi_id: string;
    language: string;
    gender?: "male" | "female";
    generate_audio?: boolean; // Default true
    audio_duration?: number;
    raw_context?: string; // CMS override
    force?: boolean;
    /**
     * WHAT THE PARTNER SENT ABOUT THEIR OWN PLACE — the only source a partner narration has.
     *
     * BR-B2B-016, item 1: the paid tier's description is produced out of what the establishment
     * sends, and BR-B2B-025 says why that matters — Tuggi NARRATES it, as reported, and does not
     * verify it. It arrives in the request instead of being read from `partner` here because the
     * curator is who assembles it: gate 2 of BR-B2B-011 is applied by a person, and the CMS is
     * where they see the answers, correct them and decide there is something to tell.
     *
     * Absent on every other request, and every other request behaves exactly as it always has.
     */
    partner_input?: PartnerPackInput;
}

interface BatchRequest {
    user_location?: { lat: number; lng: number };
    language: string;
    gender?: "male" | "female";
    user_tier?: string;
    requests: {
        poi_id: string;
        trigger_point_id?: string;
        trigger_point?: { lat: number; lng: number };
        poi_type?: string;
    }[];
    generate_audio?: boolean;
    audio_duration?: number;
    force?: boolean;
}

// --- Configuration ---
const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers":
        "authorization, x-client-info, apikey, content-type, x-requested-with, accept, origin, referer, user-agent",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SECRET_KEY = getSecretKey();
const GEMINI_API_KEY = Deno.env.get("GOOGLE_GEMINI_API_KEY") ||
    Deno.env.get("GEMINI_API_KEY") || "";
const GOOGLE_TTS_API_KEY = Deno.env.get("GOOGLE_TTS_API_KEY") ||
    Deno.env.get("GOOGLE_CLOUD_API_KEY") || "";

const supabaseAdmin = createClient(SUPABASE_URL, SECRET_KEY);
const shortDeps: ShortDeps = { admin: supabaseAdmin, geminiKey: GEMINI_API_KEY, ttsKey: GOOGLE_TTS_API_KEY };

/**
 * The columns of `core.attractions` every path reads. `partner_client_id`, `entity_kind` and `source_annotation_id`
 * decide the kind of content (`contentKindOf`, BR-CONTEUDO-011 items 4 and 10, #1522); `created_at` is the last
 * resort of the date of a creator's POI (`creatorContentSentAt`).
 */
const ATTRACTION_COLUMNS =
    "id, name, city, state, country, osm_tags, website, reference_links, entity_kind, type, partner_client_id, source_annotation_id, discovered_by_user_id, created_at, event_details!event_details_attraction_id_fkey(starts_at, ends_at, event_category, venue_attraction_id), place_details(place_type)";

/**
 * BR-MONETIZACAO-093 (#1378), read only for the free account and only with `content.poi_audience` on: the audience of
 * the POI and the `free_hears` of a sponsorship in force (`starts_at <= now`, `ends_at` null or later). A read that
 * fails answers `premium_only` without sponsorship for a POI it cannot see, which serves the free account nothing:
 * the safe side of a switch that sells access.
 */
async function audienceOf(poiId: string): Promise<{ audience: string; freeHears: string | null }> {
    const { data: poi, error } = await supabaseAdmin.schema("core").from("attractions")
        .select("audience").eq("id", poiId).maybeSingle();
    if (error) {
        console.error(`[Gen-Desc::${poiId}] audience read failed (${error.code ?? "unknown"}): served as premium_only`);
        return { audience: "premium_only", freeHears: null };
    }
    const audience = typeof (poi as { audience?: unknown } | null)?.audience === "string" ? (poi as { audience: string }).audience : "all";
    if (audience === "all") return { audience, freeHears: null };
    const now = new Date().toISOString();
    const { data: sponsorships, error: sponsorError } = await supabaseAdmin.schema("core").from("attraction_sponsorships")
        .select("free_hears").eq("attraction_id", poiId).lte("starts_at", now).or(`ends_at.is.null,ends_at.gt.${now}`)
        .order("starts_at", { ascending: false }).limit(1);
    if (sponsorError) {
        console.error(`[Gen-Desc::${poiId}] sponsorship read failed (${sponsorError.code ?? "unknown"}): read as none`);
        return { audience, freeHears: null };
    }
    const freeHears = (sponsorships as { free_hears?: string }[] | null)?.[0]?.free_hears ?? null;
    return { audience, freeHears };
}

/**
 * #1529, BR-USUARIO-050: the public @ of the creator whose content a POI born of his annotation is, for the invite "the
 * whole version by @creator". It is the account of the credit "Descoberto por" (`discovered_by_user_id`, the same the
 * route reads for `discovered_by_nickname`), and only its `nickname`: the name stays private. Without the account (the
 * credit leaves with it, BR-ROTA-009 item 4) or on a read that fails, `null`, and the app shows the invite without a
 * name. Never blocks the audio.
 */
async function creatorHandleOf(poi: { id?: unknown; discovered_by_user_id?: unknown }): Promise<string | null> {
    if (typeof poi.discovered_by_user_id !== "string" || !poi.discovered_by_user_id) return null;
    const { data, error } = await supabaseAdmin.schema("drive").from("profiles")
        .select("nickname").eq("id", poi.discovered_by_user_id).maybeSingle();
    if (error) {
        console.error(`[Gen-Desc::${poi.id}] creator handle read failed (${error.code ?? "unknown"}): answered without it`);
        return null;
    }
    const nickname = (data as { nickname?: unknown } | null)?.nickname;
    return typeof nickname === "string" && nickname.trim() ? nickname.trim() : null;
}

/**
 * BR-MONETIZACAO-095 item 5: does the account hold a day pass bought and not started? `drive.has_pending_day_pass`, the
 * same reader `get_offline_area` uses (contract `passes-por-dias-e-dia-de-premium.md`). `null` when it cannot be read:
 * a failure to retry (503), never a pass.
 */
async function holdsPendingDayPass(userId: string): Promise<boolean | null> {
    const { data, error } = await supabaseAdmin.schema("drive").rpc("has_pending_day_pass", { p_user_id: userId });
    if (error) {
        console.error(`[Generate-Description] has_pending_day_pass failed (${error.code ?? "unknown"})`);
        return null;
    }
    return data === true;
}

/**
 * BR-CONTEUDO-011 item 10.g (#1522): when the creator content of a POI born of his annotation was sent. The annotation
 * is written before the version that carries it is sent, so its `created_at` can only make the content look older:
 * the safe side of a licence. Without the annotation (a diary deleted since), the POI's own birth, which comes after
 * the send. A read that fails answers `null`, read as unlicensed.
 */
async function creatorContentSentAt(poi: { id?: unknown; source_annotation_id?: unknown; created_at?: unknown }): Promise<unknown> {
    const { data, error } = await supabaseAdmin.schema("drive").from("travel_diary_annotations")
        .select("created_at").eq("id", poi.source_annotation_id).maybeSingle();
    if (error) {
        console.error(`[Gen-Desc::${poi.id}] annotation date read failed (${error.code ?? "unknown"}): read as unlicensed`);
        return null;
    }
    return (data as { created_at?: unknown } | null)?.created_at ?? poi.created_at ?? null;
}

// --- Helpers ---
function calculateDistance(
    lat1: number,
    lon1: number,
    lat2: number,
    lon2: number,
): number {
    const R = 6371e3; // metres
    const φ1 = lat1 * Math.PI / 180;
    const φ2 = lat2 * Math.PI / 180;
    const Δφ = (lat2 - lat1) * Math.PI / 180;
    const Δλ = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
        Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
}

async function hashDescription(text: string): Promise<string> {
    const msgUint8 = new TextEncoder().encode(text);
    const hashBuffer = await crypto.subtle.digest("SHA-256", msgUint8);
    return Array.from(new Uint8Array(hashBuffer)).map((b) =>
        b.toString(16).padStart(2, "0")
    ).join("");
}

// --- Core Processor (Sync) ---
/**
 * A PARTNER'S PLACE IS NEVER RESEARCHED, and this is the error that says so.
 *
 * BR-B2B-016, item 9: a free-tier partner place does not trigger on-demand narration production —
 * the first named exception to BR-CONTEUDO-001 mode 2. If it did, it would be getting the paid
 * tier for free and item 1 would be false with nobody having decided anything.
 *
 * THE GUARD IS WIDER THAN THE TIER, AND ON PURPOSE. It does not ask which tier the place is on —
 * resolving that here would mean a second implementation of `derivePartnerPlan`, in Deno, three
 * tables away, and the two would disagree the first time one moved. It asserts the invariant that
 * covers both tiers instead: **a narration about a partner's place comes from the partner's own
 * input, never from a web search**. That is BR-B2B-025 — Tuggi narrates what the establishment
 * asserts — and the CMS is the only caller that has that input to send.
 *
 * What it does NOT block is translating a description that already exists, whatever produced it.
 * That is BR-CONTEUDO-001 mode 1, it makes no new claim about the place, and blocking it would
 * degrade a partner POI that the catalogue narrated long before the partnership — which the 5th
 * edge case of BR-B2B-016 forbids ("'Somente o nome' não é degradação do que já existe").
 */
const PARTNER_WITHOUT_INPUT = "partner_place_requires_partner_input";

/**
 * #1337, BR-ROTA-009 item 1.e and BR-B2B-016 item 10.b: the place a creator's establishment annotation became
 * (`core.attractions.type = 'creator'`, no partner behind it) speaks only its name, and the story of the place is
 * told only when the business pays. So nothing is produced about it, for any tier: the stored name is voiced
 * (any gender) and translated, never goes stale by age, and `force` does not regenerate it. Without a name to
 * reuse, it is refused like a partner without input, and the app already handles that answer.
 *
 * Every row written for it keeps the trail of the name-only row (`NAME_ONLY_KIND`): that is what
 * `core.attraction_has_own_story` and the CMS replacement of the name by the paid story read.
 *
 * Once it points at a partner (`partner_client_id`), it is a partner's place and `PARTNER_WITHOUT_INPUT` decides.
 *
 * The name is what the Tuggi says there. The creator's story that follows it (BR-ROTA-009 item 1.e, #1528) is his
 * stop, answered beside the name as `creator_story` (`creatorStoryFor`, `creator-place-story.ts`); nothing of it is
 * written about the place.
 */
const CREATOR_TYPE = "creator";
const NAME_ONLY_KIND = "partner_name_only";
const CREATOR_PLACE_ORIGIN = "creator_place";
function isNameOnlyCreatorPlace(poi: { type?: unknown; partner_client_id?: unknown } | null | undefined): boolean {
    return poi?.type === CREATOR_TYPE && !poi?.partner_client_id;
}

/**
 * #1340, BR-B2B-016 items 9 and 10: the name row of a partner's place on the free tier (the one
 * `core.cms_apply_name_only_description` writes) keeps the trail of the creator place, one row at a time: the row its
 * TTS pass writes and the translations made from it keep `NAME_ONLY_KIND` (`nameOnlySource`). Before this, the TTS
 * pass wrote `tts_only` over it, `core.attraction_has_own_story` read a story, and the CMS answered `blocked` when
 * the partner started paying. When the row ages and what the other voice does stay as they were.
 *
 * Not under `force`: on a partner's place that is the CMS asking for the paid story (`PartnerDescriptionGate`, with
 * `partner_input`), and the name row is exactly what it replaces. The creator place ignores `force` instead.
 */
function isNameOnlyRow(meta: unknown): boolean {
    return (meta as { kind?: unknown } | null)?.kind === NAME_ONLY_KIND;
}

/** The row `core.import_event_upsert` writes: the source's text, in the source's language (BR-EVENTO-009 item 3). */
interface ImportedOriginal {
    id: string;
    language: string;
    gender: "male" | "female";
    description: string;
    description_hash: string;
    facts_pack_json: unknown;
    audio_url: string | null;
    name: string | null;
    verification_status: string | null;
    updated_at: string | null;
}

/**
 * BR-EVENTO-009 item 4: the imported description of this event, in the language the source wrote it, whatever
 * language and gender were asked. The import writes one row only (one language, gender default): every gender of
 * that language answers from it, and every other language is a translation of it (#1088).
 * A read failure throws: falling through to the generation is exactly what would overwrite the copied text.
 */
async function readImportedOriginal(poiId: string): Promise<ImportedOriginal | null> {
    const { data, error } = await supabaseAdmin.schema("core")
        .from("attraction_descriptions")
        .select("id, language, gender, description, description_hash, facts_pack_json, audio_url, name, verification_status, updated_at")
        .eq("attraction_id", poiId)
        .eq("is_original", true)
        .eq("generated_by_source", "event_import")
        .neq("description", "[PROCESSING]")
        .limit(1);
    if (error) throw new Error(`imported_original_read_failed: ${error.code ?? "unknown"}`);
    return (data?.[0] as ImportedOriginal | undefined) ?? null;
}

/**
 * #1088: a translation of an imported description is current only while the imported text is the one it was
 * translated from. The translation records `source_description_hash` in `generation_meta`; a translation without
 * it (written before #1088) counts as outdated and is translated once more, which records the hash. When the
 * source changes the text, the import rewrites the original row and its hash moves, so every translation of
 * the old text stops matching and is redone in place (same row, never deleted: `story_feedback` and the trigger
 * points hang on it).
 */
function isTranslationOfCurrentImport(generationMeta: unknown, imported: ImportedOriginal): boolean {
    const recorded = (generationMeta as { source_description_hash?: unknown } | null)?.source_description_hash;
    return typeof recorded === "string" && recorded === imported.description_hash;
}

/**
 * What a production on behalf of an app account hooks into (`ProductionGuard`, `short-variant.ts`). `claim` runs
 * once, after every way of answering with what already exists and before the lock; it throws to stop, and nothing is
 * locked or paid yet. It takes the generation slot of the day (BR-CONTEUDO-010, #1378) and, on the guide sample of an
 * account without the right (BR-CONTEUDO-003 item 6.d, #1436), claims its once. `paying` runs immediately before each
 * paid call (model, translation, voice): from the first one on, a failure keeps the sample's claim, because the money
 * is gone and the account gets no second story (BR-AUDIO-030 item 3.2).
 */
type SampleSpendGuard = ProductionGuard;

/**
 * The answer of a generated row leaves out `generated_by_*`: a regenerated row comes back from the
 * upsert still carrying the account that generated it before, and no caller reads them from here
 * (the CMS reads them from the table, `lib/core/poi-descriptions-service.ts`).
 */
function withoutGeneratedBy(row: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(Object.entries(row).filter(([key]) => !key.startsWith("generated_by_")));
}

/**
 * Answers a request about an imported description without writing its text. With audio asked and none stored,
 * the voice is synthesized from the whole text in the row's own gender, and only `audio_url` is written, and only
 * if the text is still the one that was spoken. The text has no credit line to leave out: since #1082 the credit is
 * its own field (`source_credit`), and migration 20261103140000 took it off the texts stored before (BR-EVENTO-009,
 * "não é narração").
 */
async function answerFromImportedOriginal(
    row: ImportedOriginal,
    poiId: string,
    language: string,
    shouldGenerateAudio: boolean,
    logPrefix: string,
    sampleGuard?: SampleSpendGuard,
): Promise<Record<string, unknown>> {
    const { description_hash: _hash, ...visible } = row;
    if (!shouldGenerateAudio || row.audio_url) {
        console.log(`${logPrefix} Imported description (BR-EVENTO-009 item 4): kept as is.`);
        return { ...visible, status: "hit" };
    }
    if (!GOOGLE_TTS_API_KEY) {
        throw new GenerationFailure(GenerationFailureCode.AUDIO_SYNTHESIS_FAILED, "tts_key_missing");
    }
    const spoken = row.description.trim();
    if (!spoken) throw new GenerationFailure(GenerationFailureCode.AUDIO_SYNTHESIS_FAILED, "nothing_to_speak");
    await sampleGuard?.claim();

    sampleGuard?.paying();
    const audioBuffer = await generateAudioWithTTS(spoken, language, row.gender, GOOGLE_TTS_API_KEY);
    const storagePath = `master_audio/${poiId}/${poiId}-${language}-${row.gender}.mp3`;
    const { error: upErr } = await supabaseAdmin.storage.from("travel-app-audios")
        .upload(storagePath, audioBuffer, { contentType: "audio/mpeg", upsert: true });
    if (upErr) {
        console.error(`${logPrefix} ❌ Upload of ${storagePath} failed: ${upErr.message}`);
        throw new GenerationFailure(GenerationFailureCode.AUDIO_SYNTHESIS_FAILED, "storage_upload_failed");
    }
    const audioUrl = supabaseAdmin.storage.from("travel-app-audios").getPublicUrl(storagePath).data.publicUrl;

    // The hash filter keeps a voice from being paired with a text the import changed meanwhile.
    const { data: written, error: writeError } = await supabaseAdmin.schema("core")
        .from("attraction_descriptions")
        .update({ audio_url: audioUrl })
        .eq("id", row.id)
        .eq("description_hash", row.description_hash)
        .select("id");
    if (writeError || !written?.length) {
        throw new GenerationFailure(
            GenerationFailureCode.DESCRIPTION_WRITE_FAILED,
            writeError?.code ?? "imported_text_changed",
        );
    }
    await rebuildReadModel(supabaseAdmin, poiId);
    console.log(`${logPrefix} Imported description (BR-EVENTO-009 item 4): voice added, text untouched.`);
    return { ...visible, audio_url: audioUrl, status: "generated" };
}

/**
 * What the other rows of a POI offer to reuse for `language`. `source`: a translation source in another language, the
 * original first (#1336, an approved suggestion), then pt-br; for a linked event it must have been composed with the
 * SAME host (BR-EVENTO-002 item 2), and the choice lives in `_shared/venueComposition.ts` with its tests. `sameName`:
 * the name of a creator place in the other voice of the same language, which only needs the TTS (#1337); a
 * translation source must be another language, so without it the other voice would be mute. A failed read offers
 * nothing, which the caller treats as no source.
 */
async function readReuseSource(
    poiId: string,
    language: string,
    venueId: string | null,
    nameOnlyPlace: boolean,
    // deno-lint-ignore no-explicit-any
): Promise<{ source: any; sameName: any }> {
    const { data: candidates } = await supabaseAdmin.schema("core")
        .from("attraction_descriptions")
        .select("description, facts_pack_json, language, generation_meta, is_original, generation_kind")
        .eq("attraction_id", poiId)
        .neq("description", "[PROCESSING]") // Ignore locks
        .limit(10);
    if (!candidates?.length) return { source: null, sameName: undefined };
    return {
        source: selectTranslationSource(candidates, language, venueId),
        // deno-lint-ignore no-explicit-any
        sameName: nameOnlyPlace ? candidates.find((c: any) => c.language === language) : undefined,
    };
}

async function processPOIItem(
    poi_id: string,
    language: string,
    gender: "male" | "female",
    shouldGenerateAudio: boolean,
    poiDataFromDB: any,
    rawContextOverride?: string,
    force?: boolean,
    audioDuration?: number,
    generatedBy?: GeneratedByInfo,
    partnerInput?: PartnerPackInput,
    /** On every request of an app account (slot of BR-CONTEUDO-010) and on the guide sample (#1436). */
    sampleGuard?: SampleSpendGuard,
    /**
     * #1378. `reuseOnly`: the free account on a single-version POI (BR-CONTEUDO-011 item 4) gets the long only as it
     * exists, voiced or translated, never written or refreshed for it. `movementKind`: kept in `generation_meta`.
     */
    options: { reuseOnly?: boolean; movementKind?: string | null } = {},
): Promise<any> {
    const reuseOnly = options.reuseOnly === true;
    const LOG_PREFIX = `[Gen-Desc::${poi_id}]`;
    // Immediately before every paid call below, and nowhere else.
    const paying = () => sampleGuard?.paying();
    console.log(`${LOG_PREFIX} Processing for ${language} (${gender})...`);

    /**
     * LATÊNCIA POR ETAPA — uma linha, em ms, no fim do processamento de cada POI.
     *
     * POR QUE MEDIR AQUI. Os `console.log` existentes marcavam POSIÇÃO, não tempo: dava para
     * saber que a geração passou pelo retrieval, não quanto ela ficou lá. Reconstruir a
     * duração por delta de timestamp entre linhas de log funciona para uma medição pontual e
     * não sobrevive a um lote (várias iterações no mesmo isolate) nem a uma etapa que não
     * loga — TTS e upload não logavam nada.
     *
     * O relógio é sequencial de propósito: cada `mark` fecha o intervalo desde o anterior, o
     * que só é verdade porque este caminho é serial do começo ao fim.
     */
    const t0 = Date.now();
    const stage: Record<string, number> = {};
    let lastMark = t0;
    const mark = (name: string) => {
        const now = Date.now();
        stage[name] = (stage[name] ?? 0) + (now - lastMark);
        lastMark = now;
    };
    const logTiming = (outcome: string) => {
        const parts = Object.entries(stage).map(([k, v]) => `${k}_ms=${v}`).join(" ");
        console.log(`${LOG_PREFIX}[timing] outcome=${outcome} total_ms=${Date.now() - t0} ${parts}`);
    };

    // ✅ TIPO DA ENTIDADE: POI, evento e local vivem na mesma tabela e até aqui
    // recebiam o mesmo prompt de "lugar" — que pede ano de fundação e fala em
    // "standing in front of this place". Certo para um POI, errado para um show
    // daqui a três semanas ou para um hotel.
    //
    // As extensões vêm como array no PostgREST (relação 1:1 declarada como
    // to-many), daí o [0]. Ausentes = undefined, e o gerador cai no ramo 'poi',
    // que é idêntico ao comportamento de sempre.
    const eventDetails = Array.isArray(poiDataFromDB?.event_details)
        ? poiDataFromDB.event_details[0]
        : poiDataFromDB?.event_details;
    const placeDetails = Array.isArray(poiDataFromDB?.place_details)
        ? poiDataFromDB.place_details[0]
        : poiDataFromDB?.place_details;

    // BR-EVENTO-002 — id do POI anfitrião, e o portão de tudo que é composição.
    // null para POI, para `place` e para o evento autônomo (que "narra por conta
    // própria e não passa por esta regra"): com null, cada passo abaixo fica
    // idêntico ao que era. Resolvido aqui em cima, e não só na geração fresca,
    // porque o cache e a tradução também precisam dele — sem custo de query, o
    // vínculo já veio junto com o POI.
    const venueId = linkedVenueId(poiDataFromDB?.entity_kind, eventDetails);

    // #1337: see `isNameOnlyCreatorPlace`. `force` asks for a fresh text, and this place has none to get.
    const nameOnlyPlace = isNameOnlyCreatorPlace(poiDataFromDB);
    if (nameOnlyPlace && force) {
        console.log(`${LOG_PREFIX} Creator place (BR-ROTA-009 item 1.e): force ignored, only its name is spoken.`);
        force = false;
    }
    /**
     * The name-only row the text of this pass comes from, when it comes from one: the creator place always,
     * a partner's free tier row when the lookup or the translation source finds it (`isNameOnlyRow`). The row
     * written then keeps `NAME_ONLY_KIND`, with the origin it had and `via` the pass that voiced or translated it.
     */
    let nameOnlySource: { origin?: unknown } | null = nameOnlyPlace ? { origin: CREATOR_PLACE_ORIGIN } : null;

    /**
     * TEXTO QUE JÁ EXISTE E SÓ PRECISA DE VOZ — capturado aqui e reusado lá embaixo.
     *
     * O caminho "descrição existe, `audio_url` não" cai do cache para a geração, e o comentário
     * dele sempre disse `The description text will be reused (no LLM call needed)`. Não era
     * verdade: o passo 3.1 só reusa por TRADUÇÃO, e tradução exige uma fonte em OUTRO idioma —
     * no mesmo idioma não há fonte, então o texto era regerado do zero, com chamada de LLM, e
     * substituía o que já estava lá.
     *
     * Isso passou despercebido porque o resultado ainda era uma descrição. Deixou de passar em
     * 2026-08-26, quando o local de parceiro ganhou a guarda `PARTNER_WITHOUT_INPUT`: sem insumo
     * no corpo, gerar é recusado — e pedir só o áudio de um parceiro passou a estourar. A guarda
     * está certa e o que estava errado é ela alcançar este caminho: **sintetizar voz sobre um
     * texto gravado não produz afirmação nenhuma sobre o lugar**, e é BR-CONTEUDO-001 modo 1 pelo
     * mesmo motivo que traduzir não é produzir.
     *
     * Vale para todo o catálogo, não só para parceiro: uma chamada de LLM a menos por POI nesse
     * estado, e o texto que o curador aprovou para de ser trocado por um novo pelas costas.
     */
    let cachedForAudioOnly: { description: string; facts_pack_json: any } | null = null;
    /**
     * #1336, BR-ROTA-009 item 2 and BR-ROTA-010 item 4.a: the stored text is an author's original,
     * or a translation of one. The original is only voiced, even with `force`, and never goes stale
     * by age; `storedFromAuthor` keeps the mark on the trail of a TTS-only pass, so a translation
     * of an author's text (no facts to count) is still a cache hit the next time.
     */
    let keepStoredText = false;
    let storedFromAuthor = false;

    /**
     * A LINHA COMO ELA ESTAVA ANTES DO LOCK — para devolvê-la se a geração falhar.
     *
     * O passo 2 toma o lock SOBRESCREVENDO a linha com `[PROCESSING]`, e o `catch` do passo 3
     * APAGA essa linha. Juntos, os dois transformam qualquer falha de geração na destruição
     * silenciosa do que já estava publicado — inclusive uma narração que um curador aprovou.
     *
     * Ficou latente por muito tempo porque falha de geração era rara e o retry seguinte
     * reescrevia algo. Deixou de ser latente em 2026-08-26: a guarda `PARTNER_WITHOUT_INPUT`
     * recusa local de parceiro sem insumo, e ela estoura DEPOIS do lock — então cada visita do
     * app a um local de faixa gratuita apagava a descrição dele. Foi assim que
     * `Sabor e Arte Restaurante` ficou sem linha nenhuma.
     *
     * Guardar e restaurar conserta a classe inteira, não só o caso do parceiro: falha de rede,
     * finishReason ruim, cota da API — nenhuma delas deveria custar o conteúdo que estava no ar.
     */
    let rowBeforeLock: Record<string, unknown> | null = null;

    // 0. BR-EVENTO-009 item 4: the text copied from an official source is never rewritten here, in any
    // gender and with or without `force`. It goes before the lookup below because that one treats the
    // imported row (updated_at old or null, no facts) as stale, and the lock would overwrite it.
    const imported = await readImportedOriginal(poi_id);
    if (imported?.language === language) {
        const answer = await answerFromImportedOriginal(
            imported,
            poi_id,
            language,
            shouldGenerateAudio,
            LOG_PREFIX,
            sampleGuard,
        );
        mark("imported");
        logTiming(`imported_${answer.status}`);
        return answer;
    }

    // 1. Optimistic Locking / Cache Check Loop (Max 15s)
    // We check if content exists. If it's "[PROCESSING]", we wait.
    let attempts = 0;
    while (attempts < 15) {
        const { data: existing } = await supabaseAdmin.schema("core")
            .from("attraction_descriptions")
            // `generation_meta` entra na mesma query (custo zero) porque é a única
            // coisa que distingue uma descrição de evento composta com o anfitrião
            // de uma escrita quando ele ainda não estava vinculado — BR-EVENTO-002.
            .select("updated_at, facts_pack_json, description, audio_url, id, generation_meta, name, verification_status, is_original, generation_kind")
            .eq("attraction_id", poi_id)
            .eq("language", language)
            .eq("gender", gender)
            .maybeSingle();

        if (existing) {
            // O que o lock vai sobrescrever. `[PROCESSING]` não se guarda: é o próprio lock.
            if (existing.description && existing.description !== "[PROCESSING]") {
                rowBeforeLock = existing as Record<string, unknown>;
            }
            // If valid content found
            if (
                existing.description && existing.description !== "[PROCESSING]"
            ) {
                // #1336: an author's original is the text itself, never stale by age. A row an approved
                // suggestion outdated has `updated_at` null, so it reads stale here and is redone.
                const authorOriginal = isAuthorOriginal(existing);
                storedFromAuthor = authorOriginal ||
                    (existing.generation_meta as { source_kind?: unknown } | null)?.source_kind === AUTHOR_TEXT_KIND;
                // Check staleness (30 days)
                // #1337: the name of a creator place does not age either (its row is born with `updated_at` null).
                const keepsItsText = authorOriginal || nameOnlyPlace || reuseOnly;
                const isStale = !keepsItsText && new Date().getTime() -
                        new Date(existing.updated_at).getTime() >
                    1000 * 60 * 60 * 24 * 30;
                // ✅ FIX: Cache hit is only valid if audio_url ALSO exists.
                // A record with description but null audio_url means TTS synthesis
                // never ran (or failed). We must continue to generate the audio.
                // The description text will be reused (no LLM call needed).
                const hasAudio = shouldGenerateAudio ? !!existing.audio_url : true;
                // ✅ BR-EVENTO-002 item 2: a narração composta CONTÉM o POI anfitrião.
                // Compor só acontece na geração fresca, então a descrição escrita
                // enquanto o evento ainda era autônomo sobrevive no cache depois que
                // o curador cria o vínculo no CMS — e nunca menciona o POI. Sem a
                // marca na trilha não há como distinguir uma da outra, então isto
                // falha FECHADO: sem marca, regera uma vez (e sai marcada). Só vale
                // para evento vinculado — venueId é null em todo o resto.
                const composedWithVenue = !venueId ||
                    isComposedWithVenue(existing.generation_meta, venueId);
                if (!composedWithVenue && !imported) {
                    console.log(
                        `${LOG_PREFIX} Cache Hit, mas a descrição não foi composta com o anfitrião ${venueId} (BR-EVENTO-002). Regerando uma vez.`,
                    );
                }
                // #1088: a translation of an imported event has no facts and no venue composition to wait for. Its
                // freshness is the imported text it came from: the same hash is reused, any other is redone.
                if (imported) {
                    const current = isTranslationOfCurrentImport(existing.generation_meta, imported);
                    if (!current) {
                        console.log(`${LOG_PREFIX} The source changed the imported text (#1088). Translating again.`);
                    } else if (!force && hasAudio) {
                        console.log(`${LOG_PREFIX} Translation of the current imported text (#1088). Returning.`);
                        const { generation_meta: _trail, is_original: _o, generation_kind: _k, ...hit } = existing;
                        mark("lookup");
                        logTiming("hit");
                        return { ...hit, status: "hit" };
                    } else if (!force) {
                        cachedForAudioOnly = {
                            description: existing.description,
                            facts_pack_json: existing.facts_pack_json,
                        };
                    }
                } else if (keepsItsText) {
                    // #1336, BR-ROTA-009 item 2: the curation corrects an author's text, nothing
                    // rewrites it. With its voice it is a hit; without, or with `force`, only the TTS.
                    // #1337, item 1.e: the same for the name of a creator place.
                    if (!force && hasAudio) {
                        console.log(`${LOG_PREFIX} Kept text with its voice (BR-ROTA-009 items 1.e and 2). Returning.`);
                        const { generation_meta: _trail, is_original: _o, generation_kind: _k, ...hit } = existing;
                        mark("lookup");
                        logTiming("hit");
                        return { ...hit, status: "hit" };
                    }
                    keepStoredText = true;
                    cachedForAudioOnly = {
                        description: existing.description,
                        facts_pack_json: existing.facts_pack_json,
                    };
                } else if (
                    !force && !isStale && (existing.facts_pack_json?.length > 0 || storedFromAuthor) && hasAudio &&
                    composedWithVenue
                ) {
                    console.log(`${LOG_PREFIX} Cache Hit (Fresh). Returning.`);
                    // `generation_meta` é trilha interna e entrou na query só para a
                    // decisão acima: fica fora da resposta, que continua byte a byte
                    // a de antes.
                    const { generation_meta: _trail, is_original: _o, generation_kind: _k, ...hit } = existing;
                    mark("lookup");
                    logTiming("hit");
                    return { ...hit, status: "hit" };
                }
                // SEM EXIGIR `facts_pack_json`, e a assimetria com o ramo acima é o ponto.
                //
                // Ter fatos responde `esta narração está completa o bastante para eu devolvê-la
                // como hit?`. Só falar o texto que já está gravado não faz essa pergunta: não há
                // narração sendo produzida, há voz sendo dada a um texto que alguém já aprovou.
                //
                // Medido em 2026-08-26: a descrição da faixa gratuita é o NOME do estabelecimento
                // e nasce com `facts_pack_json = []` — porque um nome próprio não tem fato a
                // empacotar, e inventar um para satisfazer este gate seria mentir na trilha. Com a
                // exigência aqui, os 19 locais do backfill caíam para a geração fresca e batiam na
                // guarda `PARTNER_WITHOUT_INPUT`: texto trocado, áudio nenhum, local mudo.
                // #1577: a linked event composed the old way is regenerated, not voiced as it is.
                if (!imported && !force && !isStale && !hasAudio && composedWithVenue) {
                    console.log(`${LOG_PREFIX} Cache Hit (Description only, audio_url missing). Proceeding to TTS synthesis.`);
                    // E o texto vai JUNTO, que é o que o comentário sempre prometeu — ver
                    // `cachedForAudioOnly` no topo. Sem isto o passo 3 regera do zero.
                    cachedForAudioOnly = {
                        description: existing.description,
                        facts_pack_json: existing.facts_pack_json,
                    };
                }
                // If Stale, fall through to regenerate
            } else if (existing.description === "[PROCESSING]") {
                // Check if Lock is Zombie (> 60s)
                const lockTime = new Date(existing.updated_at).getTime();
                const now = new Date().getTime();
                if (now - lockTime > 60000) {
                    console.warn(
                        `${LOG_PREFIX} Zombie Lock detected. Taking over.`,
                    );
                    // Break loop to regenerate
                    break;
                }
                // Wait and Retry
                console.log(
                    `${LOG_PREFIX} Locked by another process. Waiting...`,
                );
                await new Promise((r) => setTimeout(r, 1000));
                attempts++;
                continue;
            }
        }
        break; // No existing record (or stale/zombie), proceed to generate
    }
    mark("lookup");

    // #1378, BR-CONTEUDO-011 item 4 (docs/contracts/edge-functions.md section 7): the free account on a single-version
    // POI with no text to voice or translate gets nothing, spends nothing and takes no slot, so it is answered before
    // the claim. An imported text in another language and a stored text both always give a result below. The same
    // check after the lock stays, for a source that disappears in between.
    if (reuseOnly && !imported && !cachedForAudioOnly) {
        const { source, sameName } = await readReuseSource(poi_id, language, venueId, nameOnlyPlace);
        if (!source && !sameName) {
            console.log(`${LOG_PREFIX} Single-version POI for the free account with no text in any language: nothing produced.`);
            logTiming("unavailable");
            throw new GenerationFailure(GenerationFailureCode.CONTENT_UNAVAILABLE, "single_version_without_text");
        }
    }

    // Nothing above spent anything and every hit has returned: from the lock on, this pass produces.
    await sampleGuard?.claim();

    // 2. Lock Acquisition
    // Attempt to insert "Processing" placeholder
    // If conflict, another process just started -> Loop again (via recursion/retry logic ideally, but simple here)
    const { error: lockError } = await supabaseAdmin.schema("core").from(
        "attraction_descriptions",
    ).upsert({
        attraction_id: poi_id,
        language: language,
        gender: gender,
        description: "[PROCESSING]",
        updated_at: new Date().toISOString(),
    }, { onConflict: "attraction_id,language,gender" });

    if (lockError) {
        console.warn(
            `${LOG_PREFIX} Failed to acquire lock, assuming race condition. Raising a typed failure (client will retry).`,
            lockError,
        );
        // ISTO ERA UM `return { error, status: "retry" }` — e o chamador single o
        // embrulhava em **HTTP 200 `{ success: true, data: … }`**, o lote em
        // `status: "success"`. Objeto com a chave `error` dentro de um 200 é
        // invisível para o app: o ramo que classifica é o `if (error)` de
        // `invokeWithAuthRetry`, que só existe para não-2xx (contrato
        // `docs/contracts/edge-functions.md`). Ninguém retentava porque ninguém
        // via, e o POI ficava sem narração para a avaliação seguinte —
        // BR-CONTEUDO-004 item 5.
        logTiming("locked");
        throw new GenerationFailure(GenerationFailureCode.GENERATION_LOCKED);
    }
    mark("lock");

    try {
        // 3. Generation Logic
        let result: { description: string; facts_pack_json: any } | null = null;
        let callUsage: CallUsage | null = null;
        // Confiança factual: true por padrão (tradução herda do master vetado).
        // Vira false quando a geração fresca caiu no SAFE MODE (sem grounding) →
        // marca needs_review pra um humano conferir antes de "aprovar".
        let groundedOk = true;
        // Trilha de procedência da descrição (gravada de forma defensiva no fim).
        let generationMeta: Record<string, unknown> | null = null;
        // #654 — ONDE o lugar fica, para a busca do passo 1 desambiguar nome comum: existe
        // "Fonte da Juventude" em dezenas de cidades, e sem o entorno administrativo o Google
        // devolve a errada. NÃO é a cidade, apesar do que o nome antigo (`cityName`) dizia:
        // é cidade + estado + país, do mais específico ao mais amplo, e o `filter(Boolean)`
        // derruba o que faltar sem deixar vírgula solta. O país é o real do POI
        // (`core.attractions.country`, canônico em inglês), nunca "Brazil" presumido — até
        // #654 ele era lido do objeto mas nunca pedido no `select`, e chegava `undefined`
        // sempre. Coordenada fica FORA de propósito: consulta de Google Search não usa
        // lat/lng e o prompt não pode inflar.
        const cityName = poiDataFromDB?.city || poiDataFromDB?.osm_tags?.["addr:city"] || null;
        const locationContext = [
            cityName,
            poiDataFromDB?.state || null,
            poiDataFromDB?.country || null,
        ].filter(Boolean).join(", ") || "an unknown location";
        const poiName = poiDataFromDB?.name || "Unknown Point";

        // 3.0 O texto que já estava lá, quando a única coisa que falta é a voz. Vem antes da
        // tradução e antes da geração porque é mais barato que as duas e mais fiel que ambas: é
        // exatamente o texto que o curador aprovou.
        if ((!force || keepStoredText) && cachedForAudioOnly) {
            console.log(`${LOG_PREFIX} Reusing the stored ${language} text — TTS only, no LLM call.`);
            result = cachedForAudioOnly;
            // #1088: the voice of a translation of an imported event keeps the hash its text was translated from.
            generationMeta = imported
                ? { kind: "tts_only", grounded: null, source_description_hash: imported.description_hash }
                : {
                    kind: "tts_only",
                    grounded: null,
                    ...(storedFromAuthor ? { source_kind: AUTHOR_TEXT_KIND } : {}),
                    // #1577: voicing keeps the venue mark of the text it voices, or the next opening redoes it.
                    ...carriedVenueMark(rowBeforeLock?.generation_meta, venueId),
                };
            // #1340: the stored text is the row `rowBeforeLock` kept; voicing a partner's name row keeps it one.
            if (isNameOnlyRow(rowBeforeLock?.generation_meta)) {
                nameOnlySource ??= rowBeforeLock!.generation_meta as { origin?: unknown };
            }
        }

        // 3.1 Check existing descriptions for potential translation source
        // We try to find any existing description to translate FROM, 
        // prioritizing pt-br if target is not pt-br, or just taking any available one.
        // SKIP this if 'force' is true (user wants a fresh generation)
        if (imported && !result) {
            // #1088, BR-EVENTO-009 items 3 and 4: every other language of an imported event is a translation of the
            // imported text, and only of it. Another translation would carry its age (a pt-br made before the source
            // changed), and a fresh generation would narrate what the source did not say; `force` translates again.
            console.log(`${LOG_PREFIX} Translating the imported ${imported.language} text to ${language}...`);
            paying();
            const { text: translated, usage: tUsage } = await translateWithGeminiWithUsage(
                imported.description,
                language,
                GEMINI_API_KEY,
            );
            result = { description: translated, facts_pack_json: imported.facts_pack_json };
            if (tUsage) callUsage = { ...tUsage, kind: "translation" };
            generationMeta = {
                kind: "translation",
                source_language: imported.language,
                grounded: null,
                source_description_hash: imported.description_hash,
            };
        } else if (!force && !result) {
            const { source, sameName } = await readReuseSource(poi_id, language, venueId, nameOnlyPlace);

            if (sameName) {
                console.log(`${LOG_PREFIX} Creator place: reusing its ${language} name in the other voice, TTS only.`);
                result = { description: sameName.description, facts_pack_json: sameName.facts_pack_json };
                generationMeta = { kind: "tts_only", grounded: null };
            } else if (source) {
                // #1340: the translation of a partner's name row is still the name row (see `isNameOnlyRow`).
                if (isNameOnlyRow(source.generation_meta)) {
                    nameOnlySource ??= source.generation_meta as { origin?: unknown };
                }
                if (nameOnlyPlace) {
                    // #1538: the name of an establishment is a proper noun and is never translated, in any language
                    // ("Vaca Véia" is not "Old Cow"). The other language speaks the same name: TTS only.
                    console.log(`${LOG_PREFIX} Creator place: the name stays as written, voiced in ${language} (#1538).`);
                    result = { description: source.description, facts_pack_json: source.facts_pack_json };
                    generationMeta = { kind: "tts_only", grounded: null, source_language: source.language };
                } else {
                console.log(
                    `${LOG_PREFIX} Translating from existing ${source.language} to ${language}...`,
                );
                paying();
                const { text: translated, usage: tUsage } = await translateWithGeminiWithUsage(
                    source.description,
                    language,
                    GEMINI_API_KEY,
                );
                result = {
                    description: translated,
                    facts_pack_json: source.facts_pack_json,
                };
                if (tUsage) {
                    callUsage = { ...tUsage, kind: "translation" };
                }
                // Trilha: traduzido de outro idioma (grounding herdado do master).
                // A marca do anfitrião também é herdada: a fonte só chegou aqui
                // por ter sido composta com ele, e o texto traduzido carrega o
                // POI junto — sem isto, o idioma novo seria regerado a cada
                // disparo por parecer não-composto (BR-EVENTO-002 item 2).
                generationMeta = {
                    kind: "translation",
                    source_language: source.language,
                    grounded: null,
                    // #1336: a translation of an author's text has no facts; this mark is what
                    // makes it a cache hit next time instead of a paid translation per play.
                    ...(source.generation_kind === AUTHOR_TEXT_KIND ? { source_kind: AUTHOR_TEXT_KIND } : {}),
                    ...(venueId
                        ? venueCompositionMeta(
                            venueId,
                            (source.generation_meta as { venue_facts_language?: string | null })
                                ?.venue_facts_language ?? null,
                            true,
                        )
                        : {}),
                };
                }
            }
        } else if (force) {
            console.log(`${LOG_PREFIX} Force flag detected. Skipping translation and generating fresh.`);
        }

        // 3.2 Full Generation
        //
        // A PARTNER GOES THROUGH HERE AND NEVER THROUGH THE MASTER. `generateMasterPack` is a
        // two-step RAG that MAKES THE MODEL SEARCH the web; for a partner's place that is wrong by
        // rule and not by taste — BR-B2B-025: the input is theirs, they answer for it, and Tuggi
        // narrates what they assert. See `PARTNER_WITHOUT_INPUT` above.
        if (nameOnlyPlace) {
            if (!result) {
                console.warn(
                    `${LOG_PREFIX} Creator place with no name to voice or translate: nothing is generated (BR-ROTA-009 item 1.e).`,
                );
                throw new Error(PARTNER_WITHOUT_INPUT);
            }
        }
        // The row stays the name-only one, whatever voiced or translated it (`isNameOnlyCreatorPlace`, `isNameOnlyRow`).
        if (result && nameOnlySource) {
            const origin = typeof nameOnlySource.origin === "string" ? nameOnlySource.origin : null;
            generationMeta = {
                ...generationMeta,
                kind: NAME_ONLY_KIND,
                ...(origin ? { origin } : {}),
                via: generationMeta?.kind ?? null,
            };
        }

        // #1378, BR-CONTEUDO-011 item 4: nothing to voice or translate, and this account may not have it written.
        if (!result && reuseOnly) {
            console.log(`${LOG_PREFIX} Single-version POI for the free account with no text in any language: nothing produced.`);
            throw new GenerationFailure(GenerationFailureCode.CONTENT_UNAVAILABLE, "single_version_without_text");
        }

        const partnerClientId = poiDataFromDB?.partner_client_id ?? null;
        if (!result && partnerClientId) {
            if (!partnerInput || !(partnerInput.blocks || []).length) {
                console.warn(
                    `${LOG_PREFIX} Partner place (client ${partnerClientId}) with no input in the request — nothing is generated (BR-B2B-016, item 9).`,
                );
                throw new Error(PARTNER_WITHOUT_INPUT);
            }

            // `audioDuration` comes from the CMS, the only caller with input to send, and the
            // target lives there (`PARTNER_AUDIO_SECONDS`, BR-B2B-044 item 3). No number is born here: a
            // partner default on this line would be the second home of the same target.
            paying();
            const partnerResult = await generatePartnerPack(
                partnerInput,
                language,
                GEMINI_API_KEY,
                audioDuration ?? 25,
            );
            result = {
                description: partnerResult.description,
                facts_pack_json: partnerResult.facts_pack_json,
            };
            // `grounded` stays true: there IS a factual base and it is the establishment itself —
            // the narration was not invented by the model, which is what `groundedOk` guards.
            // Whoever asserted the fact answers for it (BR-B2B-025, item 1).
            generationMeta = {
                kind: "partner_story",
                grounded: true,
                partner_client_id: partnerClientId,
                // Whether the audio carries the identified commercial closing (BR-B2B-016, item
                // 8). Recorded because it is what tells a description that may go on air from one
                // still waiting on the identification formula — `_perguntas-abertas.md` 85.
                offer: !!(partnerInput.withOffer && partnerInput.socialHandle),
                models: partnerResult.modelUsed,
            };
            if (partnerResult.usage) {
                callUsage = { ...partnerResult.usage, kind: "master" };
            }
        }

        if (!result) {
            console.log(`${LOG_PREFIX} Generating FRESH Master (Gemini)...`);
            
            // Check for group membership (Parent/Main POI)
            let memberPois: Record<string, unknown>[] = [];
            const { data: groupMembership } = await supabaseAdmin.schema("core")
                .from("attraction_group_members")
                .select("group_id")
                .eq("attraction_id", poi_id)
                .eq("group_role", "main")
                .maybeSingle();
            
            if (groupMembership) {
                console.log(`${LOG_PREFIX} Recognized as Group Parent (Group: ${groupMembership.group_id}). Fetching members...`);
                const { data: siblings } = await supabaseAdmin.schema("core")
                    .from("attraction_group_members")
                    .select("attraction_id")
                    .eq("group_id", groupMembership.group_id)
                    .neq("attraction_id", poi_id);
                
                if (siblings && siblings.length > 0) {
                    const siblingIds = siblings.map(s => s.attraction_id);
                    const { data: memberInfos } = await supabaseAdmin.schema("core")
                        .from("attractions")
                        .select("name, category, type")
                        .in("id", siblingIds);
                    memberPois = memberInfos || [];
                    console.log(`${LOG_PREFIX} Found ${memberPois.length} member POIs for context.`);
                }
            }

            // ✅ Cenário 1 — evento vinculado a um POI anfitrião: compõe "dados do
            // POI + evento de forma contextual". SÓ entra quando há vínculo (o
            // `venueId` resolvido no topo). POI e evento-sem-vínculo passam por aqui
            // com venue=null e o prompt fica idêntico ao de sempre.
            let venue: { name: string; facts?: string | null } | null = null;
            // Marca da trilha (BR-EVENTO-002 item 2). Escrita SEMPRE que há vínculo,
            // inclusive quando a composição não foi possível: sem marca, o cache
            // acima nunca aceita a linha e todo disparo paga uma geração nova.
            let venueMeta: Record<string, unknown> | null = null;
            if (venueId) {
                const { data: venueRow } = await supabaseAdmin.schema("core")
                    .from("attractions").select("name").eq("id", venueId).maybeSingle();
                if (venueRow?.name) {
                    // Usa a narração JÁ existente do POI como contexto: não re-pesquisa
                    // o POI e NUNCA escreve nele — BR-EVENTO-002 item 3, a descrição e o
                    // áudio do anfitrião não são tocados por causa de evento. Se o POI
                    // não tem descrição em idioma nenhum, o gerador ancora só pelo nome
                    // (BR-CONTEUDO-002: isso não bloqueia nem dispara geração do POI).
                    // A escolha de nome e fatos por idioma é BR-CONTEUDO-001 e mora em
                    // _shared/venueComposition.ts. `name` sai da mesma query dos fatos.
                    // Limite 20 (era 8): um POI com 5 idiomas × 2 gêneros tem 10 linhas,
                    // e as 8 mais recentes podiam não incluir a do idioma-alvo.
                    const { data: venueDescs } = await supabaseAdmin.schema("core")
                        .from("attraction_descriptions")
                        .select("description, language, name")
                        .eq("attraction_id", venueId)
                        .neq("description", "[PROCESSING]")
                        .order("updated_at", { ascending: false })
                        .limit(20);
                    const ctx = resolveVenueContext(
                        venueRow.name,
                        language,
                        venueDescs || [],
                    );
                    venue = { name: ctx.name, facts: ctx.facts };
                    venueMeta = venueCompositionMeta(venueId, ctx.factsLanguage, true);
                    console.log(
                        `${LOG_PREFIX} Compondo com o anfitrião ${venueId} (nome="${ctx.name}", fatos=${ctx.factsLanguage ?? "nenhum"}).`,
                    );
                } else {
                    // Vínculo pendurado: o anfitrião não existe. Regerar não conserta —
                    // o conserto é no cadastro, pelo CMS. Marca assim mesmo para não
                    // virar geração infinita atrás de uma composição impossível.
                    console.warn(
                        `${LOG_PREFIX} venue_attraction_id ${venueId} não resolve para nenhuma attraction — evento narrado sem o anfitrião (BR-EVENTO-002).`,
                    );
                    venueMeta = venueCompositionMeta(venueId, null, false);
                }
            }

            // #1404, BR-CONTEUDO-011 item 3: the search runs once per POI. Facts already kept are read and the search
            // is skipped. A curator's `force` searches again and replaces them: new reference links are why it is asked.
            const refreshFacts = !!force && generatedBy?.source !== "app_user";
            const storedFacts = refreshFacts ? null : await readGroundingFacts(supabaseAdmin, poi_id, LOG_PREFIX);

            paying();
            const masterResult = await generateMasterPack(
                poiName,
                locationContext,
                rawContextOverride || "App Batch Generation",
                language,
                GEMINI_API_KEY,
                undefined, // poiData
                audioDuration,
                memberPois,
                poiDataFromDB?.reference_links || [], // Links de referência do CMS
                {
                    kind: (poiDataFromDB?.entity_kind === "event" ||
                            poiDataFromDB?.entity_kind === "place")
                        ? poiDataFromDB.entity_kind
                        : "poi",
                    startsAt: eventDetails?.starts_at ?? null,
                    endsAt: eventDetails?.ends_at ?? null,
                    category: eventDetails?.event_category ?? null,
                    placeType: placeDetails?.place_type ?? null,
                    venue,
                },
                {
                    storedFacts,
                    onFacts: (facts) => saveGroundingFacts(supabaseAdmin, poi_id, facts, LOG_PREFIX),
                },
            );
            result = {
                description: masterResult.description,
                facts_pack_json: masterResult.facts_pack_json,
            };
            // Geração fresca sem fontes (SAFE MODE) → baixa confiança factual.
            groundedOk = masterResult.grounded !== false;
            // Trilha: gerado via RAG 2 passos.
            generationMeta = {
                kind: "master_2step",
                grounded: masterResult.grounded ?? null,
                sources: masterResult.sourceCount ?? 0,
                models: masterResult.modelUsed ?? null,
                safe_mode: masterResult.grounded === false,
                // #652 — o pedágio de grounding é 94% da conta de Gemini, e a família 3.x
                // cobra por search QUERY executada (US$ 14/1.000) enquanto a 2.5 cobra por
                // prompt (US$ 35/1.000). A fatura sozinha dá o total e não dá queries/prompt,
                // que é o número que decide a família em outubro/2026 — equilíbrio em ~2,95.
                // Fica na trilha porque ela já é payload JSON: nenhuma coluna nova.
                search_queries: masterResult.searchQueryCount ?? 0,
                // #1403 — o `modelVersion` que RESPONDEU em cada estágio (pode diferir do nome pedido, que o Google
                // roteia quando aposenta um modelo) e a porta usada: `vertex` ou `api`.
                served_by: masterResult.servedBy ?? null,
                retrieval_attempts: masterResult.retrievalAttempts ?? 0,
                // #716 — o custo por estágio, que `llm_model` não consegue dizer. Aquela coluna
                // guarda o par colado `retrieve+compose` com os tokens SOMADOS, e desde que os
                // dois estágios passaram a rodar em famílias diferentes (#652) o par não permite
                // atribuir gasto a modelo nenhum — os preços por token diferem em 5×.
                // `thinking` vem separado porque é ele que explodiu a fatura de setembro/2026:
                // é cobrado como output e não aparecia em lugar nenhum.
                retrieve_usage: masterResult.retrieveUsage ?? null,
                compose_usage: masterResult.composeUsage ?? null,
                // #653 — "place" | "area" | "mixed": o passo 1 passou a aceitar material do
                // ENTORNO quando o lugar não tem fonte própria, e sem esta marca as duas
                // procedências ficam indistinguíveis na linha gravada. É ela que permite
                // contar, filtrar ou reverter a população narrada só por contexto — sem ela o
                // afrouxamento é irreversível na prática. Trilha JSON: nenhuma coluna nova.
                fact_scope: masterResult.factScope ?? null,
                // #1404: the writing's prompt, and whether it read facts kept by an earlier search (zero searches).
                prompt_version: masterResult.promptVersion ?? null,
                facts_reused: masterResult.factsReused === true,
                ...(venueMeta || {}),
            };
            if (!groundedOk) {
                console.warn(`${LOG_PREFIX} SAFE MODE (sem grounding) — marcando needs_review.`);
            }
            if (masterResult.usage) {
                callUsage = { ...masterResult.usage, kind: "master" };
            }
        }

        // #1378: the kind of movement the app reported with the request, for the record only (launch interface, section 2).
        if (generationMeta && options.movementKind) generationMeta.movement_kind = options.movementKind;
        mark(generationMeta?.kind ? `gen_${generationMeta.kind}` : "gen");

        // 4. Save & Audio
        const scoreResult = calculateHeuristicScore(
            result.description,
            result.facts_pack_json || [],
            poiName,
            // O bônus de completude procura o nome da CIDADE dentro do texto, então aqui vai a
            // cidade — não o contexto inteiro. Sem cidade cai no contexto, que é exatamente o
            // que este argumento recebia antes do #654; nunca string vazia, que casaria com
            // qualquer descrição e daria o bônus de graça.
            cityName || locationContext,
        );
        console.log(`${LOG_PREFIX} Heuristic Score calculated:`, scoreResult.score_overall);
        const descHash = await hashDescription(result.description);
        // Auto-aprova só quando há base factual (grounded ou tradução de master vetado).
        // SAFE MODE (sem fontes) → needs_review, pra um humano conferir.
        const isApproved = groundedOk;

        // 4.1 Translate the POI name into the target language (proper-noun aware:
        // exonym, else transliterate). Gender-independent; uses the generated
        // description as disambiguation context. Best-effort — a name failure
        // must not block the description/audio package.
        let translatedName: string | null = null;
        // #1538: the name of a creator place is never translated, the answer carries the one it was written with.
        if (poiName && poiName !== "Unknown Point" && !nameOnlyPlace) {
            try {
                paying();
                const { text: nameText } = await translatePoiNameWithUsage(
                    poiName,
                    language,
                    GEMINI_API_KEY,
                    result.description.slice(0, 200),
                );
                translatedName = nameText;
                console.log(`${LOG_PREFIX} Name translated="${translatedName}"`);
            } catch (nameErr) {
                console.warn(`${LOG_PREFIX} ⚠️ Name translation skipped:`, nameErr);
            }
            mark("name_translate");
        }

        let publicUrl: string | null = null;
        /**
         * WHY AN AUDIO FAILURE IS KEPT HERE AND NOT THROWN.
         *
         * Audio was asked and there is none: that is not a 200 (see the `throw`
         * at the end of this `try`). Throwing on THIS line would drop the text
         * that just cost a model call, and step 5 below is what makes the next
         * attempt cheap: with the row written and `audio_url` null, the retry
         * takes the `cachedForAudioOnly` path ("Cache Hit (Description only,
         * audio_url missing)") and redoes only the TTS. Everything is written
         * and counted, and only then the error is answered.
         *
         * The reasons stay apart because their owners differ: a missing TTS key
         * is our configuration, a refused upload is Storage, and `tts_failed`
         * is Google refusing or down. Every TTS failure takes this path, so the
         * text is never lost to the voice (#1436).
         */
        let audioFailureReason: string | null = null;
        if (shouldGenerateAudio) {
            if (!GOOGLE_TTS_API_KEY) {
                console.error(
                    `${LOG_PREFIX} ❌ GOOGLE_TTS_API_KEY ausente — nenhum áudio pode ser sintetizado.`,
                );
                audioFailureReason = "tts_key_missing";
            } else {
                paying();
                // #1436: the TTS throws a plain Error (Google refuses past 5000 bytes, 4xx, 5xx, timeout).
                // Thrown here it reached the catch below, which takes the lock back and drops the paid text.
                let audioBuffer: ArrayBuffer | null = null;
                try {
                    audioBuffer = await generateAudioWithTTS(
                        result.description,
                        language,
                        gender,
                        GOOGLE_TTS_API_KEY,
                    );
                } catch (ttsErr) {
                    console.error(
                        `${LOG_PREFIX} ❌ TTS failed: ${ttsErr instanceof Error ? ttsErr.message : String(ttsErr)}`,
                    );
                    audioFailureReason = "tts_failed";
                }
                mark("tts");
                if (audioBuffer) {
                    const fileName = `${poi_id}-${language}-${gender}.mp3`;
                    const storagePath = `master_audio/${poi_id}/${fileName}`;
                    const { error: upErr } = await supabaseAdmin.storage.from(
                        "travel-app-audios",
                    ).upload(storagePath, audioBuffer, {
                        contentType: "audio/mpeg",
                        upsert: true,
                    });
                    mark("audio_upload");
                    if (upErr) {
                        console.error(
                            `${LOG_PREFIX} ❌ Falha ao subir ${storagePath}: ${upErr.message}`,
                        );
                        audioFailureReason = "storage_upload_failed";
                    } else {
                        const { data: urlData } = supabaseAdmin.storage.from(
                            "travel-app-audios",
                        ).getPublicUrl(storagePath);
                        publicUrl = urlData.publicUrl;
                    }
                }
            }
        }

        // 5. Final Update (Release Lock)
        const { data: finalRows, error: finalError } = await supabaseAdmin.schema("core").from(
            "attraction_descriptions",
        ).upsert({
            attraction_id: poi_id,
            language: language,
            gender: gender,
            description: result.description,
            facts_pack_json: result.facts_pack_json,
            audio_url: publicUrl,
            updated_at: new Date().toISOString(),
            verification_status: isApproved ? "approved" : "needs_review",
            last_score_overall: scoreResult.score_overall,
            last_score_version: "v2-flash-heuristic",
            facts_version: 2,
            // Gender-independent translated name (null only if translation failed).
            ...(translatedName ? { name: translatedName } : {}),
        }, { onConflict: "attraction_id,language,gender" }).select().single();
        mark("upsert");

        // 5.0.-1 O UPSERT PODE FALHAR, E ELE NÃO ERA CONFERIDO.
        //
        // Sem esta guarda, `finalRows` voltava `null`, o `return` lá embaixo
        // espalhava `{ ...null, status: "generated" }` — um 200 `success: true`
        // SEM a chave `audio_url` e sem uma linha gravada —, e os passos 5.1 a
        // 5.3 se puliam sozinhos por `finalRows?.id`. Falhar de tudo respondendo
        // sucesso é a pior das três formas do mesmo defeito.
        //
        // O `throw` sai ANTES da remoção do mp3 antigo (5.0.0), e a ordem é o
        // ponto: o banco ainda aponta para o áudio que estava no ar, então
        // apagá-lo aqui deixaria o POI mudo por uma falha nossa. O `catch`
        // devolve a linha de antes do lock — ela ainda está em `[PROCESSING]`,
        // que é o filtro que a restauração usa.
        if (finalError || !finalRows) {
            console.error(
                `${LOG_PREFIX} ❌ Upsert final não gravou: ${finalError?.message ?? "sem linha de retorno"}`,
            );
            throw new GenerationFailure(
                GenerationFailureCode.DESCRIPTION_WRITE_FAILED,
                finalError?.code ?? "no_row_returned",
            );
        }

        // 5.0.0 REGRA (invariante de áudio): texto novo NUNCA pode ficar pareado com
        // áudio antigo. Quando não geramos áudio novo (text-only, ou TTS falhou),
        // publicUrl é null → apagamos o mp3 antigo do storage. Assim `audio_url null`
        // ⟺ nenhum arquivo existe, e o app não baixa/toca áudio velho — nem por URL
        // cacheada, nem por reconstrução determinística do path. O áudio será regerado
        // limpo no futuro. Roda DEPOIS do upsert (que já gravou audio_url=null): se a
        // remoção falhar, o banco já não aponta pro arquivo, então nada é servido.
        // (Quando geramos áudio, o TTS já sobrescreve o mesmo path via upsert:true.)
        if (!publicUrl) {
            const stalePath = `master_audio/${poi_id}/${poi_id}-${language}-${gender}.mp3`;
            const { error: rmErr } = await supabaseAdmin.storage
                .from("travel-app-audios").remove([stalePath]);
            if (rmErr) {
                console.warn(`${LOG_PREFIX} ⚠️ Falha ao remover áudio antigo ${stalePath}: ${rmErr.message}`);
            } else {
                console.log(`${LOG_PREFIX} 🗑️ Áudio antigo removido (texto novo sem áudio novo): ${stalePath}`);
            }
        }

        // 5.0.1 Passo (c): reconstruir a linha do POI no read-model app_poi_read
        // logo após gravar description/audio_url, senão o guia (app_get_pois_by_cone)
        // não enxerga o conteúdo novo até o cron rodar. Best-effort (não bloqueia).
        await rebuildReadModel(supabaseAdmin, poi_id);
        mark("read_model");

        // 5.1 Track who generated this description. Separate UPDATE, best-effort: a failure here
        // must not cost the text that was just paid for. `generated_by_email` is never written
        // (#1014); the source is the only part that goes to the log.
        if (generatedBy && finalRows?.id) {
            const { error: trackingError } = await supabaseAdmin.schema("core")
                .from("attraction_descriptions")
                .update({
                    generated_by_user_id: generatedBy.user_id,
                    generated_by_source: generatedBy.source,
                })
                .eq("id", finalRows.id);
            if (trackingError) {
                console.warn(`${LOG_PREFIX} ⚠️ Generated-by tracking skipped: ${trackingError.code ?? "unknown"}`);
            } else {
                console.log(`${LOG_PREFIX} ✅ Generated-by tracked: ${generatedBy.source}`);
            }
        }

        // 5.2 Track Gemini token usage (non-blocking, defensive)
        // Same pattern as generated_by: separate UPDATE so a missing migration
        // doesn't break the main generation flow.
        if (callUsage && finalRows?.id) {
            try {
                await supabaseAdmin.schema("core")
                    .from("attraction_descriptions")
                    .update({
                        input_tokens: callUsage.input_tokens,
                        output_tokens: callUsage.output_tokens,
                        llm_model: callUsage.model,
                        generation_kind: callUsage.kind,
                    })
                    .eq("id", finalRows.id);
                console.log(`${LOG_PREFIX} ✅ Token usage tracked: kind=${callUsage.kind} model=${callUsage.model} in=${callUsage.input_tokens} out=${callUsage.output_tokens}`);
            } catch (tokenErr) {
                console.warn(`${LOG_PREFIX} ⚠️ Token usage tracking skipped (columns may not exist yet):`, tokenErr);
            }
        }

        // 5.3 Track grounding provenance (trilha de criação) — defensivo: UPDATE
        // separado pra não quebrar se as colunas (grounded/generation_meta) ainda
        // não existirem no banco. Co-localizado p/ análise futura sem fetch extra.
        if (generationMeta && finalRows?.id) {
            try {
                const groundedVal = (generationMeta.grounded === true || generationMeta.grounded === false)
                    ? generationMeta.grounded
                    : null;
                await supabaseAdmin.schema("core")
                    .from("attraction_descriptions")
                    .update({ grounded: groundedVal, generation_meta: generationMeta })
                    .eq("id", finalRows.id);
                console.log(`${LOG_PREFIX} ✅ Grounding trail tracked:`, JSON.stringify(generationMeta));
            } catch (gErr) {
                console.warn(`${LOG_PREFIX} ⚠️ Grounding trail skipped (columns may not exist yet):`, gErr);
            }
        }

        console.log(`${LOG_PREFIX} Final Upsert Score:`, scoreResult.score_overall);

        // PEDIU ÁUDIO E NÃO HÁ ÁUDIO: ISSO NÃO É SUCESSO — BR-CONTEUDO-004 item 5.
        //
        // Aqui embaixo de propósito: o texto já está gravado, o read-model já
        // foi reconstruído e os tokens já foram contabilizados. O que muda é só
        // a resposta — de 200 com `audio_url: null` para 502
        // `audio_synthesis_failed`, que é o que o app consegue classificar
        // (`audioGenerationFailure.ts`; um 200 nunca entra no ramo `if (error)`).
        //
        // O `catch` abaixo NÃO desfaz nada neste ponto: a restauração e o
        // `delete` filtram por `description = "[PROCESSING]"`, e a linha já saiu
        // desse estado no passo 5. Era isto que fazia valer a pena gravar antes
        // de falhar — a próxima tentativa refaz só o TTS.
        //
        // `shouldGenerateAudio === false` (texto puro, pedido do CMS) não passa
        // por aqui: `audioFailureReason` só é escrito quando o áudio foi pedido.
        if (audioFailureReason) {
            mark("tail");
            logTiming(audioFailureReason);
            throw new GenerationFailure(
                GenerationFailureCode.AUDIO_SYNTHESIS_FAILED,
                audioFailureReason,
            );
        }

        mark("tail");
        logTiming("generated");
        return { ...withoutGeneratedBy(finalRows), status: "generated", last_score_overall: scoreResult.score_overall };
    } catch (e) {
        if (!(asGenerationFailure(e)?.code === GenerationFailureCode.AUDIO_SYNTHESIS_FAILED)) {
            mark("tail");
            logTiming("failed");
        }
        console.error(`${LOG_PREFIX} Fatal Generation Error:`, e);
        // A falha de áudio é a única que acontece com a linha JÁ gravada: o lock
        // saiu no passo 5 e não há nada a restaurar. Sem esta saída, o UPDATE
        // abaixo casaria zero linhas (ele filtra por `[PROCESSING]`) e ainda
        // assim logaria "Pre-lock content restored" — um log que mente.
        if (
            asGenerationFailure(e)?.code ===
                GenerationFailureCode.AUDIO_SYNTHESIS_FAILED
        ) {
            throw e;
        }
        // O LOCK SAI. O QUE ESTAVA NO AR VOLTA — ver `rowBeforeLock` no topo.
        //
        // Apagar era certo enquanto não havia nada a preservar: o `[PROCESSING]` precisa sumir
        // para o próximo retry funcionar. O que estava errado era apagar TAMBÉM o conteúdo que o
        // lock tinha acabado de sobrescrever. Falhar em produzir algo novo nunca deveria custar o
        // que já estava publicado.
        if (rowBeforeLock) {
            const { error: restoreError } = await supabaseAdmin.schema("core")
                .from("attraction_descriptions")
                .update({
                    description: rowBeforeLock.description,
                    facts_pack_json: rowBeforeLock.facts_pack_json,
                    audio_url: rowBeforeLock.audio_url,
                    generation_meta: rowBeforeLock.generation_meta,
                    verification_status: rowBeforeLock.verification_status,
                    name: rowBeforeLock.name,
                    updated_at: rowBeforeLock.updated_at,
                })
                .eq("attraction_id", poi_id)
                .eq("language", language)
                .eq("gender", gender)
                .eq("description", "[PROCESSING]");
            if (restoreError) {
                console.error(`${LOG_PREFIX} ⚠️ Could not restore the pre-lock row:`, restoreError);
            } else {
                console.log(`${LOG_PREFIX} Pre-lock content restored after failure.`);
            }
        } else {
            // Não havia nada antes: o lock é tudo o que existe, e ele sai.
            await supabaseAdmin.schema("core").from("attraction_descriptions")
                .delete()
                .eq("attraction_id", poi_id).eq("language", language).eq(
                    "gender",
                    gender,
                ).eq("description", "[PROCESSING]");
        }
        throw e;
    }
}

/**
 * BR-CONTEUDO-003 item 6.c and 6.d (#1436): reserves the account's one guide sample story.
 * `true` reserved it; a row already there refuses with `guide_sample_already_used`, and a claim
 * that cannot be read refuses as a failure. Nothing paid has run when this throws.
 */
async function claimGuideSample(userId: string, sample: GuideSampleRequest): Promise<boolean> {
    const { data, error } = await supabaseAdmin.schema("drive").rpc("claim_guide_sample", {
        p_user_id: userId,
        p_attraction_id: sample.poiId,
        p_language: sample.language,
    });
    if (error) {
        console.error(`[Generate-Description] claim_guide_sample failed (sqlstate ${error.code ?? "unknown"})`);
        throw new GuideSampleRefusal("unavailable");
    }
    if (data === false) throw new GuideSampleRefusal("already_used");
    if (data !== true) {
        console.error(`[Generate-Description] claim_guide_sample answered no boolean`);
        throw new GuideSampleRefusal("unavailable");
    }
    return true;
}

/**
 * Gives the claim back after a generation that failed before any paid call (BR-AUDIO-030 item 3.2). The database only
 * deletes a claim whose audio never started, so calling it is always safe. A failure here is
 * logged without the account and never replaces the generation's own error.
 */
async function releaseGuideSample(userId: string): Promise<void> {
    try {
        const { error } = await supabaseAdmin.schema("drive").rpc("release_guide_sample", {
            p_user_id: userId,
        });
        if (error) {
            console.error(`[Generate-Description] release_guide_sample failed (sqlstate ${error.code ?? "unknown"})`);
        }
    } catch (e) {
        console.error(
            `[Generate-Description] release_guide_sample threw (${e instanceof Error ? e.name : "unknown"})`,
        );
    }
}

/**
 * Marca de nascimento do isolate. `cold=true` sai UMA vez por isolate, na primeira requisição
 * atendida: é o único ponto em que "cold start" é observável de dentro da função.
 */
/**
 * #1378: the most items a batch may carry, for every tier. The app sends chunks of 5 (`chunkSize` in
 * POILoadingService.kt and the .m), so 10 touches nobody; above it the request is refused before any entitlement read,
 * slot, search or paid call. The only owner of this number; the contract `docs/contracts/edge-functions.md` cites it.
 */
const MAX_BATCH_ITEMS = 10;

const ISOLATE_BOOTED_AT = Date.now();
let requestsServed = 0;

// --- Main Entry Point ---
serve(async (req) => {
    if (req.method === "OPTIONS") {
        return new Response("ok", {
            headers: createSecureHeaders(corsHeaders),
        });
    }

    // 📋 INITIALIZE AUDIT LOGGER
    const auditLogger = createAuditLogger("Generate-Description");
    const startTime = Date.now();
    const isColdStart = requestsServed === 0;
    requestsServed += 1;
    console.log(
        `[Generate-Description][timing] cold=${isColdStart} isolate_age_ms=${startTime - ISOLATE_BOOTED_AT} served=${requestsServed}`,
    );

    try {
        // ✅ VALIDAR AUTENTICAÇÃO
        const authResult = await validateAuthHeader(req);
        if (!authResult.valid) {
            console.warn(
                `[Generate-Description] ❌ Unauthorized: ${authResult.error}`,
            );
            return new Response(
                JSON.stringify({
                    error: "Unauthorized",
                    detail: authResult.error,
                }),
                { status: 401, headers: createSecureHeaders(corsHeaders) },
            );
        }
        console.log(
            `[Generate-Description] ✅ Authorized (ID: ${authResult.userId})`,
        );

        // No per-hour limit (operator, 2026-12-10, #1522): a valid session of the app is the entry. What holds an
        // account back is the daily lock of BR-CONTEUDO-010, taken per item produced, and the size of a batch below.

        // #1378: the size of a batch is checked before the entitlement read, the slot or anything paid. The body is
        // read from a clone, so the gate and the parse below still find it whole.
        const sizeProbe = await req.clone().json().catch(() => null);
        if (Array.isArray(sizeProbe?.requests) && sizeProbe.requests.length > MAX_BATCH_ITEMS) {
            console.warn(
                `[Generate-Description] batch of ${sizeProbe.requests.length} items refused (max ${MAX_BATCH_ITEMS})`,
            );
            return new Response(
                JSON.stringify({
                    error: "batch_too_large",
                    max_items: MAX_BATCH_ITEMS,
                    received_items: sizeProbe.requests.length,
                }),
                { status: 400, headers: createSecureHeaders(corsHeaders) },
            );
        }

        // ✅ BR-CONTEUDO-003 item 5 — GATE DE PRODUÇÃO, NO CORPO DA FUNÇÃO.
        // Both bodies of this endpoint spend LLM + TTS (contract
        // `docs/contracts/edge-functions.md`): the batch is the native
        // pre-fetch, the single is the tourist's approach. The CMS operator and
        // the platform are out of the rule's scope, not exempted from it — the
        // gate itself makes that distinction.
        //
        // It runs BEFORE the body is parsed on purpose: the answer does not
        // depend on which POI was asked for, and reading the entitlement is one
        // round trip against a request that would otherwise cost two paid APIs
        // per item.
        let productionGate = await decideContentProduction(
            authResult,
            "Generate-Description",
        );
        // BR-CONTEUDO-003 item 6 (#1436): only a `not_entitled` refusal reads the body, to find the
        // one production an account without the right may ask for. Every other answer is as before.
        // #1378, BR-MONETIZACAO-092 item 3: the same refusal lets the free account through for its short, and only
        // when the request says `accepts_variant: true` (the build of the launch) and `content.free_short_audio` is on.
        let body: any;
        // #1522: the offline mark counts only with the token get_offline_area signed for this account and batch. Read
        // once, from the body as parsed, whichever branch asks first.
        let offlineProof: Promise<boolean> | undefined;
        const offlineDownload = () =>
            (offlineProof ??= provenOfflineDownload(body, authResult.userId, "Generate-Description"));
        let guideSample: GuideSampleRequest | null = null;
        let freeShort = false;
        let contentConfig: ContentConfig | null = null;
        if (!productionGate.allowed) {
            if (productionGate.refusal === "not_entitled") {
                body = await req.json().catch(() => null);
                guideSample = guideSampleRequestOf(authResult, productionGate, body);
                // BR-MONETIZACAO-095 item 5: a pending day pass downloads offline as paid, and stays pending.
                if (!guideSample && offlineDownloadMayUsePendingPass(productionGate, await offlineDownload())) {
                    const pending = await holdsPendingDayPass(authResult.userId!);
                    if (pending === null) {
                        return createProductionRefusedResponse(
                            { ...productionGate, state: "unresolved", refusal: "entitlement_unavailable" },
                            createSecureHeaders(corsHeaders),
                        );
                    }
                    if (pending) productionGate = pendingPassOfflineDecision(productionGate);
                }
                if (!productionGate.allowed && !guideSample && acceptsVariant(body)) {
                    contentConfig = await readContentConfig("Generate-Description");
                    if (!contentConfig) {
                        return createProductionRefusedResponse(
                            { ...productionGate, state: "unresolved", refusal: "entitlement_unavailable" },
                            createSecureHeaders(corsHeaders),
                        );
                    }
                    freeShort = freeShortAudioAllowed(productionGate, body, contentConfig);
                }
            }
            if (!productionGate.allowed && !guideSample && !freeShort) {
                console.log(
                    `[Generate-Description] ⛔ production refused (refusal=${productionGate.refusal}, state=${productionGate.state})`,
                );
                return createProductionRefusedResponse(
                    productionGate,
                    createSecureHeaders(corsHeaders),
                );
            }
            console.log(
                productionGate.allowed
                    ? `[Generate-Description] offline download of a pending day pass, produced as paid (BR-MONETIZACAO-095 item 5)`
                    : guideSample
                    ? `[Generate-Description] guide sample exception (BR-CONTEUDO-003 item 6, state=${productionGate.state})`
                    : `[Generate-Description] free account, short version (BR-MONETIZACAO-092)`,
            );
        }

        // ✅ PARSE REQUEST BODY (sem validação Zod - aceita qualquer idioma)
        if (body === undefined) body = await req.json();
        const isBatch = !!body.requests && Array.isArray(body.requests);

        console.log(
            `[Generate-Description] Received request. Batch Mode: ${isBatch}`,
        );

        // --- Derive generatedBy from auth result ---
        const generatedBy: GeneratedByInfo = {
            user_id: authResult.userId!,
            // SSOT with the production gate above: one spelling of "who is
            // asking", in `_shared/content-production-gate.ts`.
            source: classifyProductionRequester(authResult.role),
        };
        console.log(
            `[Generate-Description] 📋 Generated-by: ${generatedBy.source}`,
        );

        // #1378: who decides the variant is the server. The free account gets what BR-MONETIZACAO-092 item 9 gives it
        // (below, #1522); a CMS operator may ask for the short by `variant`; from the app the field is ignored, and
        // every other request is the long.
        const fromApp = productionGate.source === "app_user";
        const operatorAskedShort = !fromApp && body?.variant === "short";
        const origin = originOf(body?.origin);
        const movementKind = typeof body?.movement_kind === "string" ? body.movement_kind.slice(0, 32) : null;
        const freeLanguage = freeShort ? freeLanguageOf(body?.device_language, body?.language) : null;
        // #1522 security review: force, raw_context, partner_input and audio_duration are acts of the curation. From an
        // app account they are dropped here, once, for the batch and the single alike (the guide sample included).
        const curation = curationAsksOf(productionGate.source, body);

        // The guide sample claims the account's one story before the lock, and gives it back only when the
        // generation fails before any paid call ran (BR-CONTEUDO-003 item 6.d, BR-AUDIO-030 item 3.2). Every item
        // produced for an app account takes a slot of its day first (BR-CONTEUDO-010); serving what exists does not,
        // and neither does the offline download of an account with paid access (amended 2026-12-10, #1522).
        const sample = guideSample;
        const offlineWithoutSlot = fromApp && offlineDownloadSkipsSlot(productionGate, await offlineDownload());
        if (offlineWithoutSlot) {
            console.log(`[Generate-Description] offline download of a paid account: no daily slot (BR-CONTEUDO-010)`);
        }
        let claimed = false;
        let spent = false;
        const guard: ProductionGuard | undefined = fromApp
            ? {
                claim: async () => {
                    if (sample) claimed = await claimGuideSample(authResult.userId!, sample);
                    if (!offlineWithoutSlot) {
                        await takeGenerationSlot(supabaseAdmin, authResult.userId!, "Generate-Description");
                    }
                },
                paying: () => {
                    spent = true;
                },
            }
            : undefined;

        /**
         * #1527: what a place of the portal plays for an app account, by its plan in force, read only with
         * `content.free_short_place` on. `null` keeps what it answered before (the switch off, a CMS request, a point
         * that is not a place, or a place outside the portal). The switch is read once per request.
         */
        const placeStoryFor = async (poiData: any): Promise<PlaceStory | null> => {
            if (!fromApp || !isPlace(poiData) || !poiData?.id) return null;
            contentConfig ??= await readContentConfig("Generate-Description");
            if (!contentConfig) throw new Error("content_config_unavailable");
            if (!contentConfig.free_short_place) return null;
            const standing = await readPlaceStanding(supabaseAdmin, poiData.id, "Generate-Description");
            return standing ? placeStoryOf(standing) : null;
        };

        /**
         * #1527, BR-MONETIZACAO-092 9.d: the short of a place whose plan ended, for every tier. Without one, `null`,
         * and the caller serves what exists, which the database left as the name (BR-B2B-016 item 1).
         */
        const placeShortOrName = async (
            poiId: string,
            poiData: any,
            item: { language: string; gender: "male" | "female"; withVoice: boolean },
            withVoice: boolean,
        ): Promise<Record<string, unknown> | null> => {
            try {
                const short = await serveOrProducePlaceShort(shortDeps, {
                    poiId, language: item.language, gender: item.gender, withVoice,
                    poiName: typeof poiData?.name === "string" ? poiData.name : "", guard: onceGuard(guard),
                });
                if (short) return { ...short };
            } catch (e) {
                const failure = asGenerationFailure(e);
                if (!failure) throw e;
                console.log(`[Gen-Desc::${poiId}] the place short did not come (${failure.code}, ${failure.reason ?? "no reason"})`);
            }
            console.log(`[Gen-Desc::${poiId}] place without its short in ${item.language}: the name (BR-B2B-019 item 9)`);
            return null;
        };

        /**
         * #1528, BR-ROTA-009 item 1.e: at the place of a creator (`isNameOnlyCreatorPlace`), the creator's story after
         * the name, for whoever passes with the guide, follows he the route or not (`creator-place-story.ts`). Only for
         * the build of the launch (`accepts_variant`), with a voice (not the sheet). Whoever pays hears it whole whatever
         * the switches say; the free account hears the creator short only with `content.free_short_creator` on
         * (BR-ROTA-009 1.e, BR-MONETIZACAO-092 9.c: the creators' switch qualifies the free tier only). `undefined`
         * leaves the answer as before; `null` says no route on the air tells a story there.
         */
        const creatorStoryFor = async (
            poiData: any,
            item: { language: string; gender: "male" | "female"; withVoice: boolean },
        ): Promise<CreatorStory | null | undefined> => {
            const entitled = productionGate.allowed;
            if (!fromApp || !acceptsVariant(body) || !(entitled || freeShort) || !isNameOnlyCreatorPlace(poiData)) return undefined;
            if (!item.withVoice || origin === "sheet" || !guard) return undefined;
            if (!entitled) {
                contentConfig ??= await readContentConfig("Generate-Description");
                if (!contentConfig) throw new Error("content_config_unavailable");
                if (!contentConfig.free_short_creator) return undefined;
            }
            const stop = await findCreatorStoryStop(supabaseAdmin, poiData);
            if (!stop) {
                console.log(`[Gen-Desc::${poiData.id}] creator place without a route on the air telling its story: the name only`);
                return null;
            }
            return await creatorStoryOf(shortDeps, {
                stop,
                entitled,
                language: item.language,
                gender: item.gender,
                creatorHandle: await creatorHandleOf({ id: poiData.id, discovered_by_user_id: stop.ownerUserId }),
                guard: onceGuard(guard)!,
            });
        };

        /** One POI, answered with the variant the server decided. */
        const answerVariant = async (
            poiId: string,
            poiData: any,
            item: { language: string; gender: "male" | "female"; withVoice: boolean; force?: boolean; audioDuration?: number; rawContext?: string; partnerInput?: PartnerPackInput },
        ): Promise<Record<string, unknown>> => {
            if (freeShort) {
                // #1378 security review: a POI without a row (an id that does not exist, or a read of core.attractions
                // that failed) is answered before any slot or paid call. Nothing could be kept for it (the tables
                // point at core.attractions), so producing would pay the search again on every request; and a row
                // that was not read cannot tell a partner's place from a two-version POI.
                if (!poiData?.id) {
                    console.log(`[Gen-Desc::${poiId}] free account on a POI without a readable row: nothing served`);
                    throw new GenerationFailure(GenerationFailureCode.CONTENT_UNAVAILABLE, "poi_not_found");
                }
                const audience = contentConfig?.poi_audience ? await audienceOf(poiId) : null;
                const kind = contentKindOf(poiData);
                // BR-CONTEUDO-011 item 10.g: the date is read only when it can change the answer.
                const creatorSwitchOn = contentConfig?.free_short_creator === true;
                const creatorLicensed = kind === "creator" && creatorSwitchOn
                    ? creatorShortLicensed(await creatorContentSentAt(poiData))
                    : false;
                const decision = freeVariantOutsideRoute({
                    kind,
                    audience: audience ? freeOutcomeOf(audience.audience, audience.freeHears, true) : "short",
                    creatorSwitchOn,
                    creatorLicensed,
                });
                const withVoice = item.withVoice && origin !== "sheet";
                // BR-MONETIZACAO-092 9.f: one slot for the item, whichever link of the chain produces.
                const itemGuard = onceGuard(guard);
                // #1529: the short and the name of creator content carry his @ for the invite; the others, null.
                const withHandle = async (answer: Record<string, unknown>) => ({
                    ...answer,
                    creator_handle: kind === "creator" ? await creatorHandleOf(poiData) : null,
                });
                // BR-MONETIZACAO-092 9.f link ii: the name with the invite, where every link before it gives nothing.
                const nameWithInvite = async (reason: NameReason) => {
                    console.log(`[Gen-Desc::${poiId}] ${kind} POI for the free account: the name with the invite (${reason}, BR-MONETIZACAO-092 9.f)`);
                    return await withHandle({ ...await serveOrProduceName(shortDeps, {
                        poiId, language: item.language, gender: item.gender, withVoice, poi: poiData, reason, guard: itemGuard,
                        verbatim: isNameOnlyCreatorPlace(poiData),
                    }) });
                };
                if (decision.variant === NAME_VARIANT) return await nameWithInvite(decision.reason);
                if (decision.variant === null) {
                    // The decision outside a route never answers this; kept so a new reason cannot pass as a story.
                    throw new GenerationFailure(GenerationFailureCode.CONTENT_UNAVAILABLE, decision.reason);
                }
                // #1527: a place of the portal with the places' switch on. Its plan in force answers the story whole
                // (9.a) and a place that stopped paying its short (9.d) or its name; the name and the story are what
                // the database keeps for it now, so both are served as the long that exists.
                const placeStory = await placeStoryFor(poiData);
                if (placeStory === "short") {
                    const short = await placeShortOrName(poiId, poiData, item, withVoice);
                    if (short) return short;
                }
                if (decision.variant === "full" || placeStory !== null) {
                    try {
                        const res = await processPOIItem(
                            poiId, item.language, item.gender, withVoice, poiData,
                            undefined, false, undefined, generatedBy, undefined, guard,
                            { reuseOnly: true, movementKind },
                        );
                        return { ...res, poi_id: poiId, variant: "full" };
                    } catch (e) {
                        // BR-MONETIZACAO-092 9.f link ii: a single version with no text to reuse still plays the name.
                        const failure = asGenerationFailure(e);
                        if (failure?.code !== GenerationFailureCode.CONTENT_UNAVAILABLE || failure.reason === "poi_not_found") throw e;
                        console.log(`[Gen-Desc::${poiId}] the single version did not come (${failure.reason ?? "no reason"})`);
                        return await nameWithInvite("single_version_unavailable");
                    }
                }
                // BR-MONETIZACAO-092 9.f link i is this short for a point of the Tuggi (and the creator's own short
                // for his content); when it cannot come, link ii (BR-ROTA-009 7.g.i: never silence for that).
                try {
                    return await withHandle({ ...await serveOrProduceShort(shortDeps, {
                        poiId, language: item.language, gender: item.gender, withVoice, origin, poi: poiData,
                        force: false, movementKind, guard: itemGuard, fromLongOnly: kind === "creator",
                    }) });
                } catch (e) {
                    const failure = asGenerationFailure(e);
                    if (!shortFailureFallsToName(failure)) throw e;
                    console.log(`[Gen-Desc::${poiId}] the short did not come (${failure!.code}, ${failure!.reason ?? "no reason"})`);
                    return await nameWithInvite("short_unavailable");
                }
            }
            // A CMS operator asks the short of a point of the Tuggi or of creator content; the place's short has no
            // card yet (BR-CONTEUDO-011 item 10, #1522).
            const operatorKind = operatorAskedShort ? contentKindOf(poiData) : null;
            if (operatorKind === "tuggi" || operatorKind === "creator") {
                return { ...await serveOrProduceShort(shortDeps, {
                    poiId, language: item.language, gender: item.gender, withVoice: item.withVoice, origin: "guide",
                    poi: poiData, force: item.force === true, movementKind: null, fromLongOnly: operatorKind === "creator",
                }) };
            }
            // #1527, BR-MONETIZACAO-092 9.d: the short of a place whose plan ended is the same for the paid account.
            if ((await placeStoryFor(poiData)) === "short") {
                const short = await placeShortOrName(poiId, poiData, item, item.withVoice);
                if (short) return short;
            }
            const res = await processPOIItem(
                poiId, item.language, item.gender, item.withVoice, poiData,
                item.rawContext, item.force, item.audioDuration, generatedBy, item.partnerInput, guard,
                { movementKind },
            );
            return { ...res, poi_id: poiId, variant: "full" };
        };

        /**
         * #1531, BR-AUDIO-033 items 12 and 13: what this answer serves with a voice to an app account, recorded once
         * after it (`recordServed`). The name of a creator place comes back as `full` from `processPOIItem`, but it is
         * the name the Tuggi says there, not his story: only the `creator_story` beside it is his text.
         */
        const served: ServedNarration[] = [];
        const noteServed = (poiId: string, poiData: any, withVoice: boolean, answer: unknown, story: CreatorStory | null | undefined) => {
            if (!fromApp || !withVoice || origin === "sheet") return;
            const point = isNameOnlyCreatorPlace(poiData) ? null : pointNarrationServed(poiId, answer);
            const creator = story ? creatorTextServed(story.stop.ref, story.route_id, story) : null;
            for (const item of [point, creator]) if (item) served.push(item);
        };
        const recordServed = () => {
            if (served.length) afterAnswer(recordServedNarrations(supabaseAdmin, authResult.userId!, served, "Generate-Description"));
        };

        /** One POI, and at a creator's place the creator's story that follows its name (#1528). */
        const answerItem = async (
            poiId: string,
            poiData: any,
            item: Parameters<typeof answerVariant>[2],
        ): Promise<Record<string, unknown>> => {
            const answer = await answerVariant(poiId, poiData, item);
            const story = await creatorStoryFor(poiData, item);
            noteServed(poiId, poiData, item.withVoice, answer, story);
            return story === undefined ? answer : { ...answer, creator_story: story };
        };

        // --- BATCH PATH (APP) ---
        if (isBatch) {
            const batch = body as BatchRequest;
            const sharedLang = freeLanguage ?? (batch.language || "pt-br").toLowerCase();
            const sharedGender = batch.gender || "male";
            const userLocation = batch.user_location;
            const shouldGenAudio = batch.generate_audio !== false;

            // 1. Sort by Proximity
            let targetRequests = batch.requests;
            if (userLocation) {
                targetRequests = targetRequests
                    .map((r) => ({
                        ...r,
                        distance: (r.trigger_point
                            ? calculateDistance(
                                userLocation.lat,
                                userLocation.lng,
                                r.trigger_point.lat,
                                r.trigger_point.lng,
                            )
                            : 9999999),
                    }))
                    .sort((a, b) => a.distance - b.distance);
                console.log(
                    `[Generate-Description] Sorted ${targetRequests.length} items by proximity.`,
                );
            }

            // 2. Fetch POI Info (Efficiently)
            const poiIds = Array.from(
                new Set(targetRequests.map((r) => r.poi_id)),
            );
            const { data: poiInfos, error: poiReadError } = await supabaseAdmin.schema("core")
                .from("attractions")
                // ✅ entity_kind + extensões 1:1 — core.attractions guarda POI,
                // evento e local na mesma tabela, e o prompt precisa saber qual é
                // (evento tem data e não tem "ano de fundação"; local tem tipo).
                // `type` rides the same read for the creator place guard (#1337, `isNameOnlyCreatorPlace`).
                // `audience` and `source_annotation_id` decide the variant of the free account (#1378).
                .select(ATTRACTION_COLUMNS)
                .in("id", poiIds);
            if (poiReadError) {
                console.error(`[Generate-Description] batch read of core.attractions failed (${poiReadError.code ?? "unknown"})`);
            }

            // 3. Process Sequentially (or chunked)
            // Sequential is safer for rate limits and order priority
            const results = [];
            for (const item of targetRequests) {
                const poiData = poiInfos?.find((p: any) => p.id === item.poi_id) ||
                    {};
                try {
                    const res = await answerItem(item.poi_id, poiData, {
                        language: sharedLang,
                        gender: sharedGender,
                        withVoice: shouldGenAudio,
                        force: curation.force,
                        // The free account's length is the short's, whatever the app asks (BR-MONETIZACAO-092).
                        audioDuration: curation.audioDuration,
                    });
                    results.push({
                        trigger_point_id: item.trigger_point_id,
                        poi_id: item.poi_id,
                        status: "success",
                        data: res,
                    });
                } catch (e) {
                    console.error(`Error processing item ${item.poi_id}:`, e);
                    // Falha tipada entra como CÓDIGO puro, o mesmo que o single
                    // devolve em `error`. Sem isto o item traria
                    // `"GenerationFailure: audio_synthesis_failed"` e o lote
                    // falaria um dialeto do vocabulário do contrato.
                    const failure = asGenerationFailure(e);
                    results.push({
                        trigger_point_id: item.trigger_point_id,
                        poi_id: item.poi_id,
                        status: "error",
                        error: failure ? failure.code : String(e),
                    });
                }
            }

            // 📋 LOG BATCH SUCCESS
            const successCount = results.filter((r) =>
                r.status === "success"
            ).length;
            const failureCount = results.filter((r) =>
                r.status === "error"
            ).length;
            await auditLogger.logPartial(
                req,
                "generate_description",
                "batch",
                `batch_${results.length}_items`,
                successCount,
                failureCount,
                {
                    request_count: results.length,
                    language: (body as BatchRequest).language,
                    duration_ms: Date.now() - startTime,
                },
            );

            recordServed();
            return new Response(
                JSON.stringify({ success: true, batch_results: results }),
                { headers: createSecureHeaders(corsHeaders) },
            );
        } // --- LEGACY PATH (CMS) ---
        else {
            const manual = body as SingleRequest;
            const language = guideSample?.language ?? freeLanguage ?? (manual.language || "pt-br").toLowerCase();
            const gender = manual.gender || "male";

            // Fetch POI Data
            const { data: poiData, error: poiReadError } = await supabaseAdmin.schema("core")
                .from("attractions")
                // ✅ ver o comentário no caminho de batch: o prompt ramifica por
                // entity_kind (poi | event | place).
                .select(ATTRACTION_COLUMNS)
                .eq("id", manual.poi_id)
                .single();
            if (poiReadError) {
                // `.single()` also answers this way for an id that does not exist (no row).
                console.error(`[Gen-Desc::${manual.poi_id}] read of core.attractions failed (${poiReadError.code ?? "unknown"})`);
            }

            let result;
            try {
                result = await answerItem(manual.poi_id, poiData, {
                    language,
                    gender,
                    withVoice: manual.generate_audio !== false,
                    // No CMS context, no forced rewrite, no length and no partner input from an app account, the
                    // guide sample included: a length from the body made a text the voice refuses, after it was
                    // paid, and a context rewrote the narration every tourist hears (`curationAsksOf`).
                    rawContext: curation.rawContext,
                    force: curation.force,
                    audioDuration: curation.audioDuration,
                    partnerInput: curation.partnerInput as PartnerPackInput | undefined,
                });
            } catch (e) {
                if (e instanceof GuideSampleRefusal) {
                    console.log(`[Generate-Description] ⛔ guide sample refused (${e.reason})`);
                    return createGuideSampleRefusedResponse(e.reason, createSecureHeaders(corsHeaders));
                }
                if (claimed && !spent) {
                    await releaseGuideSample(authResult.userId!);
                } else if (claimed) {
                    console.log(`[Generate-Description] guide sample claim kept: the failure came after a paid call`);
                }
                throw e;
            }

            // 📋 LOG SINGLE SUCCESS
            await auditLogger.logSuccess(
                req,
                "generate_description",
                "poi",
                manual.poi_id,
                {
                    language,
                    gender,
                    duration_ms: Date.now() - startTime,
                },
            );

            recordServed();
            return new Response(
                JSON.stringify({ success: true, data: result }),
                { headers: createSecureHeaders(corsHeaders) },
            );
        }
    } catch (e) {
        console.error(`[Generate-Description] Global Error:`, e);

        // 📋 LOG ERROR
        // (o lote nunca chega aqui por falha de item: o laço trata item a item)
        await auditLogger.logFailure(
            req,
            "generate_description",
            "unknown",
            "error",
            String(e),
            {
                error_type: e instanceof Error ? e.name : "unknown",
                duration_ms: Date.now() - startTime,
            },
        );

        // Falha tipada do caminho single → status e código que o app classifica,
        // no vocabulário do gate de produção (`{ error, rule, … }`). O 500 com
        // `String(e)` continua sendo a resposta de tudo o mais: mensagem de
        // exceção não é código, e prometer que é seria pior do que não ter.
        const failure = asGenerationFailure(e);
        if (failure) {
            return createGenerationFailureResponse(
                failure,
                createSecureHeaders(corsHeaders),
            );
        }

        return new Response(JSON.stringify({ error: String(e) }), {
            status: 500,
            headers: createSecureHeaders(corsHeaders),
        });
    }
});
