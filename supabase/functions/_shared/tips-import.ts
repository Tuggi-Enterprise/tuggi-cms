/**
 * #1612 (W4 of #1607), BR-ROTA-014 item 9: the tips half of `import-route-draft`. The same pipeline as the route (the
 * source, the scraper, the model, the geocoder, the literal check of `route-import.ts`); this module only says what a
 * post of tips asks the model for and what is kept of the answer:
 * - the places of the source come as tips, in the order of the source, with no minimum of stops and no line (9.a);
 * - the passage with no place ("compre um eSIM") is a city tip, which enters the package only when the author
 *   confirms and picks the city (9.b);
 * - a sign of publicity or coupon (a code, an affiliate link, "publi", "#ad") becomes a SUGGESTION of offer, with the
 *   code or the link it found and no seal; it becomes an offer only when the author confirms and picks the seal
 *   (9.c, BR-B2B-079 item 4). The suggestion that is not confirmed goes away with the panel;
 * - a creator's activation (BR-ROTA-013, item 3.b) suggests no offer and leaves out the tip with a sign of publicity
 *   (9.d), because nobody declares the relation for her (BR-MONETIZACAO-020 item 2).
 *
 * The result has its own shape (`TipsImportResult`). The database validates the result of a route
 * (`route_import_result_problem`); how it takes this one is the contract of the W3 (#1610), see `W3` below.
 * Deno module; its imports are siblings, so `_tests` runs it as is.
 */

import { isPlainObject } from './description-assist.ts';
import {
  cutAtLastSentence,
  type ExtractionContext,
  foldForLiteral,
  isLiteralPassage,
  type PoiCandidate,
  type ValidExtraction,
  type ValidPlace,
} from './route-import.ts';

/** `route` is what the import always was; `tips` is the author's choice "dicas" (item 9); `auto` lets the model say. */
export type ImportIntent = 'route' | 'tips' | 'auto';
export const IMPORT_INTENTS: readonly ImportIntent[] = ['route', 'tips', 'auto'];

/** The version of the prompt of the tips import; the route keeps `route-import-v2`. */
export const TIPS_IMPORT_PROMPT_VERSION = 'route-import-tips-v1';

/** BR-ROTA-014 item 7: 50 items per package, offers alone included. The import stops there; the rest stays in the panel. */
export const TIPS_MAX = 50;
/** BR-ROTA-015 item 2: the title of a city tip has up to 60 characters. */
export const CITY_TIP_TITLE_MAX = 60;
/** A coupon code, as a shop writes it. */
const PROMO_CODE_MAX = 40;
const PROMO_LINK_MAX = 2048;
const PROMO_MARKER_MAX = 40;

export type TipAnchor = 'catalog_point' | 'event' | 'new_place' | 'city';

/** What the import found of an offer. No seal: the author chooses it (BR-B2B-079 item 4.b). */
export interface OfferSuggestion {
  code: string | null;
  link: string | null;
  /** The word of the source that gave it away ("publi", "#ad", "cupom"), for the author to see why. */
  marker: string | null;
}

export interface TipsImportItem {
  /** Same as `position`: the route document numbers its places by `index`. */
  index: number;
  /** The place in the source. The author reorders afterwards; there is no number on a tip. */
  position: number;
  anchor: TipAnchor;
  /** The place or event, as the author wrote it; the title of a city tip. */
  name: string;
  name_truncated: boolean;
  /** The passage of the source, literal; empty when the author says nothing (the text is mandatory, BR-ROTA-015 item 2). */
  description: string;
  description_truncated: boolean;
  locality: string | null;
  admin_area: string | null;
  country_code: string | null;
  evidence: ValidPlace['evidence'] | 'text';
  /** `none` for an event and a city tip; for a place the same `match` as the route import. */
  match: Record<string, unknown>;
  candidates: PoiCandidate[];
  /** False for what only the speech or the screen told, and for a place with no certain position. */
  confirmed: boolean;
  /** Past the 50 of the package: it stays in the panel (BR-ROTA-006, inciso 2.h.ix). */
  over_cap: boolean;
  offer_suggestion: OfferSuggestion | null;
}

