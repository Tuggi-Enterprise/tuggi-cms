/**
 * play-one-time-products: the app's one-time products on Google Play, from a catalog in the body. Today an admin calls
 * it by hand; later the CMS catalog screen calls the same function. The logic is `_shared/play-one-time-products.ts`.
 *
 *   POST {"mode":"list"}
 *     -> 200 { products: [{ productId, purchaseOptions: [{ purchaseOptionId, state }] }] }
 *   POST {"mode":"dry"|"apply","products":[{ productId, listings: [{ languageCode, title, description }],
 *                                            prices: { BRL: "9.90", USD: "3.99", EUR: "3.99" } }]}
 *     -> 200 every product went through, 207 some failed, 502 all failed:
 *        { mode, results: [{ productId, ok, action: create|update, purchaseOptionId, regions, priceBR, state, error }] }
 *        `dry` reads and converts, never writes; `apply` creates or updates, activates and reads back.
 *   -> 400 bad body { error: 'invalid_body', field }, 401 no valid caller, 403 a CMS user who is not admin,
 *      405 any other method, 502 Google refused the list, 503 the service account secrets are missing
 *
 * Gate: `requireAdmin` (our machine keys, or an active admin of `core.cms_users`). No delete and no other operation.
 * The credential is the Play service account of the CMS (`playServiceAccount`), drawn into a token of its own with the
 * `androidpublisher` scope only. The package is `PLAY_PACKAGE`, never the body's. The log carries the mode, the
 * product ids and the error codes; never the key, the e-mail, the token or Google's body.
 */
import { requireAdmin } from '../_shared/auth-middleware.ts';
import { googleAccessToken, googleErrorDetail } from '../_shared/ga4-data.ts';
import { playServiceAccount } from '../_shared/play-reports.ts';
import {
  applyCatalog,
  catalogStatus,
  dryRunCatalog,
  listOneTimeProducts,
  parseCatalogRequest,
  PLAY_PUBLISHER_SCOPE,
  playPublisher,
} from '../_shared/play-one-time-products.ts';

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  const auth = await requireAdmin(req);
  if (auth instanceof Response) return auth;

  const parsed = parseCatalogRequest(await req.json().catch(() => null));
  if (!parsed.ok) return json({ error: 'invalid_body', field: parsed.error }, 400);
  const request = parsed.value;

  const account = playServiceAccount((name) => Deno.env.get(name));
  if (!account) {
    console.error('[play-one-time-products] Play service account secrets missing');
    return json({ error: 'play_not_configured' }, 503);
  }
  const fetchFn = (url: string, init: RequestInit) => fetch(url, init);
  const api = playPublisher(googleAccessToken(account, PLAY_PUBLISHER_SCOPE, 'play_publisher', fetchFn), fetchFn);

  if (request.mode === 'list') {
    try {
      return json({ products: await listOneTimeProducts(api) }, 200);
    } catch (error) {
      const detail = googleErrorDetail(error);
      console.error(`[play-one-time-products] list failed: ${detail.split(':')[0]}`);
      return json({ error: 'play_failed', detail }, 502);
    }
  }

  const results = request.mode === 'apply'
    ? await applyCatalog(api, request.products)
    : await dryRunCatalog(api, request.products);
  for (const r of results) {
    console.log(`[play-one-time-products] ${request.mode} ${r.productId}: ${r.ok ? r.action : r.error.split(':')[0]}`);
  }
  return json({ mode: request.mode, results }, catalogStatus(results));
});
