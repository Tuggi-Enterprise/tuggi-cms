// _shared/store-catalog/google-play.ts
//
// The Google Play adapter of the store catalog: one-time products through the Play Developer API v3
// (`monetization.onetimeproducts`). A day pass is a one-time purchase with no renewal (BR-MONETIZACAO-095, item 1), so
// each product gets one buy option, single quantity. The price comes from the catalog, never from here
// (BR-MONETIZACAO-006).
//
// Import-free except `ga4-data.ts` (Google's errors) and `play-reports.ts` (the package): `fetch` and the token are
// parameters of `playPublisher`.
//
// Checked 2026-12-14 against the official reference (developers.google.com/android-publisher/api-ref/rest/v3):
// - `pricing:convertRegionPrices` (POST, body `{ price: Money }` tax exclusive) answers `convertedRegionPrices`, a map
//   from region code to `{ regionCode, price, taxAmount }` with `price` tax inclusive in the region currency, plus
//   `convertedOtherRegionsPrice` and `regionVersion`, "the region version at which the prices were generated".
// - `oneTimeProducts.patch` requires `updateMask` and `regionsVersion`; with `allowMissing=true` a missing product is
//   created and the mask is ignored. The reference lists no value for `regionsVersion.version`, so the one sent is the
//   `regionVersion` of the conversion that produced the regional prices: the regions and their version always agree.
// - `OneTimeProduct`: `productId` "must start with a number or lowercase letter" and "can contain numbers (0-9),
//   lowercase letters (a-z), underscores (_), and periods (.)"; listing `title` at most 55 characters, `description`
//   at most 200, `languageCode` BCP-47; `purchaseOptions[].state` is output only (DRAFT, ACTIVE, INACTIVE,
//   INACTIVE_PUBLISHED); `newRegionsConfig` needs `usdPrice`, `eurPrice` and `availability`.
// - `purchaseOptions:batchUpdateStates` takes `requests[]` of `activatePurchaseOptionRequest`
//   `{ packageName, productId, purchaseOptionId }`.
// - `oneTimeProducts.list`: `pageSize` up to 1000, `nextPageToken` for the next `pageToken`.
// - Store listing languages: the table of the Play Console help, "Add translations and localized assets"
//   (support.google.com/googleplay/android-developer/answer/9844778), read 2026-12-14. It is `PLAY_LANGUAGES`.
//
// Desired against current: the price wanted in every region is the one the conversion answers now, with BR, US and
// the euro regions pinned to the catalog. A rerun with the same catalog and the same conversion is `unchanged` and
// writes nothing. Nothing is deleted: a purchase option other than the buy option written here goes back as it was.
// Taking a product off sale is leaving it INACTIVE (design doc, "Sem delete"), so a run only activates a buy option it
// creates: a new product, a new buy option, or one still in DRAFT (a create cut before its activation). An INACTIVE
// option keeps its state through any price or listing update, and the plan says `inactive` in its detail.
// No log line, error or answer carries the key, the e-mail or the token: Google's words go through `googleErrorDetail`.

import { GoogleApiError, googleApiError, googleErrorDetail } from '../ga4-data.ts';
import { PLAY_PACKAGE } from '../play-reports.ts';
import type { CatalogProduct, Change, Currency, ListedProduct, ProductPlan, ProductResult, StoreAdapter } from './types.ts';

