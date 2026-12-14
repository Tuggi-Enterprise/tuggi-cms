// _shared/store-catalog/app-store.ts
//
// The App Store adapter of the store catalog: In-App Purchases through the App Store Connect API. A day pass is a
// purchase with no renewal (BR-MONETIZACAO-095, item 1), so on the App Store it is a NON_RENEWING_SUBSCRIPTION. The
// price comes from the catalog, never from here (BR-MONETIZACAO-006), as the nearest price point Apple offers: base
// territory USA at the USD price, BRA at the BRL price and every territory Apple prices in EUR at the EUR price, the
// rest equalized by Apple from the base (item 3). Sold in every territory, and in new ones as Apple adds them.
//
// The token, `asc` and `redact` are the ones of `apple-downloads.ts` (the same App Store Connect key, secrets
// `APPLE_ASC_*`); `fetch` and the clock are parameters, so the tests drive it with an App Store in memory.
//
// Checked 2026-12-14 against the official documentation (developer.apple.com/documentation/appstoreconnectapi, read
// through its JSON) and the OpenAPI specification 4.6.1 Apple publishes for it:
// - `GET /v1/apps/{id}/inAppPurchasesV2` (`filter[productId]`, `limit` up to 200) lists the In-App Purchases; it never
//   lists auto-renewable subscriptions. `POST /v2/inAppPurchases` creates one (`name`, `productId`,
//   `inAppPurchaseType`, `reviewNote`, relationship `app`); `PATCH /v2/inAppPurchases/{id}` edits only `name`,
//   `reviewNote` and `familySharable`, so the type of an existing product never changes ("Managing In-App Purchases").
// - Since 4.4.1 the localized name and description live on an In-App Purchase version ("Working with In-App Purchase
//   versions"): `GET /v2/inAppPurchases/{id}/versions`, `POST /v1/inAppPurchaseVersions`,
//   `GET /v1/inAppPurchaseVersions/{id}/localizations`, `POST /v2/inAppPurchaseLocalizations` (relationship
//   `version`) and `PATCH /v2/inAppPurchaseLocalizations/{id}`. Only a version in PREPARE_FOR_SUBMISSION takes edits;
//   one in review (READY_FOR_REVIEW, WAITING_FOR_REVIEW, IN_REVIEW) takes none, and after review a new version is
//   created. The direct `POST /v1/inAppPurchaseLocalizations` is deprecated and not used; the nested
//   `GET /v2/inAppPurchases/{id}/inAppPurchaseLocalizations`, also deprecated, is read only for a product with no
//   version at all (one created before 4.4.1).
// - Locales: the table of "Managing metadata in your app by using locale shortcodes" (`APPLE_LOCALES`). Limits, App
//   Store Connect Help, "In-App Purchase information": display name 2 to 30 characters, description at most 45,
//   reference name at most 64, review notes at most 4000.
// - Prices: `GET /v2/inAppPurchases/{id}/pricePoints` (`filter[territory]` takes a list, `limit` up to 8000; it answers
//   JSON or CSV, so `asc` asks for JSON), `GET /v2/inAppPurchases/{id}/iapPriceSchedule`,
//   `GET /v1/inAppPurchasePriceSchedules/{id}/manualPrices`, and `POST /v1/inAppPurchasePriceSchedules`, which needs
//   `baseTerritory` and replaces the whole schedule with the `manualPrices` it carries ("A base territory is now
//   required"). Price point ids are per In-App Purchase, so a product that does not exist yet has none to choose.
// - `GET /v1/territories` (with `currency`), `POST /v1/inAppPurchaseAvailabilities` (`availableInNewTerritories`,
//   `availableTerritories`), `GET /v2/inAppPurchases/{id}/inAppPurchaseAvailability`.
// - Review screenshot, on the parent product and not on the version: reserve with
//   `POST /v1/inAppPurchaseAppStoreReviewScreenshots` (`fileSize`, `fileName`), PUT each `uploadOperations` part to its
//   pre-signed URL without the token, commit with `PATCH .../{id}` (`uploaded`, `sourceFileChecksum` = MD5 of the
//   whole file), read back `assetDeliveryState` ("Uploading assets to App Store Connect"). After a commit the only way
//   to replace it is a delete, which this adapter never does.
//
// Desired against current, as in the Play adapter. Nothing is deleted. Nothing is submitted for review: the operator
// submits in App Store Connect. A product the operator took off sale (no territory, or REMOVED_FROM_SALE) stays off:
// availability is written only for a product that has none (new, or a create cut before it). A product with another
// type than NON_RENEWING_SUBSCRIPTION (the `com.tuggi.premium.7day` of the old catalog, BR-MONETIZACAO-095 item 2.a)
// is an error of that product and nothing of it is written. No log line, error or answer carries the key, the key id,
// the issuer id or the token: the caller passes `redact`.

