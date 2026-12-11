/**
 * BR-CONTEUDO-003 — produzir conteúdo é direito de quem tem direito de ligar o
 * guia, e **a recusa é da plataforma, não da tela** (item 5).
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * Producing content spends money per request: one LLM call plus one TTS call,
 * per POI × language. From 2026-08-05 to 2026-08-31 anyone in any state could
 * spend it; since 2026-08-31 only whoever may turn the guide on can. A gate
 * that lives only in the app is not a gate — the published 2.0 build has no
 * OTA (BR-OPERACAO-002), a forged request never runs our JavaScript, and
 * `verify_jwt` answers "who", never "may". So the two functions that spend the
 * money ask here, in their own body, before the first token is bought.
 *
 * THE LIST IS NOT NEW, AND IT IS NOT COPIED (CLAUDE.md §6)
 * -------------------------------------------------------
 * `metered`, `unlimited` — the second condition of BR-MONETIZACAO-049 item 2,
 * which is the same list as BR-MONETIZACAO-055. The resolution of that state
 * has ONE implementation and it is `drive.get_entitlement`
 * (BR-MONETIZACAO-046, `docs/contracts/entitlement.md`): this module calls it
 * and reads `state`. It does not rank, recompute or derive anything, and it
 * never reads the tier label — `free`/`premium`/`pro` decide nothing.
 *
 * THE THIRD CONDITION IS NOT VISIBLE FROM HERE, AND THAT IS WRITTEN DOWN
 * ---------------------------------------------------------------------
 * Item 1 also admits an **open receipt window** (BR-MONETIZACAO-075). That
 * window is a fact OF THE DEVICE that witnessed the store receipt: item 5 of
 * that rule says it produces no state, writes nothing and is not a fourth
 * value of `get_entitlement`, and its edge case says it does not even
 * propagate to a second device of the same account. So the server cannot
 * observe it, and this gate refuses a tourist who paid seconds ago and whose
 * grant has not landed yet. Measured window in production is ~4 s (the app
 * calls `validate-apple-purchase` / `validate-google-purchase` itself, which
 * writes the grant), and the 24 h ceiling only covers a lost webhook. The app
 * gate DOES see the receipt and lets him through, so what he loses is the
 * production, not the access. Registered in `docs/contracts/edge-functions.md`
 * and in the #630 card — do not "fix" it by trusting a receipt sent in the
 * body: a receipt the client asserts is not a receipt the server witnessed.
 *
 * THE GUEST IS ASKED THE SAME QUESTION AS ANY TOURIST (#1021)
 * ------------------------------------------------------------
 * From #1007 to #1021 a guest (Anonymous Sign-Ins, `is_anonymous`) was
 * refused with its own `account_required` before the state was read. On
 * 2026-10-23 the operator decided the guest buys hours and turns the guide on
 * without creating an account, so item 1 of BR-CONTEUDO-003 is read for him
 * like for anyone: `get_entitlement` answers, and `state` decides. A guest with
 * purchased balance is `metered` and produces; a guest without it is `free`
 * and gets the same `not_entitled` as a permanent account. The account is not
 * a condition here, the paid state is. What survives from #1007 is that a
 * guest is never the CMS operator nor the platform, whatever role the request
 * carries: he is always the tourist whose state is read.

 * AN UNRESOLVED STATE REFUSES, AND THE REFUSAL SAYS IT FAILED (#1007)
 * ------------------------------------------------------------------
 * Until 2026-10-22 an unreachable `get_entitlement` ALLOWED the production,
 * read from the entitlement contract's "não trata erro como `free`". That line
 * protects the tourist's STATE on the device, and nothing here touches it: the
 * answer is 503 `entitlement_unavailable`, a failure the caller retries, never
 * the 403 that says "you may not". So nobody is downgraded, and an outage of
 * the database no longer opens the paid generators to every token. Error,
 * timeout, a row without `state`, missing env and a thrown exception are the
 * same answer. Decided by the Tech Lead on the #1007 card.
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

import { getSecretKey } from './secret-key.ts';
import { SYSTEM_AUDIO_LOCALES } from './systemAudioScripts.ts';
import type { AuthResult } from './auth-middleware.ts';
import { checkOfflineToken, OFFLINE_DOWNLOAD_SECRET_ENV } from './offline-download-token.ts';

/**
 * Who is asking. The names are the ones `generate-description` already stamps
 * on `generated_by.source`, and they live here now so the two functions do not
 * classify the same caller twice with two different spellings.
 */
