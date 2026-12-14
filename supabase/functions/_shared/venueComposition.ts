// _shared/venueComposition.ts
//
// BR-EVENTO-002 — inside the event window, whoever reaches the HOST POI hears the
// event narration generated WITH the host's facts. Since the amendment of 2026-12-14
// (#1577) it opens with the event and closes with one sentence about the host ("Festa
// da Padroeira, from the 13th to the 17th, ... and it all happens here, at the Igreja
// Matriz da Nossa Senhora da Assunção"), and it is the event's only text: the event
// card shows it too. Item 2 of the rule is the load-bearing one: **the composed
// narration contains the POI**, in that closing sentence — that is the only reason
// substituting the base narration does not lose the POI. Item 3 is the fence around this module: the host POI is READ
// here and never written, because dated content lives in the event.
//
// This module owns the three decisions that guarantee item 2 and are otherwise
// buried inside `generate-description`, which cannot be imported from a test (it
// pulls `https://deno.land/...` and `https://esm.sh/...`):
//
//   1. WHETHER this entity is an event with a host at all — the gate that keeps a
//      POI and an autonomous event on exactly the path they were on before.
//   2. WHICH host name and host facts feed the prompt, given the listener's
//      language — BR-CONTEUDO-001.
//   3. WHETHER a stored description of a linked event was actually composed with
//      that host, so that a cache hit or a translation cannot silently deliver a
//      narration that never mentions the POI — BR-EVENTO-002 item 2.
//
// Pure: no I/O, no Deno globals. The caller does the querying.

/** A row of `core.attraction_descriptions` for the host POI. */
export interface VenueDescriptionRow {
    language?: string | null;
    /** Per-language translated name (BR-CONTEUDO-001). Null when not translated yet. */
    name?: string | null;
    description?: string | null;
}

export interface VenueContext {
    /** The host name the closing sentence says, in the listener's language (#1577). */
    name: string;
    /** The host's existing narration, used as context. Null when the host has none. */
    facts: string | null;
    /** Language `facts` came from — recorded in the trail, never delivered as-is. */
    factsLanguage: string | null;
}

/** `pt-br` → `pt`. Empty string for a missing language. */
function baseLanguage(language?: string | null): string {
    return (language || "").toLowerCase().split("-")[0];
}

function sameLanguage(row: VenueDescriptionRow, language: string): boolean {
    return (row.language || "").toLowerCase() === language.toLowerCase();
}

/**
 * BR-EVENTO-002 — the gate. Returns the host POI id only for an entity that is an
 * event AND carries a link; `null` for a POI, for a `place`, and for the autonomous
 * event that "narra por conta própria e não passa por esta regra".
 *
 * `entity_kind` is checked as well as the link because `core.attractions` holds POI,
 * event and place in one table: a stray `venue_attraction_id` on a non-event must
 * not turn its narration into someone else's.
 *
 * @param entityKind   `core.attractions.entity_kind`.
 * @param eventDetails the `core.event_details` row, already unwrapped from the
 *                     PostgREST array. `undefined`/`null` when the extension is
 *                     absent, which is the common case and returns `null`.
 */
export function linkedVenueId(
    entityKind: unknown,
    eventDetails: { venue_attraction_id?: string | null } | null | undefined,
): string | null {
    if (entityKind !== "event") return null;
    return eventDetails?.venue_attraction_id ?? null;
}

/**
 * BR-CONTEUDO-001 — "narration, NAME and description of the POI follow the user's
 * language". The host name is not decoration here: `masterPackGenerator` makes the
 * narration close by saying it (BR-EVENTO-002 item 2, #1577), so reading only the
 * canonical `core.attractions.name` would force a Latin-script name into a narration
 * the same prompt requires to be entirely in kanji — and then hand that to a ja-JP
 * TTS voice. The catalog already holds the translated
 * name in `attraction_descriptions.name`, and it comes from the very same query as
 * the facts, so preferring it costs nothing.
 *
 * Name: exact language → same base language → canonical. It never falls through to
 * an unrelated language: delivering `コロッセオ` inside an en-us narration is the
 * "idioma errado" BR-CONTEUDO-001 forbids, while the canonical name is the local
 * proper noun — the correct thing to say when no exonym is known.
 *
 * Facts: exact → same base → en → any, unchanged from what shipped in the event
 * branch. Facts are INPUT to the generator, never delivered text, and
 * BR-CONTEUDO-001 explicitly allows composing from whatever language exists ("a
 * tradução parte da descrição mais recente, qualquer que seja o idioma dela").
 *
 * BR-CONTEUDO-002 — a host with no description in any language is not an error and
 * not a reason to skip composing: `facts` comes back null and the generator grounds
 * the listener by NAME alone, which is what item 2 asks for. The host gets its own
 * description through its own trigger; generating it from here would write to the
 * POI because of an event, which item 3 forbids.
 *
 * @param canonicalName `core.attractions.name` of the host POI.
 * @param language      the listener's language.
 * @param rows          host descriptions, `[PROCESSING]` already filtered out by
 *                      the caller, most recently updated first.
 */