import { createHash } from 'node:crypto';
import { APPLE_APP_ID, ASC_HOST, asc, type AppleConfig, ascToken, type FetchFn, TOKEN_LIFETIME_S } from '../apple-downloads.ts';
import type { CatalogProduct, Change, ListedProduct, ProductPlan, ProductResult, ReviewScreenshot, StoreAdapter } from './types.ts';

export const APPLE_IAP_TYPE = 'NON_RENEWING_SUBSCRIPTION';
export const BASE_TERRITORY = 'USA';
export const BRAZIL_TERRITORY = 'BRA';
const NAME_MIN = 2;
const NAME_MAX = 30;
const DESCRIPTION_MAX = 45;
const REFERENCE_NAME_MAX = 64;
const PAGE_LIMIT = 200;
const PRICE_POINT_LIMIT = 8000;
const MAX_PAGES = 20;
const EDITABLE_VERSION = 'PREPARE_FOR_SUBMISSION';
const LOCKED_VERSIONS: ReadonlySet<string> = new Set(['READY_FOR_REVIEW', 'WAITING_FOR_REVIEW', 'IN_REVIEW']);
const OFF_SALE_STATES: ReadonlySet<string> = new Set(['DEVELOPER_REMOVED_FROM_SALE', 'REMOVED_FROM_SALE']);
/** Signed again this long before the token's own expiry. */
const TOKEN_MARGIN_S = 120;

/** The locale shortcodes App Store Connect takes. */
export const APPLE_LOCALES: ReadonlySet<string> = new Set([
  'ar-SA', 'bn-BD', 'ca', 'zh-Hans', 'zh-Hant', 'hr', 'cs', 'da', 'nl-NL', 'en-AU', 'en-CA', 'en-GB', 'en-US', 'fi',
  'fr-FR', 'fr-CA', 'de-DE', 'el', 'gu-IN', 'he', 'hi', 'hu', 'id', 'it', 'ja', 'kn-IN', 'ko', 'ms', 'ml-IN', 'mr-IN',
  'no', 'or-IN', 'pl', 'pt-BR', 'pt-PT', 'pa-IN', 'ro', 'ru', 'sk', 'sl-SI', 'es-MX', 'es-ES', 'sv', 'ta-IN', 'te-IN',
  'th', 'tr', 'uk', 'ur-PK', 'vi',
]);

/** Neutral codes Apple spells another way; a language Apple has without a region also takes its regional forms. */
const APPLE_LOCALE_ALIASES: Readonly<Record<string, string>> = {
  pt: 'pt-BR',
  en: 'en-US',
  es: 'es-ES',
  fr: 'fr-FR',
  de: 'de-DE',
  nl: 'nl-NL',
  ar: 'ar-SA',
  zh: 'zh-Hans',
  'zh-CN': 'zh-Hans',
  'zh-TW': 'zh-Hant',
  'zh-HK': 'zh-Hant',
  iw: 'he',
  nb: 'no',
};

/** The App Store locale of a neutral language code, or null when App Store Connect has no such locale. */
export function appleLocale(code: string): string | null {
  if (APPLE_LOCALES.has(code)) return code;
  if (APPLE_LOCALE_ALIASES[code]) return APPLE_LOCALE_ALIASES[code];
  const language = code.split('-')[0];
  return APPLE_LOCALES.has(language) ? language : null;
}

// ---------------------------------------------------------------------------------------------------------------
// App Store Connect

export interface AppStoreApi {
  /** One App Store Connect call with the token; throws `apple_<status> <Apple's words>`. */
  call(path: string, init?: { method?: string; body?: unknown }): Promise<Record<string, unknown>>;
  /** One upload part to Apple's pre-signed URL: it carries its own authorization, and the token is not sent. */
  put(method: string, url: string, headers: Record<string, string>, body: Uint8Array<ArrayBuffer>): Promise<void>;
}