export type ProductionRequesterSource = 'system' | 'cms_admin' | 'app_user';

/** CMS roles that authorise a human-requested production (BR-CONTEUDO-004 item 2.b). */
const CMS_ROLES = ['admin', 'super_admin', 'editor'];

export function classifyProductionRequester(
  role: string | undefined,
): ProductionRequesterSource {
  if (role === 'service_role') return 'system';
  if (role && CMS_ROLES.includes(role)) return 'cms_admin';
  return 'app_user';
}

/**
 * The requester behind an authenticated request. A guest is never an operator nor the platform,
 * whatever role the request carries: he is always the tourist whose state is read. Also decides
 * who the per-request limit of `generate-translated-audio` counts (#1112).
 */
export function productionRequesterOf(auth: AuthResult): ProductionRequesterSource {
  return auth.isAnonymous === true ? 'app_user' : classifyProductionRequester(auth.role);
}

/** Why a production was refused. Each one is a distinct answer to the app (see the response). */
export type ProductionRefusal = 'not_entitled' | 'entitlement_unavailable';

export interface ProductionGateDecision {
  /** May this request spend LLM or TTS? */
  allowed: boolean;
  source: ProductionRequesterSource;
  /**
   * The state `drive.get_entitlement` answered, or `'unresolved'` when the
   * call failed (which is NOT `free` and never becomes it).
   */
  state: 'unlimited' | 'metered' | 'free' | 'unresolved' | 'not_applicable' | 'pending_pass';
  /** Present exactly when `allowed` is false. */
  refusal?: ProductionRefusal;
}

/** The states that carry the right to turn the guide on, hence to produce. */
const PAID_STATES = ['unlimited', 'metered'];

/**
 * The mark of the offline download on a request of `generate-description` (`origin: 'offline'`, sent by
 * `get_offline_area`). BR-CONTEUDO-010 as amended on 2026-12-10 (#1522): what the offline download produces for an
 * account with paid access takes no slot of its day, because offline is paid only (BR-MONETIZACAO-092 item 4) and one
 * download asks up to a thousand items at once. The mark counts only with the token `get_offline_area` signs for the
 * batch (`provenOfflineDownload`) and when the gate read a paid state from the JWT's account; otherwise it is ignored
 * and the item takes its slot.
 */
export const OFFLINE_DOWNLOAD_ORIGIN = 'offline';

/**
 * The fields of a `generate-description` body that only the curation may set: a forced rewrite, a context for the
 * writer, the partner's input and a length. From an app account the function drops them (#1522 security review).
 */
export const CURATION_ONLY_FIELDS = ['force', 'raw_context', 'partner_input', 'audio_duration'] as const;

const isAbsent = (value: unknown) => value === undefined || value === null;

/**
 * The same fields as `generate-description` reads them, for its own caller: nothing from an app account (guest
 * included), whatever its state, the way `generate-translated-audio` drops the caller's text since #1481 (`callerText`).
 * A `raw_context` from the app reached `generateMasterPack`, and the upsert on `core.attraction_descriptions` replaced
 * the narration every tourist hears.
 */
export interface CurationAsks {
  force?: boolean;
  rawContext?: string;
  partnerInput?: unknown;
  audioDuration?: number;
}

export function curationAsksOf(source: ProductionRequesterSource, body: unknown): CurationAsks {
  if (source === 'app_user' || !body || typeof body !== 'object' || Array.isArray(body)) return {};
  const asked = body as Record<string, unknown>;
  return {
    force: asked.force === true,
    rawContext: asked.raw_context as string | undefined,
    partnerInput: asked.partner_input,
    audioDuration: asked.audio_duration as number | undefined,
  };
}

/**
 * #1522 security review: the body is the offline download exactly as `get_offline_area` sends it, a batch of the
 * plain story in a language the app offers (`SYSTEM_AUDIO_LOCALES`, the app's `AUDIO_LANGUAGES`), with no curation
 * field. What goes out without a slot then stays finite: POI x language of the app, each produced once and served
 * from then on, since nothing here may force a rewrite. Any other body with the mark is an ordinary request.
 */