export interface TipsImportResult {
  kind: 'tips';
  title: string | null;
  text_language: string | null;
  /** What the model made of the source; with `intent` `tips` it is only information. */
  looks_like: 'route' | 'tips';
  /** Under the key `places` because that is what `drive.route_import_result_problem` reads (contract portal-roteiros.md section 13.3): each item carries the fields of a route place (`name`, `description`, the two truncation flags, `evidence`, `match`) plus the tip ones. */
  places: TipsImportItem[];
  /** A sign of publicity or coupon that belongs to no tip: its own line, off until the author registers it. */
  loose_offers: OfferSuggestion[];
  dropped: Record<string, number>;
}

// ── what the model is asked ────────────────────────────────────────────────────────────────────

const PROMO_SCHEMA = {
  type: ['object', 'null'],
  properties: {
    code: { type: ['string', 'null'] },
    link: { type: ['string', 'null'] },
    marker: { type: ['string', 'null'] },
  },
} as const;

/** The fields the tips ask for on top of `EXTRACTION_SCHEMA` (`route-import-io.ts` merges them in). */
export const TIPS_SCHEMA_EXTRA = {
  document: {
    looks_like: { type: 'string', enum: ['route', 'tips'] },
    city_tips: {
      type: 'array',
      items: {
        type: 'object',
        properties: { title: { type: 'string' }, author_text: { type: 'string' }, promo: PROMO_SCHEMA },
        required: ['title', 'author_text'],
      },
    },
    loose_offers: { type: 'array', items: PROMO_SCHEMA },
  },
  place: {
    is_event: { type: 'boolean' },
    promo: PROMO_SCHEMA,
  },
} as const;

/** Appended to the instructions of the route when the intent is `tips` or `auto`. */
export const TIPS_INSTRUCTIONS = [
  'Also decide looks_like: "tips" when the author lists tips about a destination, with no order to follow; "route" when the places are a sequence to follow (days, stops, "then").',
  'For each place: is_event is true when the place is an event with a date (a festival, a fair, a party), not a venue. promo is filled only when the source shows a sign of publicity about THAT place: a discount code, a coupon, an affiliate link, or the words publi, parceria, #ad, sponsored; code and link exactly as written, marker the word that gave it away; null when there is none.',
  'city_tips: every passage of the source that is a tip but has no place ("buy an eSIM before you land", "carry cash"): title (a short label, at most 60 characters) and author_text copied character by character, like the places. Do not repeat a place there.',
  'loose_offers: a sign of publicity or coupon in the source that belongs to no place and no city tip (a code in the end of the caption). Same fields as promo.',
].join('\n');

// ── the sign of publicity, found in the text and not only by the model ──────────────────────────

