/**
 * #1417: `route-preview`, the path through the streets between the stops of a route written in the
 * partner portal. Pins the interface fixed in the card, key by key: the 200 with the three keys and a
 * precision 5 polyline in every mode; drive and walk through OSRM (each on its own server), bike
 * through Valhalla with the bicycle costing, its precision 6 shape joined and encoded again at 5, and
 * lists past ten stops split into chunks that overlap by one; the ceiling of points; every error code;
 * the limit of 120 per account per hour; machine keys refused. The providers are faked: no call
 * leaves the process. The log is read back to prove that no coordinate and no user id reach it.
 *
 * Run (in supabase/functions): ~/.deno/bin/deno test --allow-all --no-check \
 *   --import-map=_tests/import_map.json _tests/route-preview.test.ts
 */
import { assert, assertEquals } from './assert.ts';
import { loadHandler, scenario } from './harness.ts';
import { RATE_LIMIT_CONFIG } from '../_shared/rate-limiter.ts';

for (const name of ['OSRM_API_URL', 'OSRM_FOOT_API_URL', 'VALHALLA_API_URL']) Deno.env.delete(name);
const handler = await loadHandler('route-preview');

const OSRM = 'https://router.project-osrm.org';
const OSRM_FOOT = 'https://routing.openstreetmap.de/routed-foot';
const VALHALLA = 'https://valhalla1.openstreetmap.de';
const MAX_WAYPOINTS = 50;

// Búzios: three stops about 1.2 km apart in all.
const A = { lat: -22.746911, lng: -41.881723 };
const B = { lat: -22.755047, lng: -41.889031 };
const C = { lat: -22.76, lng: -41.892 };

/** Google's own example of the algorithm, precision 5. */
const POLYLINE = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';
const OSRM_ROUTE = {
  code: 'Ok',
  routes: [{ geometry: POLYLINE, distance: 1234.4, duration: 1003.6 }],
  waypoints: [{ distance: 4.2 }, { distance: 12.9 }, { distance: 0 }],
};

// Two Valhalla legs at precision 6, A to B through a middle point and B to C; joined at 5 they are
// JOINED_5, with the shared stop B once.
const LEG_1 = '|pjkj@tfg{nA``ExkElzH|zF';
const LEG_2 = 'lmzkj@lou{nAptHpxD';
const JOINED_5 = 'dwyiCv_s~FhRnSp^dX|]pQ';
const VALHALLA_TRIP = { trip: { legs: [{ shape: LEG_1 }, { shape: LEG_2 }], summary: { length: 1.2345, time: 301.4 } } };

interface Sent {
  url: string;
  method: string;
  headers: Headers;
  body: Record<string, unknown> | null;
}
const sent: Sent[] = [];
let reply: (url: string, body: Record<string, unknown> | null) => Response | Promise<Response> = () => Response.json(OSRM_ROUTE);

const fakeFetch = async (input: string | URL | Request, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input);
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  sent.push({ url, method: init?.method ?? 'GET', headers: new Headers(init?.headers), body });
  return await reply(url, body);
};

const logs: string[] = [];
const LEVELS = ['log', 'warn', 'error', 'info', 'debug'] as const;

/** One request with this file's `fetch` and console capture; the globals go back after. */
async function withFakes<T>(run: () => Promise<T>): Promise<T> {
  const realFetch = globalThis.fetch;
  const realConsole = LEVELS.map((level) => console[level]);
  globalThis.fetch = fakeFetch;
  for (const level of LEVELS) console[level] = (...args: unknown[]) => void logs.push(args.map(String).join(' '));
  try {
    return await run();
  } finally {
    globalThis.fetch = realFetch;
    LEVELS.forEach((level, i) => (console[level] = realConsole[i]));
  }
}

let userCounter = 0;
/** A fresh account per test, so the per-account limit of one test never counts for another. */
function newUser(): string {
  userCounter += 1;
  return `00000000-0000-4000-9000-${String(userCounter).padStart(12, '0')}`;
}

const tokenOf = (sub: string) => `e30.${btoa(JSON.stringify({ sub }))}.sig`;

const body = (over: Record<string, unknown> = {}) => ({ waypoints: [A, B, C], travel_mode: 'drive', ...over });