export function isOfflineDownloadBody(body: unknown): boolean {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const asked = body as Record<string, unknown>;
  if (asked.origin !== OFFLINE_DOWNLOAD_ORIGIN || !Array.isArray(asked.requests)) return false;
  // `get_offline_area` sends `force: false`; every other curation field must be absent.
  const plain = (field: string) => isAbsent(asked[field]) || (field === 'force' && asked.force === false);
  if (!CURATION_ONLY_FIELDS.every(plain)) return false;
  return typeof asked.language === 'string' && SYSTEM_AUDIO_LOCALES.includes(asked.language.toLowerCase());
}

/**
 * #1522: the offline download as `get_offline_area` proves it. The plain offline body (`isOfflineDownloadBody`) AND an
 * `offline_token` signed for this account, this language and exactly these ids, not expired
 * (`_shared/offline-download-token.ts`). The mark without the proof is an ordinary request and takes its slot. Without
 * the secret in the environment nobody is exempt, and the log says so without the value.
 */
export async function provenOfflineDownload(
  body: unknown,
  userId: string | undefined,
  functionName: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!isOfflineDownloadBody(body) || !userId) return false;
  const asked = body as Record<string, unknown>;
  const poiIds = (asked.requests as unknown[]).map((item) => (item as { poi_id?: unknown } | null)?.poi_id);
  if (!poiIds.every((id): id is string => typeof id === 'string')) return false;

  const check = await checkOfflineToken(
    asked.offline_token,
    { sub: userId, language: asked.language as string, poiIds },
    Deno.env.get(OFFLINE_DOWNLOAD_SECRET_ENV),
    nowSeconds,
  );
  if (check === 'no_secret') {
    console.error(`[${functionName}] BR-CONTEUDO-010: ${OFFLINE_DOWNLOAD_SECRET_ENV} missing, the offline mark exempts nobody`);
  } else if (check !== 'valid') {
    console.warn(`[${functionName}] BR-CONTEUDO-010: offline mark without a valid token (${check}), counted as any request`);
  }
  return check === 'valid';
}

/** `offline` is `provenOfflineDownload` of the same request: the proof, never the mark alone. */
export function offlineDownloadSkipsSlot(decision: ProductionGateDecision, offline: boolean): boolean {
  return offline && decision.allowed && decision.source === 'app_user' &&
    (PAID_STATES.includes(decision.state) || decision.state === 'pending_pass');
}

/**
 * BR-MONETIZACAO-095 item 5: a pending day pass is already paid to prepare the trip, so the offline download of an
 * account that holds one is produced as paid, the long in the language asked, without a slot, and WITHOUT starting
 * the pass: it starts only at the first touch on the guide (item 4), which this function never calls
 * (`drive.activate_pending_grants` is the app's). Asked only when the body is the offline download
 * (`provenOfflineDownload`) and the gate read `free`: a paying account never costs the extra read, and any other
 * request of a pending account is the free one (item 4.c, "o guia roda com o direito que a conta tem sem o passe").
 * The mark alone proves nothing since #1522: `get_offline_area` signs it only for an account it let download, and it
 * reads the same `drive.has_pending_day_pass`.
 */
export function offlineDownloadMayUsePendingPass(decision: ProductionGateDecision, offline: boolean): boolean {
  return offline && !decision.allowed && decision.source === 'app_user' &&
    decision.refusal === 'not_entitled' && decision.state === 'free';
}

/** The decision of a pending pass downloading offline: produces like a paid account, never a slot taken. */
export function pendingPassOfflineDecision(decision: ProductionGateDecision): ProductionGateDecision {
  return { allowed: true, source: decision.source, state: 'pending_pass' };
}

/**
 * How long the gate waits for `drive.get_entitlement`. The routine reads one
 * profile and the ledger of one account, so a healthy answer is milliseconds;
 * past this, the database is in trouble and the caller is told to retry
 * instead of holding the request until the platform kills it.
 */
export const ENTITLEMENT_TIMEOUT_MS = 5000;