const MARKERS = /(?:^|[^\p{L}\p{N}])(#?publi(?:post|cidade)?|#?ad|#?sponsored|#?parceria(?: paga)?|#?patrocinad[oa]|cupom|coupon|c[oó]digo de desconto|discount code|promo code)(?![\p{L}\p{N}])/iu;
const CODE_AFTER = /(?:cupom|coupon|c[oó]digo(?: de desconto)?|discount code|promo code|code)\s*:?\s*["“]?([A-Z0-9][A-Z0-9_-]{2,39})\b/;
const LINK = /https?:\/\/[^\s<>"')]+/i;

/** The sign in a text: the marker word, a code written next to it, a link. `null` when there is no marker or code. */
export function detectPromoSignal(text: string): OfferSuggestion | null {
  const marker = MARKERS.exec(text)?.[1] ?? null;
  const code = CODE_AFTER.exec(text)?.[1] ?? null;
  if (!marker && !code) return null;
  const link = LINK.exec(text)?.[0]?.replace(/[.,;:!?]+$/, '') ?? null;
  return { code, link: link && link.length <= PROMO_LINK_MAX ? link : null, marker: marker ? marker.slice(0, PROMO_MARKER_MAX) : null };
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/**
 * The offer the model suggested, kept only with what the source really says: a code or a link that is not in the
 * source is dropped (nothing is invented), a link is `https` only. `null` when nothing is left.
 */
export function readPromo(raw: unknown, literalSource: string): OfferSuggestion | null {
  if (!isPlainObject(raw)) return null;
  const inSource = (v: string) => v !== '' && literalSource.includes(foldForLiteral(v));
  const code = str(raw.code);
  const link = str(raw.link);
  const marker = str(raw.marker);
  const out: OfferSuggestion = {
    code: code && Array.from(code).length <= PROMO_CODE_MAX && inSource(code) ? code : null,
    link: link && link.length <= PROMO_LINK_MAX && /^https:\/\//i.test(link) && inSource(link) ? link : null,
    marker: marker && Array.from(marker).length <= PROMO_MARKER_MAX && inSource(marker) ? marker : null,
  };
  return out.code || out.link || out.marker ? out : null;
}

const sameOffer = (a: OfferSuggestion, b: OfferSuggestion) => (a.code ?? '') === (b.code ?? '') && (a.link ?? '') === (b.link ?? '');

// ── what is kept of the answer ─────────────────────────────────────────────────────────────────

export interface TipsContext extends ExtractionContext {
  /** BR-ROTA-013 item 3.b: the creator's activation. No offer is suggested and the tip with a sign of publicity is left out. */
  activation: boolean;
}

/** A tip before the position: the place tips come from `ValidExtraction.places`, the city tips from the model. */
export interface TipsDraft {
  title: string | null;
  textLanguage: string | null;
  lookedLike: 'route' | 'tips';
  /** Places and events, in the order of the source, with what the model said of each. */
  placeTips: Array<{ place: ValidPlace; isEvent: boolean; offer: OfferSuggestion | null }>;
  cityTips: Array<{ title: string; text: string; textCut: boolean; titleCut: boolean; offer: OfferSuggestion | null }>;
  looseOffers: OfferSuggestion[];
  dropped: Record<string, number>;
}

/**
 * Item 9 of BR-ROTA-014 over what `validateExtraction` already validated (names that exist in the source, literal
 * passages, the order of the source). `raw` is the answer of the model; `valid.sourceIndex` ties each kept place to
 * its item in `raw.places`. In an activation the tip with a sign of publicity is dropped and no offer is kept (9.d).
 */
export function validateTips(raw: unknown, valid: ValidExtraction, ctx: TipsContext): TipsDraft {
  const literal = foldForLiteral(ctx.sources.join('\n'));
  const dropped: Record<string, number> = { ...valid.dropped };
  const drop = (k: string) => (dropped[k] = (dropped[k] ?? 0) + 1);
  const rawPlaces = isPlainObject(raw) && Array.isArray(raw.places) ? raw.places : [];
  const signalOf = (model: unknown, text: string): OfferSuggestion | null => readPromo(model, literal) ?? detectPromoSignal(text);

  const placeTips: TipsDraft['placeTips'] = [];
  for (const place of valid.places) {
    const item = rawPlaces[valid.sourceIndex[place.index]];
    const sign = signalOf(isPlainObject(item) ? item.promo : null, place.description);
    if (ctx.activation && sign) {
      drop('promo_in_activation');
      continue;
    }
    placeTips.push({ place, isEvent: isPlainObject(item) && item.is_event === true, offer: sign });
  }

  const cityTips: TipsDraft['cityTips'] = [];
  const rawCity = isPlainObject(raw) && Array.isArray(raw.city_tips) ? raw.city_tips : [];
  for (const item of rawCity) {
    if (!isPlainObject(item)) continue;
    let text = str(item.author_text);
    if (!text) continue;
    if (!isLiteralPassage(text, literal)) {
      drop('not_literal');
      continue;
    }
    const sign = signalOf(item.promo, text);
    if (ctx.activation && sign) {
      drop('promo_in_activation');
      continue;
    }
    const cutText = cutAtLastSentence(text, ctx.tipMaxChars);
    text = cutText.text;
    const cutTitle = cutAtLastSentence(str(item.title) || text, CITY_TIP_TITLE_MAX);
    cityTips.push({ title: cutTitle.text, text, textCut: cutText.cut, titleCut: cutTitle.cut, offer: sign });
  }

  // a sign that belongs to no tip: the model's loose offers, or the post-level sign when nothing else carries one
  const looseOffers: OfferSuggestion[] = [];
  if (!ctx.activation) {
    const carried = [...placeTips, ...cityTips].map((t) => t.offer).filter((o): o is OfferSuggestion => o !== null);
    const rawLoose = isPlainObject(raw) && Array.isArray(raw.loose_offers) ? raw.loose_offers : [];
    for (const r of rawLoose) {
      const o = readPromo(r, literal);
      if (o && ![...carried, ...looseOffers].some((c) => sameOffer(c, o))) looseOffers.push(o);
    }
    if (carried.length === 0 && looseOffers.length === 0) {
      const post = detectPromoSignal(ctx.sources[0] ?? '');
      if (post) looseOffers.push(post);
    }
  }

  const lookedLike = isPlainObject(raw) && raw.looks_like === 'tips' ? 'tips' : 'route';
  return { title: valid.title, textLanguage: valid.textLanguage, lookedLike, placeTips, cityTips, looseOffers, dropped };
}

/** The package the Portal and the CMS read, from the draft and the places the pipeline located (`locatePlaces`). */
export function buildTipsResult(draft: TipsDraft, located: Array<Record<string, unknown>>): TipsImportResult {
  const byIndex = new Map(located.map((p) => [Number(p.index), p]));
  const tips: TipsImportItem[] = [];
  for (const { place, isEvent, offer } of draft.placeTips) {
    const loc = byIndex.get(place.index);
    const match = isPlainObject(loc?.match) ? loc!.match as Record<string, unknown> : { kind: 'none' };
    const shaky = place.evidence === 'speech' || place.evidence === 'on_screen';
    // an event is not searched on the map: the author fills in when and where (BR-EVENTO-010)
    const anchor: TipAnchor = isEvent ? 'event' : match.kind === 'poi' ? 'catalog_point' : 'new_place';
    tips.push({
      index: tips.length,
      position: tips.length,
      anchor,
      name: place.name,
      name_truncated: place.name_truncated,
      description: place.description,
      description_truncated: place.description_truncated,
      locality: place.locality,
      admin_area: place.admin_area,
      country_code: place.country_code,
      evidence: place.evidence,
      match: isEvent ? { kind: 'none' } : match,
      candidates: isEvent || !Array.isArray(loc?.candidates) ? [] : loc!.candidates as PoiCandidate[],
      confirmed: !isEvent && !shaky && match.confirmed === true,
      over_cap: false,
      offer_suggestion: offer,
    });
  }
  for (const c of draft.cityTips) {
    tips.push({
      index: tips.length,
      position: tips.length,
      anchor: 'city',
      name: c.title,
      name_truncated: c.titleCut,
      description: c.text,
      description_truncated: c.textCut,
      locality: null,
      admin_area: null,
      country_code: null,
      evidence: 'text',
      match: { kind: 'none' },
      candidates: [],
      // the city is the author's choice (BR-ROTA-016); nothing enters before he confirms it
      confirmed: false,
      over_cap: false,
      offer_suggestion: c.offer,
    });
  }
  tips.forEach((t, i) => (t.over_cap = i >= TIPS_MAX));
  return {
    kind: 'tips',
    title: draft.title,
    text_language: draft.textLanguage,
    looks_like: draft.lookedLike,
    places: tips,
    loose_offers: draft.looseOffers,
    dropped: draft.dropped,
  };
}

/** Which kind of result a run produces: the author's choice wins, `auto` follows the model, the route is the default. */
export function effectiveKind(intent: ImportIntent | undefined, raw: unknown): 'route' | 'tips' {
  if (intent === 'tips') return 'tips';
  if (intent === 'auto' && isPlainObject(raw) && raw.looks_like === 'tips') return 'tips';
  return 'route';
}
