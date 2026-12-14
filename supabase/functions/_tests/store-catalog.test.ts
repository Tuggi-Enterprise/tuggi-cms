/**
 * The store catalog: `_shared/store-catalog/` and the `store-catalog` function. Google is a fake `fetch` that keeps a
 * small Play in memory: the conversion answers four regions (BR, US, a euro region, a yen region) in the shape of the
 * v3 reference (checked 2026-12-14), and the products live in a map the PATCH writes and the GET reads back.
 * BR-MONETIZACAO-095 item 1: a day pass is one buy option, not multi-quantity. Item 2: a product reaches a store only
 * when `drive.product_grant_map` grants it as the catalog says. BR-MONETIZACAO-006: the prices come from the request.
 *
 * The App Store is a fake `fetch` too (`fakeAppStore`): In-App Purchases, versions, localizations, price points,
 * schedules, availability and the review screenshot upload in memory, in the shapes of the App Store Connect API
 * OpenAPI specification 4.6.1 (checked 2026-12-14).
 *
 * Run (from supabase/functions):
 *   ~/.deno/bin/deno test --allow-all --no-check --import-map=_tests/import_map.json _tests/store-catalog.test.ts
 */
import { assert, assertEquals } from './assert.ts';
import { fetchCalls, loadHandler, PERMANENT, request, scenario } from './harness.ts';
import { GOOGLE_TOKEN_URL, googleAccessToken, serviceAccountAssertion } from '../_shared/ga4-data.ts';
import { PLAY_PACKAGE, playServiceAccount } from '../_shared/play-reports.ts';
import {
  catalogStatus,
  grantRefusals,
  type GrantRow,
  parseCatalogRequest,
  runCatalog,
} from '../_shared/store-catalog/catalog.ts';
import {
  googlePlayAdapter,
  money,
  PLAY_PUBLISHER_API,
  PLAY_PUBLISHER_SCOPE,
  playLanguage,
  playPublisher,
} from '../_shared/store-catalog/google-play.ts';
import type { CatalogProduct, ProductResult, StoreResult } from '../_shared/store-catalog/types.ts';
import { createHash } from 'node:crypto';
import { APPLE_APP_ID, ASC_HOST, redact } from '../_shared/apple-downloads.ts';
import { APPLE_IAP_TYPE, appleLocale, appStoreAdapter, appStoreApi } from '../_shared/store-catalog/app-store.ts';

const handler = await loadHandler('store-catalog');

/** A fresh RSA key as a PKCS#8 PEM, the shape of the `private_key` of a service account JSON. */
async function pkcs8Pem(): Promise<string> {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  );
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  return `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der))}\n-----END PRIVATE KEY-----`;
}

const REGION_VERSION = '2025/03';
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

interface Call {
  method: string;
  path: string;
  body: Record<string, unknown> | null;
}

