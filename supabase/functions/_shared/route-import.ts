/**
 * #1479, BR-ROTA-006 item 2.h: the pure half of `import-route-draft`. A partner who publishes routes starts a route
 * draft from a post, a page, a pasted text or a PDF of their own; this answers the Portal at once and, for a new
 * import only, runs the reading in the background. Contract `docs/contracts/portal-roteiros.md` §13 (workspace).
 *
 * The database owns the decisions: who may (`can_publish_routes`), the authorship (the `@` of the post and the site
 * of the page, `partner.account_owns_source` inside the claim and the move), the cap per account and the three
 * numbers (`core.route_import_limits`, given back by the claim; no copy here). This module only:
 * - refuses before any cost what the Edge Function owns (`empty`, `too_long`, `unsupported_url`, §13.4);
 * - starts the background work only when the claim says `is_new` (a retry never pays the scraper or the model twice);
 * - stops a post whose author is not the account BEFORE the video is downloaded or the model is called;
 * - keeps the text of each place literal (item 2.h.iv): a passage that is not in the source is dropped, the name
 *   that is not in the source drops the place, and a text past `tip_max_chars` is cut at its last whole sentence;
 * - marks unconfirmed what only the speech or the screen of a video told (item 2.h.v).
 *
 * Nothing of the source is stored or logged: not the text, the PDF, the page, the caption, the transcript or the
 * media. Deno module; its imports are siblings, so `_tests` runs it as is.
 */

import { ASSIST_LANGUAGES, isPlainObject, UUID_RE } from './description-assist.ts';
import { type MediaKind, type MediaRef, type SocialFetcher, SocialFetchError, type SocialPlatform } from './social-fetch.ts';

/** v2 (#1491): the model also gives the `area` of the source, the city a place without its own takes. */
export const ROUTE_IMPORT_PROMPT_VERSION = 'route-import-v2';

/** BR-ROTA-006 item 2.h.i: a pasted text up to 20,000 characters (a TXT or MD list arrives as text). */
export const IMPORT_TEXT_MAX_CHARS = 20_000;
/** BR-ROTA-006 item 2.h.i: a PDF up to 4 MB. */
export const IMPORT_PDF_MAX_BYTES = 4 * 1024 * 1024;
/** Engineering: the base64 of the biggest PDF plus the JSON around it. */
export const IMPORT_BODY_MAX_BYTES = Math.ceil((IMPORT_PDF_MAX_BYTES * 4) / 3) + 16 * 1024;
/** The database refuses a longer link (`claim_route_import_as`). */
export const IMPORT_URL_MAX_CHARS = 2048;
/** Engineering: the readable text of a blog page; a longer one is `too_long` (the pasted text has its own cap). */
export const IMPORT_PAGE_TEXT_MAX_CHARS = 60_000;
/** BR-ROTA-008 item 4: a point name has 1 to 60 characters. */
export const PLACE_NAME_MAX_CHARS = 60;
/** The title becomes the route name (up to 80, `drive.route_drafts`). */
export const IMPORT_TITLE_MAX_CHARS = 80;
/** Engineering, the database's bound of a result (`route_import_result_problem`). */
export const IMPORT_PLACES_MAX = 200;

// ── the request ────────────────────────────────────────────────────────────────────────────────

export type ImportSource =
  | { kind: 'url'; url: string; platform: SocialPlatform | 'web' }
  | { kind: 'text'; text: string }
  | { kind: 'pdf'; bytes: Uint8Array };

export interface ImportRequest {
  importId: string;
  source: ImportSource;
}

export type RefusalReason = 'empty' | 'too_long' | 'unsupported_url';

export type ParsedRequest =
  | { ok: true; request: ImportRequest }
  | { ok: false; status: 400; body: { error: 'invalid_body' } }
  | { ok: false; status: 422; body: { error: 'source_refused'; reason: RefusalReason } };

const invalid = (): ParsedRequest => ({ ok: false, status: 400, body: { error: 'invalid_body' } });
const refused = (reason: RefusalReason): ParsedRequest => ({ ok: false, status: 422, body: { error: 'source_refused', reason } });

/** Networks the import does not read (item 2.h.i): refused before any cost, with the way of pasting the text. */
const OTHER_NETWORKS = ['facebook.com', 'fb.com', 'fb.watch', 'threads.net', 'threads.com', 'x.com', 'twitter.com', 'youtube.com', 'youtu.be'];

const hostIs = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

/**
 * The shapes `drive.claim_route_import_as` refuses with `22023` `source_url`, the regex of the database word for
 * word: a control or blank character, a backslash, `%2e`, `%2f` or `%5c` in any case, a `.` or `..` segment. Checked
 * here on the link that goes to the claim, so the partner hears `unsupported_url` and not `unavailable`.
 */