/** The PostgREST envelope, reduced to what the gate reads. */
export interface EntitlementReadResult {
  data: unknown;
  error: { code?: string } | null;
}

export type EntitlementReader = (
  userId: string,
  signal: AbortSignal,
) => Promise<EntitlementReadResult>;

export interface ProductionGateOptions {
  /** Replaces the database call. Tests only; production uses the default. */
  readEntitlement?: EntitlementReader;
  timeoutMs?: number;
}

/** `null` when the env to reach the database is missing. */
function defaultEntitlementReader(): EntitlementReader | null {
  const projectUrl = Deno.env.get('PROJECT_URL') ||
    Deno.env.get('SUPABASE_URL') || '';
  const secretKey = getSecretKey();
  if (!projectUrl || !secretKey) return null;

  const admin = createClient(projectUrl, secretKey);
  return async (userId, signal) => {
    const { data, error } = await admin
      .schema('drive')
      .rpc('get_entitlement', { p_user_id: userId })
      .abortSignal(signal);
    return { data, error };
  };
}

const TIMED_OUT = Symbol('timed-out');

function unresolved(
  functionName: string,
  source: ProductionRequesterSource,
  why: string,
): ProductionGateDecision {
  // No PII and no message: the routine writes it and may interpolate its own
  // arguments back (`docs/contracts/entitlement.md`, "Erros").
  console.error(
    `[${functionName}] BR-CONTEUDO-003: drive.get_entitlement unresolved (${why}), refusing with entitlement_unavailable`,
  );
  return {
    allowed: false,
    source,
    state: 'unresolved',
    refusal: 'entitlement_unavailable',
  };
}

/**
 * Answers BR-CONTEUDO-003 item 1 for the caller behind this request, guest or
 * permanent account alike.
 *
 * The CMS operator and the platform itself are OUT OF SCOPE of the rule, not
 * exceptions to it: "Não se aplica a: a produção pedida por um humano — o ato
 * do operador do CMS ou da curadoria sobre um POI nomeado". There is no tourist
 * and no tier there, and the authorising role is the CMS one.
 */