/** A token provider that signs once and again shortly before the token expires, for a run longer than its life. */
export function appStoreToken(config: AppleConfig, nowMs: () => number = Date.now): () => Promise<string> {
  let cached: { token: Promise<string>; until: number } | null = null;
  return () => {
    const now = nowMs();
    if (!cached || now >= cached.until) {
      const token = ascToken(config, Math.floor(now / 1000));
      cached = { token, until: now + (TOKEN_LIFETIME_S - TOKEN_MARGIN_S) * 1000 };
      token.catch(() => (cached = null));
    }
    return cached.token;
  };
}

export function appStoreApi(token: () => Promise<string>, fetchFn: FetchFn): AppStoreApi {
  return {
    call: async (path, init) => asc(fetchFn, await token(), path, init),
    put: async (method, url, headers, body) => {
      if (!url.startsWith('https://')) throw new Error('apple_upload_url');
      let res: Response;
      try {
        res = await fetchFn(url, { method, headers, body, signal: AbortSignal.timeout(60_000) });
      } catch {
        throw new Error('apple_upload_network');
      }
      await res.body?.cancel();
      if (!res.ok) throw new Error(`apple_upload_${res.status}`);
    },
  };
}

interface Res {
  id: string;
  type?: string;
  attributes?: Record<string, unknown>;
  relationships?: Record<string, { data?: unknown }>;
}

const resources = (v: unknown): Res[] =>
  Array.isArray(v) ? (v as Res[]).filter((r) => r && typeof r === 'object' && typeof r.id === 'string') : [];
const resource = (v: unknown): Res | null => resources([v])[0] ?? null;
const text = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const attr = (r: Res | null, name: string): unknown => r?.attributes?.[name];
function relId(r: Res, name: string): string | null {
  const d = r.relationships?.[name]?.data as { id?: unknown } | null | undefined;
  return d && typeof d === 'object' && typeof d.id === 'string' ? d.id : null;
}
/** `"5.99"` as cents, the unit every price here is compared in. */
const cents = (price: unknown): number => Math.round(Number(price) * 100);
const priceText = (c: number) => (c / 100).toFixed(2);

/** Every page of a list, following `links.next`; a next link to another host is refused. */
async function pages(api: AppStoreApi, path: string): Promise<{ data: Res[]; included: Res[] }> {
  const data: Res[] = [];
  const included: Res[] = [];
  let next: string | null = path;
  for (let page = 0; page < MAX_PAGES && next; page++) {
    const body: Record<string, unknown> = await api.call(next);
    data.push(...resources(body.data));
    included.push(...resources(body.included));
    const link = text((body.links as Record<string, unknown> | undefined)?.next);
    if (link && !link.startsWith(`${ASC_HOST}/`)) throw new Error('apple_next_link_foreign');
    next = link ? link.slice(ASC_HOST.length) : null;
  }
  if (next) throw new Error('apple_too_many_pages');
  return { data, included };
}

