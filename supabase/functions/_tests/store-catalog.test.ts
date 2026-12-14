/**
 * The store catalog: `_shared/store-catalog/` and the `store-catalog` function. Google is a fake `fetch` that keeps a
 * small Play in memory: the conversion answers four regions (BR, US, a euro region, a yen region) in the shape of the
 * v3 reference (checked 2026-12-14), and the products live in a map the PATCH writes and the GET reads back.
 * BR-MONETIZACAO-095 item 1: a day pass is one buy option, not multi-quantity. Item 2: a product reaches a store only
 * when `drive.product_grant_map` grants it as the catalog says. BR-MONETIZACAO-006: the prices come from the request.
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
  assertEquals(error({ mode: 'list', stores: ['apple'] }), 'stores[0]');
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
  const apple = await handler(request({ mode: 'list', stores: ['apple'] }));
  assertEquals([apple.status, await apple.json()], [400, { error: 'invalid_body', field: 'stores[0]' }]);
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