export async function decideContentProduction(
  auth: AuthResult,
  functionName: string,
  options: ProductionGateOptions = {},
): Promise<ProductionGateDecision> {
  const source = productionRequesterOf(auth);

  if (source !== 'app_user') {
    return { allowed: true, source, state: 'not_applicable' };
  }

  const userId = auth.userId;
  if (!userId) return unresolved(functionName, source, 'no user id');

  const readEntitlement = options.readEntitlement ?? defaultEntitlementReader();
  if (!readEntitlement) return unresolved(functionName, source, 'missing env');

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(TIMED_OUT);
    }, options.timeoutMs ?? ENTITLEMENT_TIMEOUT_MS);
  });

  try {
    const outcome = await Promise.race([
      readEntitlement(userId, controller.signal),
      timedOut,
    ]);
    if (outcome === TIMED_OUT) return unresolved(functionName, source, 'timeout');

    if (outcome.error) {
      return unresolved(
        functionName,
        source,
        `sqlstate ${outcome.error.code ?? 'unknown'}`,
      );
    }

    // PostgREST returns the single row as an array of one.
    const row = Array.isArray(outcome.data) ? outcome.data[0] : outcome.data;
    const state = typeof (row as { state?: unknown } | null)?.state === 'string'
      ? (row as { state: string }).state
      : null;
    if (!state) return unresolved(functionName, source, 'no state in the row');

    const allowed = PAID_STATES.includes(state);
    return {
      allowed,
      source,
      state: state as ProductionGateDecision['state'],
      ...(allowed ? {} : { refusal: 'not_entitled' as const }),
    };
  } catch (unexpected) {
    return unresolved(
      functionName,
      source,
      `threw ${unexpected instanceof Error ? unexpected.name : 'unknown'}`,
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The typed refusal. Two bodies, one per `ProductionRefusal`:
 *
 * - `not_entitled`: **403 `content_production_not_entitled`, never 402 and
 *   never 200 with an empty payload.** The caller has to tell "you may not"
 *   from "it failed", because a failure is retried and this is not: item 3 of
 *   BR-CONTEUDO-003 refuses *in the instant*, with no queue and nothing to
 *   announce later.
 * - `entitlement_unavailable`: **503**, the gate could not read the state.
 *   This one IS a failure, and it is the only one worth retrying.
 *
 * None is 401: the app renews the session on 401, and a refusal returned as
 * 401 would drop the session of someone correctly signed in. The bodies carry
 * no sentence for the tourist. The screen owns the wording (spec
 * `docs/design/spec-audio-sem-idioma-2026-08.md`), and a sentence shipped from
 * here would be a second copy of it, untranslated and outside the "teto do
 * afirmável" of BR-CONTEUDO-003.
 */
export const CONTENT_PRODUCTION_REFUSED = 'content_production_not_entitled';
export const ENTITLEMENT_UNAVAILABLE = 'entitlement_unavailable';

/**
 * BR-CONTEUDO-003 item 6 (#1436): THE ONE PRODUCTION AN ACCOUNT WITHOUT THE RIGHT MAY ASK FOR.
 *
 * The story of its guide sample (BR-AUDIO-030 item 3, step d), once per account, through
 * `generate-description` only. This reads the request; the once is held by the database
 * (`drive.claim_guide_sample`), which the function calls before the first paid call.
 *
 * All of these, together, or the refusal of item 3 stays exactly as it was:
 * - the gate refused with `not_entitled` (an unreadable state is a failure, not a sample);
 * - the account has a login: an anonymous one is refused like today (item 6.b);
 * - the body says `guide_sample: true`, is a single request (no `requests`), asks for audio
 *   (`generate_audio` not false), names one POI by id and one language (item 6.a).
 *
 * The exception is not a precedent: no other body, function or state reaches this.
 */
export interface GuideSampleRequest {
  poiId: string;
  /** Lowercased and trimmed, the spelling the database stores the claim with. */
  language: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function guideSampleRequestOf(
  auth: AuthResult,
  decision: ProductionGateDecision,
  body: unknown,
): GuideSampleRequest | null {
  if (decision.allowed || decision.refusal !== 'not_entitled') return null;
  if (auth.isAnonymous === true || !auth.userId) return null;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;

  const asked = body as Record<string, unknown>;
  if (asked.guide_sample !== true) return null;
  if (asked.requests !== undefined && asked.requests !== null) return null;
  if (asked.generate_audio === false) return null;
  if (typeof asked.poi_id !== 'string' || !UUID_PATTERN.test(asked.poi_id)) return null;

  const language = typeof asked.language === 'string' ? asked.language.trim().toLowerCase() : '';
  if (!language) return null;

  return { poiId: asked.poi_id, language };
}

/** Why the guide sample exception stopped. `unavailable` is a failure the caller retries. */
export type GuideSampleRefusalReason = 'already_used' | 'unavailable';

/** Thrown before the first paid call when the claim does not hold; nothing was spent. */
export class GuideSampleRefusal extends Error {
  constructor(readonly reason: GuideSampleRefusalReason) {
    super(`guide_sample_${reason}`);
    this.name = 'GuideSampleRefusal';
  }
}

export const GUIDE_SAMPLE_ALREADY_USED = 'guide_sample_already_used';

/**
 * `already_used`: 403, the account claimed its sample before (item 6.c). Not retried, like the
 * refusal of item 3. `unavailable`: the claim could not be read, the same 503 the gate answers
 * when it cannot read the state, because it is the same question unanswered.
 */
export function createGuideSampleRefusedResponse(
  reason: GuideSampleRefusalReason,
  headers: Record<string, string>,
): Response {
  const [status, body] = reason === 'already_used'
    ? [403, { error: GUIDE_SAMPLE_ALREADY_USED, rule: 'BR-CONTEUDO-003' }]
    : [503, { error: ENTITLEMENT_UNAVAILABLE, rule: 'BR-CONTEUDO-003' }];
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json' },
  });
}

export function createProductionRefusedResponse(
  decision: ProductionGateDecision,
  headers: Record<string, string>,
): Response {
  const [status, body] = decision.refusal === 'entitlement_unavailable'
    ? [503, { error: ENTITLEMENT_UNAVAILABLE, rule: 'BR-CONTEUDO-003' }]
    : [403, {
      error: CONTENT_PRODUCTION_REFUSED,
      rule: 'BR-CONTEUDO-003',
      state: decision.state,
    }];
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json' },
  });
}

