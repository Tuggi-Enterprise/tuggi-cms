/**
 * #1343, #1354: `route-path` (born `walking-route`), the path to the next stop on foot, by bicycle or
 * by car, through Google Routes with the key on the server. Pins the interface the app implements
 * against, key by key: the 200 with the three keys, the three modes and what each sends to Google,
 * the straight-line ceiling per mode, every error code, the limit of 30 per account per hour, and the
 * missing secret. Every request must stay in Compute Routes Essentials: no Pro routingPreference
 * (TRAFFIC_AWARE, TRAFFIC_AWARE_OPTIMAL) and never TWO_WHEELER (Enterprise). Google is faked: no
 * call leaves the process. The log is read back to prove that no coordinate and no user id reach it
 * (a position is personal data).
 *
 * Run (in supabase/functions): ~/.deno/bin/deno test --allow-all --no-check \
 *   --import-map=_tests/import_map.json _tests/route-path.test.ts
 */
import { assert, assertEquals } from './assert.ts';
import { loadHandler, scenario } from './harness.ts';
import { RATE_LIMIT_CONFIG } from '../_shared/rate-limiter.ts';

const handler = await loadHandler('route-path');

const ROUTES_URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';
const FIELD_MASK = 'routes.polyline.encodedPolyline,routes.distanceMeters,routes.duration';
const KEY = 'test-routes-key';
Deno.env.set('GOOGLE_ROUTES_KEY', KEY);

// Búzios: a stop about 1.2 km from the person.
const ORIGIN = { lat: -22.746911, lng: -41.881723 };
const STOP = { lat: -22.755047, lng: -41.889031 };
const POLYLINE = 'h`_iCp~h~FfAhBrCbE';
const ROUTE = { routes: [{ distanceMeters: 1234, duration: '1003s', polyline: { encodedPolyline: POLYLINE } }] };

interface Sent {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}
const sent: Sent[] = [];
let reply: () => Response | Promise<Response> = () => Response.json(ROUTE);

const fakeFetch = async (input: string | URL | Request, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input);
  sent.push({ url, headers: new Headers(init?.headers), body: JSON.parse(String(init?.body ?? '{}')) });
  return await reply();
};

const logs: string[] = [];
const LEVELS = ['log', 'warn', 'error', 'info', 'debug'] as const;

/**
 * Runs one request with this file's `fetch` and console capture, and puts the globals back after:
 * `deno test _tests/` runs every file in one process, and the other files rely on the harness stub.
 */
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
  return `00000000-0000-4000-8000-${String(userCounter).padStart(12, '0')}`;
}

/** A JWT-shaped token whose `sub` is the user: the limiter keys on it once the token is verified. */
const tokenOf = (sub: string) => `e30.${btoa(JSON.stringify({ sub }))}.sig`;

const body = (over: Record<string, unknown> = {}) => ({ origin: ORIGIN, destination: STOP, travel_mode: 'walk', ...over });

async function call(
  payload: unknown,
  opts: { user?: string | null; token?: string | null; method?: string; ip?: string } = {},
): Promise<{ status: number; json: Record<string, unknown> }> {
  sent.length = 0;
  const user = opts.user === undefined ? newUser() : opts.user;
  scenario.user = user ? { id: user, is_anonymous: false } : null;
  const token = opts.token === undefined ? tokenOf(user ?? 'nobody') : opts.token;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  if (opts.ip) headers['x-forwarded-for'] = opts.ip;
  const response = await withFakes(() => handler(new Request('http://edge.test/route-path', {
    method: opts.method ?? 'POST',
    headers,
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  })));
  return { status: response.status, json: await response.json() };
}

Deno.test('#1343 200: answers exactly polyline, distance_m and duration_s from the first route', async () => {
  reply = () => Response.json(ROUTE);
  const { status, json } = await call(body());
  assertEquals(status, 200);
  assertEquals(json, { polyline: POLYLINE, distance_m: 1234, duration_s: 1003 });
});

Deno.test('#1343 asks Google Routes computeRoutes with the server key, the field mask and WALK', async () => {
  reply = () => Response.json(ROUTE);
  await call(body());
  assertEquals(sent.length, 1);
  const [request] = sent;
  assertEquals(request.url, ROUTES_URL);
  assertEquals(request.headers.get('X-Goog-Api-Key'), KEY);
  assertEquals(request.headers.get('X-Goog-FieldMask'), FIELD_MASK);
  assertEquals(request.body, {
    origin: { location: { latLng: { latitude: ORIGIN.lat, longitude: ORIGIN.lng } } },
    destination: { location: { latLng: { latitude: STOP.lat, longitude: STOP.lng } } },
    travelMode: 'WALK',
  });
});

/** Every field that would move a request out of Compute Routes Essentials, or that it never needs. */
const NOT_ESSENTIALS = ['intermediates', 'optimizeWaypointOrder', 'routeModifiers', 'extraComputations', 'requestedReferenceRoutes'];
const PRO_PREFERENCES = ['TRAFFIC_AWARE', 'TRAFFIC_AWARE_OPTIMAL'];

