// Edge Function: import-route-draft (#1479, epic #1469)
//
// BR-ROTA-006 item 2.h: a partner who publishes routes starts a route draft from a post of their own (Instagram,
// TikTok), a page of their own site, a pasted text or a PDF. The Portal (tuggi-places) calls with the partner's JWT
// and polls `drive.get_my_route_import` until `ready` or `failed`. Contract `docs/contracts/portal-roteiros.md` §13
// (workspace). The rules are in `_shared/route-import.ts`; Gemini and the page in `_shared/route-import-io.ts`; the
// post in `_shared/social-fetch.ts`.
//
// Who calls: the partner, `Authorization: Bearer <session JWT>`. The user id comes from `auth.getUser(token)`, never
// from the body, before anything else is read; the `sb_publishable_` key is no user and stops at 401. `service_role`
// only here, to call the `*_as` functions with that id.
//
// #1484 (BR-B2B-062 item 4.b): the admin's "Ver como o parceiro" imports for the owner. The CMS server calls with one
// of our machine keys and `x-tuggi-view-as: <owner uuid>` (`_shared/view-as.ts`), which it resolved from its signed
// view session and audited before the call, as for `route-preview` and `register-diary-photo`. The owner is then the
// user: the authorship, the hourly burst and the daily cap are the owner's. A user's JWT never reads that header.
//
// One more caller: our secret key with `{ "probe": [links] }` and no view header reads posts and answers only
// booleans and counts (no caption, no @, no link): the measurement of the provider from the data center
// (scripts/measure-social-fetch.ts).
//
// Secrets: GEMINI_API_KEY (or GOOGLE_GEMINI_API_KEY); SOCIAL_FETCH_PROVIDER (open by default, or apify), overridden
// per network by SOCIAL_FETCH_PROVIDER_INSTAGRAM and SOCIAL_FETCH_PROVIDER_TIKTOK; APIFY_TOKEN (only with apify). Log without PII: the import id, the step, the outcome and the counts.
//
// Deploy (the operator, after the migrations 20261207100000, 20261207110000, 20261207120000):
//   npx supabase functions deploy import-route-draft --no-verify-jwt
// (#1484: the gateway would refuse the CMS's server key; the code checks the user's JWT itself with `auth.getUser`.)

import { corsHeaders } from '../_shared/cors.ts';
import { createAdminClient } from '../_shared/supabase-client.ts';
import { isOwnMachineKey } from '../_shared/auth-middleware.ts';
import { checkRateLimit, RATE_LIMIT_CONFIG } from '../_shared/rate-limiter.ts';
import { VIEW_AS_HEADER, viewAsUserId } from '../_shared/view-as.ts';
import {
  apifyFetcher,
  instagramUrlDirect,
  type MediaKind,
  openFetcher,
  pickSocialProvider,
  providerFor,
  type SocialPlatform,
  probeMp4Seconds,
  type SocialFetcher,
  SocialFetchError,
  type SocialProvider,
} from '../_shared/social-fetch.ts';
import {
  classifySourceUrl,
  type FinishArgs,
  googleGeocoder,
  handleImportRequest,
  IMPORT_BODY_MAX_BYTES,
  type ImportJob,
  locatePlaces,
  type MatchRow,
  parseClaimRow,
  runRouteImport,
} from '../_shared/route-import.ts';
import { fetchPageText, geminiExtractor } from '../_shared/route-import-io.ts';
import { publicOnlyFetch } from '../_shared/public-fetch.ts';

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const FN = 'import-route-draft';
const TAG = `[${FN}]`;
/** The geocoder gets this long once the model answered (the function has 400 s in all, study C4). */
const GEOCODE_BUDGET_MS = 45_000;
/** Links one probe call reads (10 of each network is the measurement of the plan). */
const PROBE_MAX = 30;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function socialFetcher(provider: SocialProvider): SocialFetcher {
  return provider === 'apify'
    ? apifyFetcher({ fetch, token: Deno.env.get('APIFY_TOKEN') ?? '' })
    : openFetcher({ fetch, instagramGetUrl: instagramUrlDirect });
}

type Admin = ReturnType<typeof createAdminClient>;