/**
 * BR-MONETIZACAO-092 item 3 and BR-CONTEUDO-011 (#1378): THE FREE ACCOUNT PRODUCES ITS SHORT, AND ONLY IT.
 *
 * With `content.free_short_audio` on, an account the gate refused with `not_entitled` (state `free`) may ask for the
 * short version of a POI, and nothing else: the variant is decided by the server from `drive.get_entitlement`, never
 * by the body. Only a request that says `accepts_variant: true` gets it; the build of the launch is the only one that
 * sends it, so the published app (3.2.1) keeps the refusal of item 3 of BR-CONTEUDO-003 whatever the switch says.
 * With the switch off, the refusal is exactly the one of before. An unreadable state (`entitlement_unavailable`) is a
 * failure, never a free account.
 *
 * #1522 (db-tuggiApp `20261210223000`, contract banco-para-cms Parte 38): the switches of the creators and of the places
 * (BR-CONTEUDO-011 item 10.d) and the size of the sample of a creator's route (BR-ROTA-009 item 7.g). Before that
 * migration the function does not return them: both switches read off and the sample unreadable (`null`).
 */
export interface ContentConfig {
  free_short_audio: boolean;
  poi_audience: boolean;
  free_short_creator: boolean;
  free_short_place: boolean;
  /** BR-ROTA-009 item 7.g.iii, raw: `sampleSizeOf` (`_shared/short-narration.ts`) is its only reader. */
  creator_route_full_stops: unknown;
}

export type ContentConfigReader = () => Promise<{ data: unknown; error: { code?: string } | null }>;

function defaultContentConfigReader(): ContentConfigReader | null {
  const projectUrl = Deno.env.get('PROJECT_URL') || Deno.env.get('SUPABASE_URL') || '';
  const secretKey = getSecretKey();
  if (!projectUrl || !secretKey) return null;
  const admin = createClient(projectUrl, secretKey);
  return async () => {
    const { data, error } = await admin.schema('drive').rpc('content_config');
    return { data, error };
  };
}

/**
 * The switches of `drive.content_config()` (migration `20261210150000`), read once per request. `null` when they
 * could not be read, which the caller answers as a failure to retry, never as a switch on. A key that is missing reads
 * as off, the same way the app reads `get_entry_config`.
 */
export async function readContentConfig(
  functionName: string,
  reader: ContentConfigReader | null = defaultContentConfigReader(),
): Promise<ContentConfig | null> {
  if (!reader) {
    console.error(`[${functionName}] BR-MONETIZACAO-092: drive.content_config unreadable (missing env)`);
    return null;
  }
  try {
    const { data, error } = await reader();
    if (error) {
      console.error(`[${functionName}] BR-MONETIZACAO-092: drive.content_config failed (sqlstate ${error.code ?? 'unknown'})`);
      return null;
    }
    const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
    return {
      free_short_audio: row?.free_short_audio === true,
      poi_audience: row?.poi_audience === true,
      free_short_creator: row?.free_short_creator === true,
      free_short_place: row?.free_short_place === true,
      creator_route_full_stops: row?.creator_route_full_stops ?? null,
    };
  } catch (unexpected) {
    console.error(`[${functionName}] BR-MONETIZACAO-092: drive.content_config threw (${unexpected instanceof Error ? unexpected.name : 'unknown'})`);
    return null;
  }
}

/** Does this request ask for what only the build of the launch asks for? Read before the switches are. */
export function acceptsVariant(body: unknown): boolean {
  return !!body && typeof body === 'object' && !Array.isArray(body) &&
    (body as Record<string, unknown>).accepts_variant === true;
}

/** True exactly when the free account of this request may produce its short (see the block above). */
export function freeShortAudioAllowed(
  decision: ProductionGateDecision,
  body: unknown,
  config: ContentConfig | null,
): boolean {
  return !decision.allowed && decision.refusal === 'not_entitled' && decision.state === 'free' &&
    acceptsVariant(body) && config?.free_short_audio === true;
}
