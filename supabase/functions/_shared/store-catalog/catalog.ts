// _shared/store-catalog/catalog.ts
//
// The store-neutral half of `store-catalog`: the request body, the check against `drive.product_grant_map`, and the
// run of each mode over each store adapter. Import-free except the types: the adapters and the grant reader are
// parameters, so the whole flow runs in a test without Google and without the database.
//
// The grant check is the guard against a purchase that grants nothing. BR-MONETIZACAO-095 item 2: the product id is
// the one created in each store, mapped in `drive.product_grant_map` with `activation = 'first_use'`, and no other
// layer keeps ids. A product the map does not grant as the catalog says never reaches a store, in `dry` or `apply`.

import {
  type CatalogProduct,
  type CatalogRequest,
  CURRENCIES,
  type Currency,
  type Listing,
  type ProductResult,
  type ProductReview,
  STORE_IDS,
  type StoreAdapter,
  type StoreId,
  type StoreResult,
} from './types.ts';

/**
 * Products per call at most. Play spends up to five calls per product; the App Store about seven to read one and some
 * twenty to create one (`app-store.ts`), so App Store creates go a few products per call, inside the time budget of
 * one invocation.
 */
export const MAX_PRODUCTS = 50;
const DURATION_DAYS_MAX = 366;

const PRODUCT_ID = /^[a-z0-9][a-z0-9_.]*$/;
/** BCP-47 as the catalog writes it: language, optional script (`Hans`), optional region (`BR`, `419`). */
const LANGUAGE_CODE = /^[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|\d{3}))?$/;
const PRICE = /^\d{1,7}(\.\d{1,2})?$/;
/** A sanity cap of the neutral catalog; each adapter checks the limits of its store. */
const TEXT_MAX = 4000;
/** A review screenshot, decoded. Under the request body a function takes, and far above a phone screenshot. */
export const SCREENSHOT_MAX_BYTES = 5 * 1024 * 1024;
const SCREENSHOT_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(png|jpe?g)$/i;

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

/** The body, or the first field it gets wrong (`products[2].listings[0].title`), for a 400. */
export function parseCatalogRequest(body: unknown): Parsed<CatalogRequest> {
  const fail = (error: string) => ({ ok: false as const, error });
  if (!body || typeof body !== 'object') return fail('body');
  const { mode, stores, products, review } = body as Record<string, unknown>;
  if (mode !== 'list' && mode !== 'dry' && mode !== 'apply') return fail('mode');

  if (!Array.isArray(stores) || stores.length === 0) return fail('stores');
  const storeIds: StoreId[] = [];
  for (const [i, s] of stores.entries()) {
    if (!(STORE_IDS as readonly unknown[]).includes(s)) return fail(`stores[${i}]`);
    if (storeIds.includes(s as StoreId)) return fail(`stores[${i}] (repeated)`);
    storeIds.push(s as StoreId);
  }
  if (mode === 'list') return { ok: true, value: { mode, stores: storeIds } };

  if (!Array.isArray(products) || products.length === 0) return fail('products');
  if (products.length > MAX_PRODUCTS) return fail(`products (at most ${MAX_PRODUCTS})`);
  const shared = parseReview(review, 'review');
  if (!shared.ok) return shared;
  const out: CatalogProduct[] = [];
  const seen = new Set<string>();
  for (const [i, raw] of products.entries()) {
    const product = parseProduct(raw, `products[${i}]`, shared.value);
    if (!product.ok) return product;
    if (seen.has(product.value.productId)) return fail(`products[${i}].productId (repeated)`);
    seen.add(product.value.productId);
    out.push(product.value);
  }
  return { ok: true, value: { mode, stores: storeIds, products: out } };
}

/**
 * `review` of the request or of one product: `{ note?, screenshot?: { fileName, contentBase64 } }`, the screenshot a
 * PNG or JPEG by its first bytes. Absent is an empty review.
 */
function parseReview(raw: unknown, at: string): Parsed<ProductReview> {
  const fail = (error: string) => ({ ok: false as const, error });
  if (raw === undefined || raw === null) return { ok: true, value: {} };
  if (typeof raw !== 'object' || Array.isArray(raw)) return fail(at);
  const { note, screenshot } = raw as Record<string, unknown>;
  const out: ProductReview = {};
  if (note !== undefined) {
    if (typeof note !== 'string' || !note.trim() || note.length > TEXT_MAX) return fail(`${at}.note`);
    out.note = note.trim();
  }
  if (screenshot !== undefined) {
    if (!screenshot || typeof screenshot !== 'object') return fail(`${at}.screenshot`);
    const { fileName, contentBase64 } = screenshot as Record<string, unknown>;
    if (typeof fileName !== 'string' || !SCREENSHOT_FILE_NAME.test(fileName)) return fail(`${at}.screenshot.fileName`);
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      if (typeof contentBase64 !== 'string' || !contentBase64) throw new Error();
      bytes = Uint8Array.from(atob(contentBase64), (c) => c.charCodeAt(0));
    } catch {
      return fail(`${at}.screenshot.contentBase64`);
    }
    const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
    const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    if ((!png && !jpeg) || bytes.length > SCREENSHOT_MAX_BYTES) return fail(`${at}.screenshot.contentBase64`);
    out.screenshot = { fileName, bytes };
  }
  return { ok: true, value: out };
}

