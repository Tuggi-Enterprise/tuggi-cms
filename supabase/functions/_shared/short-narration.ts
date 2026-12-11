/**
 * THE SHORT VERSION OF A POI (#1378): what the free account hears with `content.free_short_audio` on.
 *
 * BR-CONTEUDO-011 item 2: 10 to 12 s, never more than 15, opening with the name of the place. The side it stands on is
 * said by the app at play time (`directionCalculationService`), never written here: one short serves every tourist,
 * whatever way each one is passing. Item 6: the voice is the same as the long's. Item 7: a short that runs past 15 s
 * is written once more and, past it again, not published; a short that does not open with the name is not published.
 * The rest of item 7 (a fact beyond name, category and position) is asked of the model; nothing here can check it
 * without a second model, which item 7 rules out.
 *
 * This module decides and writes; the database is the caller's (`generate-description/short-variant.ts`).
 */
import { getLanguageName } from './translationUtility.ts';
import {
    buildThinkingConfig,
    callGemini,
    charsPerSecondFor,
    COMPOSE_MODELS,
    ComposeFailure,
    type GeminiUsage,
    isRefusalText,
    NARRATION_GUARDRAILS,
    parseNarrationOutput,
} from './masterPackGenerator.ts';
import type { GeminiVia } from './geminiTransport.ts';

/** BR-CONTEUDO-011 item 2, BR-MONETIZACAO-092 item 1: the length of the short, in seconds of speech. */
export const SHORT_AUDIO_SECONDS = { target: 11, max: 12, ceiling: 15 } as const;

/** BR-CONTEUDO-011 item 7.a: does an audio of this length run past the ceiling? An unmeasured MP3 does not. */
export const speaksPastCeiling = (seconds: number | null): boolean => seconds !== null && seconds > SHORT_AUDIO_SECONDS.ceiling;

/** BR-CONTEUDO-011 item 7.a: the one rewrite after an audio past the ceiling asks for this share of the characters. */
export const SHORT_REWRITE_SHARE = 0.75;

/**
 * What a production on behalf of an app account hooks into (#1378; the long's `processPOIItem`, the POI's short and,
 * since #1522, the short of a creator's stop). `claim` runs once, after every way of serving what exists and before
 * the first paid call: the generation slot (BR-CONTEUDO-010) and, on a guide sample, its once. It throws to stop, and
 * nothing is paid. `paying` runs immediately before each paid call.
 */
export interface ProductionGuard {
    claim(): Promise<void>;
    paying(): void;
}

/**
 * The guard of one item that may try two links of the chain of BR-MONETIZACAO-092 9.f (the short, then the name): one
 * slot of the day for the item, never two. A claim that failed fails again the same way, so a day already full still
 * serves the name audio that exists and produces nothing.
 */
export function onceGuard(guard: ProductionGuard | undefined): ProductionGuard | undefined {
    if (!guard) return undefined;
    let claimed: Promise<void> | null = null;
    return { claim: () => (claimed ??= guard.claim()), paying: () => guard.paying() };
}

/** Recorded in `generation_meta.prompt_version` of every short written from facts or from a long. */
export const SHORT_PROMPT_VERSION = 'short-1378';

/** The character wall of the short in a language: the most seconds it may take, at that script's speech rate. */
export const shortMaxChars = (language: string): number =>
    Math.floor(SHORT_AUDIO_SECONDS.max * charsPerSecondFor(language));

/** BR-MONETIZACAO-092 item 5: the languages the free account hears, in the code `core.attraction_descriptions` uses. */
const FREE_LANGUAGES: Record<string, string> = { pt: 'pt-br', en: 'en', es: 'es', fr: 'fr', it: 'it' };

/** The languages `freeLanguageOf` answers. */
export const FREE_LANGUAGE_CODES: ReadonlyArray<string> = Object.values(FREE_LANGUAGES);

/**
 * The language of the free account: the device's when it is pt, en, es, fr or it, English otherwise (BR-MONETIZACAO-092
 * item 5). Only the primary subtag counts (`pt-PT` and `pt-BR` are both `pt-br`, `fr-CA` is `fr`). Without
 * `device_language`, the `language` of the request is read the same way.
 */
