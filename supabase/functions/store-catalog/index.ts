/**
 * store-catalog: the app's products in the app stores, from a neutral catalog in the body. The same product ids in
 * every store (`com.tuggi.premium.<N>day`). Today an admin calls it by hand; later the CMS catalog screen calls the
 * same function. Design: `docs/arquitetura/catalogo-de-produtos-nas-lojas.md` (workspace root). Stores: Google Play
 * (`_shared/store-catalog/google-play.ts`) and the App Store (`_shared/store-catalog/app-store.ts`); the run is
 * `_shared/store-catalog/catalog.ts`.
 *
 *   POST {"mode":"list","stores":["google","apple"]}
 *     -> 200 { mode, stores: [{ store, ok, products: [{ productId, ... }] }] }
 *        Apple lists each In-App Purchase with { productId, appleId, type, state, version, locales, basePrice }.
 *   POST {"mode":"dry"|"apply","stores":["google","apple"],"review"?: Review,"products":[{ productId,
 *         kind: "day_pass", durationDays, listings: [{ languageCode, title, description }],
 *         prices: { BRL: "9.90", USD: "3.99", EUR: "3.99" }, review?: Review }]}
 *     Review (App Store only, Play ignores it): { note?: "text for App Review, up to 4000",
 *       screenshot?: { fileName: "paywall.png", contentBase64: "<PNG or JPEG, up to 5 MB decoded>" } }.
 *       The request's `review` goes to every product; a product's own fields win over it. Without a screenshot the
 *       product is still created and priced; the answer says `screenshot: "missing"` and Apple keeps it in
 *       MISSING_METADATA until one is sent (a later `apply` uploads it to a product that has none; one already
 *       uploaded is never replaced).
 *     -> 200 every product went through, 207 some failed, 502 all failed:
 *        { mode, stores: [{ store, ok, results: [{ productId, ok, action: create|update|unchanged,
 *          changes: [price|listing|activation|availability|review|screenshot], detail, error }] }] }
 *        `dry` reads and diffs, never writes; `apply` writes only `create` and `update`. An App Store create costs
 *        some twenty calls: send a few products per `apply`, and the rest in the next call (a rerun is unchanged for
 *        the ones already done).
 *   -> 400 bad body { error: 'invalid_body', field } (an unknown store too), 401 no valid caller, 403 a CMS user who
 *      is not admin, 405 any other method, 503 a store's secrets are missing (`store_not_configured`), its key does
 *      not read (`play_key_pkcs1`, `play_key_unreadable`, `apple_key_invalid`) or the grant map could not be read
 *
 * Gate: `requireAdmin` (our machine keys, or an active admin of `core.cms_users`). No delete. Before `dry` and `apply`
 * every product is checked against `drive.product_grant_map` through its one door, `drive.get_product_grant`
 * (BR-MONETIZACAO-095 item 2): one the map does not grant as the catalog says answers `not_in_grant_map` or
 * `grant_map_mismatch` and reaches no store. Google: the Play service account of the CMS (`playServiceAccount`), drawn
 * into a token of its own with the `androidpublisher` scope only; the package is `PLAY_PACKAGE`, never the body's.
 * Apple: the App Store Connect key of the CMS (`APPLE_ASC_KEY_ID`, `APPLE_ASC_ISSUER_ID`, `APPLE_ASC_PRIVATE_KEY`,
 * the same one `social-collect` reads), signed by `apple-downloads.ts`; the app is `APPLE_APP_ID`, never the body's.
 * No delete and no submission for review in either store.
 * The log carries the mode, the store, the product ids and the error codes; never a key, an e-mail, a token or a
 * store's body.
 *
 * Deploy: npx supabase functions deploy store-catalog --no-verify-jwt (the gateway would refuse the machine key,
 * which is not a JWT; `requireAdmin` checks the caller itself).
 */
