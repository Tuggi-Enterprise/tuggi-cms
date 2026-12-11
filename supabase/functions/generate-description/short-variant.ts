/**
 * #1378: THE SHORT OF A POI, SERVED OR PRODUCED (BR-CONTEUDO-011, BR-MONETIZACAO-092).
 *
 * The order of reuse is the one of BR-CONTEUDO-011 item 3, for POI P, language L, this voice:
 *   1. the short in L: served (only its voice is made when it has none);
 *   2. a short in another voice of L, or in another language: voiced, or translated and voiced;
 *   3. the facts kept of P: the short is written from them;
 *   4. a long of P, in any language: the short is written from it (the whole catalogue of today is long);
 *   5. nothing: the search runs, its facts are kept, the short is written from them. Only the guide gets here.
 * The POI sheet (`origin: 'sheet'`) goes through 1 to 4 and writes text only; the voice comes with a tap or the guide.
 *
 * The short lives in `core.attraction_free_descriptions` (migration `20261210130000`). Two things the security review
 * of #1377 asked, both here:
 * - `audio_url` keeps the public URL whole, without a query (`storableAudioUrl`): the orphan sweep protects a file by
 *   equality of its path.
 * - a short written from a long keeps the hash of that long (`generation_meta.source_description_hash`). The trigger of
 *   #1377 deletes the shorts of a long whose text changes, but a short written WHILE the long changed is born after
 *   that delete, from the old text. So the hash is checked after the write and again before serving, and a short whose
 *   long moved is discarded.
 */
import { generateAudioWithTTS } from "../_shared/ttsGenerator.ts";
import { translatePoiNameWithUsage, translateWithGeminiWithUsage } from "../_shared/translationUtility.ts";
import { ComposeFailure, retrieveGroundingFacts } from "../_shared/masterPackGenerator.ts";
import { readGroundingFacts, readGroundingMiss, saveGroundingFacts, saveGroundingMiss } from "../_shared/grounding-facts.ts";
import { GenerationFailure, GenerationFailureCode } from "../_shared/generation-failures.ts";
import {
    composeShortNarration,
    mp3DurationSeconds,
    NAME_VARIANT,
    nameAudioPath,
    nameHashOf,
    type NameReason,
    type NarrationOrigin,
    opensWithName,
    type ProductionGuard,
    SHORT_AUDIO_SECONDS,
    SHORT_PROMPT_VERSION,
    SHORT_REWRITE_SHARE,
    shortAudioPath,
    shortMaxChars,
    type ShortSource,
    speaksPastCeiling,
    storableAudioUrl,
} from "../_shared/short-narration.ts";

/** The guard moved to `_shared/short-narration.ts` (#1522), shared with the short of a creator's stop. */
export type { ProductionGuard };

export interface ShortRequest {
    poiId: string;
    language: string;
    gender: "male" | "female";
    withVoice: boolean;
    origin: NarrationOrigin;
    /** The row of `core.attractions` (name, city, state, country, osm_tags, reference_links). */
    poi: Record<string, unknown> | null;
    /** A CMS request may ask for a new short over the one that exists. The app never does. */
    force: boolean;
    movementKind: string | null;
    guard?: ProductionGuard;
    /**
     * #1522, BR-CONTEUDO-011 item 10: creator content. Its short is written from his whole text only (step 4), so the
     * kept facts (step 3) and the search (step 5) are skipped: the short may not say what his text does not.
     */
    fromLongOnly?: boolean;
}

export interface NameAnswer {
    poi_id: string;
    variant: typeof NAME_VARIANT;
    /** The name in the language, the text of what plays. */
    description: string;
    name: string;
    audio_url: string | null;
    reason: NameReason;
    status: "hit" | "generated";
}

export interface ShortAnswer {
    poi_id: string;
    variant: "short";
    description: string;
    audio_url: string | null;
    name: string | null;
    status: "hit" | "generated";
}

interface ShortRow {
    id: string;
    language: string;
    gender: string;
    name: string | null;
    description_text: string;
    audio_url: string | null;
    source_description_id: string | null;
    source_free_description_id: string | null;
    generation_meta: Record<string, unknown> | null;
    generating_since: string | null;
    generating_by: string | null;
}