// deno-lint-ignore no-control-regex
const CLAIM_REFUSES_URL = /[\x00-\x20\x7f\\]|%2e|%2f|%5c|\/\.\.?(\/|[?#]|$)/i;

/** Query parameters that only track the click; the page is the same without them. */
const TRACKING_PARAM = /^(utm_[a-z0-9_]*|fbclid|gclid|gbraid|wbraid|dclid|msclkid|igshid|igsh|mc_cid|mc_eid|_ga|_gl|si)$/i;

/**
 * The link as the database will keep it and the Edge Function will fetch (`new URL(x).href`, security review of
 * #1478), and its platform, or `null`. Before the claim the link loses what never changes the page: the fragment
 * (never sent to the server), the whole query of a post (Instagram and TikTok find the post by its path; `?igsh=`,
 * `?is_from_webapp=` are share marks) and the tracking parameters of a page. The rest of a page's query stays: it can
 * be the page (`?p=123`).
 * Accepted (study C4): an Instagram post, reel or IGTV (`/p/`, `/reel/`, `/reels/`, `/tv/`); a TikTok video, its
 * short links (`vm.`, `vt.`, `/t/`); any other public page as `web`. Refused: a backslash, a blank or control
 * character in what was pasted, and `%2e`, `%2f`, `%5c` in its path; what the claim would refuse in the normalized link; a port, a user or password; a
 * host that is not a public name (an IP, one label, `.local`, `.internal`, `.localhost`). Whether the name resolves to
 * a public address is checked when the page is fetched (`public-fetch.ts`).
 */
export function classifySourceUrl(raw: string): { url: string; platform: SocialPlatform | 'web' } | null {
  // deno-lint-ignore no-control-regex
  if (raw.length > IMPORT_URL_MAX_CHARS || /[\\\s\x00-\x1f\x7f]/.test(raw)) return null;
  // an encoded dot, slash or backslash in the path is someone steering the parser; in the query it is ordinary
  if (/%2e|%2f|%5c/i.test(raw.split(/[?#]/)[0])) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase();
  // a public name only: no IP literal, no single label, no local name
  if (!host.includes('.') || /^[\d.]+$/.test(host) || host.startsWith('[') || /\.(local|internal|localhost)$/.test(host)) {
    return null;
  }
  if (OTHER_NETWORKS.some((d) => hostIs(host, d))) return null;
  u.hash = '';
  let platform: SocialPlatform | 'web' | null = 'web';
  if (hostIs(host, 'instagram.com')) {
    // a link copied from a profile carries the account first (`/brabelclub/reel/<code>/`); the post is the same, so
    // it is kept in the short form, the one the scraper reads and the claim compares
    u.pathname = u.pathname.replace(/^\/[A-Za-z0-9._]{1,30}(?=\/(p|reel|reels|tv)\/[A-Za-z0-9_-]+\/?$)/, '');
    platform = /^\/(p|reel|reels|tv)\/[A-Za-z0-9_-]+\/?$/.test(u.pathname) ? 'instagram' : null;
  } else if (host === 'vm.tiktok.com' || host === 'vt.tiktok.com') {
    platform = /^\/[A-Za-z0-9]+\/?$/.test(u.pathname) ? 'tiktok' : null;
  } else if (hostIs(host, 'tiktok.com')) {
    platform = /^\/@[A-Za-z0-9._]+\/video\/\d+\/?$/.test(u.pathname) || /^\/t\/[A-Za-z0-9]+\/?$/.test(u.pathname) ? 'tiktok' : null;
  }
  if (!platform) return null;
  if (platform === 'web') {
    // by hand, not by `searchParams`: its serializer would rewrite the parameters that stay (`/` into `%2F`)
    const kept = u.search.slice(1).split('&').filter((p) => p !== '' && !TRACKING_PARAM.test(p.split('=')[0]));
    u.search = kept.length > 0 ? `?${kept.join('&')}` : '';
  } else {
    u.search = '';
  }
  const href = u.href;
  if (href.length > IMPORT_URL_MAX_CHARS || CLAIM_REFUSES_URL.test(href)) return null;
  return { url: href, platform };
}

function decodeBase64(value: string): Uint8Array | null {
  try {
    const bin = atob(value.replace(/\s/g, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/**
 * The body of §6.1 of the study, or the answer that refuses it. `ownContent` must be `true` (item 2.h.ii: without
 * the mark the import does not start); exactly one source field, the one of `kind`.
 */
export function parseImportRequest(body: unknown): ParsedRequest {
  if (!isPlainObject(body) || body.ownContent !== true) return invalid();
  if (typeof body.importId !== 'string' || !UUID_RE.test(body.importId)) return invalid();
  const importId = body.importId.toLowerCase();
  const src = body.source;
  if (!isPlainObject(src)) return invalid();
  const fields = ['url', 'text', 'pdfBase64'].filter((k) => src[k] !== undefined && src[k] !== null);
  const field = src.kind === 'url' ? 'url' : src.kind === 'text' ? 'text' : src.kind === 'pdf' ? 'pdfBase64' : null;
  if (!field || fields.length !== 1 || fields[0] !== field || typeof src[field] !== 'string') return invalid();
  const value = src[field] as string;

  if (src.kind === 'text') {
    const text = value.trim();
    if (!text) return refused('empty');
    if (Array.from(text).length > IMPORT_TEXT_MAX_CHARS) return refused('too_long');
    return { ok: true, request: { importId, source: { kind: 'text', text } } };
  }
  if (src.kind === 'pdf') {
    if (!value.trim()) return refused('empty');
    const bytes = decodeBase64(value);
    if (!bytes) return invalid();
    if (bytes.length === 0) return refused('empty');
    if (bytes.length > IMPORT_PDF_MAX_BYTES) return refused('too_long');
    if (new TextDecoder().decode(bytes.subarray(0, 5)) !== '%PDF-') return invalid();
    return { ok: true, request: { importId, source: { kind: 'pdf', bytes } } };
  }
  const url = value.trim();
  if (!url) return refused('empty');
  const known = classifySourceUrl(url);
  if (!known) return refused('unsupported_url');
  return { ok: true, request: { importId, source: { kind: 'url', ...known } } };
}

// ── the claim and the answer ───────────────────────────────────────────────────────────────────

export interface ImportLimits {
  dailyImports: number;
  videoMaxSeconds: number;
  tipMaxChars: number;
}

export interface ClaimRow {
  allowed: boolean;
  reason: string | null;
  state: string | null;
  isNew: boolean;
  limits: ImportLimits;
  /**
   * Only with `no_network_registered` and `author_mismatch` (else null): the platform of the link, the `@` of a
   * TikTok link (null for Instagram and a short link) and the host of a page without `www.`, as the claim compared.
   */
  author: { platform: string | null; handle: string | null; host: string | null };
}

/** The one row of `drive.claim_route_import_as` (§13.4), or `null` when it is not that shape. */
export function parseClaimRow(data: unknown): ClaimRow | null {
  const row = Array.isArray(data) ? data[0] : data;
  if (!isPlainObject(row) || typeof row.allowed !== 'boolean') return null;
  const n = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null);
  const text = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null);
  const daily = n(row.daily_imports), video = n(row.video_max_seconds), tip = n(row.tip_max_chars);
  if (daily === null || video === null || tip === null) return null;
  return {
    allowed: row.allowed,
    reason: typeof row.reason === 'string' ? row.reason : null,
    state: typeof row.state === 'string' ? row.state : null,
    isNew: row.is_new === true,
    limits: { dailyImports: daily, videoMaxSeconds: video, tipMaxChars: tip },
    author: { platform: text(row.platform), handle: text(row.handle), host: text(row.host) },
  };
}

export interface ImportJob {
  userId: string;
  importId: string;
  source: ImportSource;
  limits: ImportLimits;
}

export interface ClaimArgs {
  importId: string;
  sourceKind: 'url' | 'text' | 'pdf';
  sourceUrl: string | null;
  sourcePlatform: SocialPlatform | 'web' | null;
  bodyHash: string;
}

export interface HandlerDeps {
  /** `drive.claim_route_import_as` with the user id of the token; `{ error }` when the database failed. */
  claim: (userId: string, args: ClaimArgs) => Promise<ClaimRow | { error: string | null }>;
  /** Runs the job after the answer (`EdgeRuntime.waitUntil`). Called only for a new import. */
  startWork: (job: ImportJob) => void;
}

export interface HandlerAnswer {
  status: number;
  body: Record<string, unknown>;
  outcome: string;
}

export async function sha256Hex(raw: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The answer of the Edge Function to one call. `userId` is the token's (`auth.getUser`), never the body's; `null`
 * is 401 before anything is read. `rawBody` is the body as it came, `null` when it passed the size cap: its sha256
 * ties a retry to the same import.
 */
export async function handleImportRequest(rawBody: string | null, userId: string | null, deps: HandlerDeps): Promise<HandlerAnswer> {
  if (!userId) return { status: 401, body: { error: 'unauthorized' }, outcome: 'unauthorized' };
  if (rawBody === null) return { status: 422, body: { error: 'source_refused', reason: 'too_long' }, outcome: 'refused' };
  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return { status: 400, body: { error: 'invalid_body' }, outcome: 'invalid_body' };
  }
  const parsed = parseImportRequest(body);
  if (!parsed.ok) return { status: parsed.status, body: parsed.body, outcome: parsed.status === 400 ? 'invalid_body' : 'refused' };
  const { importId, source } = parsed.request;

  const claim = await deps.claim(userId, {
    importId,
    sourceKind: source.kind,
    sourceUrl: source.kind === 'url' ? source.url : null,
    sourcePlatform: source.kind === 'url' ? source.platform : null,
    bodyHash: await sha256Hex(rawBody),
  }).catch(() => ({ error: null }));
  if ('error' in claim) return { status: 503, body: { error: 'unavailable' }, outcome: 'claim_failed' };

  if (claim.allowed) {
    if (claim.isNew) {
      deps.startWork({ userId, importId, source, limits: claim.limits });
      return { status: 202, body: { importId, state: 'queued' }, outcome: 'started' };
    }
    return { status: 200, body: { importId, state: claim.state ?? 'queued' }, outcome: 'again' };
  }
  switch (claim.reason) {
    case 'not_allowed':
      return { status: 403, body: { error: 'not_allowed' }, outcome: 'not_allowed' };
    case 'conflict':
      return { status: 409, body: { error: 'import_conflict' }, outcome: 'conflict' };
    // §13.4: the authorship read now. null of account_owns_source is no_network_registered, false is author_mismatch.
    // The answer names the network and the @ or the host the claim compared (spec of the Portal §11.2), so the
    // Portal does not parse the link: `handle` for a network, `host` for a page.
    case 'no_network_registered':
    case 'author_mismatch': {
      const { platform, handle, host } = claim.author;
      const who = platform === 'web' ? { platform, host } : platform ? { platform, handle } : {};
      return { status: 422, body: { error: 'source_refused', reason: claim.reason, ...who }, outcome: 'refused' };
    }
    // BR-ROTA-006 item 2.h.viii: the number is the database's (core.route_import_limits), given back by the claim
    case 'daily_limit':
      return { status: 429, body: { error: 'limit', reason: 'daily_limit', daily_imports: claim.limits.dailyImports }, outcome: 'limit' };
    default:
      return { status: 503, body: { error: 'unavailable' }, outcome: 'claim_unknown' };
  }
}

// ── what the model answers, and what is kept of it ─────────────────────────────────────────────

export const POINT_TYPES = ['attraction', 'establishment'] as const;
export const ESTABLISHMENT_TYPES = ['restaurant', 'bar', 'cafe', 'shop', 'hotel', 'guesthouse', 'service'] as const;
export type Evidence = 'text' | 'caption' | 'speech' | 'on_screen';

export interface ValidPlace {
  index: number;
  name: string;
  /** The name passed 60 and was cut: the author shortens it in the review (item 2.h.iv). */
  name_truncated: boolean;
  locality: string | null;
  admin_area: string | null;
  country_code: string | null;
  description: string;
  description_truncated: boolean;
  point_type: (typeof POINT_TYPES)[number];
  establishment_type: (typeof ESTABLISHMENT_TYPES)[number] | null;
  evidence: Evidence;
}

export interface ValidExtraction {
  title: string | null;
  textLanguage: string | null;
  places: ValidPlace[];
  dropped: Record<string, number>;
}

/** Lower case, accents and punctuation out, blanks made one: for "does this name appear in the source". */
export function foldForName(s: string): string {
  return s.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Lower case, quotes and dashes unified, blanks made one; accents and words untouched: for "is this literal". */
export function foldForLiteral(s: string): string {
  return s
    .normalize('NFC')
    .toLowerCase()
    .replace(/[‘’‛´`]/g, "'")
    .replace(/[“”«»]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Item 2.h.iv: "lugar cujo nome não aparece na fonte sai". Similar, not equal: the whole folded name inside the
 * folded source, or most of its words (of 3 letters or more) as words of the source.
 */
export function nameAppearsInSource(name: string, foldedSource: string): boolean {
  const n = foldForName(name);
  if (!n) return false;
  if (` ${foldedSource} `.includes(` ${n} `)) return true;
  const words = new Set(foldedSource.split(' '));
  const significant = n.split(' ').filter((w) => w.length >= 3);
  if (significant.length === 0) return false;
  const found = significant.filter((w) => words.has(w)).length;
  return found / significant.length >= 0.6;
}

/** Item 2.h.iv: the text of a place is a passage of the source, without rewriting (closing punctuation aside). */
export function isLiteralPassage(passage: string, literalSource: string): boolean {
  const p = foldForLiteral(passage).replace(/^["'\s]+|["'\s.,;:!?…]+$/g, '');
  return p.length > 0 && literalSource.includes(p);
}

/**
 * Item 2.h.iv: a text past `max` characters is cut at the last whole sentence before `max`; with no whole sentence
 * there, at the last blank. Counts characters as the database does (code points).
 */
export function cutAtLastSentence(text: string, max: number): { text: string; cut: boolean } {
  const chars = Array.from(text);
  if (chars.length <= max) return { text, cut: false };
  const head = chars.slice(0, max).join('');
  let end = -1;
  for (const m of head.matchAll(/[.!?…](?=\s|$)/g)) end = m.index! + m[0].length;
  if (end > 0) return { text: head.slice(0, end).trim(), cut: true };
  const blank = head.lastIndexOf(' ');
  return { text: (blank > 0 ? head.slice(0, blank) : head).trim(), cut: true };
}

function cutName(name: string): { name: string; cut: boolean } {
  const chars = Array.from(name);
  if (chars.length <= PLACE_NAME_MAX_CHARS) return { name, cut: false };
  const head = chars.slice(0, PLACE_NAME_MAX_CHARS).join('');
  const blank = head.lastIndexOf(' ');
  return { name: (blank > 20 ? head.slice(0, blank) : head).trim(), cut: true };
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const strOrNull = (v: unknown, max: number): string | null => {
  const s = str(v);
  return s && Array.from(s).length <= max ? s : null;
};

type Area = Pick<ValidPlace, 'locality' | 'admin_area' | 'country_code'>;

/** The city, region and country of a place or of the whole source, as the model gave them (validated). */
function areaOf(v: unknown): Area {
  if (!isPlainObject(v)) return { locality: null, admin_area: null, country_code: null };
  const cc = str(v.country_code).toUpperCase();
  return {
    locality: strOrNull(v.locality, 120),
    admin_area: strOrNull(v.admin_area, 120),
    country_code: /^[A-Z]{2}$/.test(cc) ? cc : null,
  };
}

export interface ExtractionContext {
  /** Every text the place may be quoted from: the caption, the pasted text, the page, and the model's transcripts. */
  sources: string[];
  /** A post: evidence is the model's (caption, speech, on screen); else every place is `text`. */
  isPost: boolean;
  tipMaxChars: number;
}

/**
 * The answer of the model, validated (study 4.1 and C2), or `null` when it is not the asked shape (the caller asks
 * once more). Places keep the order of the source. `dropped` counts what left: `invented_name`, `not_literal` (the
 * text, the place stays with its name) and `over_limit`.
 */
export function validateExtraction(raw: unknown, ctx: ExtractionContext): ValidExtraction | null {
  if (!isPlainObject(raw) || !Array.isArray(raw.places)) return null;
  const foldedName = foldForName(ctx.sources.join('\n'));
  const literal = foldForLiteral(ctx.sources.join('\n'));
  const dropped: Record<string, number> = {};
  const drop = (k: string) => (dropped[k] = (dropped[k] ?? 0) + 1);
  const area = areaOf(raw.area);
  const places: ValidPlace[] = [];
  for (const item of raw.places) {
    if (!isPlainObject(item)) continue;
    const fullName = str(item.name);
    if (!fullName || !nameAppearsInSource(fullName, foldedName)) {
      drop('invented_name');
      continue;
    }
    if (places.length >= IMPORT_PLACES_MAX) {
      drop('over_limit');
      continue;
    }
    const { name, cut: nameCut } = cutName(fullName);
    let description = str(item.author_text);
    if (description && !isLiteralPassage(description, literal)) {
      drop('not_literal');
      description = '';
    }
    const { text, cut } = cutAtLastSentence(description, ctx.tipMaxChars);
    const pointType = POINT_TYPES.includes(item.point_type as never) ? item.point_type as ValidPlace['point_type'] : 'attraction';
    const est = pointType === 'establishment' && ESTABLISHMENT_TYPES.includes(item.establishment_type as never)
      ? item.establishment_type as ValidPlace['establishment_type']
      : null;
    const evidence: Evidence = !ctx.isPost
      ? 'text'
      : item.evidence === 'speech' || item.evidence === 'on_screen' ? item.evidence : 'caption';
    // #1491, item 2.h.vii: the city comes from the source. A place the source gives no city of takes the one the
    // whole source is about (a heading, "three days in Florence"); the account's own city is never a fallback.
    const own = areaOf(item);
    const where = own.locality ? own : area;
    places.push({
      index: places.length,
      name,
      name_truncated: nameCut,
      locality: where.locality,
      admin_area: where.admin_area,
      country_code: where.country_code,
      description: text,
      description_truncated: cut,
      point_type: pointType,
      establishment_type: est,
      evidence,
    });
  }
  const lang = str(raw.text_language).toLowerCase();
  const title = str(raw.title);
  return {
    title: title ? cutAtLastSentence(title, IMPORT_TITLE_MAX_CHARS).text || null : null,
    textLanguage: ASSIST_LANGUAGES.has(lang) ? lang : null,
    places,
    dropped,
  };
}

// ── where each place is ────────────────────────────────────────────────────────────────────────

export interface Box {
  south: number;
  west: number;
  north: number;
  east: number;
}

export type Precision = 'poi' | 'street' | 'city';

export interface GeoHit {
  lat: number;
  lng: number;
  label: string | null;
  precision: Precision;
  box: Box | null;
}

/**
 * A search that found nothing is `null`; `skip` is a search not made (the queue of the app is full, no time, or the
 * provider failed). `place` searches inside the box of the city, or, when the city was not found, in its country.
 */
export interface Geocoder {
  city(q: { city: string; state: string | null; countryCode: string | null }): Promise<GeoHit | null | 'skip'>;
  place(q: { name: string; city: string; box: Box | null; countryCode: string | null }): Promise<GeoHit | null | 'skip'>;
  /** Requests that went to the provider (the cache answers count nothing). */
  calls(): number;
}

/**
 * A POI of the Tuggi the editor offers in place of the pin (#1490, BR-ROTA-006 item 2.h.ix). The database chooses
 * them, orders them by `score` and caps how many; the document carries them as they come.
 */
export interface PoiCandidate {
  attraction_id: string;
  name: string;
  category: string | null;
  city: string | null;
  latitude: number;
  longitude: number;
  image_url: string | null;
  has_story: boolean;
  score: number;
}

/**
 * One place of `core.route_import_match`. The match fields come only for a place with a POI scoring high enough;
 * `candidates` comes once the migration of #1490 is applied, and before that is absent.
 */
export interface MatchRow {
  index: number;
  attraction_id?: string | null;
  name?: string;
  lat?: number;
  lng?: number;
  score?: number;
  confirmed?: boolean;
  candidates?: unknown;
}

type MatchedRow = MatchRow & { attraction_id: string; name: string; lat: number; lng: number; score: number; confirmed: boolean };

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isMatched = (r: MatchRow): r is MatchedRow =>
  typeof r.attraction_id === 'string' && isFiniteNumber(r.lat) && isFiniteNumber(r.lng);
const textOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/**
 * The candidates of a place in the shape of the contract (portal-roteiros §13.3), in the order the database gave.
 * Absent, or not a list, is `[]`: the function before #1490 does not send them. An element without an id or a
 * position is dropped, because the editor could neither show nor add it.
 */
export function readCandidates(raw: unknown): PoiCandidate[] {
  if (!Array.isArray(raw)) return [];
  const out: PoiCandidate[] = [];
  for (const c of raw) {
    if (!isPlainObject(c) || typeof c.attraction_id !== 'string' || !UUID_RE.test(c.attraction_id)) continue;
    if (!isFiniteNumber(c.latitude) || !isFiniteNumber(c.longitude)) continue;
    out.push({
      attraction_id: c.attraction_id,
      name: typeof c.name === 'string' ? c.name : '',
      category: textOrNull(c.category),
      city: textOrNull(c.city),
      latitude: c.latitude,
      longitude: c.longitude,
      image_url: textOrNull(c.image_url),
      has_story: c.has_story === true,
      score: isFiniteNumber(c.score) ? c.score : 0,
    });
  }
  return out;
}

/** `core.route_import_match` (§13.7): one call for all the places with a box. */
export type MatchPois = (places: Array<{ index: number; name: string } & Box>) => Promise<MatchRow[]>;

/** The database takes a city box of at most 1 degree per side (`route_import_match`). */
export const MATCH_BOX_MAX_DEG = 1;
/** A city that came back as a point gets a box of this half side. */
const POINT_BOX_HALF_DEG = 0.05;

/** The box of a city, made fit for `route_import_match`: never empty, never over 1 degree per side. */
export function matchBox(hit: GeoHit): Box {
  const b = hit.box ?? { south: hit.lat, north: hit.lat, west: hit.lng, east: hit.lng };
  const fit = (lo: number, hi: number, center: number, min: number, maxAbs: number): [number, number] => {
    let a = lo, z = hi;
    if (z - a > MATCH_BOX_MAX_DEG) [a, z] = [center - MATCH_BOX_MAX_DEG / 2, center + MATCH_BOX_MAX_DEG / 2];
    if (z - a < 1e-6) [a, z] = [center - POINT_BOX_HALF_DEG, center + POINT_BOX_HALF_DEG];
    return [Math.max(min, a), Math.min(maxAbs, z)];
  };
  const [south, north] = fit(b.south, b.north, hit.lat, -90, 90);
  const [west, east] = fit(b.west, b.east, hit.lng, -180, 180);
  return { south, west, north, east };
}

const unconfirmedEvidence = (e: Evidence) => e === 'speech' || e === 'on_screen';

/**
 * Study 4.2 and item 2.h.vii: the city of each place (one search per distinct city), then the POIs of the Tuggi
 * that can be a stop inside its box, then the geocoder for what did not match. A city the geocoder does not find
 * leaves its places without a box, and they are still searched by name in the country of the city. A place with no
 * city stays without position (the author marks the pin, #1491). `confirmed` is false for a suggestion the author confirms: a POI scored
 * between 0.4 and 0.6, a point of city precision, and anything only the speech or the screen told (item 2.h.v).
 * Each place also carries `candidates` (#1490, item 2.h.ix): the POIs the editor offers in place of the pin.
 */
export async function locatePlaces(
  places: ValidPlace[],
  deps: { match: MatchPois; geocoder: Geocoder },
): Promise<{ places: Array<Record<string, unknown>>; osm: boolean }> {
  const cityKey = (p: ValidPlace) => p.locality ? JSON.stringify([foldForName(p.locality), foldForName(p.admin_area ?? ''), p.country_code]) : null;
  const cities = new Map<string, GeoHit | null>();
  for (const p of places) {
    const key = cityKey(p);
    if (!key || cities.has(key)) continue;
    const hit = await deps.geocoder.city({ city: p.locality!, state: p.admin_area, countryCode: p.country_code });
    cities.set(key, hit === 'skip' ? null : hit);
  }
  const boxOf = (p: ValidPlace): Box | null => {
    const key = cityKey(p);
    const hit = key ? cities.get(key) : null;
    return hit ? matchBox(hit) : null;
  };

  const withBox = places.map((p) => ({ p, box: boxOf(p) })).filter((x): x is { p: ValidPlace; box: Box } => x.box !== null);
  const rows = withBox.length > 0
    ? await deps.match(withBox.map(({ p, box }) => ({ index: p.index, name: p.name, ...box })))
    : [];
  const byIndex = new Map(rows.filter(isMatched).map((r) => [r.index, r]));
  const candidatesByIndex = new Map(rows.map((r) => [r.index, readCandidates(r.candidates)]));

  let osm = false;
  const out: Array<Record<string, unknown>> = [];
  for (const p of places) {
    const shaky = unconfirmedEvidence(p.evidence);
    let match: Record<string, unknown> = { kind: 'none' };
    const poi = byIndex.get(p.index);
    // #1490: every place carries its list, `[]` when the database had none or did not send it
    const candidates = candidatesByIndex.get(p.index) ?? [];
    const box = boxOf(p);
    if (poi) {
      match = {
        kind: 'poi',
        attraction_id: poi.attraction_id,
        name: poi.name,
        lat: poi.lat,
        lng: poi.lng,
        score: poi.score,
        confirmed: poi.confirmed && !shaky,
      };
    } else if (p.locality) {
      const hit = await deps.geocoder.place({ name: p.name, city: p.locality, box, countryCode: p.country_code });
      if (hit && hit !== 'skip') {
        osm = true;
        match = {
          kind: 'geocoded',
          lat: hit.lat,
          lng: hit.lng,
          precision: hit.precision,
          provider: 'nominatim',
          label: hit.label,
          confirmed: hit.precision !== 'city' && !shaky,
        };
      }
    }
    const { index: _i, ...rest } = p;
    out.push({ index: p.index, ...rest, match, candidates });
  }
  return { places: out, osm };
}

// ── Nominatim, behind the cache and the one-per-second slot of the app (§13.6) ─────────────────

export interface CacheRow {
  lat: number | null;
  lng: number | null;
  label: string | null;
  precision_level: Precision | null;
  bbox_south: number | null;
  bbox_west: number | null;
  bbox_north: number | null;
  bbox_east: number | null;
  queried_at: string;
}

export interface NominatimDeps {
  cacheGet: (queryKey: string) => Promise<CacheRow | null>;
  cachePut: (queryKey: string, row: Record<string, unknown>) => Promise<void>;
  /** `core.geocode_take_slot('nominatim')`: ms to wait, `null` to give up. */
  takeSlot: () => Promise<number | null>;
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  /** No search starts past this instant (the function has 400 s, and the model already took its part). */
  deadline: number;
  /** One line, no PII: why a request failed (the HTTP status, the kind of error), never the text searched. */
  log: (line: string) => void;
}

/** What each search came to, counted for the log of the import. */
export const GEOCODE_OUTCOMES = ['cached', 'hit', 'empty', 'skip_slot', 'skip_deadline', 'http_error', 'fetch_error'] as const;
export type GeocodeOutcome = typeof GEOCODE_OUTCOMES[number];

/** `hit:3,empty:10,...`, every outcome in a fixed order, for the line `outcome=ready`. */
export function formatGeocodeOutcomes(counts: Record<GeocodeOutcome, number>): string {
  return GEOCODE_OUTCOMES.map((o) => `${o}:${counts[o] ?? 0}`).join(',');
}

/**
 * The name of a city without the words a writer adds around it ("Luxembourg City", "Ciudad de Panamá"). OSM keeps
 * the bare name, and Nominatim finds no city nor any place whose query carries the extra word (#1479, measured
 * 2026-12-08: `city=Luxembourg City` is empty, `city=Luxembourg` is the city).
 */
export function bareCityName(city: string): string {
  const bare = city.trim()
    .replace(/^(city of|ciudad de|cidade de|ville de|città di)\s+/i, '')
    .replace(/\s+(city|\(city\))$/i, '')
    .trim();
  return bare || city.trim();
}

export const NOMINATIM_SEARCH = 'https://nominatim.openstreetmap.org/search';
/** The usage policy asks for an agent and a referer that name the app. */
export const NOMINATIM_HEADERS = {
  'User-Agent': 'TuggiRouteImport/1.0 (+https://partner.tuggi.app)',
  Referer: 'https://partner.tuggi.app/',
};
/** §13.6: a search that found nothing is asked again after 30 days; a found one is kept for good. */
export const GEOCODE_EMPTY_RETRY_MS = 30 * 24 * 3600 * 1000;

/** §13.6: the key the database accepts, lower case, blanks made one space, trimmed. */
export function geocodeQueryKey(parts: Array<string | number | null>): string {
  return parts.map((p) => (p === null ? '' : String(p))).join('|').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 500).trim();
}

/** The precision of a Nominatim result by its `place_rank` (30 a house or a POI, 26 a street, 16 a city). */
export function precisionOfRank(rank: unknown): Precision {
  const r = typeof rank === 'number' ? rank : Number(rank);
  if (r >= 28) return 'poi';
  if (r >= 26) return 'street';
  return 'city';
}

function hitFromCache(row: CacheRow): GeoHit | null {
  if (row.lat === null || row.lng === null) return null;
  const box = row.bbox_south !== null && row.bbox_west !== null && row.bbox_north !== null && row.bbox_east !== null
    ? { south: row.bbox_south, west: row.bbox_west, north: row.bbox_north, east: row.bbox_east }
    : null;
  return { lat: row.lat, lng: row.lng, label: row.label, precision: row.precision_level ?? 'city', box };
}

/** The first result of a `format=jsonv2` answer, or `null`. */
export function hitFromNominatim(body: unknown): (GeoHit & { osmType: string | null; osmId: number | null }) | null {
  const first = Array.isArray(body) ? body[0] : null;
  if (!isPlainObject(first)) return null;
  const lat = Number(first.lat), lng = Number(first.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const bb = Array.isArray(first.boundingbox) ? first.boundingbox.map(Number) : [];
  const box = bb.length === 4 && bb.every(Number.isFinite) && bb[0] <= bb[1] && bb[2] <= bb[3]
    ? { south: bb[0], north: bb[1], west: bb[2], east: bb[3] }
    : null;
  const osmType = ['node', 'way', 'relation'].includes(String(first.osm_type)) ? String(first.osm_type) : null;
  const osmId = Number.isSafeInteger(Number(first.osm_id)) && Number(first.osm_id) > 0 ? Number(first.osm_id) : null;
  const label = typeof first.display_name === 'string' ? first.display_name.slice(0, 500) : null;
  return { lat, lng, label, precision: precisionOfRank(first.place_rank), box, osmType, osmId };
}

type SearchKind = 'city' | 'city_bare' | 'place' | 'place_country';

export function nominatimGeocoder(deps: NominatimDeps): Geocoder & { outcomes(): Record<GeocodeOutcome, number> } {
  let calls = 0;
  const counts = Object.fromEntries(GEOCODE_OUTCOMES.map((o) => [o, 0])) as Record<GeocodeOutcome, number>;
  const done = <T>(outcome: GeocodeOutcome, value: T): T => {
    counts[outcome] += 1;
    return value;
  };
  const search = async (kind: SearchKind, key: string, params: Record<string, string>): Promise<GeoHit | null | 'skip'> => {
    const cached = await deps.cacheGet(key).catch(() => null);
    if (cached && (cached.lat !== null || deps.now() - Date.parse(cached.queried_at) < GEOCODE_EMPTY_RETRY_MS)) {
      return done('cached', hitFromCache(cached));
    }
    if (deps.now() >= deps.deadline) return done('skip_deadline', 'skip');
    const wait = await deps.takeSlot().catch(() => null);
    if (wait === null) return done('skip_slot', 'skip');
    if (deps.now() + wait >= deps.deadline) return done('skip_deadline', 'skip');
    if (wait > 0) await deps.sleep(wait);
    calls += 1;
    let body: unknown;
    try {
      const qs = new URLSearchParams({ format: 'jsonv2', limit: '1', ...params });
      const res = await deps.fetch(`${NOMINATIM_SEARCH}?${qs}`, { headers: NOMINATIM_HEADERS, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) {
        // a refusal is not cached: the next import asks again
        deps.log(`geocode_http status=${res.status} kind=${kind}`);
        return done('http_error', 'skip');
      }
      body = await res.json();
    } catch (err) {
      deps.log(`geocode_fetch error=${err instanceof Error ? err.name : 'unknown'} kind=${kind}`);
      return done('fetch_error', 'skip');
    }
    const hit = hitFromNominatim(body);
    counts[hit ? 'hit' : 'empty'] += 1;
    await deps.cachePut(key, {
      lat: hit?.lat ?? null,
      lng: hit?.lng ?? null,
      label: hit?.label ?? null,
      precision_level: hit?.precision ?? null,
      osm_type: hit?.osmType ?? null,
      osm_id: hit?.osmId ?? null,
      bbox_south: hit?.box?.south ?? null,
      bbox_west: hit?.box?.west ?? null,
      bbox_north: hit?.box?.north ?? null,
      bbox_east: hit?.box?.east ?? null,
      queried_at: new Date(deps.now()).toISOString(),
    }).catch(() => {});
    return hit ? { lat: hit.lat, lng: hit.lng, label: hit.label, precision: hit.precision, box: hit.box } : null;
  };
  const structuredCity = (kind: SearchKind, city: string, state: string | null, countryCode: string | null) => {
    const params: Record<string, string> = { city };
    if (state) params.state = state;
    if (countryCode) params.countrycodes = countryCode.toLowerCase();
    return search(kind, geocodeQueryKey(['city', city, state, countryCode]), params);
  };
  return {
    // The structured search first. Found nothing: once more with the bare name and no state, because the model
    // writes "Luxembourg City" or a state in its own language, and a free text query is no city (it gave a bar).
    city: async ({ city, state, countryCode }) => {
      const hit = await structuredCity('city', city, state, countryCode);
      const bare = bareCityName(city);
      if (hit !== null || (bare === city && !state)) return hit;
      return await structuredCity('city_bare', bare, null, countryCode);
    },
    // Inside the box of the city the name alone: the box is the city, and a city word Nominatim does not know
    // empties the answer. Without a box, the name and the bare city in the country, never the whole world.
    place: ({ name, city, box, countryCode }) => {
      const cc = countryCode ? countryCode.toLowerCase() : null;
      if (box) {
        const viewbox = [box.west, box.north, box.east, box.south].map((n) => n.toFixed(3)).join(',');
        const params: Record<string, string> = { q: name, viewbox, bounded: '1' };
        if (cc) params.countrycodes = cc;
        return search('place', geocodeQueryKey(['place', name, countryCode, viewbox]), params);
      }
      const text = `${name}, ${bareCityName(city)}`;
      const params: Record<string, string> = { q: text };
      if (cc) params.countrycodes = cc;
      return search('place_country', geocodeQueryKey(['place', text, countryCode, null]), params);
    },
    calls: () => calls,
    outcomes: () => ({ ...counts }),
  };
}

// ── the background work ────────────────────────────────────────────────────────────────────────

export type ExtractionInput =
  | { kind: 'text'; text: string }
  | { kind: 'pdf'; bytes: Uint8Array }
  | { kind: 'post'; caption: string; video: MediaRef | null; images: MediaRef[]; videoMaxSeconds: number };

export interface ExtractionOutput {
  raw: unknown;
  model: string;
  tokensIn: number;
  tokensOut: number;
}

export type ExtractErrorCode = 'provider' | 'media_fetch_failed' | 'video_too_long';

export class ExtractError extends Error {
  constructor(readonly code: ExtractErrorCode, readonly mediaSeconds: number | null = null, readonly tokens = { in: 0, out: 0 }) {
    super(code);
    this.name = 'ExtractError';
  }
}

export interface FinishArgs {
  state: 'ready' | 'failed';
  result: Record<string, unknown> | null;
  errorCode: string | null;
  model: string | null;
  promptVersion: string | null;
  tokensIn: number;
  tokensOut: number;
  geocodeCalls: number;
  mediaKind: MediaKind | null;
  mediaSeconds: number | null;
  scraperProvider: 'open' | 'apify' | null;
  scraperActor: string | null;
  scraperCostUsd: number | null;
}

export interface PipelineDeps {
  /**
   * `drive.set_route_import_state_as`; the state after the call. Throws when the database refuses. The `@` and the
   * kind of media of a post go once, when the scraper answered.
   */
  setState: (state: 'fetching' | 'reading' | 'matching', handle?: string, mediaKind?: MediaKind) => Promise<string>;
  /** `drive.finish_route_import_as`, once. */
  finish: (args: FinishArgs) => Promise<void>;
  /** The reader of posts of a network (`providerFor`). */
  social: (platform: SocialPlatform) => SocialFetcher;
  /** The length of a video from the head of its file, when the provider did not say. */
  probeSeconds: (media: MediaRef) => Promise<number | null>;
  /** The readable text of a page of the account's own site. Throws when it cannot be read without login or script. */
  fetchPage: (url: string) => Promise<string>;
  /** The model reads the source (Gemini), asking once more when the answer is not JSON (study C3). Throws `ExtractError`. */
  extract: (input: ExtractionInput) => Promise<ExtractionOutput>;
  locate: (places: ValidPlace[]) => Promise<{
    places: Array<Record<string, unknown>>;
    osm: boolean;
    geocodeCalls: number;
    geocodeOutcomes: Record<GeocodeOutcome, number>;
  }>;
  /** One line, no PII: the import id, the step and the outcome. */
  log: (line: string) => void;
}

/** The step a run stopped at, for the log and the tests. */
export type RunOutcome =
  | 'ready'
  | 'author_mismatch'
  | `failed:${string}`
  | 'lost';

/**
 * Item 2.h, in the order of §13.2. The author of a post is checked by the database the moment the scraper answers,
 * and a post that is not the account's stops right there: no video downloaded, no model called, no finish (the
 * move already wrote `failed` / `author_mismatch`). A video longer than `video_max_seconds` stops before it is
 * downloaded. Any other failure finishes `failed` with its code; a finish the database refuses (the import timed
 * out meanwhile) is `lost` and the sweep keeps its `timeout`.
 */
export async function runRouteImport(job: ImportJob, deps: PipelineDeps): Promise<RunOutcome> {
  const cost: Omit<FinishArgs, 'state' | 'result' | 'errorCode'> = {
    model: null,
    promptVersion: null,
    tokensIn: 0,
    tokensOut: 0,
    geocodeCalls: 0,
    mediaKind: null,
    mediaSeconds: null,
    scraperProvider: null,
    scraperActor: null,
    scraperCostUsd: null,
  };
  const tag = `import=${job.importId}`;
  const fail = async (code: string): Promise<RunOutcome> => {
    try {
      await deps.finish({ state: 'failed', result: null, errorCode: code, ...cost });
      deps.log(`${tag} outcome=failed code=${code}`);
      return `failed:${code}`;
    } catch {
      deps.log(`${tag} outcome=lost code=${code}`);
      return 'lost';
    }
  };

  try {
    const src = job.source;
    let input: ExtractionInput;
    let sources: string[] = [];
    let isPost = false;

    if (src.kind === 'url' && src.platform !== 'web') {
      await deps.setState('fetching');
      const fetcher = deps.social(src.platform);
      let post;
      try {
        post = await fetcher.fetchPost(src.url, src.platform);
      } catch (err) {
        cost.scraperProvider = fetcher.provider;
        return await fail(err instanceof SocialFetchError ? err.code : 'scraper');
      }
      cost.scraperProvider = post.provider;
      cost.scraperActor = post.actor;
      cost.scraperCostUsd = post.costUsd;
      cost.mediaKind = post.mediaKind;
      // the database refuses an empty @ (22023): a scraper that gave none failed
      if (!post.handle) return await fail('scraper');
      // BR-ROTA-006 item 2.h.ii: the database compares the @ of the scraper with the networks of the account, for every
      // post (the @ of a TikTok link does not prove the author, security review of #1478), before anything is
      // downloaded. The kind of media goes with it, so the Portal says "watching the video" from here (spec §11.1).
      const after = await deps.setState('fetching', post.handle, post.mediaKind);
      if (after === 'failed') {
        deps.log(`${tag} outcome=author_mismatch provider=${post.provider}`);
        return 'author_mismatch';
      }
      if (post.video) {
        const seconds = post.mediaSeconds ?? await deps.probeSeconds(post.video);
        cost.mediaSeconds = seconds;
        // item 2.h.v: a longer video is refused before it is downloaded
        if (seconds !== null && seconds > job.limits.videoMaxSeconds) return await fail('video_too_long');
      }
      input = { kind: 'post', caption: post.caption, video: post.video, images: post.images, videoMaxSeconds: job.limits.videoMaxSeconds };
      sources = [post.caption];
      isPost = true;
    } else if (src.kind === 'url') {
      await deps.setState('fetching');
      let page: string;
      try {
        page = await deps.fetchPage(src.url);
      } catch (err) {
        // the detail is a code ("status 404", "blocked address not public"), never the page or its address
        deps.log(`${tag} step=page detail=${err instanceof Error ? err.message : 'unknown'}`);
        return await fail('fetch_failed');
      }
      if (Array.from(page).length > IMPORT_PAGE_TEXT_MAX_CHARS) return await fail('too_long');
      input = { kind: 'text', text: page };
      sources = [page];
    } else if (src.kind === 'text') {
      input = { kind: 'text', text: src.text };
      sources = [src.text];
    } else {
      input = { kind: 'pdf', bytes: src.bytes };
    }

    await deps.setState('reading');
    let out: ExtractionOutput;
    try {
      out = await deps.extract(input);
    } catch (err) {
      if (err instanceof ExtractError) {
        cost.tokensIn += err.tokens.in;
        cost.tokensOut += err.tokens.out;
        if (err.mediaSeconds !== null) cost.mediaSeconds = err.mediaSeconds;
        return await fail(err.code);
      }
      return await fail('provider');
    }
    cost.model = out.model;
    cost.promptVersion = ROUTE_IMPORT_PROMPT_VERSION;
    cost.tokensIn += out.tokensIn;
    cost.tokensOut += out.tokensOut;
    const transcripts = isPlainObject(out.raw) ? [str(out.raw.transcript), str(out.raw.on_screen_text)] : [];
    const valid = validateExtraction(out.raw, { sources: [...sources, ...transcripts], isPost, tipMaxChars: job.limits.tipMaxChars });
    if (!valid) return await fail('provider');
    if (valid.places.length === 0) return await fail('no_places');

    await deps.setState('matching');
    const located = await deps.locate(valid.places);
    cost.geocodeCalls = located.geocodeCalls;
    const result = {
      title: valid.title,
      text_language: valid.textLanguage,
      places: located.places,
      dropped: valid.dropped,
    };
    try {
      await deps.finish({ state: 'ready', result, errorCode: null, ...cost });
    } catch {
      deps.log(`${tag} outcome=lost step=finish`);
      return 'lost';
    }
    deps.log(
      `${tag} outcome=ready places=${valid.places.length} geocode=${cost.geocodeCalls} ` +
        `geo=${formatGeocodeOutcomes(located.geocodeOutcomes)} in=${cost.tokensIn} out=${cost.tokensOut}`,
    );
    return 'ready';
  } catch {
    // a move the database refused (the import timed out, or was finished) or a broken dependency
    return await fail('provider');
  }
}