export function freeLanguageOf(deviceLanguage: unknown, requestLanguage: unknown): string {
    const asked = typeof deviceLanguage === 'string' && deviceLanguage.trim()
        ? deviceLanguage
        : typeof requestLanguage === 'string' ? requestLanguage : '';
    const primary = asked.trim().toLowerCase().split(/[-_]/)[0];
    return FREE_LANGUAGES[primary] ?? 'en';
}

/** Where the request came from (launch interface, section 2). Absent reads as the guide, the only one that searches. */
export type NarrationOrigin = 'guide' | 'sheet' | 'tap';

export function originOf(value: unknown): NarrationOrigin {
    return value === 'sheet' || value === 'tap' ? value : 'guide';
}

/** The columns of `core.attractions` that decide the version of a POI and the kind of its content. */
export interface VersionFacts {
    partner_client_id?: unknown;
    entity_kind?: unknown;
    source_annotation_id?: unknown;
}

/**
 * BR-CONTEUDO-011 item 4 (amended on 2026-12-10, #1520): an event and an establishment with an active plan have one
 * version, the long, for everyone. Decided here, from the POI, and never by the app.
 *
 * "Active plan" is read as `partner_client_id`: the database already leaves a place whose plan ended with its name only
 * (`partner.place_suspend_paid_content`, BR-B2B-019), so the long that exists is what its plan allows. The POI born of a
 * route annotation left this predicate: it is creator content, with two variants (item 10.b).
 */
export function isSingleVersion(poi: VersionFacts | null | undefined): boolean {
    return !!poi?.partner_client_id || poi?.entity_kind === 'event';
}

/**
 * The kind of content of a POI, outside a followed route (BR-CONTEUDO-011 item 10, BR-MONETIZACAO-092 item 9):
 * - `single`: item 4 above, the long for everyone (9.a for the place with a plan);
 * - `place`: an establishment without a partner. Its short (9.c for a creator's place, 9.d for a place that stopped
 *   paying) has no card yet, so it answers what it answered before #1522: the long that exists;
 * - `creator`: a POI born of a creator's annotation, read by its origin even after another text replaced his (10.b);
 * - `tuggi`: everything else, a point of the Tuggi catalogue.
 */
export type ContentKind = 'single' | 'place' | 'creator' | 'tuggi';

/** A place: an establishment, with or without a partner (#1527). */
export function isPlace(poi: VersionFacts | null | undefined): boolean {
    return !!poi?.partner_client_id || poi?.entity_kind === 'place';
}

/**
 * What every tier gets of a place of the portal, with the places' switch on (#1527):
 * - plan in force: the story whole (BR-MONETIZACAO-092 9.a);
 * - plan ended, after the Experiência, with the terms that license it: the short of the last approved story, for
 *   every tier (9.d, BR-B2B-019 item 9);
 * - otherwise (a Presença never published, terms not accepted): the name (BR-B2B-016 item 1).
 * A short that is not there falls to the name too (9.c of BR-B2B-019); the caller does that.
 */
export type PlaceStory = 'full' | 'short' | 'name';

export function placeStoryOf(standing: { planInForce: boolean; hadExperience: boolean; shortTermsAccepted: boolean }): PlaceStory {
    if (standing.planInForce) return 'full';
    return standing.hadExperience && standing.shortTermsAccepted ? 'short' : 'name';
}

export function contentKindOf(poi: VersionFacts | null | undefined): ContentKind {
    if (isSingleVersion(poi)) return 'single';
    if (poi?.entity_kind === 'place') return 'place';
    if (poi?.source_annotation_id) return 'creator';
    return 'tuggi';
}

/**
 * BR-CONTEUDO-011 item 10.g: creator content sent before this instant has no short (its licence does not say "edit",
 * and summing up is editing); for the free account it behaves as the creators' switch off. The date is not in the
 * database, so this is its only owner. Midnight in Brasília, the time zone of the decision.
 */