interface LongRow {
    id: string;
    language: string;
    description: string;
    description_hash: string | null;
    name: string | null;
}

export interface ShortDeps {
    // deno-lint-ignore no-explicit-any
    admin: any;
    geminiKey: string;
    ttsKey: string;
}

const SHORT_COLUMNS =
    "id, language, gender, name, description_text, audio_url, source_description_id, source_free_description_id, generation_meta, generating_since, generating_by";
/** Same as the long: a lock older than this is a dead process, and is taken over. */
const LOCK_MS = 60_000;

/** #1378: how long a search that found no fact is remembered. Older than this, the miss counts as absent. */
const GROUNDING_MISS_TTL_DAYS = 30;
const GROUNDING_MISS_TTL_MS = GROUNDING_MISS_TTL_DAYS * 24 * 60 * 60 * 1000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function unavailable(reason: string): GenerationFailure {
    return new GenerationFailure(GenerationFailureCode.CONTENT_UNAVAILABLE, reason);
}

async function readShorts(deps: ShortDeps, poiId: string): Promise<ShortRow[]> {
    const { data, error } = await deps.admin.schema("core").from("attraction_free_descriptions")
        .select(SHORT_COLUMNS).eq("attraction_id", poiId).limit(40);
    if (error) throw new Error(`short_read_failed: ${error.code ?? "unknown"}`);
    return (data as ShortRow[] | null) ?? [];
}

async function readLongs(deps: ShortDeps, poiId: string): Promise<LongRow[]> {
    const { data, error } = await deps.admin.schema("core").from("attraction_descriptions")
        .select("id, language, description, description_hash, name")
        .eq("attraction_id", poiId).neq("description", "[PROCESSING]").limit(20);
    if (error) throw new Error(`long_read_failed: ${error.code ?? "unknown"}`);
    return ((data as LongRow[] | null) ?? []).filter((r) => typeof r.description === "string" && r.description.trim());
}

/** The hash of the long a short was written from, read now. `null` when that long is gone or mid-generation. */
async function currentLongHash(deps: ShortDeps, longId: string): Promise<string | null> {
    const { data, error } = await deps.admin.schema("core").from("attraction_descriptions")
        .select("description_hash, description").eq("id", longId).maybeSingle();
    if (error) throw new Error(`long_read_failed: ${error.code ?? "unknown"}`);
    const row = data as { description_hash?: string | null; description?: string } | null;
    if (!row || row.description === "[PROCESSING]") return null;
    return row.description_hash ?? null;
}

/**
 * Is this short still the short of the text it came from? A short written from a long must carry the hash of that
 * long as it is now; a translated short is as current as the short it was translated from.
 */
function isCurrent(row: ShortRow, shorts: ShortRow[], longs: LongRow[], depth = 0): boolean {
    if (depth > 4) return false;
    if (row.source_description_id) {
        const long = longs.find((l) => l.id === row.source_description_id);
        const recorded = row.generation_meta?.source_description_hash;
        return !!long && typeof recorded === "string" && recorded === long.description_hash;
    }
    if (row.source_free_description_id) {
        const source = shorts.find((s) => s.id === row.source_free_description_id);
        return !!source && isCurrent(source, shorts, longs, depth + 1);
    }
    return true;
}

async function discard(deps: ShortDeps, row: ShortRow, log: string): Promise<void> {
    // The cascade takes the shorts translated from it; the orphan sweep takes the file.
    const { error } = await deps.admin.schema("core").from("attraction_free_descriptions").delete().eq("id", row.id);
    if (error) console.error(`${log} could not discard a short whose source moved (${error.code ?? "unknown"})`);
    else console.log(`${log} discarded the ${row.language}/${row.gender} short: the long it came from changed`);
}

const lockIsLive = (row: ShortRow) =>
    !!row.generating_since && Date.now() - new Date(row.generating_since).getTime() < LOCK_MS;

const hit = (poiId: string, row: ShortRow): ShortAnswer => ({
    poi_id: poiId,
    variant: "short",
    description: row.description_text,
    audio_url: row.audio_url,
    name: row.name,
    status: "hit",
});