function pipeline(db: Admin, job: ImportJob, apiKey: string) {
  const drive = db.schema('drive');
  const core = db.schema('core');
  const ids = { p_user_id: job.userId, p_import_id: job.importId };
  return {
    setState: async (state: 'fetching' | 'reading' | 'matching', handle?: string, mediaKind?: MediaKind) => {
      const { data, error } = await drive.rpc('set_route_import_state_as', {
        ...ids,
        p_state: state,
        p_source_author_handle: handle ?? null,
        // §13.5: only the call that carries the @ of a post sends the kind of media
        ...(mediaKind ? { p_media_kind: mediaKind } : {}),
      });
      if (error) throw new Error(`set_state ${error.code ?? ''}`);
      return String(data);
    },
    finish: async (f: FinishArgs) => {
      const { error } = await drive.rpc('finish_route_import_as', {
        ...ids,
        p_state: f.state,
        p_result: f.result,
        p_error_code: f.errorCode,
        p_model: f.model,
        p_prompt_version: f.promptVersion,
        p_tokens_in: f.tokensIn,
        p_tokens_out: f.tokensOut,
        p_geocode_calls: f.geocodeCalls,
        p_media_kind: f.mediaKind,
        p_media_seconds: f.mediaSeconds,
        p_scraper_provider: f.scraperProvider,
        p_scraper_actor: f.scraperActor,
        p_scraper_cost_usd: f.scraperCostUsd,
      });
      if (error) {
        console.warn(`${TAG} import=${job.importId} finish_refused code=${error.code ?? ''} detail=${error.details ?? ''}`);
        throw new Error('finish refused');
      }
    },
    social: (platform: SocialPlatform) => socialFetcher(providerFor(platform, (n) => Deno.env.get(n))),
    probeSeconds: (media: Parameters<typeof probeMp4Seconds>[1]) => probeMp4Seconds(fetch, media),
    // the partner chose the host: every request and every redirect resolves it and refuses a private address
    fetchPage: (url: string) => fetchPageText(publicOnlyFetch(fetch), url),
    extract: geminiExtractor({ fetch, apiKey, sleep }),
    locate: async (places: Parameters<typeof locatePlaces>[0]) => {
      // BR-ROTA-006 item 2.h.vii: Google Places finds the place; nothing of its answer is kept (#1479)
      const geocoder = googleGeocoder({
        apiKey: Deno.env.get('GOOGLE_ROUTES_KEY') ?? '',
        fetch,
        now: Date.now,
        deadline: Date.now() + GEOCODE_BUDGET_MS,
        log: (line) => console.warn(`${TAG} import=${job.importId} ${line}`),
      });
      const located = await locatePlaces(places, {
        geocoder,
        match: async (rows) => {
          const { data, error } = await core.rpc('route_import_match', { p_places: rows });
          if (error) {
            // without the POIs the places keep the point Google gave, with no candidates; the author picks in the editor (#1490)
            console.warn(`${TAG} import=${job.importId} match_failed code=${error.code ?? ''}`);
            return [];
          }
          return Array.isArray(data) ? (data as MatchRow[]) : [];
        },
      });
      return { ...located, geocodeCalls: geocoder.calls(), geocodeOutcomes: geocoder.outcomes() };
    },
    log: (line: string) => console.log(`${TAG} ${line}`),
  };
}

/** The measurement of the provider (plan of #1479): booleans and counts per link, in the order sent. */
async function probe(body: unknown): Promise<Response> {
  const b = body as { probe?: unknown; provider?: unknown } | null;
  const links = Array.isArray(b?.probe) ? b!.probe.filter((x): x is string => typeof x === 'string').slice(0, PROBE_MAX) : [];
  // the probe may force one provider for both networks; else each network uses its own, as an import would
  const forced = typeof b?.provider === 'string' ? pickSocialProvider(b.provider) : null;
  const fetcherOf = (platform: SocialPlatform) => socialFetcher(forced ?? providerFor(platform, (n) => Deno.env.get(n)));
  const results = [];
  for (const [i, link] of links.entries()) {
    const known = classifySourceUrl(link);
    const t0 = Date.now();
    if (!known || known.platform === 'web') {
      results.push({ index: i, ok: false, error: 'unsupported_url' });
      continue;
    }
    try {
      const post = await fetcherOf(known.platform).fetchPost(known.url, known.platform);
      const seconds = post.mediaSeconds ?? (post.video ? await probeMp4Seconds(fetch, post.video) : null);
      results.push({
        index: i,
        provider: post.provider,
        platform: known.platform,
        ok: post.caption.length > 0 && post.handle.length > 0,
        caption: post.caption.length > 0,
        handle: post.handle.length > 0,
        media_kind: post.mediaKind,
        media_seconds: seconds,
        images: post.images.length,
        ms: Date.now() - t0,
      });
    } catch (err) {
      results.push({
        index: i,
        platform: known.platform,
        ok: false,
        error: err instanceof SocialFetchError ? err.code : 'unexpected',
        ms: Date.now() - t0,
      });
    }
  }
  console.log(`${TAG} probe provider=${forced ?? 'per_network'} links=${links.length} ok=${results.filter((r) => r.ok).length}`);
  return json(200, { provider: forced ?? 'per_network', results });
}