for (const [mode, googleMode, preference] of [
  ['walk', 'WALK', undefined],
  ['bike', 'BICYCLE', undefined],
  ['drive', 'DRIVE', 'TRAFFIC_UNAWARE'],
] as const) {
  Deno.test(`#1354 ${mode} maps to ${googleMode}, routingPreference ${preference ?? 'absent'}, and stays in Essentials`, async () => {
    reply = () => Response.json(ROUTE);
    const { status, json } = await call(body({ travel_mode: mode }));
    assertEquals(status, 200);
    assertEquals(json, { polyline: POLYLINE, distance_m: 1234, duration_s: 1003 });
    assertEquals(sent.length, 1);
    const sentBody = sent[0].body;
    assertEquals(sentBody.travelMode, googleMode);
    assertEquals(sentBody.routingPreference, preference);
    assert(!PRO_PREFERENCES.includes(String(sentBody.routingPreference)), 'no Pro routingPreference');
    assert(!JSON.stringify(sentBody).includes('TWO_WHEELER'), 'never TWO_WHEELER');
    for (const field of NOT_ESSENTIALS) assert(!(field in sentBody), `${field} must not be sent`);
  });
}

Deno.test('#1354 drive sends exactly origin, destination, DRIVE and TRAFFIC_UNAWARE', async () => {
  reply = () => Response.json(ROUTE);
  await call(body({ travel_mode: 'drive' }));
  assertEquals(sent[0].body, {
    origin: { location: { latLng: { latitude: ORIGIN.lat, longitude: ORIGIN.lng } } },
    destination: { location: { latLng: { latitude: STOP.lat, longitude: STOP.lng } } },
    travelMode: 'DRIVE',
    routingPreference: 'TRAFFIC_UNAWARE',
  });
});

Deno.test('#1343 200: a zero distance or duration left out by proto3 JSON reads as 0', async () => {
  reply = () => Response.json({ routes: [{ polyline: { encodedPolyline: POLYLINE } }] });
  const { status, json } = await call(body());
  assertEquals(status, 200);
  assertEquals(json, { polyline: POLYLINE, distance_m: 0, duration_s: 0 });
});