/**
 * #1527, BR-MONETIZACAO-092 item 9.d, BR-B2B-019 item 9: the short of a place whose plan ended is served and never
 * produced here, because its source is the last approved story, which the database replaced by the name at the end of
 * the plan. `null` when there is none in this language and voice (or it has no audio and the voice is asked): every
 * tier then hears the name. The hash check of the POI's short does not apply: the long moved to the name on purpose.
 */
export async function servePlaceShort(
    deps: ShortDeps,
    req: { poiId: string; language: string; gender: string; withVoice: boolean },
): Promise<ShortAnswer | null> {
    const mine = (await readShorts(deps, req.poiId)).find((s) => s.language === req.language && s.gender === req.gender);
    if (!mine || (req.withVoice && !mine.audio_url)) return null;
    console.log(`[Gen-Desc::${req.poiId}][short] place short served (BR-MONETIZACAO-092 9.d)`);
    return hit(req.poiId, mine);
}

/** Voices a text and measures it. Throws `audio_synthesis_failed` when Google does not answer. */
async function speak(deps: ShortDeps, text: string, req: ShortRequest): Promise<{ audio: ArrayBuffer; seconds: number | null }> {
    req.guard?.paying();
    try {
        const audio = await generateAudioWithTTS(text, req.language, req.gender, deps.ttsKey);
        return { audio, seconds: mp3DurationSeconds(audio) };
    } catch (e) {
        console.error(`[Gen-Desc::${req.poiId}][short] TTS failed: ${e instanceof Error ? e.message : String(e)}`);
        throw new GenerationFailure(GenerationFailureCode.AUDIO_SYNTHESIS_FAILED, "tts_failed");
    }
}


async function upload(deps: ShortDeps, req: ShortRequest, audio: ArrayBuffer): Promise<string> {
    const path = shortAudioPath(req.poiId, req.language, req.gender);
    const bucket = deps.admin.storage.from("travel-app-audios");
    const { error } = await bucket.upload(path, audio, { contentType: "audio/mpeg", upsert: true });
    if (error) {
        console.error(`[Gen-Desc::${req.poiId}][short] upload of ${path} failed: ${error.message}`);
        throw new GenerationFailure(GenerationFailureCode.AUDIO_SYNTHESIS_FAILED, "storage_upload_failed");
    }
    return storableAudioUrl(bucket.getPublicUrl(path).data.publicUrl);
}

/** Writes the audio onto the row this request locked, and frees the lock. 0 rows: the row was replaced or discarded. */
async function attachAudio(deps: ShortDeps, rowId: string, lockId: string, audioUrl: string, meta: Record<string, unknown> | null) {
    const { data, error } = await deps.admin.schema("core").from("attraction_free_descriptions")
        .update({ audio_url: audioUrl, generating_since: null, generating_by: null, ...(meta ? { generation_meta: meta } : {}) })
        .eq("id", rowId).eq("generating_by", lockId).select("id");
    if (error) throw new GenerationFailure(GenerationFailureCode.DESCRIPTION_WRITE_FAILED, error.code ?? "short_audio_write_failed");
    if (!data?.length) throw new GenerationFailure(GenerationFailureCode.GENERATION_LOCKED, "short_replaced");
}

async function releaseLock(deps: ShortDeps, rowId: string, lockId: string) {
    await deps.admin.schema("core").from("attraction_free_descriptions")
        .update({ generating_since: null, generating_by: null }).eq("id", rowId).eq("generating_by", lockId);
}