import { requireAdmin } from '../_shared/auth-middleware.ts';
import { googleAccessToken, GoogleApiError } from '../_shared/ga4-data.ts';
import { playServiceAccount } from '../_shared/play-reports.ts';
import { createAdminClient } from '../_shared/supabase-client.ts';
import { catalogStatus, grantRefusals, type GrantRow, parseCatalogRequest, runCatalog } from '../_shared/store-catalog/catalog.ts';
import { googlePlayAdapter, PLAY_PUBLISHER_SCOPE, playPublisher } from '../_shared/store-catalog/google-play.ts';
import { appStoreAdapter, appStoreApi, appStoreToken } from '../_shared/store-catalog/app-store.ts';
import { appleConfig, redact } from '../_shared/apple-downloads.ts';
import type { StoreAdapter, StoreId } from '../_shared/store-catalog/types.ts';

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const fetchFn = (url: string, init?: RequestInit) => fetch(url, init);

/**
 * One factory per store; an error code when the store cannot be reached: `store_not_configured` (a secret is
 * missing) or the code of a key secret that does not read (`play_key_pkcs1`, `play_key_unreadable`,
 * `apple_key_invalid`).
 */
const ADAPTERS: Record<StoreId, () => StoreAdapter | string | Promise<StoreAdapter | string>> = {
  google: () => {
    const account = playServiceAccount((name) => Deno.env.get(name));
    if (!account) return 'store_not_configured';
    if ('error' in account) return account.error;
    const draw = googleAccessToken(account, PLAY_PUBLISHER_SCOPE, 'play_publisher', fetchFn);
    // A key that does not import throws WebCrypto's own error: it is named here, never forwarded.
    const token = () =>
      draw().catch((e) => {
        throw e instanceof GoogleApiError ? e : new Error('play_token_failed');
      });
    return googlePlayAdapter(playPublisher(token, fetchFn));
  },
  apple: async () => {
    const config = appleConfig((name) => Deno.env.get(name));
    if (!config) return 'store_not_configured';
    const token = appStoreToken(config);
    // Signed once here, so a key that does not import stops the call before any product (`apple_key_invalid`).
    try {
      await token();
    } catch {
      return 'apple_key_invalid';
    }
    return appStoreAdapter(appStoreApi(token, fetchFn), (message) => redact(message, config));
  },
};

/** `drive.get_product_grant` answers `found:false` for a product with no active row; a failed call throws. */
async function readGrant(productId: string): Promise<GrantRow | null> {
  const { data, error } = await createAdminClient().schema('drive').rpc('get_product_grant', { p_product_id: productId });
  if (error) throw new Error(`grant_map_read_failed ${error.code ?? 'unknown'}`);
  return data?.found === true ? (data as GrantRow) : null;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  const auth = await requireAdmin(req);
  if (auth instanceof Response) return auth;

  const parsed = parseCatalogRequest(await req.json().catch(() => null));
  if (!parsed.ok) return json({ error: 'invalid_body', field: parsed.error }, 400);
  const request = parsed.value;

  const adapters: StoreAdapter[] = [];
  for (const store of request.stores) {
    const adapter = await ADAPTERS[store]();
    if (typeof adapter === 'string') {
      console.error(`[store-catalog] ${store} ${adapter}`);
      return json({ error: adapter, store }, 503);
    }
    adapters.push(adapter);
  }

  let refused = new Map<string, string>();
  if (request.mode !== 'list') {
    try {
      refused = await grantRefusals(request.products, readGrant);
    } catch (e) {
      console.error(`[store-catalog] ${e instanceof Error ? e.message : 'grant_map_read_failed'}`);
      return json({ error: 'grant_map_unavailable' }, 503);
    }
  }

  const stores = await runCatalog(request, adapters, refused);
  for (const s of stores) {
    if (!s.ok) console.error(`[store-catalog] ${request.mode} ${s.store}: ${s.error.split(':')[0]}`);
    else if ('results' in s) {
      for (const r of s.results) {
        console.log(`[store-catalog] ${request.mode} ${s.store} ${r.productId}: ${r.ok ? r.action : r.error.split(':')[0]}`);
      }
    }
  }
  return json({ mode: request.mode, stores }, catalogStatus(stores));
});