export const CREATOR_SHORT_LICENSED_FROM = '2026-12-08T00:00:00-03:00';

/** Was this creator content sent on or after the licence that allows its short? Unknown or unreadable: no. */
export function creatorShortLicensed(sentAt: unknown): boolean {
    if (typeof sentAt !== 'string' || !sentAt) return false;
    const sent = Date.parse(sentAt);
    return Number.isFinite(sent) && sent >= Date.parse(CREATOR_SHORT_LICENSED_FROM);
}

/** Why the stop mode answers no variant: nothing on `stop_closed`, the POI's own narration on `play_poi_narration`. */
export type NoVariantReason = 'stop_closed' | 'play_poi_narration';

/**
 * BR-MONETIZACAO-092 alínea 9.f, link ii ("tocar algo sempre vence o silêncio", #1522 and #1523): where the free
 * account would get nothing, it hears the name of the point followed by the invite to the whole version. Why it got
 * there, for the log and the app's analytics; the app plays the same thing for every reason.
 * - `premium_only`: BR-MONETIZACAO-093 item 3, never the short;
 * - `creator_switch_off`: creator content with the creators' switch off (9.e, BR-CONTEUDO-011 10.d);
 * - `creator_licence_predates_short`: creator content older than the licence of its short (BR-CONTEUDO-011 10.g);
 * - `short_unavailable`: the short could not be served nor produced (refused, too long, no facts, a failure).
 * Every one of them is a point where whoever pays hears more, so the name always carries the invite.
 */
export type NameReason = 'premium_only' | 'creator_switch_off' | 'creator_licence_predates_short' | 'short_unavailable' | 'single_version_unavailable';

/** The answer of link ii (contract `docs/contracts/edge-functions.md`, section 9). The app compares this string. */
export const NAME_VARIANT = 'name';

/**
 * The stop mode's answer that tells the app to play what the stop plays outside the route, through
 * `generate-description` (contract `docs/contracts/edge-functions.md` section 8). The app compares this exact string.
 */
export const PLAY_POI_NARRATION = 'play_poi_narration';

export type VariantDecision =
    | { variant: 'full' }
    | { variant: 'short' }
    | { variant: null; reason: NoVariantReason }
    | { variant: typeof NAME_VARIANT; reason: NameReason };

const creatorShortOrName = (switchOn: boolean, licensed: boolean): VariantDecision =>
    !switchOn
        ? { variant: NAME_VARIANT, reason: 'creator_switch_off' }
        : !licensed
        ? { variant: NAME_VARIANT, reason: 'creator_licence_predates_short' }
        : { variant: 'short' };

/**
 * What the free account gets on a POI outside a followed route, with `content.free_short_audio` on (the free account
 * has no guide without it, BR-MONETIZACAO-092 item 1). BR-MONETIZACAO-092 item 9: a, the place with a plan, the long
 * whatever the switches; b, a point of the Tuggi, the short (this switch); c, what only the creator brought, the short by
 * the creators' switch; e and f, that switch off, the next link of the chain (the long never takes its place). Creator
 * content is not a point of the Tuggi, so link i (the Tuggi's short) does not exist for it and it goes to link ii, the
 * name with the invite; so does `premium_only` (BR-MONETIZACAO-093 item 3). `audience` is the outcome of
 * `freeOutcomeOf`. A short decided here that then fails to come is the caller's to turn into link ii.
 */
export function freeVariantOutsideRoute(input: {
    kind: ContentKind;
    audience: 'short' | 'full' | 'premium_only';
    creatorSwitchOn: boolean;
    creatorLicensed: boolean;
}): VariantDecision {
    if (input.audience === 'premium_only') return { variant: NAME_VARIANT, reason: 'premium_only' };
    if (input.audience === 'full' || input.kind === 'single' || input.kind === 'place') return { variant: 'full' };
    if (input.kind === 'creator') return creatorShortOrName(input.creatorSwitchOn, input.creatorLicensed);
    return { variant: 'short' };
}