/** A Play in memory. `refuse` makes the PATCH of one product answer 403; `conversion` is the yen the conversion answers. */
function fakePlay(seed: Record<string, Record<string, unknown>> = {}, refuse?: string) {
  const products = new Map(Object.entries(structuredClone(seed)));
  const calls: Call[] = [];
  const conversion = { jpyUnits: '600' };
  const fetchFn = (url: string, init: RequestInit): Promise<Response> => {
    assert(url.startsWith(PLAY_PUBLISHER_API), url);
    const u = new URL(url);
    const path = u.pathname.replace(new URL(PLAY_PUBLISHER_API).pathname, '') + u.search;
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
    const method = String(init.method);
    calls.push({ method, path, body });
    assertEquals((init.headers as Record<string, string>).Authorization, 'Bearer ya29.test');

    if (path === '/pricing:convertRegionPrices') {
      assertEquals(body.price.currencyCode, 'USD');
      return Promise.resolve(json({
        convertedRegionPrices: {
          BR: { regionCode: 'BR', price: { currencyCode: 'BRL', units: '21', nanos: 990000000 } },
          US: { regionCode: 'US', price: { currencyCode: 'USD', units: '3', nanos: 990000000 } },
          DE: { regionCode: 'DE', price: { currencyCode: 'EUR', units: '4', nanos: 490000000 } },
          // Play leaves out a zero `nanos`: the diff must read it as zero.
          JP: { regionCode: 'JP', price: { currencyCode: 'JPY', units: conversion.jpyUnits } },
        },
        convertedOtherRegionsPrice: { usdPrice: body.price, eurPrice: { currencyCode: 'EUR', units: '3', nanos: 690000000 } },
        regionVersion: { version: REGION_VERSION },
      }));
    }
    if (path.startsWith('/oneTimeProducts?')) {
      return Promise.resolve(json({ oneTimeProducts: [...products.values()] }));
    }
    const m = path.match(/^\/oneTimeProducts\/([^/?]+)(\/purchaseOptions:batchUpdateStates)?/i);
    assert(m, `unexpected ${method} ${path}`);
    const id = decodeURIComponent(m[1]);
    if (method === 'GET') {
      const p = products.get(id);
      return Promise.resolve(p ? json(p) : json({ error: { code: 404, status: 'NOT_FOUND', message: 'not found' } }, 404));
    }
    if (method === 'PATCH') {
      if (id === refuse) {
        return Promise.resolve(json({
          error: { code: 403, status: 'PERMISSION_DENIED', message: 'The caller play@tuggi.iam.gserviceaccount.com may not' },
        }, 403));
      }
      const before = products.get(id) as { purchaseOptions?: Array<{ purchaseOptionId: string; state?: string }> } | undefined;
      const stateOf = (oid: string) => before?.purchaseOptions?.find((o) => o.purchaseOptionId === oid)?.state ?? 'DRAFT';
      const saved = {
        ...body,
        purchaseOptions: body.purchaseOptions.map((o: { purchaseOptionId: string }) => ({ ...o, state: stateOf(o.purchaseOptionId) })),
      };
      products.set(id, saved);
      return Promise.resolve(json(saved));
    }
    if (m[2]) {
      const p = products.get(id) as { purchaseOptions: Array<{ purchaseOptionId: string; state: string }> };
      for (const r of body.requests) {
        const o = p.purchaseOptions.find((x) => x.purchaseOptionId === r.activatePurchaseOptionRequest.purchaseOptionId)!;
        o.state = 'ACTIVE';
      }
      return Promise.resolve(json({ oneTimeProducts: [p] }));
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  const adapter = googlePlayAdapter(playPublisher(() => Promise.resolve('ya29.test'), fetchFn));
  return { adapter, calls, products, conversion };
}

const PASS: CatalogProduct = {
  productId: 'com.tuggi.premium.3day',
  kind: 'day_pass',
  durationDays: 3,
  listings: [
    { languageCode: 'pt-BR', title: 'Passe 3 dias', description: 'Guia completo, todos os idiomas, offline' },
    { languageCode: 'en-US', title: '3-Day Pass', description: 'Full guide, all languages, offline' },
  ],
  prices: { BRL: '14.90', USD: '5.99', EUR: '5.49' },
};
const SEVEN: CatalogProduct = { ...PASS, productId: 'com.tuggi.premium.7day', durationDays: 7 };
const patches = (calls: Call[]) => calls.filter((c) => c.method === 'PATCH');
const activations = (calls: Call[]) => calls.filter((c) => c.path.includes('batchUpdateStates'));
const writes = (calls: Call[]) => [...patches(calls), ...activations(calls)];

/** The product results of the one store a run went to. */
async function run(
  mode: 'dry' | 'apply',
  play: ReturnType<typeof fakePlay>,
  products: CatalogProduct[],
  refused?: Map<string, string>,
): Promise<ProductResult[]> {
  const [store] = await runCatalog({ mode, stores: ['google'], products }, [play.adapter], refused);
  assert(store.ok && 'results' in store, JSON.stringify(store));
  return store.results;
}

Deno.test('BR-MONETIZACAO-006: BR, US and the euro regions take the body prices, every other region keeps the conversion', async () => {
  const play = fakePlay();
  const [r] = await run('apply', play, [PASS]);
  assert(r.ok, JSON.stringify(r));
  const [patch] = patches(play.calls);
  const option = (patch.body!.purchaseOptions as Array<Record<string, unknown>>)[0];
  const byRegion = Object.fromEntries(
    (option.regionalPricingAndAvailabilityConfigs as Array<{ regionCode: string; price: unknown; availability: string }>)
      .map((c) => [c.regionCode, [c.price, c.availability]]),
  );
  assertEquals(byRegion, {
    BR: [{ currencyCode: 'BRL', units: '14', nanos: 900000000 }, 'AVAILABLE'],
    US: [{ currencyCode: 'USD', units: '5', nanos: 990000000 }, 'AVAILABLE'],
    DE: [{ currencyCode: 'EUR', units: '5', nanos: 490000000 }, 'AVAILABLE'],
    JP: [{ currencyCode: 'JPY', units: '600' }, 'AVAILABLE'],
  });
  assertEquals(option.newRegionsConfig, {
    usdPrice: money('USD', '5.99'),
    eurPrice: money('EUR', '5.49'),
    availability: 'AVAILABLE',
  });
  // The conversion starts from the body's USD price, and its region version is the one the PATCH declares.
  const convert = play.calls.find((c) => c.path === '/pricing:convertRegionPrices')!;
  assertEquals(convert.body, { price: { currencyCode: 'USD', units: '5', nanos: 990000000 } });
  const qs = new URL(`http://x${patch.path}`).searchParams;
  assertEquals(
    [qs.get('allowMissing'), qs.get('updateMask'), qs.get('regionsVersion.version')],
    ['true', 'listings,purchaseOptions', REGION_VERSION],
  );
  assertEquals(patch.body!.packageName, PLAY_PACKAGE);
  assertEquals(patch.body!.listings, PASS.listings);
});

Deno.test('BR-MONETIZACAO-095: a new product gets one buy option `buy`, single quantity, created and activated', async () => {
  const play = fakePlay();
  const results = await run('apply', play, [PASS]);
  assertEquals(results, [
    { productId: PASS.productId, ok: true, action: 'create', changes: [], detail: { purchaseOptionId: 'buy', state: 'ACTIVE' } },
  ]);
  const option = (patches(play.calls)[0].body!.purchaseOptions as Array<Record<string, unknown>>)[0];
  assertEquals(option.buyOption, { legacyCompatible: true, multiQuantityEnabled: false });
  assertEquals(activations(play.calls).map((c) => c.body), [
    { requests: [{ activatePurchaseOptionRequest: { packageName: PLAY_PACKAGE, productId: PASS.productId, purchaseOptionId: 'buy' } }] },
  ]);
  // Read back after the activation: the state answered is the one Play holds.
  assertEquals(play.calls.at(-1)!.method, 'GET');
});

Deno.test('an existing buy option keeps its id, other options go back unchanged, and an ACTIVE option is not activated again', async () => {
  const play = fakePlay({
    [PASS.productId]: {
      productId: PASS.productId,
      purchaseOptions: [
        { purchaseOptionId: 'legacy-buy', state: 'ACTIVE', buyOption: { legacyCompatible: true } },
        { purchaseOptionId: 'rent-1', state: 'DRAFT', rentOption: { rentalPeriod: 'P1D' } },
      ],
    },
  });
  const results = await run('apply', play, [PASS]);
  assertEquals(results, [{
    productId: PASS.productId,
    ok: true,
    action: 'update',
    changes: ['price', 'listing'],
    detail: { purchaseOptionId: 'legacy-buy', state: 'ACTIVE' },
  }]);
  const options = patches(play.calls)[0].body!.purchaseOptions as Array<Record<string, unknown>>;
  assertEquals(options.map((o) => o.purchaseOptionId), ['legacy-buy', 'rent-1']);
  assertEquals(options[1], { purchaseOptionId: 'rent-1', rentOption: { rentalPeriod: 'P1D' } });
  assertEquals(activations(play.calls).length, 0);
});

const setState = (play: ReturnType<typeof fakePlay>, state: string) =>
  ((play.products.get(PASS.productId) as { purchaseOptions: Array<{ state: string }> }).purchaseOptions[0].state = state);

Deno.test('an INACTIVE product is off sale on purpose: apply never reactivates it, and the plan says inactive', async () => {
  const play = fakePlay();
  await run('apply', play, [PASS]);
  setState(play, 'INACTIVE');
  play.calls.length = 0;

  // Nothing else to change: unchanged, no write at all.
  const [same] = await run('apply', play, [PASS]);
  assertEquals(same, {
    productId: PASS.productId,
    ok: true,
    action: 'unchanged',
    changes: [],
    detail: { purchaseOptionId: 'buy', regions: 4, priceBR: '14.90', state: 'INACTIVE', inactive: true },
  });
  assertEquals(writes(play.calls), []);

  // A new price is written, and the option stays INACTIVE.
  const [priced] = await run('apply', play, [{ ...PASS, prices: { ...PASS.prices, BRL: '19.90' } }]);
  assertEquals(priced, {
    productId: PASS.productId,
    ok: true,
    action: 'update',
    changes: ['price'],
    detail: { purchaseOptionId: 'buy', state: 'INACTIVE', inactive: true },
  });
  assertEquals([patches(play.calls).length, activations(play.calls).length], [1, 0]);
});

Deno.test('a buy option still in DRAFT (a create cut before its activation) is activated without a PATCH', async () => {
  const play = fakePlay();
  await run('apply', play, [PASS]);
  setState(play, 'DRAFT');
  play.calls.length = 0;
  const [r] = await run('apply', play, [PASS]);
  assert(r.ok && r.action === 'update', JSON.stringify(r));
  assertEquals([r.changes, r.detail.state], [['activation'], 'ACTIVE']);
  assertEquals([patches(play.calls).length, activations(play.calls).length], [0, 1]);
});

Deno.test('an existing product without a buy option gets one, created and activated', async () => {
  const play = fakePlay({
    [PASS.productId]: { productId: PASS.productId, purchaseOptions: [{ purchaseOptionId: 'rent-1', state: 'INACTIVE', rentOption: {} }] },
  });
  const [r] = await run('apply', play, [PASS]);
  assertEquals(r, {
    productId: PASS.productId,
    ok: true,
    action: 'update',
    changes: ['price', 'listing', 'activation'],
    detail: { purchaseOptionId: 'buy', state: 'ACTIVE' },
  });
  assertEquals(activations(play.calls).length, 1);
});

Deno.test('dry reads and diffs but never writes', async () => {
  const play = fakePlay({
    [SEVEN.productId]: { productId: SEVEN.productId, purchaseOptions: [{ purchaseOptionId: 'p7', state: 'ACTIVE', buyOption: {} }] },
  });
  const results = await run('dry', play, [PASS, SEVEN]);
  assertEquals(results, [
    {
      productId: PASS.productId,
      ok: true,
      action: 'create',
      changes: [],
      detail: { purchaseOptionId: 'buy', regions: 4, priceBR: '14.90' },
    },
    {
      productId: SEVEN.productId,
      ok: true,
      action: 'update',
      changes: ['price', 'listing'],
      detail: { purchaseOptionId: 'p7', regions: 4, priceBR: '14.90', state: 'ACTIVE' },
    },
  ]);
  assertEquals(writes(play.calls).length, 0);
  assertEquals(play.products.has(PASS.productId), false);
});

Deno.test('a product already as the catalog says is unchanged: dry says so, and apply sends no PATCH and no activation', async () => {
  const play = fakePlay();
  await run('apply', play, [PASS]);
  play.calls.length = 0;

  const [dry] = await run('dry', play, [PASS]);
  assert(dry.ok, JSON.stringify(dry));
  assertEquals([dry.action, dry.changes], ['unchanged', []]);

  const [applied] = await run('apply', play, [PASS]);
  assert(applied.ok, JSON.stringify(applied));
  assertEquals([applied.action, applied.changes, applied.detail.state], ['unchanged', [], 'ACTIVE']);
  assertEquals(writes(play.calls), []);
});

Deno.test('a new price is an update of the price alone, and so is a new conversion of the other regions', async () => {
  const play = fakePlay();
  await run('apply', play, [PASS]);
  play.calls.length = 0;

  const [r] = await run('apply', play, [{ ...PASS, prices: { ...PASS.prices, BRL: '16.90' } }]);
  assert(r.ok, JSON.stringify(r));
  assertEquals([r.action, r.changes], ['update', ['price']]);
  assertEquals(patches(play.calls).length, 1);
  assertEquals(activations(play.calls).length, 0);
  const br = ((patches(play.calls)[0].body!.purchaseOptions as Array<Record<string, unknown>>)[0]
    .regionalPricingAndAvailabilityConfigs as Array<{ regionCode: string; price: unknown }>).find((c) => c.regionCode === 'BR');
  assertEquals(br!.price, { currencyCode: 'BRL', units: '16', nanos: 900000000 });

  // The price Play converts is wanted as the conversion answers it now: a new rate in a converted region is a price change.
  play.conversion.jpyUnits = '650';
  const [dry] = await run('dry', play, [{ ...PASS, prices: { ...PASS.prices, BRL: '16.90' } }]);
  assert(dry.ok, JSON.stringify(dry));
  assertEquals([dry.action, dry.changes], ['update', ['price']]);
});

Deno.test('BR-MONETIZACAO-095 item 2: a product not in the grant map, or granted otherwise, reaches no store', async () => {
  const row = (over: Partial<GrantRow> = {}): GrantRow => ({ grant_type: 'until', duration_days: 3, activation: 'first_use', ...over });
  const grants: Record<string, GrantRow | null> = {
    'com.tuggi.premium.3day': row(),
    'com.tuggi.premium.7day': row({ duration_days: 3 }),
    'com.tuggi.premium.1day': row({ duration_days: 1, activation: 'purchase' }),
    'com.tuggi.premium.2day': row({ duration_days: 2, grant_type: 'minutes' }),
    'com.tuggi.premium.9day': null,
  };
  const products = Object.keys(grants).map((productId) => ({
    ...PASS,
    productId,
    durationDays: Number(productId.match(/(\d+)day/)![1]),
  }));
  const refused = await grantRefusals(products, (id) => Promise.resolve(grants[id]));
  assertEquals(Object.fromEntries(refused), {
    'com.tuggi.premium.7day': 'grant_map_mismatch',
    'com.tuggi.premium.1day': 'grant_map_mismatch',
    'com.tuggi.premium.2day': 'grant_map_mismatch',
    'com.tuggi.premium.9day': 'not_in_grant_map',
  });

  const play = fakePlay();
  const results = await run('apply', play, products.slice(1), refused);
  assertEquals(results.map((r) => [r.productId, r.ok, r.ok ? r.action : r.error]), [
    ['com.tuggi.premium.7day', false, 'grant_map_mismatch'],
    ['com.tuggi.premium.1day', false, 'grant_map_mismatch'],
    ['com.tuggi.premium.2day', false, 'grant_map_mismatch'],
    ['com.tuggi.premium.9day', false, 'not_in_grant_map'],
  ]);
  assertEquals(play.calls, []);

  // A read that fails stops the run: nothing is sold on a guess.
  let threw = false;
  await grantRefusals([PASS], () => Promise.reject(new Error('grant_map_read_failed 42501'))).catch(() => (threw = true));
  assert(threw);
});

Deno.test('the neutral language code is translated to the code Play takes, and one Play does not take stops the product before Google', async () => {
  assertEquals(
    ['pt-BR', 'zh-Hans', 'zh-Hant', 'ko', 'ca', 'es', 'it', 'de', 'fr', 'ja', 'en-GB', 'es-419', 'he'].map(playLanguage),
    ['pt-BR', 'zh-CN', 'zh-TW', 'ko-KR', 'ca', 'es-ES', 'it-IT', 'de-DE', 'fr-FR', 'ja-JP', 'en-GB', 'es-419', 'iw-IL'],
  );
  assertEquals(playLanguage('xx'), null);

  const play = fakePlay();
  const listings = [
    { languageCode: 'zh-Hans', title: '3日通行证', description: '完整导览' },
    { languageCode: 'zh-Hant', title: '3日通行證', description: '完整導覽' },
    { languageCode: 'ko', title: '3일 패스', description: '전체 가이드' },
    { languageCode: 'ca', title: 'Passi de 3 dies', description: 'Guia completa' },
  ];
  await run('apply', play, [{ ...PASS, listings }]);
  assertEquals(
    (patches(play.calls)[0].body!.listings as Array<{ languageCode: string }>).map((l) => l.languageCode),
    ['zh-CN', 'zh-TW', 'ko-KR', 'ca'],
  );

  const stopped = fakePlay();
  const results = await run('dry', stopped, [
    { ...PASS, listings: [{ ...PASS.listings[0], languageCode: 'xx' }] },
    { ...SEVEN, listings: [{ ...PASS.listings[0], title: 'x'.repeat(56) }] },
    { ...PASS, productId: 'p.repeat', listings: [{ ...PASS.listings[0], languageCode: 'zh-Hans' }, { ...PASS.listings[0], languageCode: 'zh-CN' }] },
    { ...PASS, productId: 'p.accent', listings: [{ ...PASS.listings[0], title: 'é'.repeat(55) }] },
  ]);
  assertEquals(results.map((r) => (r.ok ? 'ok' : r.error)), [
    'play_language_unsupported xx',
    'play_title_too_long pt-BR',
    'play_language_repeated zh-CN',
    'ok',
  ]);
  // Only the last product reached Google.
  assertEquals(stopped.calls.filter((c) => !c.path.includes('p.accent') && !c.path.includes('convert')).length, 0);
});

Deno.test('a refusal on one product is reported for it alone, without the e-mail, and the status shows the partial failure', async () => {
  const play = fakePlay({}, PASS.productId);
  const results = await run('apply', play, [PASS, SEVEN]);
  assertEquals(results[0].ok, false);
  const failed = results[0] as { error: string; action?: string };
  assertEquals(failed.action, 'create');
  assert(failed.error.startsWith('play_patch_403 PERMISSION_DENIED'), failed.error);
  assert(!failed.error.includes('@'), failed.error);
  assertEquals(results[1].ok, true);
  const store = (r: ProductResult[]): StoreResult[] => [{ store: 'google', ok: true, results: r }];
  assertEquals(catalogStatus(store(results)), 207);
  assertEquals(catalogStatus(store([results[0]])), 502);
  assertEquals(catalogStatus(store([results[1]])), 200);
  assertEquals(catalogStatus([{ store: 'google', ok: false, error: 'play_list_403' }]), 502);
});

Deno.test('list answers every product with the state of each option, following the pages', async () => {
  const pages = [
    { oneTimeProducts: [{ productId: 'a', purchaseOptions: [{ purchaseOptionId: 'buy', state: 'ACTIVE' }] }], nextPageToken: 't2' },
    { oneTimeProducts: [{ productId: 'b', purchaseOptions: [{ purchaseOptionId: 'buy' }] }] },
  ];
  const seen: string[] = [];
  const adapter = googlePlayAdapter(playPublisher(() => Promise.resolve('ya29.test'), (url) => {
    seen.push(new URL(url).searchParams.get('pageToken') ?? '');
    return Promise.resolve(json(pages[seen.length - 1]));
  }));
  assertEquals(await runCatalog({ mode: 'list', stores: ['google'] }, [adapter]), [{
    store: 'google',
    ok: true,
    products: [
      { productId: 'a', purchaseOptions: [{ purchaseOptionId: 'buy', state: 'ACTIVE' }] },
      { productId: 'b', purchaseOptions: [{ purchaseOptionId: 'buy', state: null }] },
    ],
  }]);
  assertEquals(seen, ['', 't2']);
});

Deno.test('the body is refused at the first wrong field: store, product id, kind, days, language, text, price, size', () => {
  const body = (over: Partial<CatalogProduct>, extra: Record<string, unknown> = {}) => ({
    mode: 'apply',
    stores: ['google'],
    products: [{ ...PASS, ...over }],
    ...extra,
  });
  const error = (b: unknown) => {
    const r = parseCatalogRequest(b);
    return r.ok ? null : r.error;
  };
  assertEquals(error(body({})), null);
  assertEquals(error({ mode: 'list', stores: ['google'] }), null);
  assertEquals(error({ mode: 'delete', stores: ['google'], products: [PASS] }), 'mode');
  assertEquals(error({ mode: 'list' }), 'stores');
  assertEquals(error({ mode: 'list', stores: [] }), 'stores');
  assertEquals(error({ mode: 'list', stores: ['google', 'apple'] }), null);
  assertEquals(error({ mode: 'list', stores: ['amazon'] }), 'stores[0]');
  assertEquals(error(body({}, { stores: ['google', 'amazon'] })), 'stores[1]');
  assertEquals(error(body({}, { stores: ['google', 'google'] })), 'stores[1] (repeated)');
  for (const productId of ['Com.tuggi.pass', '_pass', 'pass-3', 'pass 3', '']) {
    assertEquals(error(body({ productId })), 'products[0].productId', productId);
  }
  assertEquals(error({ mode: 'dry', stores: ['google'], products: [PASS, PASS] }), 'products[1].productId (repeated)');
  assertEquals(error(body({ kind: 'hours' as CatalogProduct['kind'] })), 'products[0].kind');
  for (const durationDays of [0, -3, 2.5, 367, '3' as unknown as number]) {
    assertEquals(error(body({ durationDays })), 'products[0].durationDays', String(durationDays));
  }
  for (const languageCode of ['PT-br', 'pt_BR', 'zh-hans', 'portuguese', '']) {
    assertEquals(error(body({ listings: [{ ...PASS.listings[0], languageCode }] })), 'products[0].listings[0].languageCode', languageCode);
  }
  for (const languageCode of ['pt-BR', 'zh-Hans', 'zh-Hant', 'ko', 'ca', 'es-419']) {
    assertEquals(error(body({ listings: [{ ...PASS.listings[0], languageCode }] })), null, languageCode);
  }
  assertEquals(error(body({ listings: [{ ...PASS.listings[0], title: ' ' }] })), 'products[0].listings[0].title');
  assertEquals(error(body({ listings: [{ ...PASS.listings[0], description: '' }] })), 'products[0].listings[0].description');
  assertEquals(error(body({ listings: [PASS.listings[0], PASS.listings[0]] })), 'products[0].listings[1].languageCode (repeated)');
  assertEquals(error(body({ listings: [] })), 'products[0].listings');
  for (const BRL of ['0', '0.00', '-1', '9,90', '9.999', 'abc']) {
    assertEquals(error(body({ prices: { ...PASS.prices, BRL } })), 'products[0].prices.BRL', BRL);
  }
  assertEquals(error(body({ prices: { BRL: '9.90', USD: '3.99' } as CatalogProduct['prices'] })), 'products[0].prices.EUR');
  const many = Array.from({ length: 51 }, (_, i) => ({ ...PASS, productId: `p${i}` }));
  assertEquals(error({ mode: 'apply', stores: ['google'], products: many }), 'products (at most 50)');
  assertEquals(error({ mode: 'apply', stores: ['google'], products: many.slice(0, 50) }), null);
});

Deno.test('the token is drawn with the androidpublisher scope only, from the Play service account pair', async () => {
  const pem = (await pkcs8Pem()).replace(/\n/g, '\\n');
  const env: Record<string, string> = { GOOGLE_SERVICE_ACCOUNT_EMAIL: 'play@example.test', GOOGLE_SERVICE_ACCOUNT_KEY: pem };
  const account = playServiceAccount((n) => env[n]);
  assert(account && !('error' in account) && account.privateKey.includes('\n-----END'), 'literal \\n becomes a line break');
  assertEquals(playServiceAccount((n) => (n === 'GOOGLE_SERVICE_ACCOUNT_KEY' ? pem : undefined)), null);

  let assertion = '';
  const token = googleAccessToken(account!, PLAY_PUBLISHER_SCOPE, 'play_publisher', (url, init) => {
    assertEquals(url, GOOGLE_TOKEN_URL);
    assertion = new URLSearchParams(String(init.body)).get('assertion') ?? '';
    return Promise.resolve(json({ access_token: 'ya29.test' }));
  });
  assertEquals(await token(), 'ya29.test');
  const claims = JSON.parse(atob(assertion.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
  assertEquals(claims.scope, 'https://www.googleapis.com/auth/androidpublisher');
  assert(typeof (await serviceAccountAssertion(account!, 0, PLAY_PUBLISHER_SCOPE)) === 'string');
});

Deno.test('the function: 401 without a caller, 403 for a non admin, 400 for an unknown store, 503 without secrets, all before Google', async () => {
  const body = { mode: 'list', stores: ['google'] };

  scenario.user = null;
  const noHeader = new Request('http://edge.test/fn', { method: 'POST', body: JSON.stringify(body) });
  assertEquals((await handler(noHeader)).status, 401);
  assertEquals((await handler(request(body))).status, 401);

  scenario.user = PERMANENT;
  scenario.tables = { cms_users: null };
  assertEquals((await handler(request(body))).status, 403);

  scenario.tables = { cms_users: { role: 'editor' } };
  assertEquals((await handler(request(body))).status, 403);

  scenario.tables = { cms_users: { role: 'admin' } };
  const bad = await handler(request({ mode: 'apply', stores: ['google'], products: [{ ...PASS, productId: 'Bad' }] }));
  assertEquals([bad.status, await bad.json()], [400, { error: 'invalid_body', field: 'products[0].productId' }]);
  const amazon = await handler(request({ mode: 'list', stores: ['amazon'] }));
  assertEquals([amazon.status, await amazon.json()], [400, { error: 'invalid_body', field: 'stores[0]' }]);
  assertEquals(fetchCalls.filter((u) => u.includes('googleapis.com')), []);

  // An admin with the secrets missing gets 503, still without a call to Google.
  Deno.env.delete('GOOGLE_SERVICE_ACCOUNT_EMAIL');
  Deno.env.delete('GOOGLE_SERVICE_ACCOUNT_KEY');
  const missing = await handler(request(body));
  assertEquals([missing.status, await missing.json()], [503, { error: 'store_not_configured', store: 'google' }]);
  assertEquals(fetchCalls.filter((u) => u.includes('googleapis.com')), []);

  // A key secret that does not read is named by its code, never by the value, still without a call to Google.
  Deno.env.set('GOOGLE_SERVICE_ACCOUNT_EMAIL', 'play@example.test');
  for (const [key, code] of [['not-a-key-secret-value', 'play_key_unreadable'], [(await pkcs8Pem()).replace(/PRIVATE KEY/g, 'RSA PRIVATE KEY'), 'play_key_pkcs1']]) {
    Deno.env.set('GOOGLE_SERVICE_ACCOUNT_KEY', key);
    const bad = await handler(request(body));
    assertEquals([bad.status, await bad.json()], [503, { error: code, store: 'google' }]);
  }
  Deno.env.delete('GOOGLE_SERVICE_ACCOUNT_EMAIL');
  Deno.env.delete('GOOGLE_SERVICE_ACCOUNT_KEY');
  assertEquals(fetchCalls.filter((u) => u.includes('googleapis.com')), []);
  scenario.user = null;
  scenario.tables = {};
});

Deno.test('the function: BR-MONETIZACAO-095 item 2, the grant map is read through drive.get_product_grant and a refused product never reaches Google', async () => {
  Deno.env.set('GOOGLE_SERVICE_ACCOUNT_EMAIL', 'play@example.test');
  Deno.env.set('GOOGLE_SERVICE_ACCOUNT_KEY', await pkcs8Pem());
  scenario.user = PERMANENT;
  scenario.tables = { cms_users: { role: 'admin' } };
  const asked: unknown[] = [];
  scenario.rpcs = {
    get_product_grant: (args) => {
      asked.push(args?.p_product_id);
      return args?.p_product_id === SEVEN.productId
        ? { data: { found: true, grant_type: 'until', duration_days: 7, activation: 'purchase' }, error: null }
        : { data: { found: false, product_id: args?.p_product_id }, error: null };
    },
  };
  try {
    const res = await handler(request({ mode: 'dry', stores: ['google'], products: [PASS, SEVEN] }));
    assertEquals([res.status, await res.json()], [502, {
      mode: 'dry',
      stores: [{
        store: 'google',
        ok: true,
        results: [
          { productId: PASS.productId, ok: false, error: 'not_in_grant_map' },
          { productId: SEVEN.productId, ok: false, error: 'grant_map_mismatch' },
        ],
      }],
    }]);
    assertEquals(asked, [PASS.productId, SEVEN.productId]);
    assertEquals(fetchCalls.filter((u) => u.includes('googleapis.com')), []);

    // A grant map that cannot be read is 503, never a sale on a guess.
    scenario.rpcs = { get_product_grant: { data: null, error: { code: '42501' } } };
    const down = await handler(request({ mode: 'apply', stores: ['google'], products: [PASS] }));
    assertEquals([down.status, await down.json()], [503, { error: 'grant_map_unavailable' }]);
    assertEquals(fetchCalls.filter((u) => u.includes('googleapis.com')), []);
  } finally {
    Deno.env.delete('GOOGLE_SERVICE_ACCOUNT_EMAIL');
    Deno.env.delete('GOOGLE_SERVICE_ACCOUNT_KEY');
    scenario.user = null;
    scenario.tables = {};
    scenario.rpcs = {};
  }
});

// ---------------------------------------------------------------------------------------------------------------
// App Store

const APPLE_NOW = new Date('2026-12-14T12:00:00Z');
const KEY_ID = 'TESTKEYID1';
const TERRITORIES = [
  { id: 'USA', currency: 'USD' },
  { id: 'BRA', currency: 'BRL' },
  { id: 'FRA', currency: 'EUR' },
  { id: 'DEU', currency: 'EUR' },
  { id: 'JPN', currency: 'JPY' },
];
const UPLOAD_HOST = 'https://upload.apple.test';

/** Customer prices in cents per currency: x.49 and x.99 in USD and EUR, x.90 in BRL, whole yen. */
function pointGrid(currency: string): number[] {
  if (currency === 'BRL') return Array.from({ length: 99 }, (_, i) => (i + 1) * 100 + 90);
  if (currency === 'JPY') return Array.from({ length: 50 }, (_, i) => (i + 1) * 10000);
  return Array.from({ length: 30 }, (_, i) => [i * 100 + 49, i * 100 + 99]).flat();
}

interface AppleCall {
  method: string;
  path: string;
  body: Record<string, unknown> | null;
}
interface FakeIap {
  id: string;
  productId: string;
  inAppPurchaseType: string;
  name: string;
  reviewNote?: string | null;
  state?: string;
}
type FakeLoc = { id: string; locale: string; name: string; description: string };
type FakeVersion = { id: string; version: number; state: string };

interface FakeSeed {
  iaps?: FakeIap[];
  versions?: Record<string, FakeVersion[]>;
  localizations?: Record<string, FakeLoc[]>;
  /** Localizations straight on the product (before 4.4.1), by product id. */
  legacy?: Record<string, FakeLoc[]>;
  schedules?: Record<string, { base: string; prices: Array<{ territory: string; cents: number; startDate?: string }> }>;
  availability?: Record<string, { newTerritories: boolean; territories: string[] }>;
  /** Refuse one POST /v2/inAppPurchases with 403 and words that carry the key id. */
  refuseCreate?: string;
  /** Answer the In-App Purchase list one product per page. */
  pageSize?: number;
}

function fakeAppStore(seed: FakeSeed = {}) {
  const iaps = new Map((seed.iaps ?? []).map((i) => [i.id, structuredClone(i)]));
  const versions = new Map(Object.entries(structuredClone(seed.versions ?? {})));
  const locs = new Map(Object.entries(structuredClone(seed.localizations ?? {})));
  const legacy = new Map(Object.entries(structuredClone(seed.legacy ?? {})));
  const schedules = new Map(
    Object.entries(seed.schedules ?? {}).map(([id, sch]) => [
      id,
      { base: sch.base, prices: sch.prices.map((p) => ({ territory: p.territory, point: `${id}_${p.territory}_${p.cents}`, startDate: p.startDate ?? null })) },
    ]),
  );
  const availability = new Map(Object.entries(structuredClone(seed.availability ?? {})));
  const shots = new Map<string, { id: string; iap: string; size: number; parts: Map<number, Uint8Array>; state: string }>();
  const calls: AppleCall[] = [];
  const uploads: Array<{ url: string; auth: string | null; bytes: number }> = [];
  let seq = 100;
  const nextId = (p: string) => `${p}${++seq}`;
  const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
  const refuse = (status: number, code: string, detail: string) => json({ errors: [{ status: String(status), code, detail }] }, status);
  const ref = (type: string, id: string) => ({ data: { type, id } });
  const latest = (iap: string) => [...(versions.get(iap) ?? [])].sort((a, b) => b.version - a.version)[0];
  const stateOf = (i: FakeIap) =>
    i.state ?? ([...shots.values()].some((x) => x.iap === i.id && x.state === 'COMPLETE') && schedules.has(i.id) && (locs.get(latest(i.id)?.id ?? '') ?? []).length ? 'READY_TO_SUBMIT' : 'MISSING_METADATA');
  const iapRes = (i: FakeIap) => ({
    type: 'inAppPurchases',
    id: i.id,
    attributes: { name: i.name, productId: i.productId, inAppPurchaseType: i.inAppPurchaseType, state: stateOf(i), reviewNote: i.reviewNote ?? null },
  });
  const locRes = (l: FakeLoc) => ({ type: 'inAppPurchaseLocalizations', id: l.id, attributes: { locale: l.locale, name: l.name, description: l.description } });
  const shotRes = (sh: { id: string; state: string }) => ({
    type: 'inAppPurchaseAppStoreReviewScreenshots',
    id: sh.id,
    attributes: { assetDeliveryState: { state: sh.state, errors: [] } },
  });

  const fetchFn = (url: string, init?: RequestInit): Promise<Response> => {
    const method = String(init?.method ?? 'GET');
    const headers = new Headers(init?.headers);
    if (url.startsWith(UPLOAD_HOST)) {
      const u = new URL(url);
      const sh = shots.get(u.searchParams.get('shot')!)!;
      const bytes = init?.body as Uint8Array;
      sh.parts.set(Number(u.searchParams.get('offset')), new Uint8Array(bytes));
      uploads.push({ url, auth: headers.get('authorization'), bytes: bytes.length });
      assertEquals(headers.get('content-type'), 'image/png');
      return Promise.resolve(new Response(null, { status: 200 }));
    }
    assert(url.startsWith(ASC_HOST), url);
    assertEquals(headers.get('authorization'), 'Bearer jwt.test');
    assertEquals(headers.get('accept'), 'application/json');
    const u = new URL(url);
    const path = u.pathname;
    const q = u.searchParams;
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    calls.push({ method, path: path + u.search, body });
    const data = body?.data;
    let m: RegExpMatchArray | null;

    if (method === 'GET' && path === `/v1/apps/${APPLE_APP_ID}/inAppPurchasesV2`) {
      const wanted = q.get('filter[productId]');
      let list = [...iaps.values()].filter((i) => !wanted || i.productId === wanted);
      if (seed.pageSize && !wanted) {
        const from = Number(q.get('cursor') ?? 0);
        const page = list.slice(from, from + seed.pageSize);
        const more = from + seed.pageSize < list.length;
        list = page;
        return json({
          data: list.map(iapRes),
          links: more ? { self: url, next: `${ASC_HOST}${path}?limit=200&cursor=${from + seed.pageSize}` } : { self: url },
        });
      }
      return json({ data: list.map(iapRes), links: { self: url } });
    }
    if (method === 'POST' && path === '/v2/inAppPurchases') {
      const a = data.attributes;
      assertEquals(data.relationships.app.data, { type: 'apps', id: APPLE_APP_ID });
      if (a.productId === seed.refuseCreate) return refuse(403, 'FORBIDDEN_ERROR', `The API key ${KEY_ID} is not allowed`);
      if ([...iaps.values()].some((i) => i.productId === a.productId)) return refuse(409, 'ENTITY_ERROR', 'taken');
      const created: FakeIap = { id: nextId('iap'), productId: a.productId, inAppPurchaseType: a.inAppPurchaseType, name: a.name, reviewNote: a.reviewNote ?? null };
      iaps.set(created.id, created);
      return json({ data: iapRes(created) }, 201);
    }
    if ((m = path.match(/^\/v2\/inAppPurchases\/([^/]+)$/))) {
      const i = iaps.get(m[1]);
      if (!i) return refuse(404, 'NOT_FOUND', 'no');
      if (method === 'PATCH') i.reviewNote = data.attributes.reviewNote;
      return json({ data: iapRes(i) });
    }
    if (method === 'GET' && (m = path.match(/^\/v2\/inAppPurchases\/([^/]+)\/versions$/))) {
      return json({ data: (versions.get(m[1]) ?? []).map((v) => ({ type: 'inAppPurchaseVersions', id: v.id, attributes: { version: v.version, state: v.state } })) });
    }
    if (method === 'POST' && path === '/v1/inAppPurchaseVersions') {
      const iap = data.relationships.inAppPurchase.data.id;
      const last = latest(iap);
      if (last && ['PREPARE_FOR_SUBMISSION', 'READY_FOR_REVIEW', 'WAITING_FOR_REVIEW', 'IN_REVIEW'].includes(last.state)) {
        return refuse(409, 'ENTITY_ERROR', 'a version is open');
      }
      const v = { id: nextId('ver'), version: (last?.version ?? 0) + 1, state: 'PREPARE_FOR_SUBMISSION' };
      versions.set(iap, [...(versions.get(iap) ?? []), v]);
      return json({ data: { type: 'inAppPurchaseVersions', id: v.id, attributes: { version: v.version, state: v.state } } }, 201);
    }
    if (method === 'GET' && (m = path.match(/^\/v1\/inAppPurchaseVersions\/([^/]+)\/localizations$/))) {
      return json({ data: (locs.get(m[1]) ?? []).map(locRes) });
    }
    if (method === 'GET' && (m = path.match(/^\/v2\/inAppPurchases\/([^/]+)\/inAppPurchaseLocalizations$/))) {
      return json({ data: (legacy.get(m[1]) ?? []).map(locRes) });
    }
    const editable = (versionId: string) =>
      [...versions.values()].flat().find((v) => v.id === versionId)?.state === 'PREPARE_FOR_SUBMISSION';
    if (method === 'POST' && path === '/v2/inAppPurchaseLocalizations') {
      const vid = data.relationships.version.data.id;
      if (!editable(vid)) return refuse(409, 'ENTITY_ERROR', 'version is not editable');
      const l = { id: nextId('loc'), ...data.attributes };
      locs.set(vid, [...(locs.get(vid) ?? []), l]);
      return json({ data: locRes(l) }, 201);
    }
    if (method === 'PATCH' && (m = path.match(/^\/v2\/inAppPurchaseLocalizations\/([^/]+)$/))) {
      for (const [vid, list] of locs) {
        const l = list.find((x) => x.id === m![1]);
        if (!l) continue;
        if (!editable(vid)) return refuse(409, 'ENTITY_ERROR', 'version is not editable');
        Object.assign(l, data.attributes);
        return json({ data: locRes(l) });
      }
      return refuse(404, 'NOT_FOUND', 'no');
    }
    if (method === 'GET' && (m = path.match(/^\/v2\/inAppPurchases\/([^/]+)\/iapPriceSchedule$/))) {
      const sch = schedules.get(m[1]);
      if (!sch) return refuse(404, 'NOT_FOUND', 'no schedule');
      assertEquals(q.get('include'), 'baseTerritory');
      return json({
        data: { type: 'inAppPurchasePriceSchedules', id: m[1], relationships: { baseTerritory: ref('territories', sch.base) } },
        included: [{ type: 'territories', id: sch.base, attributes: { currency: 'USD' } }],
      });
    }
    if (method === 'GET' && (m = path.match(/^\/v1\/inAppPurchasePriceSchedules\/([^/]+)\/manualPrices$/))) {
      const sch = schedules.get(m[1])!;
      return json({
        data: sch.prices.map((p, i) => ({
          type: 'inAppPurchasePrices',
          id: `mp${i}`,
          attributes: { startDate: p.startDate, endDate: null, manual: true },
          relationships: { inAppPurchasePricePoint: ref('inAppPurchasePricePoints', p.point), territory: ref('territories', p.territory) },
        })),
        included: sch.prices.map((p) => ({
          type: 'inAppPurchasePricePoints',
          id: p.point,
          attributes: { customerPrice: (Number(p.point.split('_').at(-1)) / 100).toFixed(2) },
        })),
      });
    }
    if (method === 'GET' && (m = path.match(/^\/v2\/inAppPurchases\/([^/]+)\/pricePoints$/))) {
      const wanted = q.get('filter[territory]')!.split(',');
      const out = wanted.flatMap((t) =>
        pointGrid(TERRITORIES.find((x) => x.id === t)!.currency).map((c) => ({
          type: 'inAppPurchasePricePoints',
          id: `${m![1]}_${t}_${c}`,
          attributes: { customerPrice: (c / 100).toFixed(2) },
          relationships: { territory: ref('territories', t) },
        }))
      );
      return json({ data: out });
    }
    if (method === 'POST' && path === '/v1/inAppPurchasePriceSchedules') {
      const iap = data.relationships.inAppPurchase.data.id;
      type Included = { id: string; relationships: { inAppPurchasePricePoint: { data: { id: string } } } };
      const byId = new Map((body.included as Included[]).map((x) => [x.id, x]));
      const prices = (data.relationships.manualPrices.data as Array<{ id: string }>).map(({ id }) => {
        const point: string = byId.get(id)!.relationships.inAppPurchasePricePoint.data.id;
        assert(point.startsWith(`${iap}_`), `a point of another product: ${point}`);
        return { territory: point.split('_')[1], point, startDate: null };
      });
      schedules.set(iap, { base: data.relationships.baseTerritory.data.id, prices });
      return json({ data: { type: 'inAppPurchasePriceSchedules', id: iap } }, 201);
    }
    if (method === 'GET' && path === '/v1/territories') {
      return json({ data: TERRITORIES.map((t) => ({ type: 'territories', id: t.id, attributes: { currency: t.currency } })) });
    }
    if (method === 'GET' && (m = path.match(/^\/v2\/inAppPurchases\/([^/]+)\/inAppPurchaseAvailability$/))) {
      if (!availability.has(m[1])) return refuse(404, 'NOT_FOUND', 'no availability');
      return json({ data: { type: 'inAppPurchaseAvailabilities', id: `av-${m[1]}`, attributes: { availableInNewTerritories: availability.get(m[1])!.newTerritories } } });
    }
    if (method === 'GET' && (m = path.match(/^\/v1\/inAppPurchaseAvailabilities\/av-([^/]+)\/availableTerritories$/))) {
      return json({ data: availability.get(m[1])!.territories.map((t) => ({ type: 'territories', id: t })) });
    }
    if (method === 'POST' && path === '/v1/inAppPurchaseAvailabilities') {
      availability.set(data.relationships.inAppPurchase.data.id, {
        newTerritories: data.attributes.availableInNewTerritories,
        territories: data.relationships.availableTerritories.data.map((t: { id: string }) => t.id),
      });
      return json({ data: { type: 'inAppPurchaseAvailabilities', id: 'av' } }, 201);
    }
    if (method === 'GET' && (m = path.match(/^\/v2\/inAppPurchases\/([^/]+)\/appStoreReviewScreenshot$/))) {
      const sh = [...shots.values()].find((x) => x.iap === m![1]);
      return json({ data: sh ? shotRes(sh) : null });
    }
    if (method === 'POST' && path === '/v1/inAppPurchaseAppStoreReviewScreenshots') {
      const sh = { id: nextId('shot'), iap: data.relationships.inAppPurchaseV2.data.id, size: data.attributes.fileSize, parts: new Map(), state: 'AWAITING_UPLOAD' };
      shots.set(sh.id, sh);
      // Two parts, as Apple answers a file it wants split.
      const half = Math.floor(sh.size / 2);
      const op = (offset: number, length: number) => ({
        method: 'PUT',
        url: `${UPLOAD_HOST}/part?shot=${sh.id}&offset=${offset}`,
        length,
        offset,
        requestHeaders: [{ name: 'Content-Type', value: 'image/png' }],
      });
      return json({ data: { ...shotRes(sh), attributes: { fileSize: sh.size, uploadOperations: [op(0, half), op(half, sh.size - half)], assetDeliveryState: { state: sh.state } } } }, 201);
    }
    if ((m = path.match(/^\/v1\/inAppPurchaseAppStoreReviewScreenshots\/([^/]+)$/))) {
      const sh = shots.get(m[1])!;
      if (method === 'PATCH') {
        const whole = new Uint8Array([...[...sh.parts].sort((a, b) => a[0] - b[0]).flatMap(([, b]) => [...b])]);
        const md5 = createHash('md5').update(whole).digest('hex');
        sh.state = data.attributes.uploaded && whole.length === sh.size && data.attributes.sourceFileChecksum === md5 ? 'COMPLETE' : 'FAILED';
      }
      return json({ data: shotRes(sh) });
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  const adapter = appStoreAdapter(
    appStoreApi(() => Promise.resolve('jwt.test'), fetchFn),
    (message) => redact(message, { keyId: KEY_ID, issuerId: 'issuer-test', privateKey: '' }),
    () => APPLE_NOW,
  );
  return { adapter, calls, uploads, iaps, versions, locs, schedules, availability };
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
const SHOT = { fileName: 'paywall.png', bytes: PNG };
/** The catalog's languages (`.claude/scripts/play-passes-dias.mjs`), as the App Store must take them. */
const APPLE_PASS: CatalogProduct = {
  ...PASS,
  listings: [
    ...PASS.listings,
    { languageCode: 'it-IT', title: 'Pass 3 giorni', description: 'Guida completa, tutte le lingue, offline' },
    { languageCode: 'zh-Hans', title: '3日通行证', description: '完整导览，所有语言，可离线使用' },
    { languageCode: 'ko', title: '3일 패스', description: '전체 가이드, 모든 언어, 오프라인 지원' },
  ],
  review: { note: 'Shown on the paywall; buy it from Settings > Premium.', screenshot: SHOT },
};
const appleWrites = (calls: AppleCall[]) => calls.filter((c) => c.method !== 'GET');

async function appleRun(
  mode: 'dry' | 'apply',
  store: ReturnType<typeof fakeAppStore>,
  products: CatalogProduct[],
  refused?: Map<string, string>,
): Promise<ProductResult[]> {
  const [out] = await runCatalog({ mode, stores: ['apple'], products }, [store.adapter], refused);
  assert(out.ok && 'results' in out, JSON.stringify(out));
  return out.results;
}

const approvedPass = (over: Partial<FakeIap> = {}): FakeSeed => ({
  iaps: [{ id: 'iap1', productId: PASS.productId, inAppPurchaseType: APPLE_IAP_TYPE, name: PASS.productId, ...over }],
  versions: { iap1: [{ id: 'v1', version: 1, state: 'APPROVED' }] },
  localizations: {
    v1: PASS.listings.map((l, i) => ({ id: `l${i}`, locale: l.languageCode, name: l.title, description: l.description })),
  },
  schedules: { iap1: { base: 'USA', prices: [{ territory: 'USA', cents: 599 }, { territory: 'BRA', cents: 1490 }, { territory: 'FRA', cents: 549 }, { territory: 'DEU', cents: 549 }] } },
  availability: { iap1: { newTerritories: true, territories: TERRITORIES.map((t) => t.id) } },
});

Deno.test('the neutral language code goes to the App Store locale, and one App Store Connect does not take is refused', () => {
  assertEquals(
    ['pt-BR', 'pt-PT', 'en-US', 'en-GB', 'es-ES', 'it-IT', 'de-DE', 'fr-FR', 'zh-Hans', 'zh-Hant', 'ko', 'ca', 'pt', 'zh-CN', 'ja-JP', 'he-IL'].map(appleLocale),
    ['pt-BR', 'pt-PT', 'en-US', 'en-GB', 'es-ES', 'it', 'de-DE', 'fr-FR', 'zh-Hans', 'zh-Hant', 'ko', 'ca', 'pt-BR', 'zh-Hans', 'ja', 'he'],
  );
  assertEquals(['xx', 'es-419', 'en-IN', 'gl-ES'].map(appleLocale), [null, null, null, null]);
});

Deno.test('BR-MONETIZACAO-095 item 1: a new day pass is created as a non-renewing subscription with its text, price, territories and review screenshot', async () => {
  const apple = fakeAppStore();
  const [r] = await appleRun('apply', apple, [APPLE_PASS]);
  assertEquals(r, {
    productId: PASS.productId,
    ok: true,
    action: 'create',
    changes: [],
    detail: { appleId: 'iap101', state: 'READY_TO_SUBMIT', screenshot: 'COMPLETE' },
  });
  const create = apple.calls.find((c) => c.method === 'POST' && c.path === '/v2/inAppPurchases')!;
  assertEquals((create.body!.data as Record<string, unknown>).attributes, {
    name: PASS.productId,
    productId: PASS.productId,
    inAppPurchaseType: 'NON_RENEWING_SUBSCRIPTION',
    reviewNote: APPLE_PASS.review!.note,
  });
  // The text goes on a version, in Apple's locales.
  const [version] = apple.versions.get('iap101')!;
  assertEquals(version.state, 'PREPARE_FOR_SUBMISSION');
  assertEquals(
    apple.locs.get(version.id)!.map((l) => [l.locale, l.name]),
    [['pt-BR', 'Passe 3 dias'], ['en-US', '3-Day Pass'], ['it', 'Pass 3 giorni'], ['zh-Hans', '3日通行证'], ['ko', '3일 패스']],
  );
  // BR-MONETIZACAO-095 item 3: USA is the base; BRA and the EUR territories are pinned; JPN is Apple's equalization.
  assertEquals(apple.schedules.get('iap101'), {
    base: 'USA',
    prices: [
      { territory: 'USA', point: 'iap101_USA_599', startDate: null },
      { territory: 'BRA', point: 'iap101_BRA_1490', startDate: null },
      { territory: 'FRA', point: 'iap101_FRA_549', startDate: null },
      { territory: 'DEU', point: 'iap101_DEU_549', startDate: null },
    ],
  });
  assertEquals(apple.availability.get('iap101'), { newTerritories: true, territories: ['USA', 'BRA', 'FRA', 'DEU', 'JPN'] });
  // The screenshot: two parts to the pre-signed URLs without the token, then the commit with the MD5 of the whole file.
  assertEquals(apple.uploads.map((u) => [u.auth, u.bytes]), [[null, 8], [null, 9]]);
  const commit = apple.calls.find((c) => c.method === 'PATCH' && c.path.startsWith('/v1/inAppPurchaseAppStoreReviewScreenshots/'))!;
  assertEquals(
    ((commit.body!.data as Record<string, unknown>).attributes as Record<string, unknown>).sourceFileChecksum,
    createHash('md5').update(PNG).digest('hex'),
  );
  // Nothing is ever deleted or submitted.
  assert(!apple.calls.some((c) => c.method === 'DELETE' || /submission/i.test(c.path)), JSON.stringify(apple.calls.map((c) => c.path)));
});

Deno.test('BR-MONETIZACAO-095: a rerun with the same catalog is unchanged, writes nothing and reads no price point', async () => {
  const apple = fakeAppStore();
  await appleRun('apply', apple, [APPLE_PASS]);
  apple.calls.length = 0;

  const [dry] = await appleRun('dry', apple, [APPLE_PASS]);
  assertEquals(dry, {
    productId: PASS.productId,
    ok: true,
    action: 'unchanged',
    changes: [],
    detail: {
      appleId: 'iap101',
      state: 'READY_TO_SUBMIT',
      prices: { USA: '5.99', BRA: '14.90', EUR: '5.49', euroTerritories: 2 },
      version: 'PREPARE_FOR_SUBMISSION',
      territories: 5,
      screenshot: 'COMPLETE',
    },
  });
  const [applied] = await appleRun('apply', apple, [APPLE_PASS]);
  assertEquals([applied.ok, applied.ok && applied.action], [true, 'unchanged']);
  assertEquals(appleWrites(apple.calls), []);
  assertEquals(apple.calls.filter((c) => c.path.includes('/pricePoints')), []);
});

Deno.test('BR-MONETIZACAO-006: a new catalog price is an update of the price alone, at the nearest point, and the rerun is unchanged', async () => {
  const apple = fakeAppStore(approvedPass());
  // 15.00 is no BRL point: 14.90 is nearest. 5.74 sits between 5.49 and 5.99: the tie goes to the lower price.
  const moved = { ...PASS, prices: { BRL: '15.00', USD: '6.99', EUR: '5.74' } };
  const [dry] = await appleRun('dry', apple, [moved]);
  assert(dry.ok, JSON.stringify(dry));
  assertEquals([dry.action, dry.changes, dry.detail.prices], ['update', ['price'], { USA: '6.99', BRA: '14.90', EUR: '5.49', euroTerritories: 2 }]);
  assertEquals(appleWrites(apple.calls), []);

  const [r] = await appleRun('apply', apple, [moved]);
  assert(r.ok, JSON.stringify(r));
  assertEquals([r.action, r.changes], ['update', ['price']]);
  assertEquals(appleWrites(apple.calls).map((c) => `${c.method} ${c.path}`), ['POST /v1/inAppPurchasePriceSchedules']);
  assertEquals(apple.schedules.get('iap1')!.prices.map((p) => p.point), ['iap1_USA_699', 'iap1_BRA_1490', 'iap1_FRA_549', 'iap1_DEU_549']);

  apple.calls.length = 0;
  const [again] = await appleRun('dry', apple, [moved]);
  assertEquals([again.ok, again.ok && again.action], [true, 'unchanged']);
});

Deno.test('BR-MONETIZACAO-095 item 2.a: a product of another type is an error of that product, and nothing of it is written', async () => {
  const apple = fakeAppStore(approvedPass({ productId: SEVEN.productId, inAppPurchaseType: 'NON_CONSUMABLE' }));
  const results = await appleRun('apply', apple, [SEVEN, APPLE_PASS]);
  assertEquals(results[0], { productId: SEVEN.productId, ok: false, error: 'apple_type_mismatch NON_CONSUMABLE' });
  assertEquals([results[1].ok, results[1].ok && results[1].action], [true, 'create']);
  assert(appleWrites(apple.calls).every((c) => !c.path.includes('iap1') && JSON.stringify(c.body).indexOf('"iap1"') < 0), 'iap1 untouched');
});

Deno.test('text over the App Store limits, and a locale it does not take, stop the product before any App Store call', async () => {
  const apple = fakeAppStore();
  const l = PASS.listings[0];
  const results = await appleRun('dry', apple, [
    { ...PASS, listings: [{ ...l, title: 'x'.repeat(31) }] },
    { ...PASS, productId: 'p.short', listings: [{ ...l, title: 'x' }] },
    { ...PASS, productId: 'p.desc', listings: [{ ...l, description: 'é'.repeat(46) }] },
    { ...PASS, productId: 'p.locale', listings: [{ ...l, languageCode: 'es-419' }] },
    { ...PASS, productId: 'p.repeat', listings: [{ ...l, languageCode: 'it' }, { ...l, languageCode: 'it-IT' }] },
  ]);
  assertEquals(results.map((r) => (r.ok ? 'ok' : r.error)), [
    'apple_name_length pt-BR',
    'apple_name_length pt-BR',
    'apple_description_too_long pt-BR',
    'apple_locale_unsupported es-419',
    'apple_locale_repeated it-IT',
  ]);
  assertEquals(apple.calls, []);
  // At the limits it goes through: 30 characters of name, 45 of description, counted as code points.
  const [fits] = await appleRun('dry', apple, [{ ...PASS, listings: [{ ...l, title: 'é'.repeat(30), description: 'é'.repeat(45) }] }]);
  assertEquals([fits.ok, fits.ok && fits.action], [true, 'create']);
});

Deno.test('without a screenshot the product is created and priced anyway; a later apply uploads it to the product that has none', async () => {
  const apple = fakeAppStore();
  const bare = { ...APPLE_PASS, review: undefined };
  const results = await appleRun('apply', apple, [bare]);
  assertEquals(results, [{
    productId: PASS.productId,
    ok: true,
    action: 'create',
    changes: [],
    detail: { appleId: 'iap101', state: 'MISSING_METADATA', screenshot: 'missing' },
  }]);
  assertEquals(catalogStatus([{ store: 'apple', ok: true, results }]), 200);
  assert(apple.schedules.has('iap101') && apple.availability.has('iap101'), 'priced and on sale');

  apple.calls.length = 0;
  const [r] = await appleRun('apply', apple, [{ ...bare, review: { screenshot: SHOT } }]);
  assertEquals(r, {
    productId: PASS.productId,
    ok: true,
    action: 'update',
    changes: ['screenshot'],
    detail: { appleId: 'iap101', state: 'READY_TO_SUBMIT', screenshot: 'COMPLETE' },
  });
  // One already there is never replaced (that would take a delete).
  apple.calls.length = 0;
  const [again] = await appleRun('dry', apple, [{ ...bare, review: { screenshot: SHOT } }]);
  assertEquals([again.ok && again.action, again.ok && again.detail.screenshot], ['unchanged', 'COMPLETE']);
});

Deno.test('text: a version in review is never touched, an approved one gets a new version, and a new review note is patched', async () => {
  const changed = { ...PASS, listings: [{ ...PASS.listings[0], title: 'Passe de 3 dias' }, PASS.listings[1]] };
  const locked = fakeAppStore({ ...approvedPass(), versions: { iap1: [{ id: 'v1', version: 1, state: 'IN_REVIEW' }] } });
  const [held] = await appleRun('apply', locked, [changed]);
  assert(held.ok, JSON.stringify(held));
  assertEquals([held.action, held.changes, held.detail.listingLocked], ['unchanged', [], 'IN_REVIEW']);
  assertEquals(appleWrites(locked.calls), []);

  const apple = fakeAppStore(approvedPass());
  const [r] = await appleRun('apply', apple, [{ ...changed, review: { note: 'Paywall, Settings > Premium.' } }]);
  assert(r.ok, JSON.stringify(r));
  assertEquals([r.action, r.changes], ['update', ['listing', 'review']]);
  assertEquals(appleWrites(apple.calls).map((c) => `${c.method} ${c.path}`), [
    'PATCH /v2/inAppPurchases/iap1',
    'POST /v1/inAppPurchaseVersions',
    'POST /v2/inAppPurchaseLocalizations',
    'POST /v2/inAppPurchaseLocalizations',
  ]);
  assertEquals(apple.locs.get('v1')!.map((l) => l.name), ['Passe 3 dias', '3-Day Pass']);
  const [, v2] = apple.versions.get('iap1')!;
  assertEquals(apple.locs.get(v2.id)!.map((l) => l.name), ['Passe de 3 dias', '3-Day Pass']);

  // On the draft, only the locale that changed is patched.
  apple.calls.length = 0;
  const [draft] = await appleRun('apply', apple, [{ ...changed, listings: [changed.listings[0], { ...PASS.listings[1], title: '3 Day Pass' }] }]);
  assertEquals([draft.ok && draft.changes], [['listing']]);
  assertEquals(appleWrites(apple.calls).map((c) => c.method + ' ' + c.path.split('/').slice(0, 3).join('/')), ['PATCH /v2/inAppPurchaseLocalizations']);
});

Deno.test('a product the operator took off sale stays off: availability is written only where there is none', async () => {
  const apple = fakeAppStore({ ...approvedPass(), availability: { iap1: { newTerritories: false, territories: [] } } });
  const [r] = await appleRun('apply', apple, [PASS]);
  assert(r.ok, JSON.stringify(r));
  assertEquals([r.action, r.detail.offSale, r.detail.territories], ['unchanged', true, 0]);
  assertEquals(appleWrites(apple.calls), []);

  const none = fakeAppStore({ ...approvedPass(), availability: {} });
  const [n] = await appleRun('apply', none, [PASS]);
  assertEquals([n.ok && n.changes], [['availability']]);
  assertEquals(none.availability.get('iap1'), { newTerritories: true, territories: ['USA', 'BRA', 'FRA', 'DEU', 'JPN'] });
});

Deno.test('list answers each In-App Purchase with its Apple id, type, state, locales and base price, following the pages', async () => {
  const seed = approvedPass();
  const apple = fakeAppStore({
    ...seed,
    iaps: [...seed.iaps!, { id: 'old7', productId: SEVEN.productId, inAppPurchaseType: 'NON_CONSUMABLE', name: 'Old 7 days', state: 'APPROVED' }],
    legacy: { old7: [{ id: 'x', locale: 'pt-BR', name: '7 dias', description: 'antigo' }] },
    pageSize: 1,
  });
  assertEquals(await runCatalog({ mode: 'list', stores: ['apple'] }, [apple.adapter]), [{
    store: 'apple',
    ok: true,
    products: [
      { productId: PASS.productId, appleId: 'iap1', type: APPLE_IAP_TYPE, state: 'MISSING_METADATA', version: 'APPROVED', locales: ['en-US', 'pt-BR'], basePrice: { territory: 'USA', customerPrice: '5.99' } },
      { productId: SEVEN.productId, appleId: 'old7', type: 'NON_CONSUMABLE', state: 'APPROVED', version: null, locales: ['pt-BR'], basePrice: null },
    ],
  }]);
  assertEquals(apple.calls.filter((c) => c.path.includes('inAppPurchasesV2')).length, 2);
  assertEquals(appleWrites(apple.calls), []);
});

Deno.test('a refusal in the App Store is that product\'s alone, without the key id, and the Google run beside it goes through', async () => {
  const apple = fakeAppStore({ refuseCreate: PASS.productId });
  const play = fakePlay();
  const stores = await runCatalog({ mode: 'apply', stores: ['google', 'apple'], products: [PASS, { ...SEVEN, review: APPLE_PASS.review }] }, [
    play.adapter,
    apple.adapter,
  ]);
  const [google, store] = stores as Array<{ store: string; results: ProductResult[] }>;
  assertEquals(google.results.map((r) => r.ok), [true, true]);
  assertEquals(store.results.map((r) => r.ok), [false, true]);
  const failed = store.results[0] as { error: string; action?: string };
  assertEquals(failed.action, 'create');
  assert(failed.error.startsWith('apple_403 FORBIDDEN_ERROR'), failed.error);
  assert(!failed.error.includes(KEY_ID) && failed.error.includes('[redacted]'), failed.error);
  assertEquals(catalogStatus(stores as StoreResult[]), 207);
});

Deno.test('BR-MONETIZACAO-095 item 2: a product refused by the grant map never reaches the App Store', async () => {
  const apple = fakeAppStore();
  const results = await appleRun('apply', apple, [APPLE_PASS], new Map([[PASS.productId, 'not_in_grant_map']]));
  assertEquals(results, [{ productId: PASS.productId, ok: false, error: 'not_in_grant_map' }]);
  assertEquals(apple.calls, []);
});

Deno.test('the review of the body: note and screenshot checked, the request\'s review goes to every product and a product\'s own fields win', () => {
  const png64 = btoa(String.fromCharCode(...PNG));
  const parse = (extra: Record<string, unknown>, products: unknown[] = [PASS]) => parseCatalogRequest({ mode: 'apply', stores: ['apple'], products, ...extra });
  const error = (r: ReturnType<typeof parse>) => (r.ok ? null : r.error);

  const shared = parse({ review: { note: 'shared note', screenshot: { fileName: 'paywall.png', contentBase64: png64 } } }, [PASS, { ...PASS, productId: 'p.own', review: { note: 'own note' } }]);
  assert(shared.ok && shared.value.mode !== 'list', JSON.stringify(shared));
  const [a, b] = shared.value.products;
  assertEquals([a.review?.note, b.review?.note, [...b.review!.screenshot!.bytes]], ['shared note', 'own note', [...PNG]]);
  const none = parse({});
  assert(none.ok && none.value.mode !== 'list' && none.value.products[0].review === undefined, 'no review, no key');

  assertEquals(error(parse({ review: { note: 'x'.repeat(4001) } })), 'review.note');
  assertEquals(error(parse({ review: 'paywall.png' })), 'review');
  assertEquals(error(parse({ review: { screenshot: { fileName: '../paywall.png', contentBase64: png64 } } })), 'review.screenshot.fileName');
  assertEquals(error(parse({ review: { screenshot: { fileName: 'paywall.gif', contentBase64: png64 } } })), 'review.screenshot.fileName');
  assertEquals(error(parse({ review: { screenshot: { fileName: 'paywall.png', contentBase64: btoa('GIF89a...') } } })), 'review.screenshot.contentBase64');
  assertEquals(error(parse({ review: { screenshot: { fileName: 'paywall.png', contentBase64: '%%%' } } })), 'review.screenshot.contentBase64');
  assertEquals(error(parse({}, [{ ...PASS, review: { note: '' } }])), 'products[0].review.note');
  const jpeg = btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 1, 2));
  assertEquals(error(parse({ review: { screenshot: { fileName: 'paywall.JPG', contentBase64: jpeg } } })), null);
});

/** A fresh P-256 key as the `.p8` App Store Connect gives. */
async function p8(): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  return `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der))}\n-----END PRIVATE KEY-----`;
}

Deno.test('the function, App Store: 503 without the secrets or with a key that does not import, and the grant map before any App Store call', async () => {
  scenario.user = PERMANENT;
  scenario.tables = { cms_users: { role: 'admin' } };
  const appleCalls = () => fetchCalls.filter((u) => u.startsWith(ASC_HOST));
  try {
    const missing = await handler(request({ mode: 'list', stores: ['apple'] }));
    assertEquals([missing.status, await missing.json()], [503, { error: 'store_not_configured', store: 'apple' }]);

    Deno.env.set('APPLE_ASC_KEY_ID', KEY_ID);
    Deno.env.set('APPLE_ASC_ISSUER_ID', 'issuer-test');
    Deno.env.set('APPLE_ASC_PRIVATE_KEY', 'not-a-key');
    const bad = await handler(request({ mode: 'list', stores: ['apple'] }));
    assertEquals([bad.status, await bad.json()], [503, { error: 'apple_key_invalid', store: 'apple' }]);

    Deno.env.set('APPLE_ASC_PRIVATE_KEY', await p8());
    scenario.rpcs = { get_product_grant: (args) => ({ data: { found: false, product_id: args?.p_product_id }, error: null }) };
    const res = await handler(request({ mode: 'dry', stores: ['apple'], products: [PASS] }));
    assertEquals([res.status, await res.json()], [502, {
      mode: 'dry',
      stores: [{ store: 'apple', ok: true, results: [{ productId: PASS.productId, ok: false, error: 'not_in_grant_map' }] }],
    }]);
    assertEquals(appleCalls(), []);
  } finally {
    for (const n of ['APPLE_ASC_KEY_ID', 'APPLE_ASC_ISSUER_ID', 'APPLE_ASC_PRIVATE_KEY']) Deno.env.delete(n);
    scenario.user = null;
    scenario.tables = {};
    scenario.rpcs = {};
  }
});