/**
 * BR-ROTA-013 item 3.b: the owner of the import is a creator's activation record (`partner.clients.unclaimed`) when
 * nobody declares the relation for her; then the tips import suggests no offer. Only the tips ask. A read that fails
 * counts as activation: the safe side is no suggestion.
 */
async function withActivation(db: Admin, job: ImportJob): Promise<ImportJob> {
  if (!job.intent || job.intent === 'route') return job;
  const { data, error } = await db.schema('partner').from('clients').select('id').eq('owner_user_id', job.userId).eq('unclaimed', true).limit(1);
  if (error) console.warn(`${TAG} import=${job.importId} activation_read_failed code=${error.code ?? ''}`);
  return { ...job, activation: error ? true : (data ?? []).length > 0 };
}

Deno.serve(async (req: Request) => {
  // The Portal calls from the browser (tuggi-places auth-client postImport), like route-preview.
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  const apiKey = Deno.env.get('GEMINI_API_KEY') || Deno.env.get('GOOGLE_GEMINI_API_KEY') || '';
  const db = createAdminClient();
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');

  const raw = await req.text().catch(() => '');
  const rawBody = new TextEncoder().encode(raw).length > IMPORT_BODY_MAX_BYTES ? null : raw;

  let userId: string | null = null;
  if (token && isOwnMachineKey(token)) {
    // #1484: with the view header, the owner the CMS named; without it, only the probe
    userId = viewAsUserId(req.headers.get(VIEW_AS_HEADER));
    if (!userId) {
      let body: unknown = null;
      try {
        body = rawBody === null ? null : JSON.parse(rawBody);
      } catch { /* not a probe */ }
      if (body && typeof body === 'object' && 'probe' in body) return await probe(body);
      return json(401, { error: 'unauthorized' });
    }
  } else if (token) {
    const { data, error } = await db.auth.getUser(token);
    userId = error ? null : data.user?.id ?? null;
  }
  if (userId) {
    const limit = RATE_LIMIT_CONFIG[FN];
    if (!checkRateLimit(req, FN, limit.maxRequests, limit.windowSeconds, userId).allowed) {
      console.warn(`${TAG} status=429 outcome=rate_limited`);
      return json(429, { error: 'rate_limited' });
    }
  }

  const answer = await handleImportRequest(rawBody, userId, {
    claim: async (uid, a) => {
      const { data, error } = await db.schema('drive').rpc('claim_route_import_as', {
        p_user_id: uid,
        p_import_id: a.importId,
        p_source_kind: a.sourceKind,
        p_source_url: a.sourceUrl,
        p_source_platform: a.sourcePlatform,
        p_body_hash: a.bodyHash,
      });
      if (error) return { error: typeof error.code === 'string' ? error.code : null };
      return parseClaimRow(data) ?? { error: null };
    },
    startWork: (job) => {
      const work = withActivation(db, job).then((j) => runRouteImport(j, pipeline(db, j, apiKey)));
      if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(work);
    },
  });
  const importId = typeof answer.body.importId === 'string' ? ` import=${answer.body.importId}` : '';
  const reason = typeof answer.body.reason === 'string' ? ` reason=${answer.body.reason}` : '';
  console.log(`${TAG} status=${answer.status} outcome=${answer.outcome}${reason}${importId}`);
  return json(answer.status, answer.body);
});
