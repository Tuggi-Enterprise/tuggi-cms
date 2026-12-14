// _shared/play-one-time-products.ts
//
// The Google Play one-time products of the app, written through the Play Developer API v3 (`monetization.onetimeproducts`).
// The catalog (ids, texts, prices) comes in the request body and never lives here: the price is the store's
// (BR-MONETIZACAO-006), and a day pass is a one-time purchase with no renewal (BR-MONETIZACAO-095, item 1), so each
// product gets one buy option, not multi-quantity. Ported from `.claude/scripts/play-passes-dias.mjs`.
//
// Import-free except `ga4-data.ts` (the token and Google's errors) and `play-reports.ts` (the package and the
// service account): `fetch` and the token are parameters.
//
// Checked 2026-12-14 against the official reference (developers.google.com/android-publisher/api-ref/rest/v3):
// - `pricing:convertRegionPrices` (POST, body `{ price: Money }` tax exclusive) answers `convertedRegionPrices`, a map
//   from region code to `{ regionCode, price, taxAmount }` with `price` tax inclusive in the region currency, plus
//   `convertedOtherRegionsPrice` and `regionVersion`, "the region version at which the prices were generated".
// - `oneTimeProducts.patch` requires `updateMask` and `regionsVersion`; with `allowMissing=true` a missing product is
//   created and the mask is ignored. The reference lists no value for `regionsVersion.version` ("incremented each time
//   the supported locations substantially change"), so the one sent is the `regionVersion` of the conversion that
//   produced the regional prices: the set of regions and its version always agree.
// - `OneTimeProduct`: `productId` "must start with a number or lowercase letter" and "can contain numbers (0-9),
//   lowercase letters (a-z), underscores (_), and periods (.)"; listing `title` at most 55 characters, `description`
//   at most 200; `purchaseOptions[].state` is output only (DRAFT, ACTIVE, INACTIVE, INACTIVE_PUBLISHED);
//   `newRegionsConfig` needs `usdPrice`, `eurPrice` and `availability`.
// - `purchaseOptions:batchUpdateStates` takes `requests[]` of `activatePurchaseOptionRequest`
//   `{ packageName, productId, purchaseOptionId }`.
// - `oneTimeProducts.list`: `pageSize` up to 1000, `nextPageToken` for the next `pageToken`.
//
// Nothing is deleted: a purchase option already on the product other than the buy option written here goes back as it
// was. Listings are replaced by the ones in the body, which is the catalog. No log line, error or answer carries the
// key, the e-mail or the token: Google's words go through `googleErrorDetail`.

import { GoogleApiError, googleApiError, googleErrorDetail } from './ga4-data.ts';
import { PLAY_PACKAGE } from './play-reports.ts';