function parseProduct(raw: unknown, at: string, sharedReview: ProductReview = {}): Parsed<CatalogProduct> {
  const fail = (error: string) => ({ ok: false as const, error });
  if (!raw || typeof raw !== 'object') return fail(at);
  const p = raw as Record<string, unknown>;
  if (typeof p.productId !== 'string' || !PRODUCT_ID.test(p.productId)) return fail(`${at}.productId`);
  if (p.kind !== 'day_pass') return fail(`${at}.kind`);
  const days = p.durationDays;
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > DURATION_DAYS_MAX) {
    return fail(`${at}.durationDays`);
  }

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
    if (typeof title !== 'string' || !title.trim() || title.length > TEXT_MAX) return fail(`${lat}.title`);
    if (typeof description !== 'string' || !description.trim() || description.length > TEXT_MAX) {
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
  const own = parseReview(p.review, `${at}.review`);
  if (!own.ok) return own;
  const review: ProductReview = { ...sharedReview, ...own.value };
  return {
    ok: true,
    value: {
      productId: p.productId,
      kind: 'day_pass',
      durationDays: days,
      listings,
      prices,
      ...(review.note || review.screenshot ? { review } : {}),
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// The grant map

/** A row of `drive.product_grant_map` as `drive.get_product_grant` answers it, or null when there is no active row. */
export interface GrantRow {
  grant_type: string | null;
  duration_days: number | null;
  activation: string | null;
}
export type ReadGrant = (productId: string) => Promise<GrantRow | null>;

/**
 * Why each product may not be sold, or nothing when it may. A day pass needs an active row with `grant_type =
 * 'until'`, `activation = 'first_use'` and `duration_days` equal to the catalog's. A failed read throws: the run
 * stops before any store, it never sells on a guess.
 */
export async function grantRefusals(products: CatalogProduct[], readGrant: ReadGrant): Promise<Map<string, string>> {
  const rows = await Promise.all(products.map((p) => readGrant(p.productId)));
  const refused = new Map<string, string>();
  products.forEach((product, i) => {
    const row = rows[i];
    if (!row) refused.set(product.productId, 'not_in_grant_map');
    else if (row.grant_type !== 'until' || row.activation !== 'first_use' || row.duration_days !== product.durationDays) {
      refused.set(product.productId, 'grant_map_mismatch');
    }
  });
  return refused;
}

// ---------------------------------------------------------------------------------------------------------------
// The run

/**
 * Each mode over each store, one after the other; a failure in one store or one product does not hide the others.
 * `dry` answers the plan; `apply` writes only `create` and `update`, and an `unchanged` product costs no write.
 */
export async function runCatalog(
  request: CatalogRequest,
  adapters: StoreAdapter[],
  refused: Map<string, string> = new Map(),
): Promise<StoreResult[]> {
  const out: StoreResult[] = [];
  for (const adapter of adapters) {
    if (request.mode === 'list') {
      try {
        out.push({ store: adapter.store, ok: true, products: await adapter.list() });
      } catch (e) {
        out.push({ store: adapter.store, ok: false, error: adapter.errorDetail(e) });
      }
      continue;
    }
    const results: ProductResult[] = [];
    for (const product of request.products) {
      const { productId } = product;
      const refusal = refused.get(productId);
      if (refusal) {
        results.push({ productId, ok: false, error: refusal });
        continue;
      }
      let planned: Awaited<ReturnType<StoreAdapter['plan']>> | undefined;
      try {
        planned = await adapter.plan(product);
        const { action, changes, detail } = planned;
        results.push(
          request.mode === 'dry' || action === 'unchanged'
            ? { productId, ok: true, action, changes, detail }
            : await adapter.apply(planned),
        );
      } catch (e) {
        results.push({
          productId,
          ok: false,
          error: adapter.errorDetail(e),
          ...(planned ? { action: planned.action, changes: planned.changes } : {}),
        });
      }
    }
    out.push({ store: adapter.store, ok: true, results });
  }
  return out;
}

/** 200 when every store and product went through, 207 when some failed, 502 when all did. */
export function catalogStatus(stores: StoreResult[]): number {
  const outcomes = stores.flatMap((s) => (!s.ok ? [false] : 'results' in s ? s.results.map((r) => r.ok) : [true]));
  const failed = outcomes.filter((ok) => !ok).length;
  if (failed === 0) return 200;
  return failed === outcomes.length ? 502 : 207;
}