async function call(
  payload: unknown,
  opts: { user?: string | null; token?: string | null; method?: string; ip?: string; anonymous?: boolean; viewAs?: string } = {},
): Promise<{ status: number; json: Record<string, unknown> }> {
  sent.length = 0;
  const user = opts.user === undefined ? newUser() : opts.user;
  scenario.user = user ? { id: user, is_anonymous: opts.anonymous === true } : null;
  const token = opts.token === undefined ? tokenOf(user ?? 'nobody') : opts.token;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  if (opts.ip) headers['x-forwarded-for'] = opts.ip;
  if (opts.viewAs !== undefined) headers['x-tuggi-view-as'] = opts.viewAs;
  const response = await withFakes(() => handler(new Request('http://edge.test/route-preview', {
    method: opts.method ?? 'POST',
    headers,
    body: opts.method === 'GET' ? undefined : typeof payload === 'string' ? payload : JSON.stringify(payload),
  })));
  return { status: response.status, json: await response.json() };
}

/** A line of `n` stops 100 m apart, northwards from A. */
const line = (n: number) => Array.from({ length: n }, (_, i) => ({ lat: A.lat + i * 0.0009, lng: A.lng }));

/** Decodes a precision 5 polyline, to read what the function answered. */
function decode5(encoded: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let index = 0, lat = 0, lng = 0;
  const next = () => {
    let shift = 0, result = 0, byte: number;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (index < encoded.length) {
    lat += next();
    lng += next();
    out.push([lat / 1e5, lng / 1e5]);
  }
  return out;
}

Deno.test('#1417 drive: OSRM car server with every stop in order, the polyline as OSRM gave it, measures rounded', async () => {
  reply = () => Response.json(OSRM_ROUTE);
  const { status, json } = await call(body());
  assertEquals(status, 200);
  assertEquals(json, { polyline: POLYLINE, distance_m: 1234, duration_s: 1004 });
  assertEquals(sent.length, 1);
  assertEquals(sent[0].method, 'GET');
  assertEquals(
    sent[0].url,
    `${OSRM}/route/v1/driving/${A.lng},${A.lat};${B.lng},${B.lat};${C.lng},${C.lat}?overview=full&geometries=polyline`,
  );
});

Deno.test('#1417 walk: the OSRM foot server, never the car one', async () => {
  reply = () => Response.json(OSRM_ROUTE);
  const { status, json } = await call(body({ travel_mode: 'walk' }));
  assertEquals(status, 200);
  assertEquals(json, { polyline: POLYLINE, distance_m: 1234, duration_s: 1004 });
  assertEquals(sent.length, 1);
  assert(sent[0].url.startsWith(`${OSRM_FOOT}/route/v1/driving/`), sent[0].url);
});

Deno.test('#1417 bike: Valhalla bicycle costing, the precision 6 legs joined once at the shared stop and encoded at 5', async () => {
  reply = () => Response.json(VALHALLA_TRIP);
  const { status, json } = await call(body({ travel_mode: 'bike' }));
  assertEquals(status, 200);
  assertEquals(json, { polyline: JOINED_5, distance_m: 1235, duration_s: 301 });
  assertEquals(sent.length, 1);
  assertEquals(sent[0].url, `${VALHALLA}/route`);
  assertEquals(sent[0].method, 'POST');
  assertEquals(sent[0].body, {
    locations: [A, B, C].map((p) => ({ lat: p.lat, lon: p.lng, type: 'break' })),
    costing: 'bicycle',
    directions_options: { units: 'kilometers' },
  });
  assertEquals(decode5(String(json.polyline)), [
    [-22.74691, -41.88172],
    [-22.75, -41.885],
    [-22.75505, -41.88903],
    [-22.76, -41.892],
  ]);
});

Deno.test('#1417 bike: past ten stops Valhalla is asked in chunks of ten that overlap by one, and the sums add up', async () => {
  reply = (_url, sentBody) => {
    const locations = (sentBody?.locations ?? []) as Array<{ lat: number; lon: number }>;
    const first = locations[0];
    const last = locations[locations.length - 1];
    // A straight leg from the first location to the last, at precision 6, built from the request.
    const enc = (points: Array<[number, number]>) => {
      let out = '', pLat = 0, pLng = 0;
      const push = (d: number) => {
        let v = d < 0 ? ~(d << 1) : d << 1;
        while (v >= 0x20) { out += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; }
        out += String.fromCharCode(v + 63);
      };
      for (const [la, ln] of points) {
        const iLat = Math.round(la * 1e6), iLng = Math.round(ln * 1e6);
        push(iLat - pLat); push(iLng - pLng); pLat = iLat; pLng = iLng;
      }
      return out;
    };
    return Response.json({
      trip: { legs: [{ shape: enc([[first.lat, first.lon], [last.lat, last.lon]]) }], summary: { length: 1, time: 100 } },
    });
  };
  const stops = line(19);
  const { status, json } = await call(body({ travel_mode: 'bike', waypoints: stops }));
  assertEquals(status, 200);
  assertEquals(sent.length, 2);
  const chunks = sent.map((s) => (s.body?.locations as unknown[]).length);
  assertEquals(chunks, [10, 10]);
  const firstChunk = sent[0].body?.locations as Array<{ lat: number }>;
  const secondChunk = sent[1].body?.locations as Array<{ lat: number }>;
  assertEquals(secondChunk[0].lat, firstChunk[9].lat, 'the chunks share the tenth stop');
  assertEquals(json.distance_m, 2000);
  assertEquals(json.duration_s, 200);
  // Start, the shared stop, the end: the shared stop once.
  assertEquals(decode5(String(json.polyline)).length, 3);
});

Deno.test(`#1417 the ceiling: ${MAX_WAYPOINTS} stops are asked, ${MAX_WAYPOINTS + 1} are refused before any provider`, async () => {
  reply = () => Response.json(OSRM_ROUTE);
  assertEquals((await call(body({ waypoints: line(MAX_WAYPOINTS) }))).status, 200);
  const refused = await call(body({ waypoints: line(MAX_WAYPOINTS + 1) }));
  assertEquals(refused.status, 400);
  assertEquals(refused.json, { error: 'invalid_request' });
  assertEquals(sent.length, 0, 'no provider call');
});

Deno.test('#1417 400 invalid_request: body out of shape or coordinate out of range, and no provider is called', async () => {
  const bad: unknown[] = [
    'not json',
    [],
    {},
    body({ waypoints: undefined }),
    body({ waypoints: {} }),
    body({ waypoints: [] }),
    body({ waypoints: [A] }),
    body({ waypoints: [A, { lat: -22.7 }] }),
    body({ waypoints: [A, { lat: '-22.7', lng: -41.8 }] }),
    body({ waypoints: [A, { lat: 91, lng: -41.8 }] }),
    body({ waypoints: [A, { lat: -22.7, lng: 181 }] }),
    body({ waypoints: [A, null] }),
    body({ travel_mode: 'car' }),
    body({ travel_mode: 'DRIVE' }),
    body({ travel_mode: 'bicycle' }),
    body({ travel_mode: undefined }),
    body({ travel_mode: 'toString' }),
  ];
  for (const payload of bad) {
    const { status, json } = await call(payload);
    assertEquals(status, 400, JSON.stringify(payload));
    assertEquals(json, { error: 'invalid_request' }, JSON.stringify(payload));
    assertEquals(sent.length, 0, 'no provider call');
  }
});

Deno.test('#1417 401: no token, a token with no user, or our machine key', async () => {
  for (const opts of [{ token: null }, { user: null, token: 'not-a-session' }, { user: null, token: 'test-service-role-key' }]) {
    const { status, json } = await call(body(), opts);
    assertEquals(status, 401, JSON.stringify(opts));
    assertEquals(json, { error: 'unauthorized' });
    assertEquals(sent.length, 0, 'no provider call');
  }
});

Deno.test('#1417 401: a guest (anonymous) session is refused before any provider, since only the partner portal calls this', async () => {
  const r = await call(body(), { anonymous: true });
  assertEquals(r.status, 401);
  assertEquals(r.json, { error: 'unauthorized' });
  assertEquals(sent.length, 0);
});

Deno.test('#1417 404 no_route: OSRM NoRoute, NoSegment or no routes, and a stop snapped more than 2 km away', async () => {
  const answers: Array<[Response, string]> = [
    [Response.json({ code: 'NoRoute', message: 'Impossible route' }, { status: 400 }), 'NoRoute'],
    [Response.json({ code: 'NoSegment' }, { status: 400 }), 'NoSegment'],
    [Response.json({ code: 'Ok', routes: [] }), 'empty'],
    [Response.json({ ...OSRM_ROUTE, waypoints: [{ distance: 1 }, { distance: 2_001 }, { distance: 0 }] }), 'far snap'],
  ];
  for (const [answer, label] of answers) {
    reply = () => answer.clone();
    const { status, json } = await call(body());
    assertEquals(status, 404, label);
    assertEquals(json, { error: 'no_route' }, label);
  }
  reply = () => Response.json({ ...OSRM_ROUTE, waypoints: [{ distance: 1_999 }, { distance: 0 }, { distance: 0 }] });
  assertEquals((await call(body())).status, 200, 'just under the snap ceiling is a route');
});

Deno.test('#1417 404 no_route: Valhalla 170, 171, 442 and 443', async () => {
  for (const code of [170, 171, 442, 443]) {
    reply = () => Response.json({ error_code: code, error: 'x', status_code: 400, status: 'Bad Request' }, { status: 400 });
    const { status, json } = await call(body({ travel_mode: 'bike' }));
    assertEquals(status, 404, String(code));
    assertEquals(json, { error: 'no_route' });
  }
});

Deno.test('#1417 502 provider_failed: OSRM refuses, is down, times out or answers out of shape', async () => {
  const failures: Array<() => Response | Promise<Response>> = [
    () => Response.json({ code: 'TooBig' }, { status: 400 }),
    () => Response.json({ code: 'InvalidValue' }, { status: 400 }),
    () => new Response('<html>busy</html>', { status: 503 }),
    () => new Response('<html>', { status: 200 }),
    () => Promise.reject(new TypeError('connection reset')),
    () => Promise.reject(new DOMException('timed out', 'TimeoutError')),
    () => Response.json({ code: 'Ok', routes: {} }),
    () => Response.json({ code: 'Ok', routes: [{ distance: 10, duration: 5 }] }),
    () => Response.json({ code: 'Ok', routes: [{ geometry: POLYLINE, distance: '10', duration: 5 }] }),
    () => Response.json({ code: 'Ok', routes: [{ geometry: POLYLINE, distance: 10, duration: -1 }] }),
    () => Response.json({ code: 'Ok', routes: [{ geometry: '_p~iF~ps|U_', distance: 10, duration: 5 }] }),
  ];
  for (const failure of failures) {
    reply = failure;
    const { status, json } = await call(body());
    assertEquals(status, 502);
    assertEquals(json, { error: 'provider_failed' });
  }
});

Deno.test('#1417 502 provider_failed: Valhalla refuses, is down, or answers without legs, shape or measures', async () => {
  const failures: Array<() => Response | Promise<Response>> = [
    () => Response.json({ error_code: 150, error: 'Exceeded max locations' }, { status: 400 }),
    () => Response.json({ error_code: 154, error: 'Path distance exceeds the max distance limit' }, { status: 400 }),
    () => new Response('oops', { status: 500 }),
    () => Promise.reject(new TypeError('connection reset')),
    () => Response.json({ trip: { legs: [] } }),
    () => Response.json({ trip: { legs: [{}], summary: { length: 1, time: 1 } } }),
    () => Response.json({ trip: { legs: [{ shape: LEG_1 }], summary: { length: '1', time: 1 } } }),
    () => Response.json({ trip: { legs: [{ shape: LEG_1 }] } }),
  ];
  for (const failure of failures) {
    reply = failure;
    const { status, json } = await call(body({ travel_mode: 'bike' }));
    assertEquals(status, 502);
    assertEquals(json, { error: 'provider_failed' });
  }
});

Deno.test('#1417 every provider call names the application in the User-Agent, as the public servers ask', async () => {
  for (const [mode, answer] of [['drive', OSRM_ROUTE], ['walk', OSRM_ROUTE], ['bike', VALHALLA_TRIP]] as const) {
    reply = () => Response.json(answer);
    await call(body({ travel_mode: mode }));
    assertEquals(sent[0].headers.get('User-Agent'), 'Tuggi-route-preview/1 (+https://tuggi.app)', mode);
  }
});

Deno.test('#1417 the secrets of the CMS override the public servers, per mode', async () => {
  Deno.env.set('OSRM_API_URL', 'https://osrm.example.test/');
  Deno.env.set('OSRM_FOOT_API_URL', 'https://foot.example.test');
  Deno.env.set('VALHALLA_API_URL', 'https://valhalla.example.test');
  try {
    reply = () => Response.json(OSRM_ROUTE);
    await call(body());
    assert(sent[0].url.startsWith('https://osrm.example.test/route/v1/driving/'), sent[0].url);
    await call(body({ travel_mode: 'walk' }));
    assert(sent[0].url.startsWith('https://foot.example.test/route/v1/driving/'), sent[0].url);
    reply = () => Response.json(VALHALLA_TRIP);
    await call(body({ travel_mode: 'bike' }));
    assertEquals(sent[0].url, 'https://valhalla.example.test/route');
  } finally {
    for (const name of ['OSRM_API_URL', 'OSRM_FOOT_API_URL', 'VALHALLA_API_URL']) Deno.env.delete(name);
  }
});

Deno.test('#1417 429 rate_limited: 120 calls per account per hour, the 121st refused before any provider, others untouched', async () => {
  assertEquals(RATE_LIMIT_CONFIG['route-preview'], { maxRequests: 120, windowSeconds: 3600 });
  reply = () => Response.json(OSRM_ROUTE);
  const user = newUser();
  for (let i = 0; i < 120; i += 1) assertEquals((await call(body(), { user })).status, 200, `call ${i + 1}`);

  const refused = await call(body(), { user });
  assertEquals(refused.status, 429);
  assertEquals(refused.json, { error: 'rate_limited' });
  assertEquals(sent.length, 0, 'no provider call');

  assertEquals((await call(body())).status, 200, 'another account is not counted');
});

Deno.test('#1417 429 rate_limited: the limit follows the verified account even when the token does not decode', async () => {
  reply = () => Response.json(OSRM_ROUTE);
  const user = newUser();
  const undecodable = 'e30.eyJzdWIiOi-x.sig';
  for (let i = 0; i < 120; i += 1) {
    assertEquals((await call(body(), { user, token: undecodable, ip: `10.1.${Math.floor(i / 250)}.${i % 250}` })).status, 200, `call ${i + 1}`);
  }
  const refused = await call(body(), { user, token: undecodable, ip: '10.2.0.1' });
  assertEquals(refused.status, 429);
  assertEquals(sent.length, 0, 'no provider call');
});

Deno.test('#1417 the log carries no coordinate and no user id', async () => {
  logs.length = 0;
  const user = newUser();
  reply = () => Response.json(OSRM_ROUTE);
  await call(body(), { user });
  reply = () => Response.json({ code: 'NoRoute' }, { status: 400 });
  await call(body(), { user });
  reply = () => new Response('x', { status: 500 });
  await call(body({ travel_mode: 'walk' }), { user });
  reply = () => Response.json(VALHALLA_TRIP);
  await call(body({ travel_mode: 'bike' }), { user });
  await call(body({ waypoints: [A] }), { user });

  assert(logs.length >= 5, 'every outcome is logged');
  const text = logs.join('\n');
  for (const secret of [user, String(A.lat), String(A.lng), String(B.lat), String(B.lng), '22.7', '41.8', POLYLINE, JOINED_5]) {
    assert(!text.includes(secret), `log leaked ${secret}`);
  }
});

Deno.test('#1417 only POST: another method is 405', async () => {
  const { status, json } = await call(undefined, { method: 'GET' });
  assertEquals(status, 405);
  assertEquals(json, { error: 'method_not_allowed' });
});

// ── #1433: the CMS server's entry, for the admin's "Ver como o parceiro" ──────────────────

const MACHINE_KEY = 'test-service-role-key';

Deno.test('BR-B2B-062 item 4.b (#1433): a machine key with x-tuggi-view-as gets the path, as the owner would', async () => {
  reply = () => Response.json(OSRM_ROUTE);
  const owner = newUser();
  const r = await call(body(), { user: null, token: MACHINE_KEY, viewAs: owner.toUpperCase() });
  assertEquals(r.status, 200);
  assertEquals(r.json, { polyline: POLYLINE, distance_m: 1234, duration_s: 1004 });
  assertEquals(sent.length, 1);
});

Deno.test('#1433: a machine key without the header, or with one that is not a uuid, is 401 before any provider', async () => {
  for (const viewAs of [undefined, '', 'owner', `${newUser()}/x`]) {
    const r = await call(body(), { user: null, token: MACHINE_KEY, viewAs });
    assertEquals(r.status, 401, String(viewAs));
    assertEquals(r.json, { error: 'unauthorized' });
    assertEquals(sent.length, 0);
  }
});

Deno.test("#1433: the view's calls count against the owner's limit, and a user's JWT with that owner in the header counts against its own", async () => {
  reply = () => Response.json(OSRM_ROUTE);
  const owner = newUser();
  const limit = RATE_LIMIT_CONFIG['route-preview'];
  for (let i = 0; i < limit.maxRequests; i++) {
    const r = await call(body(), { user: null, token: MACHINE_KEY, viewAs: owner });
    assert(r.status === 200, `call ${i + 1} was ${r.status}`);
  }
  const over = await call(body(), { user: null, token: MACHINE_KEY, viewAs: owner });
  assertEquals(over.status, 429);
  const jwt = await call(body(), { viewAs: owner });
  assertEquals(jwt.status, 200, "the header never makes a user's JWT count as the owner");
});

// BR-ROTA-006 item 2.c (#1599): in car mode, OSRM first; when it finds no path or fails, the same stops
// go to Valhalla with the `auto` costing. The motor of the route never becomes Google.
const byEngine = (osrm: () => Response, valhalla: () => Response) => (url: string) => url.startsWith(OSRM) ? osrm() : valhalla();
const OSRM_NO_ROUTE = () => Response.json({ code: 'NoRoute' }, { status: 400 });

Deno.test('BR-ROTA-006 2.c (#1599) drive: OSRM NoRoute and Valhalla traces: 200 with the Valhalla line, costing auto', async () => {
  reply = byEngine(OSRM_NO_ROUTE, () => Response.json(VALHALLA_TRIP));
  const { status, json } = await call(body());
  assertEquals(status, 200);
  assertEquals(json, { polyline: JOINED_5, distance_m: 1235, duration_s: 301 });
  assertEquals(sent.length, 2);
  assert(sent[0].url.startsWith(OSRM), sent[0].url);
  assertEquals(sent[1].url, `${VALHALLA}/route`);
  assertEquals(sent[1].body?.costing, 'auto');
  logs.length = 0;
  await call(body());
  assert(logs.some((l) => l.includes('outcome=route_valhalla_fallback')), logs.join('|'));
});

Deno.test('BR-ROTA-006 2.c (#1599) drive: a stop OSRM anchors more than 2 km away (Noronha, 361 km) goes to Valhalla: 200', async () => {
  const far = { ...OSRM_ROUTE, waypoints: [{ distance: 361_725 }, { distance: 361_700 }, { distance: 0 }] };
  reply = byEngine(() => Response.json(far), () => Response.json(VALHALLA_TRIP));
  const { status, json } = await call(body());
  assertEquals(status, 200);
  assertEquals(json.polyline, JOINED_5);
  assertEquals(sent[1].body?.costing, 'auto');
});

Deno.test('BR-ROTA-006 2.c (#1599) drive: OSRM fine means Valhalla is never asked', async () => {
  reply = byEngine(() => Response.json(OSRM_ROUTE), () => Response.json(VALHALLA_TRIP));
  assertEquals((await call(body())).status, 200);
  assertEquals(sent.length, 1);
});

Deno.test('BR-ROTA-006 2.c (#1599) drive: both fail: 404 no_route if either said no path, otherwise 502', async () => {
  reply = byEngine(OSRM_NO_ROUTE, () => Response.json({ error_code: 442 }, { status: 400 }));
  let r = await call(body());
  assertEquals([r.status, r.json], [404, { error: 'no_route' }]);
  reply = byEngine(OSRM_NO_ROUTE, () => new Response('down', { status: 503 }));
  r = await call(body());
  assertEquals([r.status, r.json], [404, { error: 'no_route' }]);
  reply = byEngine(() => new Response('down', { status: 503 }), () => Response.json({ error_code: 442 }, { status: 400 }));
  r = await call(body());
  assertEquals([r.status, r.json], [404, { error: 'no_route' }]);
  reply = byEngine(() => new Response('down', { status: 503 }), () => new Response('down', { status: 503 }));
  r = await call(body());
  assertEquals([r.status, r.json], [502, { error: 'provider_failed' }]);
});

Deno.test('BR-ROTA-006 2.c (#1599) bike keeps the bicycle costing and no second engine; walk never reaches Valhalla', async () => {
  reply = () => Response.json(VALHALLA_TRIP);
  await call(body({ travel_mode: 'bike' }));
  assertEquals(sent.length, 1);
  assertEquals(sent[0].body?.costing, 'bicycle');
  reply = OSRM_NO_ROUTE;
  const r = await call(body({ travel_mode: 'walk' }));
  assertEquals(r.status, 404);
  assertEquals(sent.length, 1);
});