/**
 * The size of the sample of a creator's route (BR-ROTA-009 item 7.g.iii): `creator_route_full_stops` of
 * `drive.content_config()`, `content.creator_route_full_stops` in `drive.reward_settings`. The code holds no second
 * value: anything but a whole number from zero up is unreadable, and the caller refuses to decide.
 */
export function sampleSizeOf(value: unknown): number | null {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

/**
 * What a stop of a creator's route plays for whoever follows it (BR-ROTA-009 item 7.g; 8.f for the closed stop).
 * `creatorPosition` is the place of the stop among the stops with the creator's text, in the order of the version on
 * the air, from 0 (7.g.v: the position counts, not what was heard); `null` when the stop has none of his text.
 * - closed: nothing, for every tier (8.f);
 * - no creator text: what plays outside the route (7.g.i), so the app asks the POI's own narration
 *   (`play_poi_narration`, through `generate-description`);
 * - whoever pays: the creator's text whole (7.g.ii);
 * - the free account, the first N stops with his text: whole, whatever the creators' switch (7.g.iii);
 * - after them, on a place with a plan: the place's own story whole, which is the POI's narration (7.g.iv);
 * - after them, elsewhere: the creator's short by the creators' switch (7.g.iii, 10.g). Where that short cannot be
 *   given (the switch off, a licence older than the short), the stop plays what it plays outside the route, never
 *   silence (operator, 2026-12-10, #1522): `play_poi_narration`, the same answer as a stop without creator text.
 */
export function stopVariantOf(input: {
    entitled: boolean;
    closed: boolean;
    creatorPosition: number | null;
    sampleSize: number;
    partnerPlace: boolean;
    creatorSwitchOn: boolean;
    creatorLicensed: boolean;
}): VariantDecision {
    if (input.closed) return { variant: null, reason: 'stop_closed' };
    if (input.creatorPosition === null) return { variant: null, reason: PLAY_POI_NARRATION };
    if (input.entitled || input.creatorPosition < input.sampleSize) return { variant: 'full' };
    if (input.partnerPlace) return { variant: null, reason: PLAY_POI_NARRATION };
    return input.creatorSwitchOn && input.creatorLicensed ? { variant: 'short' } : { variant: null, reason: PLAY_POI_NARRATION };
}

/**
 * What the free account gets on a POI given its audience (BR-MONETIZACAO-093, read only with `content.poi_audience`
 * on): `premium_only` without a sponsorship in force gets nothing; a sponsorship in force decides by its `free_hears`;
 * everything else, the short.
 */
export function freeOutcomeOf(
    audience: unknown,
    sponsorshipFreeHears: unknown,
    audienceSwitchOn: boolean,
): 'short' | 'full' | 'premium_only' {
    if (!audienceSwitchOn || audience === 'all' || !audience) return 'short';
    if (sponsorshipFreeHears === 'full' || sponsorshipFreeHears === 'short') return sponsorshipFreeHears;
    return audience === 'premium_only' ? 'premium_only' : 'short';
}

const fold = (text: string): string =>
    text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** BR-CONTEUDO-011 item 7.b: does the text open with one of the names of the place? Accents, case and punctuation aside. */
export function opensWithName(text: string, names: (string | null | undefined)[]): boolean {
    const head = fold(text);
    return names.some((name) => {
        const n = name ? fold(name) : '';
        return n.length > 0 && (head === n || head.startsWith(`${n} `));
    });
}

const V1_L3_KBPS = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const V2_L3_KBPS = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const SAMPLE_RATES = [44100, 48000, 32000];

/**
 * Seconds of an MP3, summed frame by frame (MPEG 1, 2 and 2.5, Layer III), after an ID3v2 tag if there is one.
 * Google's MP3 is constant bitrate today, but summing frames does not depend on it. `null` when no frame is found.
 */
export function mp3DurationSeconds(audio: ArrayBuffer | Uint8Array): number | null {
    const b = audio instanceof Uint8Array ? audio : new Uint8Array(audio);
    let i = 0;
    if (b.length >= 10 && b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) {
        i = 10 + ((b[6] & 0x7f) << 21 | (b[7] & 0x7f) << 14 | (b[8] & 0x7f) << 7 | (b[9] & 0x7f));
    }
    let seconds = 0;
    let frames = 0;
    while (i + 4 <= b.length) {
        if (b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) { i++; continue; }
        const version = (b[i + 1] >> 3) & 3; // 0: MPEG 2.5, 1: reserved, 2: MPEG 2, 3: MPEG 1
        const layer = (b[i + 1] >> 1) & 3; // 1: Layer III
        const bitrateIndex = b[i + 2] >> 4;
        const rateIndex = (b[i + 2] >> 2) & 3;
        const padding = (b[i + 2] >> 1) & 1;
        if (version === 1 || layer !== 1 || bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) { i++; continue; }
        const kbps = (version === 3 ? V1_L3_KBPS : V2_L3_KBPS)[bitrateIndex];
        const sampleRate = SAMPLE_RATES[rateIndex] / (version === 3 ? 1 : version === 2 ? 2 : 4);
        const samples = version === 3 ? 1152 : 576;
        const length = Math.floor((samples / 8) * kbps * 1000 / sampleRate) + padding;
        if (length < 4) { i++; continue; }
        seconds += samples / sampleRate;
        frames++;
        i += length;
    }
    return frames > 0 ? seconds : null;
}

/**
 * Which failures of the short fall to link ii of BR-MONETIZACAO-092 9.f, the name with the invite: the short that is
 * not there and cannot be written (`content_unavailable`, except a POI without a row), the voice that failed, and the
 * day already full (the name audio that exists is still served; producing it fails the same way). A lock held by
 * another request, or a long that changed meanwhile (`generation_locked`), is retried by the app and stays as it is.
 */
export function shortFailureFallsToName(failure: { code?: unknown; reason?: unknown } | null | undefined): boolean {
    if (!failure) return false;
    if (failure.code === 'content_unavailable') return failure.reason !== 'poi_not_found';
    return failure.code === 'audio_synthesis_failed' || failure.code === 'generation_limit_reached';
}

/**
 * The object the name of a POI is spoken at, for link ii of BR-MONETIZACAO-092 9.f. The last part is the hash of the
 * name in `core.attractions` (`nameHashOf`): a POI renamed by the curator gets a new file instead of the old name. The
 * prefix `name_audio/` is outside the orphan sweep (`core.find_orphan_audio_paths` reads `audio/`, `master_audio/` and
 * `short_audio/`), because no row names this file: the path itself is the key.
 */
export const nameAudioPath = (poiId: string, language: string, gender: string, nameHash: string): string =>
    `name_audio/${poiId}/${poiId}-${language}-${gender}-${nameHash}.mp3`;

/** The first 12 hex digits of the SHA-256 of a name, folded to NFC so the same name always gives the same file. */
export async function nameHashOf(name: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(name.normalize('NFC')));
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 12);
}

