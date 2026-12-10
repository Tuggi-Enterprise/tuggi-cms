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

/** Recorded in `generation_meta.prompt_version` of every short written from facts or from a long. */
export const SHORT_PROMPT_VERSION = 'short-1378';

/** The character wall of the short in a language: the most seconds it may take, at that script's speech rate. */
export const shortMaxChars = (language: string): number =>
    Math.floor(SHORT_AUDIO_SECONDS.max * charsPerSecondFor(language));

/** BR-MONETIZACAO-092 item 5: the languages the free account hears, in the code `core.attraction_descriptions` uses. */
const FREE_LANGUAGES: Record<string, string> = { pt: 'pt-br', en: 'en', es: 'es', fr: 'fr', it: 'it' };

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

/** The columns of `core.attractions` that decide the version of a POI. */
export interface VersionFacts {
    partner_client_id?: unknown;
    entity_kind?: unknown;
    source_annotation_id?: unknown;
}

/**
 * BR-CONTEUDO-011 item 4: an establishment of a partner, an event or a POI born of a route has one version, the long,
 * for everyone. Decided here, from the POI, and never by the app.
 */
export function isSingleVersion(poi: VersionFacts | null | undefined): boolean {
    return !!poi?.partner_client_id || poi?.entity_kind === 'place' || poi?.entity_kind === 'event' ||
        !!poi?.source_annotation_id;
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