/** Step 1 without a voice: only the TTS, under the row's lock. */
async function voiceStoredShort(deps: ShortDeps, req: ShortRequest, row: ShortRow, log: string): Promise<ShortAnswer> {
    await req.guard?.claim();
    const lockId = crypto.randomUUID();
    const stale = new Date(Date.now() - LOCK_MS).toISOString();
    const { data: locked, error } = await deps.admin.schema("core").from("attraction_free_descriptions")
        .update({ generating_since: new Date().toISOString(), generating_by: lockId })
        .eq("id", row.id).or(`generating_since.is.null,generating_since.lt.${stale}`).select("id");
    if (error) throw new GenerationFailure(GenerationFailureCode.DESCRIPTION_WRITE_FAILED, error.code ?? "short_lock_failed");
    if (!locked?.length) throw new GenerationFailure(GenerationFailureCode.GENERATION_LOCKED);
    let spoken: { audio: ArrayBuffer; seconds: number | null };
    try {
        spoken = await speak(deps, row.description_text, req);
    } catch (e) {
        await releaseLock(deps, row.id, lockId);
        throw e;
    }
    if (speaksPastCeiling(spoken.seconds)) {
        // BR-CONTEUDO-011 item 7.a: the stored text speaks past the ceiling. It is not published; the next request
        // writes it again from the facts or the long.
        console.warn(`${log} stored short speaks ${spoken.seconds?.toFixed(1)} s, over ${SHORT_AUDIO_SECONDS.ceiling} s: discarded`);
        await discard(deps, row, log);
        throw unavailable("short_too_long");
    }
    let audioUrl: string;
    try {
        audioUrl = await upload(deps, req, spoken.audio);
        await attachAudio(deps, row.id, lockId, audioUrl, { ...(row.generation_meta ?? {}), audio_seconds: spoken.seconds });
    } catch (e) {
        await releaseLock(deps, row.id, lockId);
        throw e;
    }
    console.log(`${log} voice added to the stored short (${spoken.seconds?.toFixed(1)} s)`);
    return { ...hit(req.poiId, row), audio_url: audioUrl, status: "generated" };
}

interface Plan {
    kind: "short_voice" | "short_translation" | "short_from_facts" | "short_from_full";
    text?: string;
    from?: ShortRow;
    source?: ShortSource;
    long?: LongRow;
    searched?: boolean;
}

function pickLong(longs: LongRow[], language: string): LongRow | undefined {
    return longs.find((l) => l.language === language) ?? longs.find((l) => l.language === "pt-br") ?? longs[0];
}

/**
 * Serves or produces the short of one POI (see the top of this file). Throws `GenerationFailure` with a code the app
 * classifies: `content_unavailable` (nothing to serve and nothing it may produce from), `generation_limit_reached`
 * (from the guard), `audio_synthesis_failed`, `generation_locked`.
 */