export const PLAY_PUBLISHER_SCOPE = 'https://www.googleapis.com/auth/androidpublisher';
export const PLAY_PUBLISHER_API = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PLAY_PACKAGE}`;
/** The buy option id of a product that has none yet. */
export const DEFAULT_PURCHASE_OPTION_ID = 'buy';
const LIST_PAGE_SIZE = 1000;
const LIST_MAX_PAGES = 20;
const CALL_TIMEOUT_MS = 20_000;
const TITLE_MAX = 55;
const DESCRIPTION_MAX = 200;

/** The store listing languages of the Play Console, by the code Play takes. */
export const PLAY_LANGUAGES: ReadonlySet<string> = new Set([
  'af', 'sq', 'am', 'ar', 'hy-AM', 'az-AZ', 'bn-BD', 'eu-ES', 'be', 'bg', 'my-MM', 'ca', 'zh-HK', 'zh-CN', 'zh-TW',
  'hr', 'cs-CZ', 'da-DK', 'nl-NL', 'en-AU', 'en-CA', 'en-US', 'en-GB', 'en-IN', 'en-SG', 'en-ZA', 'et', 'fil',
  'fi-FI', 'fr-CA', 'fr-FR', 'gl-ES', 'ka-GE', 'de-DE', 'el-GR', 'gu', 'iw-IL', 'hi-IN', 'hu-HU', 'is-IS', 'id',
  'it-IT', 'ja-JP', 'kn-IN', 'kk', 'km-KH', 'ko-KR', 'ky-KG', 'lo-LA', 'lv', 'lt', 'mk-MK', 'ms-MY', 'ms', 'ml-IN',
  'mr-IN', 'mn-MN', 'ne-NP', 'no-NO', 'fa', 'fa-AE', 'fa-AF', 'fa-IR', 'pl-PL', 'pt-BR', 'pt-PT', 'pa', 'ro', 'rm',
  'ru-RU', 'sr', 'si-LK', 'sk', 'sl', 'es-419', 'es-ES', 'es-US', 'sw', 'sv-SE', 'ta-IN', 'te-IN', 'th', 'tr-TR',
  'uk', 'ur', 'vi',
]);

/** Neutral BCP-47 codes Play spells another way: the script subtags of Chinese, and bare languages Play only has with a region. */
const PLAY_LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  zh: 'zh-CN',
  'zh-Hans': 'zh-CN',
  'zh-Hant': 'zh-TW',
  he: 'iw-IL',
  'he-IL': 'iw-IL',
  nb: 'no-NO',
  pt: 'pt-BR',
  en: 'en-US',
  es: 'es-ES',
  fr: 'fr-FR',
  de: 'de-DE',
  it: 'it-IT',
  ja: 'ja-JP',
  ko: 'ko-KR',
  nl: 'nl-NL',
  pl: 'pl-PL',
  ru: 'ru-RU',
  tr: 'tr-TR',
  sv: 'sv-SE',
  fi: 'fi-FI',
  da: 'da-DK',
  cs: 'cs-CZ',
  el: 'el-GR',
  hu: 'hu-HU',
  hi: 'hi-IN',
};

/** The Play code of a neutral language code, or null when Play has no store listing in that language. */
export function playLanguage(code: string): string | null {
  if (PLAY_LANGUAGE_ALIASES[code]) return PLAY_LANGUAGE_ALIASES[code];
  return PLAY_LANGUAGES.has(code) ? code : null;
}

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

export interface Money {
  currencyCode: string;
  units?: string;
  nanos?: number;
}
interface Region {
  regionCode: string;
  price: Money;
  availability: string;
}
interface PurchaseOption {
  purchaseOptionId: string;
  state?: string;
  buyOption?: unknown;
  regionalPricingAndAvailabilityConfigs?: Region[];
  newRegionsConfig?: { usdPrice?: Money; eurPrice?: Money; availability?: string };
  [field: string]: unknown;
}
interface OneTimeProduct {
  productId: string;
  listings?: Array<{ languageCode: string; title: string; description: string }>;
  purchaseOptions?: PurchaseOption[];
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

/** One key per amount: Play leaves `units` or `nanos` out when they are zero. */
const moneyKey = (m: Money | undefined) => (m ? `${m.currencyCode} ${Number(m.units ?? 0)} ${Number(m.nanos ?? 0)}` : '');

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

/** Every one-time product of the app with the state of each purchase option. */
async function listOneTimeProducts(api: PlayPublisher): Promise<ListedProduct[]> {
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

// ---------------------------------------------------------------------------------------------------------------
// Plan

export interface GooglePlan extends ProductPlan {
  purchaseOptionId: string;
  regionsVersion: string;
  /** The buy option state before the write; null for a product or an option Play does not have yet. */
  currentState: string | null;
  /** True only for a buy option this run creates (new, or DRAFT): an INACTIVE one is off sale on purpose. */
  activate: boolean;
  body: Record<string, unknown>;
}

type PlayListing = { languageCode: string; title: string; description: string };

/** The catalog listings in Play's codes and limits; throws before any Google call when one does not fit. */
function playListings(product: CatalogProduct): PlayListing[] {
  const seen = new Set<string>();
  return product.listings.map((l) => {
    const languageCode = playLanguage(l.languageCode);
    if (!languageCode) throw new Error(`play_language_unsupported ${l.languageCode}`);
    if (seen.has(languageCode)) throw new Error(`play_language_repeated ${l.languageCode}`);
    seen.add(languageCode);
    // Characters as Play counts them: code points, so an accent or an emoji is one.
    if ([...l.title].length > TITLE_MAX) throw new Error(`play_title_too_long ${l.languageCode}`);
    if ([...l.description].length > DESCRIPTION_MAX) throw new Error(`play_description_too_long ${l.languageCode}`);
    return { languageCode, title: l.title, description: l.description };
  });
}

const listingKey = (listings: PlayListing[] | undefined) =>
  JSON.stringify(
    (listings ?? [])
      .map((l) => [l.languageCode, l.title, l.description])
      .sort((a, b) => a[0].localeCompare(b[0])),
  );

const regionsKey = (regions: Region[] | undefined) =>
  JSON.stringify(
    (regions ?? [])
      .map((r) => [r.regionCode, moneyKey(r.price), r.availability])
      .sort((a, b) => a[0].localeCompare(b[0])),
  );

const newRegionsKey = (c: PurchaseOption['newRegionsConfig']) =>
  c ? `${moneyKey(c.usdPrice)}|${moneyKey(c.eurPrice)}|${c.availability ?? ''}` : '';

/**
 * The diff of one product. Prices: every region converted by Play from the USD price, then BR at the BRL price, US at
 * the USD price and every region whose converted currency is EUR at the EUR price. The existing buy option keeps its
 * id; any other existing option goes back unchanged, without its output-only `state`.
 */
async function planProduct(api: PlayPublisher, product: CatalogProduct): Promise<GooglePlan> {
  const listings = playListings(product);
  const current = await readProduct(api, product.productId);
  const conv = (await api('POST', '/pricing:convertRegionPrices', 'convert', { price: money('USD', product.prices.USD) })) as {
    convertedRegionPrices?: Record<string, { regionCode?: string; price?: Money }>;
    regionVersion?: { version?: string };
  };
  const regionsVersion = conv.regionVersion?.version;
  if (!regionsVersion) throw new Error('play_convert_no_region_version');
  const regions: Region[] = Object.entries(conv.convertedRegionPrices ?? {}).map(([key, r]) => {
    const regionCode = r.regionCode ?? key;
    let price = r.price as Money;
    if (regionCode === 'BR') price = money('BRL', product.prices.BRL);
    else if (regionCode === 'US') price = money('USD', product.prices.USD);
    else if (price?.currencyCode === 'EUR') price = money('EUR', product.prices.EUR);
    return { regionCode, price, availability: 'AVAILABLE' };
  });
  if (regions.length === 0) throw new Error('play_convert_no_regions');
  const newRegionsConfig = {
    usdPrice: money('USD', product.prices.USD),
    eurPrice: money('EUR', product.prices.EUR),
    availability: 'AVAILABLE',
  };

  const options = current?.purchaseOptions ?? [];
  const buy = options.find((o) => o.buyOption);
  const purchaseOptionId = buy?.purchaseOptionId ?? DEFAULT_PURCHASE_OPTION_ID;
  const others = options
    .filter((o) => o.purchaseOptionId !== purchaseOptionId)
    .map(({ state: _state, ...rest }) => rest);

  const activate = !buy || buy.state === 'DRAFT';
  const inactive = !activate && buy?.state !== 'ACTIVE';
  const changes: Change[] = [];
  if (current) {
    const samePrice = regionsKey(buy?.regionalPricingAndAvailabilityConfigs) === regionsKey(regions) &&
      newRegionsKey(buy?.newRegionsConfig) === newRegionsKey(newRegionsConfig);
    if (!samePrice) changes.push('price');
    if (listingKey(current.listings) !== listingKey(listings)) changes.push('listing');
    if (activate) changes.push('activation');
  }

  return {
    productId: product.productId,
    action: !current ? 'create' : changes.length ? 'update' : 'unchanged',
    changes,
    detail: {
      purchaseOptionId,
      regions: regions.length,
      priceBR: moneyText(regions.find((r) => r.regionCode === 'BR')?.price),
      ...(buy?.state ? { state: buy.state } : {}),
      ...(inactive ? { inactive: true } : {}),
    },
    purchaseOptionId,
    regionsVersion,
    currentState: buy?.state ?? null,
    activate,
    body: {
      packageName: PLAY_PACKAGE,
      productId: product.productId,
      listings,
      purchaseOptions: [
        {
          purchaseOptionId,
          buyOption: { legacyCompatible: true, multiQuantityEnabled: false },
          regionalPricingAndAvailabilityConfigs: regions,
          newRegionsConfig,
        },
        ...others,
      ],
    },
  };
}

const stateOf = (p: OneTimeProduct | null, id: string) => p?.purchaseOptions?.find((o) => o.purchaseOptionId === id)?.state ?? null;

/**
 * Writes a `create` or `update` plan: the PATCH only when the product is new or its price or listing changed, the
 * activation only for a buy option this run creates (`plan.activate`) that is not ACTIVE yet, then reads it back. The
 * state answered is the one Play holds after the write, not the PATCH reply; an INACTIVE option is answered INACTIVE.
 */
async function applyPlan(api: PlayPublisher, plan: GooglePlan): Promise<ProductResult> {
  const { productId, purchaseOptionId, action, changes } = plan;
  let state = plan.currentState;
  if (action === 'create' || changes.includes('price') || changes.includes('listing')) {
    const qs = new URLSearchParams({
      allowMissing: 'true',
      updateMask: 'listings,purchaseOptions',
      'regionsVersion.version': plan.regionsVersion,
    });
    state = stateOf((await api('PATCH', `/onetimeproducts/${encodeURIComponent(productId)}?${qs}`, 'patch', plan.body)) as OneTimeProduct, purchaseOptionId);
  }
  if (plan.activate && state !== 'ACTIVE') {
    await api('POST', `${productPath(productId)}/purchaseOptions:batchUpdateStates`, 'activate', {
      requests: [{ activatePurchaseOptionRequest: { packageName: PLAY_PACKAGE, productId, purchaseOptionId } }],
    });
  }
  const after = stateOf(await readProduct(api, productId), purchaseOptionId);
  if (plan.activate ? after !== 'ACTIVE' : !after) {
    return { productId, ok: false, action, changes, error: `play_not_active ${after ?? 'missing'}` };
  }
  const inactive = after !== 'ACTIVE';
  return { productId, ok: true, action, changes, detail: { purchaseOptionId, state: after, ...(inactive ? { inactive } : {}) } };
}

/** The Google Play adapter over one publisher client. */
export function googlePlayAdapter(api: PlayPublisher): StoreAdapter<GooglePlan> {
  return {
    store: 'google',
    list: () => listOneTimeProducts(api),
    plan: (product) => planProduct(api, product),
    apply: (plan) => applyPlan(api, plan),
    errorDetail: googleErrorDetail,
  };
}