export function resolveVenueContext(
    canonicalName: string,
    language: string,
    rows: VenueDescriptionRow[],
): VenueContext {
    const base = baseLanguage(language);
    const available = rows || [];

    const namedRow = available.find((r) => sameLanguage(r, language) && !!r.name) ||
        available.find((r) => baseLanguage(r.language) === base && !!r.name);

    const factsRow =
        available.find((r) => sameLanguage(r, language) && !!r.description) ||
        available.find((r) => baseLanguage(r.language) === base && !!r.description) ||
        available.find((r) =>
            ["en", "en-us"].includes((r.language || "").toLowerCase()) && !!r.description
        ) ||
        available.find((r) => !!r.description);

    return {
        name: namedRow?.name || canonicalName,
        facts: factsRow?.description ?? null,
        factsLanguage: factsRow?.language ?? null,
    };
}

/**
 * The trail entry that proves a stored description was composed with a given host.
 * Reader and writer share this key on purpose: the guard below is only as good as
 * the mark, and a drifting literal would fail open — every linked event would look
 * composed and the promise would break silently.
 */
export const VENUE_META_KEY = "venue_attraction_id";

/**
 * #1577, BR-EVENTO-002 as amended on 2026-12-14: which composition the stored text
 * follows. Before it the narration opened at the host and pivoted to the event; from
 * it on, it opens with the event and closes with one sentence about the host, and it
 * names no performer, music genre or attraction the event's source does not give
 * (item 5). A row without this exact value was composed the old way and is redone
 * ONCE, on its next opening: the value is written on the way out. Change the shape of
 * the composed narration again, change this value.
 *
 * A row written by hand (a migration correcting one event) is accepted when it carries
 * this value and the host id, like any row this module marks.
 */
export const VENUE_COMPOSITION_KEY = "venue_composition";
export const VENUE_COMPOSITION_VERSION = "event-first-1577";

/**
 * @param venueId       the host this description was composed against.
 * @param factsLanguage language of the host facts used, null when the host had none.
 * @param composed      false only when the host row itself could not be read (a
 *                      dangling link). The mark is still written in that case, on
 *                      purpose: without it every trigger would regenerate forever,
 *                      and regenerating cannot fix a link that points nowhere.
 */
export function venueCompositionMeta(
    venueId: string,
    factsLanguage: string | null,
    composed: boolean,
): Record<string, unknown> {
    return {
        [VENUE_META_KEY]: venueId,
        venue_facts_language: factsLanguage,
        venue_composed: composed,
        [VENUE_COMPOSITION_KEY]: VENUE_COMPOSITION_VERSION,
    };
}

/**
 * BR-EVENTO-002 item 2 — was this stored description composed with THIS host?
 *
 * Why it exists: composing only happens on a fresh generation. A description
 * produced while the event was still autonomous stays in the cache after a curator
 * links the host in the CMS, and every other language is then translated FROM it —
 * so the promise breaks for every language, not just the first. Without a mark there
 * is no way to tell the two apart: read on 2026-08-08, the composed `pt-br` row of
 * the Festa da Padroeira and its `en-us` translation carry the same
 * `generation_meta` shape as any unlinked event.
 *
 * Fails CLOSED against cost, not against correctness: an unreadable or absent trail
 * answers `false`, which sends the caller to a fresh (composed) generation. That
 * costs one generation per language of a linked event, ONCE — the mark is written on
 * the way out — and only for linked events, which is why the caller must not call
 * this for a POI or an autonomous event. BR-CONTEUDO-003 (no ceiling, no tier gate)
 * makes that cost acceptable; a narration that never names the POI is not.
 */
export function isComposedWithVenue(
    generationMeta: unknown,
    venueId: string,
): boolean {
    if (!generationMeta || typeof generationMeta !== "object") return false;
    const meta = generationMeta as Record<string, unknown>;
    // #1577: the host alone is not enough; the text must follow the current composition.
    return meta[VENUE_META_KEY] === venueId &&
        meta[VENUE_COMPOSITION_KEY] === VENUE_COMPOSITION_VERSION;
}