export async function serveOrProduceShort(deps: ShortDeps, req: ShortRequest): Promise<ShortAnswer> {
    const log = `[Gen-Desc::${req.poiId}][short]`;
    // #1378 security review: no row of `core.attractions` means nothing exists to serve and nothing produced could be
    // kept (the shorts and the facts point at that table), so step 5 would pay its search again on every request.
    if (!req.poi?.id) {
        console.log(`${log} no readable row of the POI: nothing served or produced`);
        throw unavailable("poi_not_found");
    }
    const poiName = typeof req.poi.name === "string" && req.poi.name ? req.poi.name : "Unknown Point";

    let shorts = await readShorts(deps, req.poiId);
    const longs = await readLongs(deps, req.poiId);

    // Shorts whose long moved are discarded before anything is reused from them.
    for (const row of shorts) {
        if (!isCurrent(row, shorts, longs) && !row.source_free_description_id) await discard(deps, row, log);
    }
    shorts = shorts.filter((row) => isCurrent(row, shorts, longs));

    // 1. The short in L, in this voice.
    let mine = shorts.find((s) => s.language === req.language && s.gender === req.gender);
    for (let waited = 0; mine && !req.force && req.withVoice && !mine.audio_url && lockIsLive(mine) && waited < 15; waited++) {
        await sleep(1000);
        mine = (await readShorts(deps, req.poiId)).find((s) => s.language === req.language && s.gender === req.gender);
    }
    if (mine && !req.force) {
        if (!req.withVoice || mine.audio_url) {
            console.log(`${log} step 1: short in ${req.language} served`);
            return hit(req.poiId, mine);
        }
        return await voiceStoredShort(deps, req, mine, log);
    }

    // 2 to 5: decide where the text comes from before anything is claimed or paid.
    let plan: Plan | null = null;
    if (!req.force) {
        const otherVoice = shorts.find((s) => s.language === req.language && s.gender !== req.gender);
        const otherLanguage = shorts.find((s) => s.language === "pt-br" && s.language !== req.language) ??
            shorts.find((s) => s.language !== req.language);
        if (otherVoice) plan = { kind: "short_voice", text: otherVoice.description_text, from: otherVoice };
        else if (otherLanguage) plan = { kind: "short_translation", from: otherLanguage };
    }
    if (!plan) {
        const facts = req.fromLongOnly ? null : await readGroundingFacts(deps.admin, req.poiId, log);
        const long = pickLong(longs, req.language);
        if (facts?.facts_text?.trim()) plan = { kind: "short_from_facts", source: { facts: facts.facts_text } };
        else if (long) {
            plan = { kind: "short_from_full", source: { narration: long.description, language: long.language }, long };
        } else if (req.origin === "guide" && !req.fromLongOnly) {
            // #1378: a miss still fresh answers without the search and without a slot. Facts and text above win it.
            const missedAt = await readGroundingMiss(deps.admin, req.poiId, log);
            const missedMs = missedAt ? new Date(missedAt).getTime() : NaN;
            if (Number.isFinite(missedMs) && Date.now() - missedMs < GROUNDING_MISS_TTL_MS) {
                console.log(`${log} step 5: the search found nothing on ${missedAt}, not repeated`);
                throw unavailable("no_facts");
            }
            plan = { kind: "short_from_facts", searched: true };
        }
    }
    if (!plan) {
        console.log(`${log} nothing to write a short from (origin=${req.origin}, long only=${req.fromLongOnly === true})`);
        throw unavailable("nothing_to_write_from");
    }

    // From here this request produces: one slot of the account's day (BR-CONTEUDO-010), before the first paid call.
    await req.guard?.claim();

    const meta: Record<string, unknown> = {
        kind: plan.kind,
        origin: req.origin,
        ...(req.movementKind ? { movement_kind: req.movementKind } : {}),
    };

    if (plan.searched) {
        req.guard?.paying();
        const found = await retrieveGroundingFacts(
            poiName,
            [req.poi?.city ?? (req.poi?.osm_tags as Record<string, unknown> | undefined)?.["addr:city"], req.poi?.state, req.poi?.country]
                .filter(Boolean).join(", ") || "an unknown location",
            "App Batch Generation",
            deps.geminiKey,
            [],
            Array.isArray(req.poi?.reference_links) ? req.poi!.reference_links as string[] : [],
            { kind: "poi" },
        );
        meta.search_queries = found.searchQueryCount;
        meta.retrieve_usage = found.usage;
        if (!found.facts) {
            // Clean and empty is remembered; a model that failed or was refused (`attempts`) is not a miss.
            if (found.attempts.length === 0) await saveGroundingMiss(deps.admin, req.poiId, log);
            // A short without a fact of the place is not published (BR-CONTEUDO-011 item 7.c); SAFE MODE has none.
            console.log(`${log} step 5: the search found nothing usable, no short`);
            throw unavailable("no_facts");
        }
        await saveGroundingFacts(deps.admin, req.poiId, {
            facts_text: found.facts,
            sources: found.sources,
            model: found.modelVersion || found.modelUsed || null,
        }, log);
        plan.source = { facts: found.facts };
    }

    // The name the short opens with, in L.
    let name: string | null = plan.from?.language === req.language ? plan.from.name : null;
    name ??= longs.find((l) => l.language === req.language)?.name ?? null;
    if (!name && poiName !== "Unknown Point") {
        try {
            req.guard?.paying();
            name = (await translatePoiNameWithUsage(poiName, req.language, deps.geminiKey)).text || null;
        } catch (e) {
            console.warn(`${log} name translation skipped: ${e instanceof Error ? e.message : String(e)}`);
        }
    }
    const opener = name ?? poiName;

    // The text, and its check (BR-CONTEUDO-011 item 7.b). One rewrite in all, shared with 7.a below.
    let rewritesLeft = 1;
    let maxChars = shortMaxChars(req.language);
    const write = async (): Promise<string> => {
        if (plan!.kind === "short_voice") return plan!.text!;
        if (plan!.kind === "short_translation") {
            req.guard?.paying();
            const { text } = await translateWithGeminiWithUsage(plan!.from!.description_text, req.language, deps.geminiKey);
            meta.source_language = plan!.from!.language;
            return text;
        }
        for (;;) {
            req.guard?.paying();
            let composed;
            try {
                composed = await composeShortNarration(opener, req.language, deps.geminiKey, plan!.source!, maxChars);
            } catch (e) {
                if (e instanceof ComposeFailure) throw unavailable("compose_failed");
                throw e;
            }
            meta.prompt_version = SHORT_PROMPT_VERSION;
            meta.compose_model = composed.model;
            meta.served_by = { compose: composed.modelVersion, via: composed.via };
            meta.compose_usage = composed.usage;
            if (opensWithName(composed.description, [opener, poiName])) return composed.description;
            console.warn(`${log} the short does not open with the name of the place (BR-CONTEUDO-011 item 7.b)`);
            if (rewritesLeft-- <= 0) throw unavailable("short_rejected");
        }
    };

    let text = await write();
    const lockId = crypto.randomUUID();
    const sourceIds = plan.kind === "short_from_full"
        ? { source_description_id: plan.long!.id, source_free_description_id: null }
        : plan.from
        ? { source_description_id: null, source_free_description_id: plan.from.id }
        : { source_description_id: null, source_free_description_id: null };
    if (plan.kind === "short_from_full") {
        meta.source_language = plan.long!.language;
        meta.source_description_hash = plan.long!.description_hash;
    }
    // A short voiced or translated from another short inherits the long it traces back to.
    if (plan.from?.generation_meta?.source_description_hash) {
        meta.source_description_hash = plan.from.generation_meta.source_description_hash;
    }

    const { data: written, error: writeError } = await deps.admin.schema("core").from("attraction_free_descriptions")
        .upsert({
            attraction_id: req.poiId,
            language: req.language,
            gender: req.gender,
            name,
            description_text: text,
            audio_url: null,
            ...sourceIds,
            generation_meta: meta,
            generating_since: req.withVoice ? new Date().toISOString() : null,
            generating_by: req.withVoice ? lockId : null,
        }, { onConflict: "attraction_id,language,gender" })
        .select(SHORT_COLUMNS).single();
    if (writeError || !written) {
        console.error(`${log} the short was not written (${writeError?.code ?? "no row"})`);
        throw new GenerationFailure(GenerationFailureCode.DESCRIPTION_WRITE_FAILED, writeError?.code ?? "no_row_returned");
    }
    const row = written as ShortRow;

    // The security note of #1377: a long that changed while this short was written leaves it on the old text.
    if (plan.kind === "short_from_full" && (await currentLongHash(deps, plan.long!.id)) !== plan.long!.description_hash) {
        await discard(deps, row, log);
        throw new GenerationFailure(GenerationFailureCode.GENERATION_LOCKED, "source_changed");
    }

    if (!req.withVoice) {
        console.log(`${log} ${plan.kind}: text written, no voice (origin=${req.origin})`);
        return { poi_id: req.poiId, variant: "short", description: text, audio_url: null, name, status: "generated" };
    }

    let spoken: { audio: ArrayBuffer; seconds: number | null };
    let audioUrl: string;
    try {
        spoken = await speak(deps, text, req);
        while (speaksPastCeiling(spoken.seconds)) {
            console.warn(`${log} the short speaks ${spoken.seconds?.toFixed(1)} s, over ${SHORT_AUDIO_SECONDS.ceiling} s (BR-CONTEUDO-011 item 7.a)`);
            const composed = plan.kind === "short_from_facts" || plan.kind === "short_from_full";
            if (!composed || rewritesLeft-- <= 0) {
                await discard(deps, row, log);
                throw unavailable("short_too_long");
            }
            maxChars = Math.floor(maxChars * SHORT_REWRITE_SHARE);
            text = await write();
            meta.rewritten = true;
            const { error } = await deps.admin.schema("core").from("attraction_free_descriptions")
                .update({ description_text: text, generation_meta: meta }).eq("id", row.id).eq("generating_by", lockId);
            if (error) throw new GenerationFailure(GenerationFailureCode.DESCRIPTION_WRITE_FAILED, error.code ?? "short_rewrite_failed");
            spoken = await speak(deps, text, req);
        }
        audioUrl = await upload(deps, req, spoken.audio);
        meta.audio_seconds = spoken.seconds;
        await attachAudio(deps, row.id, lockId, audioUrl, meta);
    } catch (e) {
        await releaseLock(deps, row.id, lockId);
        throw e;
    }
    console.log(`${log} ${plan.kind}: short published (${spoken.seconds?.toFixed(1)} s, ${text.length} chars)`);
    return { poi_id: req.poiId, variant: "short", description: text, audio_url: audioUrl, name, status: "generated" };
}

