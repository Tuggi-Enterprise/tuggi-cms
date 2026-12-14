/**
 * The app's one-time products on Google Play, `_shared/play-one-time-products.ts` and its function. Google is a fake
 * `fetch` that keeps a small Play in memory: the conversion answers four regions (BR, US, a euro region, a yen region)
 * in the shape of the v3 reference (checked 2026-12-14), and the products live in a map the PATCH writes.
 * BR-MONETIZACAO-095 item 1: a day pass is one buy option, not multi-quantity. BR-MONETIZACAO-006: the prices come
 * from the request, none is in the code.
 */
import { assert, assertEquals } from './assert.ts';
import { fetchCalls, loadHandler, PERMANENT, request, scenario } from './harness.ts';
import { GOOGLE_TOKEN_URL, googleAccessToken, serviceAccountAssertion } from '../_shared/ga4-data.ts';
import {
  applyCatalog,
  type CatalogProduct,
  catalogStatus,
  dryRunCatalog,
  listOneTimeProducts,
  money,
  parseCatalogRequest,
  PLAY_PUBLISHER_API,
  PLAY_PUBLISHER_SCOPE,
  playPublisher,
} from '../_shared/play-one-time-products.ts';
import { PLAY_PACKAGE, playServiceAccount } from '../_shared/play-reports.ts';

const REGION_VERSION = '2025/03';
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

interface Call {
  method: string;
  path: string;
  body: Record<string, unknown> | null;
}

/** A Play in memory. `refuse` makes the PATCH of one product answer 403. */
function fakePlay(seed: Record<string, Record<string, unknown>> = {}, refuse?: string) {
  const products = new Map(Object.entries(structuredClone(seed)));
  const calls: Call[] = [];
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
          JP: { regionCode: 'JP', price: { currencyCode: 'JPY', units: '600', nanos: 0 } },
        },
        convertedOtherRegionsPrice: { usdPrice: body.price, eurPrice: { currencyCode: 'EUR', units: '3', nanos: 690000000 } },
        regionVersion: { version: REGION_VERSION },
      }));
    }
    if (path.startsWith('/oneTimeProducts?')) {
      return Promise.resolve(json({ oneTimeProducts: [...products.values()] }));
    }
    const m = path.match(/^\/oneTimeProducts\/([^/?]+)(\/purchaseOptions:batchUpdateStates)?/);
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
  const api = playPublisher(() => Promise.resolve('ya29.test'), fetchFn);
  return { api, calls, products };
}

const PASS: CatalogProduct = {
  productId: 'com.tuggi.premium.3day',
  listings: [
    { languageCode: 'pt-BR', title: 'Passe 3 dias', description: 'Guia completo, todos os idiomas, offline' },
    { languageCode: 'en-US', title: '3-Day Pass', description: 'Full guide, all languages, offline' },
  ],
  prices: { BRL: '14.90', USD: '5.99', EUR: '5.49' },
};
const patches = (calls: Call[]) => calls.filter((c) => c.method === 'PATCH');
const activations = (calls: Call[]) => calls.filter((c) => c.path.includes('batchUpdateStates'));