/**
 * The venue mark a pass that keeps the stored text (voice only) must carry forward.
 * Without it the rewritten trail looks uncomposed, and the next opening regenerates a
 * text that was right, including one corrected by hand (#1577). Empty when the stored
 * text was not composed with this host the current way: then there is nothing to keep.
 */
export function carriedVenueMark(
    generationMeta: unknown,
    venueId: string | null,
): Record<string, unknown> {
    if (!venueId || !isComposedWithVenue(generationMeta, venueId)) return {};
    const meta = generationMeta as Record<string, unknown>;
    return venueCompositionMeta(
        venueId,
        typeof meta.venue_facts_language === "string" ? meta.venue_facts_language : null,
        meta.venue_composed !== false,
    );
}

/** A stored description of the entity being generated, as a translation source. */
export interface TranslationCandidate {
    language?: string | null;
    description?: string | null;
    generation_meta?: unknown;
    /** `core.attraction_descriptions.is_original`: the text the others are translations of. */
    is_original?: boolean | null;
}

/**
 * #1336, BR-ROTA-010 item 4.a: `core.approve_poi_suggestion` keeps every row of the other
 * languages (votes hang on them) and marks it `outdated_by_suggestion`: its text is a translation
 * of the text the approval replaced. Such a row is never a source, or the old text comes back in
 * every language translated from it.
 */
export function isOutdatedBySuggestion(generationMeta: unknown): boolean {
    if (!generationMeta || typeof generationMeta !== "object") return false;
    return "outdated_by_suggestion" in (generationMeta as Record<string, unknown>);
}

/** `generation_kind` of a text written by an author, set by the database (#1114, #1331). */
export const AUTHOR_TEXT_KIND = "author_text";

/**
 * The text of a POI the author wrote (BR-ROTA-009 item 2, BR-ROTA-010 item 4.a): the original row
 * of an approved suggestion or of a promoted annotation. The two columns stay after the voice is
 * added (`generate-description` rewrites `generation_meta` and `generated_by_source`, never
 * `is_original` nor, on a TTS-only pass, `generation_kind`). Nothing generates over it: it is only
 * voiced, and corrected by the curation.
 */
export function isAuthorOriginal(row: { is_original?: boolean | null; generation_kind?: string | null }): boolean {
    return row.is_original === true && row.generation_kind === AUTHOR_TEXT_KIND;
}

/**
 * BR-CONTEUDO-001 mode 1 — which existing description to translate FROM, when the
 * listener's language is missing.
 *
 * #1336 (BR-ROTA-010 item 4.a, BR-ROTA-009 item 2): the original first, whatever its language.
 * An approved suggestion makes the author's text the original of its own language, and the pt-br
 * row that stays behind is a translation of the replaced text, marked outdated; translating from
 * it would narrate the old text in every language. Without an original, `pt-br` first, then any
 * other language, never an outdated row.
 *
 * BR-EVENTO-002 item 2 is what makes the `venueId` filter necessary. Translating a
 * linked event from a source that was written before the link produces a narration
 * that never names the host — and then the defect stops being a one-off: every
 * further language is translated from that same source, so the promise breaks once
 * and copies itself. A source composed with the SAME host already contains the POI,
 * so translating from it keeps item 2 and stays the cheapest call there is (one
 * Gemini call against two).
 *
 * Returning `null` is not a failure: the caller falls through to a fresh generation,
 * which composes. That is the only place the extra cost of a linked event lands.
 *
 * @param venueId the host, or `null` for a POI / an autonomous event.
 */
export function selectTranslationSource<T extends TranslationCandidate>(
    candidates: T[],
    language: string,
    venueId: string | null,
): T | null {
    const usable = (candidates || []).filter((c) =>
        !!c.description &&
        c.language !== language &&
        !isOutdatedBySuggestion(c.generation_meta) &&
        (!venueId || isComposedWithVenue(c.generation_meta, venueId))
    );
    return usable.find((c) => c.is_original === true) ||
        usable.find((c) => c.language === "pt-br") ||
        usable[0] ||
        null;
}

/**
 * #1336, BR-ROTA-010 item 4.a: the description a full POI package is translated from, out of rows
 * read newest first. The original wins whatever its age or language; without one, the newest row
 * an approved suggestion did not outdate. `null` when no row has text.
 */
export function pickSourceDescription<T extends TranslationCandidate>(rows: T[]): T | null {
    const withText = (rows || []).filter((r) => !!r.description);
    return withText.find((r) => r.is_original === true) ||
        withText.find((r) => !isOutdatedBySuggestion(r.generation_meta)) ||
        null;
}