export interface NameRequest {
    poiId: string;
    language: string;
    gender: "male" | "female";
    withVoice: boolean;
    /** The row of `core.attractions`; its `name` is what is spoken and what the file is keyed by. */
    poi: Record<string, unknown> | null;
    reason: NameReason;
    guard?: ProductionGuard;
}

/**
 * Link ii of BR-MONETIZACAO-092 alínea 9.f (#1522, #1523): the name of the point, spoken like the name of a Presença
 * (BR-B2B-044 item 2), for the free account where every link before it gives nothing. The invite that follows it is
 * the app's (words of the `copy`, form of the `design`); the server says only that it is this link.
 *
 * The audio is kept at `nameAudioPath`, one file per POI, language, voice and name, and served by the path alone: no
 * row of the database names it. Serving takes no slot. Producing takes the item's slot (BR-CONTEUDO-010) before the
 * name is translated and voiced. Without a voice asked (the sheet), only the text, and nothing is paid. With no audio
 * ready and none that can be made, it throws, and the app has the outcome of a point without audio (BR-AUDIO-032
 * item 5), which tries again.
 */
export async function serveOrProduceName(deps: ShortDeps, req: NameRequest): Promise<NameAnswer> {
    const log = `[Gen-Desc::${req.poiId}][name]`;
    const poiName = typeof req.poi?.name === "string" ? req.poi.name.trim() : "";
    if (!req.poi?.id || !poiName) {
        console.log(`${log} no readable name of the POI: nothing to speak`);
        throw unavailable("poi_without_name");
    }
    const known = (await readLongs(deps, req.poiId)).find((l) => l.language === req.language)?.name?.trim() || null;
    const answer = (name: string, audioUrl: string | null, status: "hit" | "generated"): NameAnswer => ({
        poi_id: req.poiId,
        variant: NAME_VARIANT,
        description: name,
        name,
        audio_url: audioUrl,
        reason: req.reason,
        status,
    });
    if (!req.withVoice) {
        console.log(`${log} the name, text only (${req.reason})`);
        return answer(known ?? poiName, null, "hit");
    }

    const path = nameAudioPath(req.poiId, req.language, req.gender, await nameHashOf(poiName));
    const folder = path.slice(0, path.lastIndexOf("/"));
    const file = path.slice(path.lastIndexOf("/") + 1);
    const bucket = deps.admin.storage.from("travel-app-audios");
    const { data: listed, error: listError } = await bucket.list(folder, { search: file });
    if (listError) throw new Error(`name_audio_read_failed: ${listError.message ?? "unknown"}`);
    const publicUrl = storableAudioUrl(bucket.getPublicUrl(path).data.publicUrl);
    if (Array.isArray(listed) && listed.some((o: { name?: unknown }) => o?.name === file)) {
        console.log(`${log} the name audio served (${req.reason})`);
        return answer(known ?? poiName, publicUrl, "hit");
    }

    await req.guard?.claim();
    let name = known;
    if (!name && req.language !== "pt-br") {
        try {
            req.guard?.paying();
            name = (await translatePoiNameWithUsage(poiName, req.language, deps.geminiKey)).text?.trim() || null;
        } catch (e) {
            console.warn(`${log} name translation skipped: ${e instanceof Error ? e.message : String(e)}`);
        }
    }
    name ??= poiName;
    let audio: ArrayBuffer;
    try {
        req.guard?.paying();
        audio = await generateAudioWithTTS(name, req.language, req.gender, deps.ttsKey);
    } catch (e) {
        console.error(`${log} TTS failed: ${e instanceof Error ? e.message : String(e)}`);
        throw new GenerationFailure(GenerationFailureCode.AUDIO_SYNTHESIS_FAILED, "tts_failed");
    }
    const { error: uploadError } = await bucket.upload(path, audio, { contentType: "audio/mpeg", upsert: true });
    if (uploadError) {
        console.error(`${log} upload of ${path} failed: ${uploadError.message}`);
        throw new GenerationFailure(GenerationFailureCode.AUDIO_SYNTHESIS_FAILED, "storage_upload_failed");
    }
    console.log(`${log} the name audio produced (${req.reason})`);
    return answer(name, publicUrl, "generated");
}