/** The object the short's audio is stored at. Under `short_audio/`, which the orphan sweep knows (#1377). */
export const shortAudioPath = (poiId: string, language: string, gender: string): string =>
    `short_audio/${poiId}/${poiId}-${language}-${gender}.mp3`;

/**
 * The URL kept in `audio_url`: the public URL whole, without a query. `core.find_orphan_audio_paths` protects an object
 * by equality of its path, so a `?` (a signed URL, a cache buster) would leave the file orphan and swept.
 */
export const storableAudioUrl = (publicUrl: string): string => publicUrl.split('?')[0];

const sumUsage = (acc: GeminiUsage | null, u: GeminiUsage | undefined, model: string): GeminiUsage => ({
    input_tokens: (acc?.input_tokens ?? 0) + (u?.input_tokens ?? 0),
    output_tokens: (acc?.output_tokens ?? 0) + (u?.output_tokens ?? 0),
    thinking_tokens: (acc?.thinking_tokens ?? 0) + (u?.thinking_tokens ?? 0),
    model,
});

/** What the short is written from: the kept facts of the POI (steps 3 and 5) or a long, in any language (step 4). */
export type ShortSource = { facts: string } | { narration: string; language: string };

export interface ShortComposeResult {
    description: string;
    usage: GeminiUsage | null;
    model: string;
    modelVersion: string | null;
    via: GeminiVia | null;
}