Deno.test('BR-MONETIZACAO-006: BR, US and the euro regions take the body prices, every other region keeps the conversion', async () => {
  const play = fakePlay();
  const [r] = await applyCatalog(play.api, [PASS]);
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
    JP: [{ currencyCode: 'JPY', units: '600', nanos: 0 }, 'AVAILABLE'],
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
  const results = await applyCatalog(play.api, [PASS]);
  assertEquals(results, [
    { productId: PASS.productId, ok: true, action: 'create', purchaseOptionId: 'buy', state: 'ACTIVE' },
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
  const results = await applyCatalog(play.api, [PASS]);
  assertEquals(results, [
    { productId: PASS.productId, ok: true, action: 'update', purchaseOptionId: 'legacy-buy', state: 'ACTIVE' },
  ]);
  const options = patches(play.calls)[0].body!.purchaseOptions as Array<Record<string, unknown>>;
  assertEquals(options.map((o) => o.purchaseOptionId), ['legacy-buy', 'rent-1']);
  assertEquals(options[1], { purchaseOptionId: 'rent-1', rentOption: { rentalPeriod: 'P1D' } });
  assertEquals(activations(play.calls).length, 0);
});

Deno.test('an existing option that is not ACTIVE is activated', async () => {
  const play = fakePlay({
    [PASS.productId]: { productId: PASS.productId, purchaseOptions: [{ purchaseOptionId: 'buy', state: 'INACTIVE', buyOption: {} }] },
  });
  const [r] = await applyCatalog(play.api, [PASS]);
  assert(r.ok && r.state === 'ACTIVE', JSON.stringify(r));
  assertEquals(activations(play.calls).length, 1);
});

Deno.test('dry reads and converts but never writes', async () => {
  const play = fakePlay({
    'com.tuggi.premium.7day': { productId: 'com.tuggi.premium.7day', purchaseOptions: [{ purchaseOptionId: 'p7', state: 'ACTIVE', buyOption: {} }] },
  });
  const results = await dryRunCatalog(play.api, [PASS, { ...PASS, productId: 'com.tuggi.premium.7day' }]);
  assertEquals(results, [
    { productId: PASS.productId, ok: true, action: 'create', purchaseOptionId: 'buy', regions: 4, priceBR: '14.90' },
    { productId: 'com.tuggi.premium.7day', ok: true, action: 'update', purchaseOptionId: 'p7', regions: 4, priceBR: '14.90' },
  ]);
  assertEquals(play.calls.filter((c) => c.method === 'PATCH' || c.path.includes('batchUpdateStates')).length, 0);
  assertEquals(play.products.has(PASS.productId), false);
});

Deno.test('a refusal on one product is reported for it alone, without the e-mail, and the status shows the partial failure', async () => {
  const play = fakePlay({}, PASS.productId);
  const second = { ...PASS, productId: 'com.tuggi.premium.7day' };
  const results = await applyCatalog(play.api, [PASS, second]);
  assertEquals(results[0].ok, false);
  const failed = results[0] as { error: string; action?: string };
  assertEquals(failed.action, 'create');
  assert(failed.error.startsWith('play_patch_403 PERMISSION_DENIED'), failed.error);
  assert(!failed.error.includes('@'), failed.error);
  assertEquals(results[1].ok, true);
  assertEquals(catalogStatus(results), 207);
  assertEquals(catalogStatus([results[0]]), 502);
  assertEquals(catalogStatus([results[1]]), 200);
});

Deno.test('list answers every product with the state of each option, following the pages', async () => {
  const pages = [
    { oneTimeProducts: [{ productId: 'a', purchaseOptions: [{ purchaseOptionId: 'buy', state: 'ACTIVE' }] }], nextPageToken: 't2' },
    { oneTimeProducts: [{ productId: 'b', purchaseOptions: [{ purchaseOptionId: 'buy' }] }] },
  ];
  const seen: string[] = [];
  const api = playPublisher(() => Promise.resolve('ya29.test'), (url) => {
    seen.push(new URL(url).searchParams.get('pageToken') ?? '');
    return Promise.resolve(json(pages[seen.length - 1]));
  });
  assertEquals(await listOneTimeProducts(api), [
    { productId: 'a', purchaseOptions: [{ purchaseOptionId: 'buy', state: 'ACTIVE' }] },
    { productId: 'b', purchaseOptions: [{ purchaseOptionId: 'buy', state: null }] },
  ]);
  assertEquals(seen, ['', 't2']);
});

Deno.test('the body is refused at the first wrong field: product id, title, description, price, size', () => {
  const body = (over: Partial<CatalogProduct>, extra: Record<string, unknown> = {}) => ({
    mode: 'apply',
    products: [{ ...PASS, ...over }],
    ...extra,
  });
  const error = (b: unknown) => {
    const r = parseCatalogRequest(b);
    return r.ok ? null : r.error;
  };
  assertEquals(error(body({})), null);
  assertEquals(error({ mode: 'list' }), null);
  assertEquals(error({ mode: 'delete', products: [PASS] }), 'mode');
  for (const productId of ['Com.tuggi.pass', '_pass', 'pass-3', 'pass 3', '']) {
    assertEquals(error(body({ productId })), 'products[0].productId', productId);
  }
  assertEquals(error({ mode: 'dry', products: [PASS, PASS] }), 'products[1].productId (repeated)');
  const long = 'x'.repeat(56);
  assertEquals(error(body({ listings: [{ ...PASS.listings[0], title: long }] })), 'products[0].listings[0].title');
  assertEquals(error(body({ listings: [{ ...PASS.listings[0], title: ' ' }] })), 'products[0].listings[0].title');
  assertEquals(error(body({ listings: [{ ...PASS.listings[0], title: 'é'.repeat(55) }] })), null);
  assertEquals(error(body({ listings: [{ ...PASS.listings[0], description: 'y'.repeat(201) }] })), 'products[0].listings[0].description');
  assertEquals(error(body({ listings: [PASS.listings[0], PASS.listings[0]] })), 'products[0].listings[1].languageCode (repeated)');
  assertEquals(error(body({ listings: [] })), 'products[0].listings');
  for (const BRL of ['0', '0.00', '-1', '9,90', '9.999', 'abc']) {
    assertEquals(error(body({ prices: { ...PASS.prices, BRL } })), 'products[0].prices.BRL', BRL);
  }
  assertEquals(error(body({ prices: { BRL: '9.90', USD: '3.99' } as CatalogProduct['prices'] })), 'products[0].prices.EUR');
  const many = Array.from({ length: 51 }, (_, i) => ({ ...PASS, productId: `p${i}` }));
  assertEquals(error({ mode: 'apply', products: many }), 'products (at most 50)');
  assertEquals(error({ mode: 'apply', products: many.slice(0, 50) }), null);
});

Deno.test('the token is drawn with the androidpublisher scope only, from the Play service account pair', async () => {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  );
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const pem = `-----BEGIN PRIVATE KEY-----\\n${btoa(String.fromCharCode(...der))}\\n-----END PRIVATE KEY-----`;
  const env: Record<string, string> = { GOOGLE_SERVICE_ACCOUNT_EMAIL: 'play@example.test', GOOGLE_SERVICE_ACCOUNT_KEY: pem };
  const account = playServiceAccount((n) => env[n]);
  assert(account && account.privateKey.includes('\n-----END'), 'literal \\n becomes a line break');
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

Deno.test('the function: no caller is 401, a CMS user who is not admin is 403, and Google is never reached', async () => {
  const handler = await loadHandler('play-one-time-products');
  const body = { mode: 'list' };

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
  const bad = await handler(request({ mode: 'apply', products: [{ ...PASS, productId: 'Bad' }] }));
  assertEquals([bad.status, await bad.json()], [400, { error: 'invalid_body', field: 'products[0].productId' }]);
  assertEquals(fetchCalls.filter((u) => u.includes('googleapis.com')), []);

  // An admin with the secrets missing gets 503, still without a call to Google.
  Deno.env.delete('GOOGLE_SERVICE_ACCOUNT_EMAIL');
  Deno.env.delete('GOOGLE_SERVICE_ACCOUNT_KEY');
  assertEquals((await handler(request(body))).status, 503);
  assertEquals(fetchCalls.filter((u) => u.includes('googleapis.com')), []);
  scenario.user = null;
  scenario.tables = {};
});