export const PLAY_PUBLISHER_SCOPE = 'https://www.googleapis.com/auth/androidpublisher';
export const PLAY_PUBLISHER_API = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PLAY_PACKAGE}`;
/** Products per call at most: each one costs up to five Google calls, inside the time budget of one invocation. */
export const MAX_PRODUCTS = 50;
/** The buy option id of a product that has none yet. */
export const DEFAULT_PURCHASE_OPTION_ID = 'buy';
const LIST_PAGE_SIZE = 1000;
const LIST_MAX_PAGES = 20;
const CALL_TIMEOUT_MS = 20_000;

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;
export type CatalogMode = 'list' | 'dry' | 'apply';
export type Currency = 'BRL' | 'USD' | 'EUR';
export interface Listing {
  languageCode: string;
  title: string;
  description: string;
}
export interface CatalogProduct {
  productId: string;
  listings: Listing[];
  prices: Record<Currency, string>;
}
export type CatalogRequest = { mode: 'list' } | { mode: 'dry' | 'apply'; products: CatalogProduct[] };

export interface Money {
  currencyCode: string;
  units: string;
  nanos: number;
}
interface PurchaseOption {
  purchaseOptionId: string;
  state?: string;
  buyOption?: unknown;
  [field: string]: unknown;
}
interface OneTimeProduct {
  productId: string;
  purchaseOptions?: PurchaseOption[];
}

// ---------------------------------------------------------------------------------------------------------------
// Request body

const PRODUCT_ID = /^[a-z0-9][a-z0-9_.]*$/;
const LANGUAGE_CODE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
const PRICE = /^\d{1,7}(\.\d{1,2})?$/;
const CURRENCIES: readonly Currency[] = ['BRL', 'USD', 'EUR'];
const TITLE_MAX = 55;
const DESCRIPTION_MAX = 200;

/** Characters as Play counts them: code points, so an accent or an emoji is one. */
const length = (s: string) => [...s].length;

/** The body, or the first field it gets wrong (`products[2].listings[0].title`), for a 400. */
export function parseCatalogRequest(body: unknown): { ok: true; value: CatalogRequest } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error });
  if (!body || typeof body !== 'object') return fail('body');
  const { mode, products } = body as Record<string, unknown>;
  if (mode === 'list') return { ok: true, value: { mode } };
  if (mode !== 'dry' && mode !== 'apply') return fail('mode');
  if (!Array.isArray(products) || products.length === 0) return fail('products');
  if (products.length > MAX_PRODUCTS) return fail(`products (at most ${MAX_PRODUCTS})`);

  const out: CatalogProduct[] = [];
  const seen = new Set<string>();
  for (const [i, raw] of products.entries()) {
    const at = `products[${i}]`;
    if (!raw || typeof raw !== 'object') return fail(at);
    const p = raw as Record<string, unknown>;
    if (typeof p.productId !== 'string' || !PRODUCT_ID.test(p.productId)) return fail(`${at}.productId`);
    if (seen.has(p.productId)) return fail(`${at}.productId (repeated)`);
    seen.add(p.productId);

    if (!Array.isArray(p.listings) || p.listings.length === 0) return fail(`${at}.listings`);
    const listings: Listing[] = [];
    const languages = new Set<string>();
    for (const [j, l] of p.listings.entries()) {
      const lat = `${at}.listings[${j}]`;
      if (!l || typeof l !== 'object') return fail(lat);
      const { languageCode, title, description } = l as Record<string, unknown>;
      if (typeof languageCode !== 'string' || !LANGUAGE_CODE.test(languageCode)) return fail(`${lat}.languageCode`);
      if (languages.has(languageCode)) return fail(`${lat}.languageCode (repeated)`);
      languages.add(languageCode);
      if (typeof title !== 'string' || !title.trim() || length(title.trim()) > TITLE_MAX) return fail(`${lat}.title`);
      if (typeof description !== 'string' || !description.trim() || length(description.trim()) > DESCRIPTION_MAX) {
        return fail(`${lat}.description`);
      }
      listings.push({ languageCode, title: title.trim(), description: description.trim() });
    }

    if (!p.prices || typeof p.prices !== 'object') return fail(`${at}.prices`);
    const prices = {} as Record<Currency, string>;
    for (const c of CURRENCIES) {
      const v = (p.prices as Record<string, unknown>)[c];
      if (typeof v !== 'string' || !PRICE.test(v) || Number(v) <= 0) return fail(`${at}.prices.${c}`);
      prices[c] = v;
    }
    out.push({ productId: p.productId, listings, prices });
  }
  return { ok: true, value: { mode, products: out } };
}

/** `"9.90"` in `currency`, as Google's Money. The value is already validated by `parseCatalogRequest`. */
export function money(currencyCode: Currency, value: string): Money {
  const [units, fraction = ''] = value.split('.');
  return { currencyCode, units: String(Number(units)), nanos: Number(fraction.padEnd(9, '0')) };
}

/** Money back to `"9.90"`, for the answer. */
export function moneyText(m: Money | undefined): string | null {
  if (!m) return null;
  return `${m.units ?? '0'}.${String(m.nanos ?? 0).padStart(9, '0').slice(0, 2)}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Google

export type PlayPublisher = (method: string, path: string, op: string, body?: unknown) => Promise<unknown>;