/** The resource, or null when Apple answers 404 or no `data` (a relationship never set). */
async function single(api: AppStoreApi, path: string): Promise<{ data: Res; included: Res[] } | null> {
  try {
    const body = await api.call(path);
    const data = resource(body.data);
    return data ? { data, included: resources(body.included) } : null;
  } catch (e) {
    if (e instanceof Error && e.message.startsWith('apple_404')) return null;
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// What the App Store holds

interface Territory {
  id: string;
  currency: string | null;
}
interface Localization {
  id: string;
  locale: string;
  name: string;
  description: string;
}
interface Price {
  territory: string;
  customerPrice: number;
  startDate: string | null;
  endDate: string | null;
}
interface Version {
  id: string;
  state: string;
}
interface Current {
  appleId: string;
  state: string | null;
  reviewNote: string | null;
  version: Version | null;
  localizations: Localization[];
  baseTerritory: string | null;
  prices: Price[];
  /** null when the product has no availability at all. */
  availability: { territories: number; newTerritories: boolean } | null;
  /** The delivery state of the review screenshot, or null when there is none. */
  screenshot: string | null;
}

async function findIap(api: AppStoreApi, productId: string): Promise<Res | null> {
  const body = await api.call(
    `/v1/apps/${APPLE_APP_ID}/inAppPurchasesV2?filter[productId]=${encodeURIComponent(productId)}&limit=${PAGE_LIMIT}`,
  );
  return resources(body.data).find((r) => attr(r, 'productId') === productId) ?? null;
}

/** The newest version of the product, or null for a product with none (created before 4.4.1). */
async function latestVersion(api: AppStoreApi, appleId: string): Promise<Version | null> {
  const { data } = await pages(api, `/v2/inAppPurchases/${appleId}/versions?limit=${PAGE_LIMIT}`);
  const newest = data.sort((a, b) => Number(attr(b, 'version') ?? 0) - Number(attr(a, 'version') ?? 0))[0];
  return newest ? { id: newest.id, state: text(attr(newest, 'state')) ?? 'UNKNOWN' } : null;
}

async function readLocalizations(api: AppStoreApi, appleId: string, version: Version | null): Promise<Localization[]> {
  const path = version
    ? `/v1/inAppPurchaseVersions/${version.id}/localizations?limit=${PAGE_LIMIT}`
    : `/v2/inAppPurchases/${appleId}/inAppPurchaseLocalizations?limit=${PAGE_LIMIT}`;
  const { data } = await pages(api, path);
  return data.map((l) => ({
    id: l.id,
    locale: text(attr(l, 'locale')) ?? '',
    name: text(attr(l, 'name')) ?? '',
    description: text(attr(l, 'description')) ?? '',
  }));
}

async function readPrices(api: AppStoreApi, appleId: string): Promise<{ baseTerritory: string | null; prices: Price[] }> {
  const schedule = await single(api, `/v2/inAppPurchases/${appleId}/iapPriceSchedule?include=baseTerritory`);
  if (!schedule) return { baseTerritory: null, prices: [] };
  const baseTerritory = relId(schedule.data, 'baseTerritory') ??
    schedule.included.find((r) => r.type === 'territories')?.id ?? null;
  const { data, included } = await pages(
    api,
    `/v1/inAppPurchasePriceSchedules/${schedule.data.id}/manualPrices?include=inAppPurchasePricePoint,territory&limit=${PAGE_LIMIT}`,
  );
  const points = new Map(included.filter((r) => r.type === 'inAppPurchasePricePoints').map((p) => [p.id, attr(p, 'customerPrice')]));
  const prices: Price[] = [];
  for (const p of data) {
    const territory = relId(p, 'territory');
    const point = relId(p, 'inAppPurchasePricePoint');
    if (!territory || !point || !points.has(point)) throw new Error('apple_manual_price_unreadable');
    prices.push({
      territory,
      customerPrice: cents(points.get(point)),
      startDate: text(attr(p, 'startDate')),
      endDate: text(attr(p, 'endDate')),
    });
  }
  return { baseTerritory, prices };
}

async function readAvailability(api: AppStoreApi, appleId: string): Promise<Current['availability']> {
  const availability = await single(api, `/v2/inAppPurchases/${appleId}/inAppPurchaseAvailability`);
  if (!availability) return null;
  const { data } = await pages(api, `/v1/inAppPurchaseAvailabilities/${availability.data.id}/availableTerritories?limit=${PAGE_LIMIT}`);
  return { territories: data.length, newTerritories: attr(availability.data, 'availableInNewTerritories') === true };
}

const deliveryState = (r: Res | null): string =>
  text((attr(r, 'assetDeliveryState') as Record<string, unknown> | undefined)?.state) ?? 'UNKNOWN';

async function readScreenshot(api: AppStoreApi, appleId: string): Promise<string | null> {
  const shot = await single(api, `/v2/inAppPurchases/${appleId}/appStoreReviewScreenshot`);
  return shot ? deliveryState(shot.data) : null;
}

async function readCurrent(api: AppStoreApi, iap: Res): Promise<Current> {
  const version = await latestVersion(api, iap.id);
  const localizations = await readLocalizations(api, iap.id, version);
  const { baseTerritory, prices } = await readPrices(api, iap.id);
  return {
    appleId: iap.id,
    state: text(attr(iap, 'state')),
    reviewNote: text(attr(iap, 'reviewNote')),
    version,
    localizations,
    baseTerritory,
    prices,
    availability: await readAvailability(api, iap.id),
    screenshot: await readScreenshot(api, iap.id),
  };
}

/** A manual price in force on `today` (`YYYY-MM-DD`): started, and not ended. */
const inForce = (p: Price, today: string) => (!p.startDate || p.startDate <= today) && (!p.endDate || p.endDate > today);

// ---------------------------------------------------------------------------------------------------------------
// Plan

type AppleListing = { locale: string; name: string; description: string };
type PricePoint = { id: string; customerPrice: number };

export interface ApplePlan extends ProductPlan {
  product: CatalogProduct;
  /** null for a product the App Store does not have yet. */
  appleId: string | null;
  listings: AppleListing[];
  /** The point chosen per territory, when the plan could choose (an existing product whose price changes). */
  points: Map<string, PricePoint> | null;
  /** The screenshot state before the write, null when there is none. */
  screenshot: string | null;
}

/** The catalog listings in Apple's locales and limits; throws before any App Store call when one does not fit. */
function appleListings(product: CatalogProduct): AppleListing[] {
  const seen = new Set<string>();
  return product.listings.map((l) => {
    const locale = appleLocale(l.languageCode);
    if (!locale) throw new Error(`apple_locale_unsupported ${l.languageCode}`);
    if (seen.has(locale)) throw new Error(`apple_locale_repeated ${l.languageCode}`);
    seen.add(locale);
    // Characters as App Store Connect counts them: code points.
    const name = [...l.title].length;
    if (name < NAME_MIN || name > NAME_MAX) throw new Error(`apple_name_length ${l.languageCode}`);
    if ([...l.description].length > DESCRIPTION_MAX) throw new Error(`apple_description_too_long ${l.languageCode}`);
    return { locale, name: l.title, description: l.description };
  });
}

/** The catalog price wanted per territory, in cents: USA, BRA, and every territory Apple prices in EUR. */
function priceTargets(product: CatalogProduct, territories: Territory[]): Map<string, number> {
  const targets = new Map<string, number>([
    [BASE_TERRITORY, cents(product.prices.USD)],
    [BRAZIL_TERRITORY, cents(product.prices.BRL)],
  ]);
  for (const t of territories) if (t.currency === 'EUR') targets.set(t.id, cents(product.prices.EUR));
  return targets;
}

/** The price point nearest each target in its territory; a tie goes to the lower price. */
async function choosePoints(api: AppStoreApi, appleId: string, targets: Map<string, number>): Promise<Map<string, PricePoint>> {
  const { data } = await pages(
    api,
    `/v2/inAppPurchases/${appleId}/pricePoints?filter[territory]=${[...targets.keys()].join(',')}` +
      `&include=territory&fields[inAppPurchasePricePoints]=customerPrice,territory&limit=${PRICE_POINT_LIMIT}`,
  );
  const best = new Map<string, PricePoint>();
  for (const p of data) {
    const territory = relId(p, 'territory');
    const price = cents(attr(p, 'customerPrice'));
    const target = territory ? targets.get(territory) : undefined;
    if (!territory || target === undefined || !(price > 0)) continue;
    const now = best.get(territory);
    const gap = Math.abs(price - target);
    if (!now || gap < Math.abs(now.customerPrice - target) || (gap === Math.abs(now.customerPrice - target) && price < now.customerPrice)) {
      best.set(territory, { id: p.id, customerPrice: price });
    }
  }
  for (const t of targets.keys()) if (!best.has(t)) throw new Error(`apple_no_price_point ${t}`);
  return best;
}

/** True when the schedule is exactly `wanted`: base USA, nothing scheduled ahead, one price per wanted territory. */
function scheduleIs(current: Current, wanted: Map<string, number>, today: string): boolean {
  if (current.baseTerritory !== BASE_TERRITORY) return false;
  if (current.prices.some((p) => p.startDate && p.startDate > today)) return false;
  const live = current.prices.filter((p) => inForce(p, today));
  return live.length === wanted.size && live.every((p) => wanted.get(p.territory) === p.customerPrice);
}

/** The prices the answer shows: USA, BRA and the EUR ones (one value, or the distinct values joined). */
function pricesDetail(byTerritory: Map<string, number>, territories: Territory[]) {
  const euro = new Set(territories.filter((t) => t.currency === 'EUR').map((t) => t.id));
  const eur = [...new Set([...byTerritory].filter(([t]) => euro.has(t)).map(([, c]) => priceText(c)))];
  const at = (t: string) => (byTerritory.has(t) ? priceText(byTerritory.get(t)!) : null);
  return { USA: at(BASE_TERRITORY), BRA: at(BRAZIL_TERRITORY), EUR: eur.length ? eur.join('|') : null, euroTerritories: euro.size };
}

interface Context {
  territories: () => Promise<Territory[]>;
  today: () => string;
}

async function planProduct(api: AppStoreApi, ctx: Context, product: CatalogProduct): Promise<ApplePlan> {
  const listings = appleListings(product);
  const shot = product.review?.screenshot;
  const iap = await findIap(api, product.productId);
  const base = { productId: product.productId, product, listings };

  if (!iap) {
    if (product.productId.length > REFERENCE_NAME_MAX) throw new Error('apple_reference_name_too_long');
    return {
      ...base,
      action: 'create',
      changes: [],
      detail: { type: APPLE_IAP_TYPE, prices: 'chosen_at_apply', screenshot: shot ? 'upload' : 'missing' },
      appleId: null,
      points: null,
      screenshot: null,
    };
  }

  const type = text(attr(iap, 'inAppPurchaseType'));
  if (type !== APPLE_IAP_TYPE) throw new Error(`apple_type_mismatch ${type ?? 'unknown'}`);
  const current = await readCurrent(api, iap);
  const territories = await ctx.territories();
  const today = ctx.today();
  const changes: Change[] = [];
  const detail: Record<string, unknown> = { appleId: current.appleId, state: current.state };

  // Price: the catalog values when they are already the schedule; else the nearest points, then compared again.
  const targets = priceTargets(product, territories);
  let points: Map<string, PricePoint> | null = null;
  let shown = targets;
  if (!scheduleIs(current, targets, today)) {
    points = await choosePoints(api, current.appleId, targets);
    shown = new Map([...points].map(([t, p]) => [t, p.customerPrice]));
    if (scheduleIs(current, shown, today)) points = null;
    else changes.push('price');
  }
  detail.prices = pricesDetail(shown, territories);

  const byLocale = new Map(current.localizations.map((l) => [l.locale, l]));
  const listingDiffers = listings.some((w) => {
    const c = byLocale.get(w.locale);
    return !c || c.name !== w.name || c.description !== w.description;
  });
  if (current.version) detail.version = current.version.state;
  if (listingDiffers && current.version && LOCKED_VERSIONS.has(current.version.state)) detail.listingLocked = current.version.state;
  else if (listingDiffers) changes.push('listing');

  if (!current.availability) changes.push('availability');
  else {
    detail.territories = current.availability.territories;
    if (current.availability.territories === 0 || OFF_SALE_STATES.has(current.state ?? '')) detail.offSale = true;
  }

  const note = product.review?.note;
  if (note && note !== current.reviewNote) changes.push('review');

  if (!current.screenshot && shot) changes.push('screenshot');
  detail.screenshot = current.screenshot ?? (shot ? 'upload' : 'missing');

  return {
    ...base,
    action: changes.length ? 'update' : 'unchanged',
    changes,
    detail,
    appleId: current.appleId,
    points,
    screenshot: current.screenshot,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Apply

const iapRef = (id: string) => ({ data: { type: 'inAppPurchases', id } });

/**
 * The listing on the editable version: the draft when there is one, else a new version (a product just created, or
 * one whose last version went through review). The version is read again here, so the write never uses stale ids.
 */
async function writeListing(api: AppStoreApi, appleId: string, wanted: AppleListing[]): Promise<void> {
  let version = await latestVersion(api, appleId);
  if (version && LOCKED_VERSIONS.has(version.state)) throw new Error(`apple_listing_locked ${version.state}`);
  if (!version || version.state !== EDITABLE_VERSION) {
    const created = await api.call('/v1/inAppPurchaseVersions', {
      method: 'POST',
      body: { data: { type: 'inAppPurchaseVersions', relationships: { inAppPurchase: iapRef(appleId) } } },
    });
    const id = resource(created.data)?.id;
    if (!id) throw new Error('apple_version_without_id');
    version = { id, state: EDITABLE_VERSION };
  }
  const versionId = version.id;
  const byLocale = new Map((await readLocalizations(api, appleId, version)).map((l) => [l.locale, l]));
  await Promise.all(wanted.map((w) => {
    const c = byLocale.get(w.locale);
    if (!c) {
      return api.call('/v2/inAppPurchaseLocalizations', {
        method: 'POST',
        body: {
          data: {
            type: 'inAppPurchaseLocalizations',
            attributes: { locale: w.locale, name: w.name, description: w.description },
            relationships: { version: { data: { type: 'inAppPurchaseVersions', id: versionId } } },
          },
        },
      });
    }
    if (c.name === w.name && c.description === w.description) return null;
    return api.call(`/v2/inAppPurchaseLocalizations/${c.id}`, {
      method: 'PATCH',
      body: { data: { type: 'inAppPurchaseLocalizations', id: c.id, attributes: { name: w.name, description: w.description } } },
    });
  }));
}

/** The whole schedule: base USA and one manual price per territory, effective now. */
async function writePrices(api: AppStoreApi, appleId: string, points: Map<string, PricePoint>): Promise<void> {
  const entries = [...points];
  const localId = (territory: string) => `\${price-${territory}}`;
  await api.call('/v1/inAppPurchasePriceSchedules', {
    method: 'POST',
    body: {
      data: {
        type: 'inAppPurchasePriceSchedules',
        relationships: {
          inAppPurchase: iapRef(appleId),
          baseTerritory: { data: { type: 'territories', id: BASE_TERRITORY } },
          manualPrices: { data: entries.map(([t]) => ({ type: 'inAppPurchasePrices', id: localId(t) })) },
        },
      },
      included: entries.map(([t, point]) => ({
        type: 'inAppPurchasePrices',
        id: localId(t),
        attributes: { startDate: null },
        relationships: {
          inAppPurchaseV2: iapRef(appleId),
          inAppPurchasePricePoint: { data: { type: 'inAppPurchasePricePoints', id: point.id } },
        },
      })),
    },
  });
}

async function writeAvailability(api: AppStoreApi, appleId: string, territories: Territory[]): Promise<void> {
  await api.call('/v1/inAppPurchaseAvailabilities', {
    method: 'POST',
    body: {
      data: {
        type: 'inAppPurchaseAvailabilities',
        attributes: { availableInNewTerritories: true },
        relationships: {
          inAppPurchase: iapRef(appleId),
          availableTerritories: { data: territories.map((t) => ({ type: 'territories', id: t.id })) },
        },
      },
    },
  });
}

/** Reserve, upload every part, commit with the MD5, read back. FAILED throws; any other state is answered. */
async function uploadScreenshot(api: AppStoreApi, appleId: string, shot: ReviewScreenshot): Promise<string> {
  const reserved = await api.call('/v1/inAppPurchaseAppStoreReviewScreenshots', {
    method: 'POST',
    body: {
      data: {
        type: 'inAppPurchaseAppStoreReviewScreenshots',
        attributes: { fileSize: shot.bytes.length, fileName: shot.fileName },
        relationships: { inAppPurchaseV2: iapRef(appleId) },
      },
    },
  });
  const reservation = resource(reserved.data);
  const operations = attr(reservation, 'uploadOperations');
  if (!reservation || !Array.isArray(operations) || operations.length === 0) throw new Error('apple_screenshot_no_upload');
  for (const op of operations as Array<Record<string, unknown>>) {
    const offset = Number(op.offset);
    const length = Number(op.length);
    const url = text(op.url);
    if (!url || !Number.isInteger(offset) || !Number.isInteger(length)) throw new Error('apple_screenshot_bad_operation');
    const headers: Record<string, string> = {};
    for (const h of (Array.isArray(op.requestHeaders) ? op.requestHeaders : []) as Array<Record<string, unknown>>) {
      if (typeof h.name === 'string' && typeof h.value === 'string') headers[h.name] = h.value;
    }
    await api.put(text(op.method) ?? 'PUT', url, headers, shot.bytes.subarray(offset, offset + length));
  }
  const path = `/v1/inAppPurchaseAppStoreReviewScreenshots/${reservation.id}`;
  await api.call(path, {
    method: 'PATCH',
    body: {
      data: {
        type: 'inAppPurchaseAppStoreReviewScreenshots',
        id: reservation.id,
        attributes: { uploaded: true, sourceFileChecksum: createHash('md5').update(shot.bytes).digest('hex') },
      },
    },
  });
  const state = deliveryState(resource((await api.call(path)).data));
  if (state === 'FAILED') throw new Error('apple_screenshot_failed');
  return state;
}

/**
 * Writes a `create` or `update` plan, then reads the product back: the state answered is the one the App Store holds.
 * A create writes everything (the review note goes in the create itself); an update writes only its changes.
 */
async function applyPlan(api: AppStoreApi, ctx: Context, plan: ApplePlan): Promise<ProductResult> {
  const { product, productId, action, changes } = plan;
  const review = product.review ?? {};
  const all = action === 'create';
  let appleId = plan.appleId;
  if (!appleId) {
    const created = await api.call('/v2/inAppPurchases', {
      method: 'POST',
      body: {
        data: {
          type: 'inAppPurchases',
          attributes: {
            name: productId,
            productId,
            inAppPurchaseType: APPLE_IAP_TYPE,
            ...(review.note ? { reviewNote: review.note } : {}),
          },
          relationships: { app: { data: { type: 'apps', id: APPLE_APP_ID } } },
        },
      },
    });
    appleId = resource(created.data)?.id ?? null;
    if (!appleId) throw new Error('apple_create_without_id');
  }
  const id = appleId;
  if (!all && changes.includes('review')) {
    await api.call(`/v2/inAppPurchases/${id}`, {
      method: 'PATCH',
      body: { data: { type: 'inAppPurchases', id, attributes: { reviewNote: review.note } } },
    });
  }
  if (all || changes.includes('listing')) await writeListing(api, id, plan.listings);
  if (all || changes.includes('price')) {
    await writePrices(api, id, plan.points ?? await choosePoints(api, id, priceTargets(product, await ctx.territories())));
  }
  if (all || changes.includes('availability')) await writeAvailability(api, id, await ctx.territories());
  let screenshot = plan.screenshot;
  if (review.screenshot && (all || changes.includes('screenshot'))) screenshot = await uploadScreenshot(api, id, review.screenshot);

  const after = await single(api, `/v2/inAppPurchases/${id}`);
  if (!after) return { productId, ok: false, action, changes, error: 'apple_not_found_after_write' };
  return {
    productId,
    ok: true,
    action,
    changes,
    detail: { appleId: id, state: text(attr(after.data, 'state')), screenshot: screenshot ?? 'missing' },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// List

/** Every In-App Purchase of the app: id, type, state, the locales of its newest version and its base price. */
async function listProducts(api: AppStoreApi, ctx: Context): Promise<ListedProduct[]> {
  const { data } = await pages(api, `/v1/apps/${APPLE_APP_ID}/inAppPurchasesV2?limit=${PAGE_LIMIT}`);
  const today = ctx.today();
  const out: ListedProduct[] = [];
  for (const iap of data) {
    const version = await latestVersion(api, iap.id);
    const locales = (await readLocalizations(api, iap.id, version)).map((l) => l.locale).sort();
    const { baseTerritory, prices } = await readPrices(api, iap.id);
    const base = prices.find((p) => p.territory === baseTerritory && inForce(p, today));
    out.push({
      productId: text(attr(iap, 'productId')) ?? '',
      appleId: iap.id,
      type: text(attr(iap, 'inAppPurchaseType')),
      state: text(attr(iap, 'state')),
      version: version?.state ?? null,
      locales,
      basePrice: base ? { territory: base.territory, customerPrice: priceText(base.customerPrice) } : null,
    });
  }
  return out;
}

/**
 * The App Store adapter over one App Store Connect client. `redactWith` takes the key id and the issuer id out of
 * every error it answers; `now` is the clock that decides which manual price is in force.
 */
export function appStoreAdapter(
  api: AppStoreApi,
  redactWith: (message: string) => string = (m) => m,
  now: () => Date = () => new Date(),
): StoreAdapter<ApplePlan> {
  let territories: Promise<Territory[]> | null = null;
  const ctx: Context = {
    territories: () => {
      territories ??= pages(api, `/v1/territories?limit=${PAGE_LIMIT}`).then(({ data }) =>
        data.map((t) => ({ id: t.id, currency: text(attr(t, 'currency')) }))
      );
      territories.catch(() => (territories = null));
      return territories;
    },
    today: () => now().toISOString().slice(0, 10),
  };
  return {
    store: 'apple',
    list: () => listProducts(api, ctx),
    plan: (product) => planProduct(api, ctx, product),
    apply: (plan) => applyPlan(api, ctx, plan),
    errorDetail: (e) => redactWith(e instanceof Error ? e.message : 'apple_error'),
  };
}