Deno.test('#1343 400 invalid_request: body out of shape or coordinate out of range, and Google is not called', async () => {
  const bad: unknown[] = [
    'not json',
    [],
    {},
    body({ origin: undefined }),
    body({ destination: { lat: -22.7 } }),
    body({ origin: { lat: '-22.7', lng: -41.8 } }),
    body({ origin: { lat: 91, lng: -41.8 } }),
    body({ destination: { lat: -22.7, lng: 181 } }),
    body({ travel_mode: 'car' }),
    body({ travel_mode: 'DRIVE' }),
    body({ travel_mode: 'two_wheeler' }),
    body({ travel_mode: 'WALK' }),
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

// One degree of latitude is about 111.2 km on the haversine sphere: 0.2690 is about 29.9 km,
// 0.2706 about 30.1 km, 1.7980 about 199.9 km and 1.8000 about 200.1 km.
for (const [mode, under, past] of [
  ['walk', 0.2690, 0.2706],
  ['bike', 0.2690, 0.2706],
  ['drive', 1.7980, 1.8000],
] as const) {
  Deno.test(`#1354 400 too_far (${mode}): past the mode's ceiling is refused before Google, just under is asked`, async () => {
    reply = () => Response.json(ROUTE);
    const refused = await call(body({ travel_mode: mode, destination: { lat: ORIGIN.lat + past, lng: ORIGIN.lng } }));
    assertEquals(refused.status, 400);
    assertEquals(refused.json, { error: 'too_far' });
    assertEquals(sent.length, 0, 'no provider call');

    const asked = await call(body({ travel_mode: mode, destination: { lat: ORIGIN.lat + under, lng: ORIGIN.lng } }));
    assertEquals(asked.status, 200);
    assertEquals(sent.length, 1);
  });
}

Deno.test('#1354 400 too_far: a car distance on foot or by bike is refused, by car is asked', async () => {
  reply = () => Response.json(ROUTE);
  const fiftyKm = { lat: ORIGIN.lat + 0.45, lng: ORIGIN.lng };
  for (const mode of ['walk', 'bike']) {
    const { status, json } = await call(body({ travel_mode: mode, destination: fiftyKm }));
    assertEquals(status, 400, mode);
    assertEquals(json, { error: 'too_far' });
  }
  assertEquals((await call(body({ travel_mode: 'drive', destination: fiftyKm }))).status, 200);
});

Deno.test('#1343 401: no token, a token with no user, or our machine key', async () => {
  for (const opts of [{ token: null }, { user: null, token: 'not-a-session' }, { user: null, token: 'test-service-role-key' }]) {
    const { status, json } = await call(body(), opts);
    assertEquals(status, 401, JSON.stringify(opts));
    assertEquals(json, { error: 'unauthorized' });
    assertEquals(sent.length, 0, 'no provider call');
  }
});

Deno.test('#1343 404 no_route: Google answers no route, as {} or as an empty array', async () => {
  for (const answer of [{}, { routes: [] }]) {
    reply = () => Response.json(answer);
    const { status, json } = await call(body());
    assertEquals(status, 404, JSON.stringify(answer));
    assertEquals(json, { error: 'no_route' });
  }
});

Deno.test('#1343 502 provider_failed: Google refuses, is down, times out or answers out of shape', async () => {
  const failures: Array<() => Response | Promise<Response>> = [
    () => new Response('{"error":{"code":403}}', { status: 403 }),
    () => new Response('oops', { status: 500 }),
    () => Promise.reject(new TypeError('connection reset')),
    () => Promise.reject(new DOMException('timed out', 'TimeoutError')),
    () => new Response('<html>', { status: 200 }),
    () => Response.json({ routes: {} }),
    () => Response.json({ routes: [{ distanceMeters: 10, duration: '5s' }] }),
    () => Response.json({ routes: [{ distanceMeters: '10', duration: '5s', polyline: { encodedPolyline: POLYLINE } }] }),
    () => Response.json({ routes: [{ distanceMeters: 10, duration: 5, polyline: { encodedPolyline: POLYLINE } }] }),
  ];
  for (const failure of failures) {
    reply = failure;
    const { status, json } = await call(body());
    assertEquals(status, 502);
    assertEquals(json, { error: 'provider_failed' });
  }
});

Deno.test('#1343 502 provider_failed: the secret missing answers without calling Google and logs why', async () => {
  Deno.env.delete('GOOGLE_ROUTES_KEY');
  try {
    logs.length = 0;
    const { status, json } = await call(body());
    assertEquals(status, 502);
    assertEquals(json, { error: 'provider_failed' });
    assertEquals(sent.length, 0, 'no provider call');
    assert(logs.some((line) => line.includes('missing_secret')), 'the reason reaches the log');
  } finally {
    Deno.env.set('GOOGLE_ROUTES_KEY', KEY);
  }
});

Deno.test('#1343 429 rate_limited: 30 calls per account per hour, the 31st refused before Google, others untouched', async () => {
  assertEquals(RATE_LIMIT_CONFIG['route-path'], { maxRequests: 30, windowSeconds: 3600 });
  reply = () => Response.json(ROUTE);
  const user = newUser();
  for (let i = 0; i < 30; i += 1) assertEquals((await call(body(), { user })).status, 200, `call ${i + 1}`);

  const refused = await call(body(), { user });
  assertEquals(refused.status, 429);
  assertEquals(refused.json, { error: 'rate_limited' });
  assertEquals(sent.length, 0, 'no provider call');

  assertEquals((await call(body())).status, 200, 'another account is not counted');
});

Deno.test('#1343 429 rate_limited: the limit follows the verified account even when the token does not decode', async () => {
  reply = () => Response.json(ROUTE);
  const user = newUser();
  // A payload the limiter's own atob cannot read (base64url '-'), as GoTrue emits for accented metadata.
  const undecodable = 'e30.eyJzdWIiOi-x.sig';
  for (let i = 0; i < 30; i += 1) {
    assertEquals((await call(body(), { user, token: undecodable, ip: `10.0.0.${i}` })).status, 200, `call ${i + 1}`);
  }
  // A fresh forwarded IP on every call would reset an IP-keyed counter.
  const refused = await call(body(), { user, token: undecodable, ip: '10.0.1.1' });
  assertEquals(refused.status, 429);
  assertEquals(sent.length, 0, 'no provider call');
});

Deno.test('#1343 the log carries no coordinate and no user id', async () => {
  logs.length = 0;
  const user = newUser();
  reply = () => Response.json(ROUTE);
  await call(body(), { user });
  reply = () => Response.json({});
  await call(body(), { user });
  reply = () => new Response('x', { status: 500 });
  await call(body(), { user });
  await call(body({ destination: { lat: 10, lng: 10 } }), { user });
  reply = () => Response.json(ROUTE);
  await call(body({ travel_mode: 'drive' }), { user });

  assert(logs.length >= 5, 'every outcome is logged');
  const text = logs.join('\n');
  for (const secret of [user, String(ORIGIN.lat), String(ORIGIN.lng), String(STOP.lat), String(STOP.lng), '22.7', '41.8', KEY]) {
    assert(!text.includes(secret), `log leaked ${secret}`);
  }
});

Deno.test('#1343 only POST: another method is 405', async () => {
  const { status, json } = await call(undefined, { method: 'GET' });
  assertEquals(status, 405);
  assertEquals(json, { error: 'method_not_allowed' });
});