/**
 * Calls under `applications/<package>` with the publisher token. A refusal throws `GoogleApiError` `play_<op>_<status>`;
 * the package is fixed here, never taken from the request.
 */
export function playPublisher(token: () => Promise<string>, fetchFn: FetchFn): PlayPublisher {
  return async (method, path, op, body) => {
    const res = await fetchFn(`${PLAY_PUBLISHER_API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
    if (!res.ok) throw await googleApiError(`play_${op}`, res);
    const text = await res.text();
    return text ? JSON.parse(text) : {};
  };
}

const productPath = (productId: string) => `/oneTimeProducts/${encodeURIComponent(productId)}`;

/** The product as Play has it, or null when it does not exist (404). */
async function readProduct(api: PlayPublisher, productId: string): Promise<OneTimeProduct | null> {
  try {
    return (await api('GET', productPath(productId), 'get')) as OneTimeProduct;
  } catch (e) {
    if (e instanceof GoogleApiError && e.message === 'play_get_404') return null;
    throw e;
  }
}

export interface ListedProduct {
  productId: string;
  purchaseOptions: Array<{ purchaseOptionId: string; state: string | null }>;
}

/** Every one-time product of the app with the state of each purchase option. */
export async function listOneTimeProducts(api: PlayPublisher): Promise<ListedProduct[]> {
  const out: ListedProduct[] = [];
  let pageToken = '';
  for (let page = 0; page < LIST_MAX_PAGES; page++) {
    const qs = new URLSearchParams({ pageSize: String(LIST_PAGE_SIZE) });
    if (pageToken) qs.set('pageToken', pageToken);
    const r = (await api('GET', `/oneTimeProducts?${qs}`, 'list')) as {
      oneTimeProducts?: OneTimeProduct[];
      nextPageToken?: string;
    };
    for (const p of r.oneTimeProducts ?? []) {
      out.push({
        productId: p.productId,
        purchaseOptions: (p.purchaseOptions ?? []).map((o) => ({ purchaseOptionId: o.purchaseOptionId, state: o.state ?? null })),
      });
    }
    pageToken = r.nextPageToken ?? '';
    if (!pageToken) return out;
  }
  throw new Error('play_list_too_many_pages');
}

interface Plan {
  existing: boolean;
  purchaseOptionId: string;
  regionsVersion: string;
  body: Record<string, unknown>;
  regions: Array<{ regionCode: string; price: Money; availability: string }>;
}

/**
 * The body of the PATCH for one product. Prices: every region converted by Play from the USD price, then BR at the
 * BRL price, US at the USD price and every region whose converted currency is EUR at the EUR price. The existing buy
 * option keeps its id; any other existing option goes back unchanged, without its output-only `state`.
 */
async function planProduct(api: PlayPublisher, product: CatalogProduct, current: OneTimeProduct | null): Promise<Plan> {
  const conv = (await api('POST', '/pricing:convertRegionPrices', 'convert', { price: money('USD', product.prices.USD) })) as {
    convertedRegionPrices?: Record<string, { regionCode?: string; price?: Money }>;
    regionVersion?: { version?: string };
  };
  const regionsVersion = conv.regionVersion?.version;
  if (!regionsVersion) throw new Error('play_convert_no_region_version');
  const regions = Object.entries(conv.convertedRegionPrices ?? {}).map(([key, r]) => {
    const regionCode = r.regionCode ?? key;
    let price = r.price as Money;
    if (regionCode === 'BR') price = money('BRL', product.prices.BRL);
    else if (regionCode === 'US') price = money('USD', product.prices.USD);
    else if (price?.currencyCode === 'EUR') price = money('EUR', product.prices.EUR);
    return { regionCode, price, availability: 'AVAILABLE' };
  });
  if (regions.length === 0) throw new Error('play_convert_no_regions');

  const options = current?.purchaseOptions ?? [];
  const purchaseOptionId = options.find((o) => o.buyOption)?.purchaseOptionId ?? DEFAULT_PURCHASE_OPTION_ID;
  const others = options
    .filter((o) => o.purchaseOptionId !== purchaseOptionId)
    .map(({ state: _state, ...rest }) => rest);
  return {
    existing: current !== null,
    purchaseOptionId,
    regionsVersion,
    regions,
    body: {
      packageName: PLAY_PACKAGE,
      productId: product.productId,
      listings: product.listings,
      purchaseOptions: [
        {
          purchaseOptionId,
          buyOption: { legacyCompatible: true, multiQuantityEnabled: false },
          regionalPricingAndAvailabilityConfigs: regions,
          newRegionsConfig: {
            usdPrice: money('USD', product.prices.USD),
            eurPrice: money('EUR', product.prices.EUR),
            availability: 'AVAILABLE',
          },
        },
        ...others,
      ],
    },
  };
}

export type ProductResult =
  | {
    productId: string;
    ok: true;
    action: 'create' | 'update';
    purchaseOptionId: string;
    regions?: number;
    priceBR?: string | null;
    state?: string | null;
  }
  | { productId: string; ok: false; error: string; action?: 'create' | 'update'; state?: string | null };

const failure = (productId: string, e: unknown): ProductResult => ({ productId, ok: false, error: googleErrorDetail(e) });

/** What `apply` would do, per product, without writing: new or update, the option id, the regions and the BR price. */
export async function dryRunCatalog(api: PlayPublisher, products: CatalogProduct[]): Promise<ProductResult[]> {
  const out: ProductResult[] = [];
  for (const product of products) {
    try {
      const plan = await planProduct(api, product, await readProduct(api, product.productId));
      out.push({
        productId: product.productId,
        ok: true,
        action: plan.existing ? 'update' : 'create',
        purchaseOptionId: plan.purchaseOptionId,
        regions: plan.regions.length,
        priceBR: moneyText(plan.regions.find((r) => r.regionCode === 'BR')?.price),
      });
    } catch (e) {
      out.push(failure(product.productId, e));
    }
  }
  return out;
}

const stateOf = (p: OneTimeProduct | null, id: string) => p?.purchaseOptions?.find((o) => o.purchaseOptionId === id)?.state ?? null;

/**
 * Creates or updates each product, activates its buy option when it is not ACTIVE, and reads it back: the state in
 * the answer is the one Play holds after the write, not the PATCH reply. A product that fails does not stop the next.
 */
export async function applyCatalog(api: PlayPublisher, products: CatalogProduct[]): Promise<ProductResult[]> {
  const out: ProductResult[] = [];
  for (const product of products) {
    const { productId } = product;
    let action: 'create' | 'update' | undefined;
    try {
      const plan = await planProduct(api, product, await readProduct(api, productId));
      action = plan.existing ? 'update' : 'create';
      const qs = new URLSearchParams({
        allowMissing: 'true',
        updateMask: 'listings,purchaseOptions',
        'regionsVersion.version': plan.regionsVersion,
      });
      const saved = (await api('PATCH', `${productPath(productId)}?${qs}`, 'patch', plan.body)) as OneTimeProduct;
      if (stateOf(saved, plan.purchaseOptionId) !== 'ACTIVE') {
        await api('POST', `${productPath(productId)}/purchaseOptions:batchUpdateStates`, 'activate', {
          requests: [{ activatePurchaseOptionRequest: { packageName: PLAY_PACKAGE, productId, purchaseOptionId: plan.purchaseOptionId } }],
        });
      }
      const state = stateOf(await readProduct(api, productId), plan.purchaseOptionId);
      out.push(
        state === 'ACTIVE'
          ? { productId, ok: true, action, purchaseOptionId: plan.purchaseOptionId, state }
          : { productId, ok: false, action, state, error: 'play_not_active' },
      );
    } catch (e) {
      out.push({ ...failure(productId, e), ...(action ? { action } : {}) } as ProductResult);
    }
  }
  return out;
}

/** 200 when every product went through, 207 when some failed, 502 when all did. */
export function catalogStatus(results: ProductResult[]): number {
  const failed = results.filter((r) => !r.ok).length;
  if (failed === 0) return 200;
  return failed === results.length ? 502 : 207;
}