/**
 * Writes the short in `language` from `source`, opening with `name`. `maxChars` is the wall (a rewrite after audio that
 * ran too long asks for less). Throws `ComposeFailure` when no model writes it.
 */
export async function composeShortNarration(
    name: string,
    language: string,
    apiKey: string,
    source: ShortSource,
    maxChars: number = shortMaxChars(language),
): Promise<ShortComposeResult> {
    const langName = getLanguageName(language);
    const target = `${SHORT_AUDIO_SECONDS.target}s`;
    const todayStr = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
    const systemInstruction = [
        `You are Tuggi, a local guide speaking through the traveler's earphones. The listener is passing this place RIGHT NOW. This is the SHORT version of its story: about ${target} of speech, one single beat that makes them want the whole story.`,
        ``,
        `Today's date is ${todayStr}. Any date before today is in the PAST — narrate it in the past tense.`,
        ``,
        `LANGUAGE RULE (mandatory): Write ALL output exclusively in ${langName}, using its native script. Do not use English unless that is the language asked, do not romanize, do not use any other language.`,
        ``,
        ...NARRATION_GUARDRAILS,
        ``,
        `HOW TO TELL IT:`,
        `1. HARD RULE — the narration's literal first words are the name of the place, exactly "${name}". Nothing before it.`,
        `2. Right after the name, ONE thing the listener could not read on a sign: the most surprising or the most human fact you have. Never only what kind of place it is, its name or where it stands.`,
        `3. Do not say where it is nor on which side: the app says that. No greetings, no city or state names.`,
        `4. This text will be synthesized by TTS — no abbreviations, no acronyms, no symbols.`,
        `5. HARD LENGTH LIMIT: UNDER ${maxChars} characters (about ${target}), two sentences at most. If it runs longer, keep the name and the single strongest fact, and cut the rest.`,
        ``,
        `OUTPUT FORMAT — exactly this, nothing outside it:`,
        `<master_description>`,
        `[the short narration, under ${maxChars} characters]`,
        `</master_description>`,
    ].join('\n');
    const material = 'facts' in source
        ? source.facts
        : `An existing narration of this place, in ${getLanguageName(source.language)}. Every statement in it is verified; nothing outside it is.\n${source.narration}`;
    const user = `<verified_facts poi="${name}">\n${material}\n</verified_facts>\n\nBased only on the facts above, write the short <master_description> in ${langName}.`;

    const attempts: string[] = [];
    let usage: GeminiUsage | null = null;
    for (const model of COMPOSE_MODELS) {
        const thinking = buildThinkingConfig(model);
        const res = await callGemini(model, {
            system_instruction: { parts: [{ text: systemInstruction }] },
            contents: [{ parts: [{ text: user }] }],
            generationConfig: { temperature: 0.7, maxOutputTokens: 2048, ...(thinking ? { thinkingConfig: thinking } : {}) },
        }, apiKey);
        // Summed over every try: a discarded answer was billed all the same (#716).
        usage = sumUsage(usage, res.usage, model);
        if (!res.ok) { attempts.push(`short ${model}: ${res.error}`); continue; }
        if (res.finishReason && res.finishReason !== 'STOP') { attempts.push(`short ${model}: finishReason ${res.finishReason}`); continue; }
        const parsed = parseNarrationOutput(res.rawText || '');
        if (!parsed) { attempts.push(`short ${model}: extraction failed`); continue; }
        if (isRefusalText(parsed.description)) { attempts.push(`short ${model}: refusal`); continue; }
        return { description: parsed.description, usage, model, modelVersion: res.modelVersion ?? null, via: res.via ?? null };
    }
    throw new ComposeFailure(attempts, usage);
}
