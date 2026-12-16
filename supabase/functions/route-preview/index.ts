// Edge Function: route-preview (#1417, epic #1411)
//
// The path through the streets between the stops of a route being written in the partner portal.
// Same providers as the CMS route editor (`lib/services/route-service.ts` `previewRoute`,
// `lib/services/routing/OSRMService.ts`, `ValhallaService.ts`), ported here because Deno does not
// import from the Next app: `walk` through OSRM, `bike` through Valhalla with the `bicycle` costing,
// `drive` through OSRM first and, when OSRM finds no path or fails, a second try on Valhalla with the
// `auto` costing (#1599: OSRM's public data lacks some islands' roads and anchors the stops hundreds of
// kilometres away). Never Google: the line is stored with the route, and the Google Maps Platform
// terms forbid keeping Routes API content (see `docs/contracts/edge-functions.md`, `route-preview`).
// The interface is fixed by #1417 and written in that contract section.
//
// POST { waypoints: [{ lat, lng }, ...], travel_mode: 'walk' | 'bike' | 'drive' }
//   200 { polyline, distance_m, duration_s }   polyline: encoded polyline, precision 5, every stop in order
//   400 { error: 'invalid_request' }            body out of shape, a coordinate out of range, fewer
//                                               than 2 or more than MAX_WAYPOINTS points
//   401 { error: 'unauthorized' }               no user behind the token (our machine keys without the view header)
//   404 { error: 'no_route' }                   the provider found no path, or a stop is off the network
//   429 { error: 'rate_limited' }               past RATE_LIMIT_CONFIG['route-preview'] for the account
//   502 { error: 'provider_failed' }            provider down, refused, timed out or out of shape
//
// Providers, read 2026-12-02:
// - OSRM http://project-osrm.org/docs/v5.24.0/api/: errors come with HTTP 400 and a `code`;
//   `NoRoute` "No route found." and `NoSegment` "could not snap to street segment" are a missing
//   path, anything else is a failure. `geometries=polyline` is precision 5, what we answer as is.
// - Valhalla https://valhalla.github.io/valhalla/api/route/api-reference/: each leg `shape` is
//   precision 6, so it is decoded and the joined line encoded again at 5. Errors are
//   `{ error_code, error }`; 170, 171, 442 and 443 are a missing path.
//
// Who calls: the partner portal, with the user's session JWT (the user from `auth.getUser`; the header below is ignored
// on that path). #1433 (BR-B2B-062 item 4.b): the CMS server, for the admin's "Ver como o parceiro", calls with one
// of our own machine keys and `x-tuggi-view-as: <owner uuid>` (`_shared/view-as.ts`), the owner it resolved from its
// signed view session; the limit then counts against that account, as for the owner. A machine key without a valid
// header is no one: 401.
//
// A position is personal data: no coordinate and no user id reach the log, only status, outcome,
// mode and the number of points. The limit is the in-memory one of `_shared/rate-limiter.ts`, per
// isolate: a ceiling against a runaway client, not an exact quota.
//
// Deploy: npx supabase functions deploy route-preview --no-verify-jwt (#1433: the gateway would refuse the CMS's
// server key; the code checks the user's JWT itself with `auth.getUser`).

import { corsHeaders } from '../_shared/cors.ts';
import { isOwnMachineKey } from '../_shared/auth-middleware.ts';
import { VIEW_AS_HEADER, viewAsUserId } from '../_shared/view-as.ts';
import { checkRateLimit, RATE_LIMIT_CONFIG } from '../_shared/rate-limiter.ts';
import { createAdminClient } from '../_shared/supabase-client.ts';

const FUNCTION_NAME = 'route-preview';

/**
 * Points per call. No product rule sets it; OSRM takes far more in one request, and Valhalla's
 * community instance ten, so fifty is at most six Valhalla calls inside one request.
 */
const MAX_WAYPOINTS = 50;

/** Each provider call has this long to answer before it counts as a provider failure. */
const PROVIDER_TIMEOUT_MS = 8_000;

/**
 * OSRM snaps a point to the nearest road however far it is (a point at sea came back on a road
 * 690 km away, 2026-12-02). Past this distance the stop is off the network: no route, never a line
 * to somewhere else.
 */
const MAX_SNAP_M = 2_000;

/**
 * The usage policies of the public servers ask for a User-Agent that names the application
 * (OSRM `wiki/Api-usage-policy`, FOSSGIS `routing.openstreetmap.de/about.html`, read 2026-12-02).
 */
const USER_AGENT = 'Tuggi-route-preview/1 (+https://tuggi.app)';

/** Valhalla's community instance refuses more than ten locations (error 150); longer lists go in chunks. */
const VALHALLA_MAX_LOCATIONS = 10;

/** Valhalla answers these when the path does not exist, not when it failed. */
const VALHALLA_NO_ROUTE = new Set([170, 171, 442, 443]);

/** The same defaults as the CMS services; the secrets of the same names override them. */
const OSRM_DEFAULT_URL = 'https://router.project-osrm.org';
const OSRM_FOOT_DEFAULT_URL = 'https://routing.openstreetmap.de/routed-foot';
const VALHALLA_DEFAULT_URL = 'https://valhalla1.openstreetmap.de';

const TRAVEL_MODES = ['walk', 'bike', 'drive'] as const;
type TravelMode = (typeof TRAVEL_MODES)[number];

interface Point {
  lat: number;
  lng: number;
}

interface PreviewRequest {
  waypoints: Point[];
  travelMode: TravelMode;
}

type ProviderAnswer =
  | { kind: 'route'; polyline: string; distanceM: number; durationS: number }
  | { kind: 'no_route' }
  | { kind: 'failed'; reason: string };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });

function parsePoint(value: unknown): Point | null {
  if (!value || typeof value !== 'object') return null;
  const { lat, lng } = value as Record<string, unknown>;
  if (typeof lat !== 'number' || typeof lng !== 'number') return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

function parseBody(body: unknown): PreviewRequest | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const raw = body as Record<string, unknown>;
  const mode = raw.travel_mode;
  if (typeof mode !== 'string' || !(TRAVEL_MODES as readonly string[]).includes(mode)) return null;
  if (!Array.isArray(raw.waypoints)) return null;
  if (raw.waypoints.length < 2 || raw.waypoints.length > MAX_WAYPOINTS) return null;
  const waypoints: Point[] = [];
  for (const value of raw.waypoints) {
    const point = parsePoint(value);
    if (!point) return null;
    waypoints.push(point);
  }
  return { waypoints, travelMode: mode as TravelMode };
}

/** Google's encoded polyline algorithm, the format both providers speak. */
function decodePolyline(encoded: string, precision: number): Point[] | null {
  const factor = 10 ** precision;
  const points: Point[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  const next = (): number | null => {
    let shift = 0;
    let result = 0;
    let byte: number;
    do {
      if (index >= encoded.length) return null;
      byte = encoded.charCodeAt(index++) - 63;
      if (byte < 0 || byte > 63) return null;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (index < encoded.length) {
    const dLat = next();
    const dLng = next();
    if (dLat === null || dLng === null) return null;
    lat += dLat;
    lng += dLng;
    points.push({ lat: lat / factor, lng: lng / factor });
  }
  return points;
}

function encodePolyline(points: Point[], precision: number): string {
  const factor = 10 ** precision;
  let out = '';
  let lastLat = 0;
  let lastLng = 0;
  const push = (delta: number) => {
    let value = delta < 0 ? ~(delta << 1) : delta << 1;
    while (value >= 0x20) {
      out += String.fromCharCode((0x20 | (value & 0x1f)) + 63);
      value >>= 5;
    }
    out += String.fromCharCode(value + 63);
  };
  for (const point of points) {
    const lat = Math.round(point.lat * factor);
    const lng = Math.round(point.lng * factor);
    push(lat - lastLat);
    push(lng - lastLng);
    lastLat = lat;
    lastLng = lng;
  }
  return out;
}

const isMeasure = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** One provider call: the parsed JSON body whatever the status, or why there is none. */
async function call(url: string, init: RequestInit): Promise<{ status: number; data: unknown } | { reason: string }> {
  let response: Response;
  try {
    const headers = new Headers(init.headers);
    headers.set('User-Agent', USER_AGENT);
    response = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) });
  } catch (e) {
    return { reason: e instanceof Error && e.name === 'TimeoutError' ? 'timeout' : 'network' };
  }
  const data = await response.json().catch(() => null);
  if (data === null || typeof data !== 'object') return { reason: `http_${response.status}_not_json` };
  return { status: response.status, data };
}

/** OSRM's `code` in the log, kept to letters so the provider never writes into it. */
const codeForLog = (code: unknown) => (typeof code === 'string' ? code.replace(/[^A-Za-z]/g, '').slice(0, 24) : 'none');

async function askOsrm(base: string, waypoints: Point[]): Promise<ProviderAnswer> {
  // OSRM reads "lng,lat". The FOSSGIS host picks the profile by its path, so `driving` is right there too.
  const coordinates = waypoints.map((p) => `${p.lng},${p.lat}`).join(';');
  const answer = await call(`${base}/route/v1/driving/${coordinates}?overview=full&geometries=polyline`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  if ('reason' in answer) return { kind: 'failed', reason: `osrm_${answer.reason}` };

  const data = answer.data as { code?: unknown; routes?: unknown; waypoints?: unknown };
  if (data.code === 'NoRoute' || data.code === 'NoSegment') return { kind: 'no_route' };
  if (answer.status !== 200 || data.code !== 'Ok') {
    return { kind: 'failed', reason: `osrm_http_${answer.status}_${codeForLog(data.code)}` };
  }
  if (!Array.isArray(data.routes)) return { kind: 'failed', reason: 'osrm_routes_not_array' };
  if (data.routes.length === 0) return { kind: 'no_route' };

  if (Array.isArray(data.waypoints)) {
    const far = data.waypoints.some((w) => isMeasure((w as { distance?: unknown })?.distance) && (w as { distance: number }).distance > MAX_SNAP_M);
    if (far) return { kind: 'no_route' };
  }

  const route = data.routes[0] as { geometry?: unknown; distance?: unknown; duration?: unknown };
  if (typeof route?.geometry !== 'string' || route.geometry.length === 0) return { kind: 'failed', reason: 'osrm_no_geometry' };
  if (!decodePolyline(route.geometry, 5)) return { kind: 'failed', reason: 'osrm_bad_geometry' };
  if (!isMeasure(route.distance) || !isMeasure(route.duration)) return { kind: 'failed', reason: 'osrm_bad_measure' };
  return { kind: 'route', polyline: route.geometry, distanceM: Math.round(route.distance), durationS: Math.round(route.duration) };
}

interface Leg {
  points: Point[];
  distanceM: number;
  durationS: number;
}

async function askValhallaChunk(base: string, waypoints: Point[], costing: 'bicycle' | 'auto'): Promise<{ kind: 'leg'; leg: Leg } | Exclude<ProviderAnswer, { kind: 'route' }>> {
  const answer = await call(`${base}/route`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      locations: waypoints.map((p) => ({ lat: p.lat, lon: p.lng, type: 'break' })),
      costing,
      directions_options: { units: 'kilometers' },
    }),
  });
  if ('reason' in answer) return { kind: 'failed', reason: `valhalla_${answer.reason}` };

  const data = answer.data as { error_code?: unknown; trip?: unknown };
  if (typeof data.error_code === 'number' && VALHALLA_NO_ROUTE.has(data.error_code)) return { kind: 'no_route' };
  if (answer.status !== 200) {
    const code = typeof data.error_code === 'number' ? data.error_code : 'none';
    return { kind: 'failed', reason: `valhalla_http_${answer.status}_${code}` };
  }

  const trip = data.trip as { legs?: unknown; summary?: { length?: unknown; time?: unknown } } | undefined;
  if (!trip || !Array.isArray(trip.legs) || trip.legs.length === 0) return { kind: 'failed', reason: 'valhalla_no_legs' };
  const points: Point[] = [];
  for (const leg of trip.legs as Array<{ shape?: unknown }>) {
    if (typeof leg?.shape !== 'string') return { kind: 'failed', reason: 'valhalla_no_shape' };
    const decoded = decodePolyline(leg.shape, 6);
    if (!decoded) return { kind: 'failed', reason: 'valhalla_bad_shape' };
    // Consecutive legs repeat the stop they share.
    points.push(...(points.length ? decoded.slice(1) : decoded));
  }
  if (points.length < 2) return { kind: 'failed', reason: 'valhalla_no_shape' };
  const length = trip.summary?.length;
  const time = trip.summary?.time;
  if (!isMeasure(length) || !isMeasure(time)) return { kind: 'failed', reason: 'valhalla_bad_measure' };
  // `length` comes in the unit asked for, kilometres; `time` in seconds.
  return { kind: 'leg', leg: { points, distanceM: length * 1000, durationS: time } };
}

/** Chunks of ten that overlap by one stop, so the legs join without a gap; one line at precision 5. */
async function askValhalla(base: string, waypoints: Point[], costing: 'bicycle' | 'auto'): Promise<ProviderAnswer> {
  const points: Point[] = [];
  let distanceM = 0;
  let durationS = 0;
  for (let start = 0; start < waypoints.length - 1; start += VALHALLA_MAX_LOCATIONS - 1) {
    const chunk = waypoints.slice(start, start + VALHALLA_MAX_LOCATIONS);
    const answer = await askValhallaChunk(base, chunk, costing);
    if (answer.kind !== 'leg') return answer;
    points.push(...(points.length ? answer.leg.points.slice(1) : answer.leg.points));
    distanceM += answer.leg.distanceM;
    durationS += answer.leg.durationS;
  }
  return { kind: 'route', polyline: encodePolyline(points, 5), distanceM: Math.round(distanceM), durationS: Math.round(durationS) };
}

/** The answer plus which engine drew it, so the log can say so without a coordinate. */
interface Asked {
  answer: ProviderAnswer;
  fallback: boolean;
}

async function askProvider(request: PreviewRequest): Promise<Asked> {
  const env = (name: string, fallback: string) => (Deno.env.get(name) || fallback).replace(/\/+$/, '');
  const valhalla = env('VALHALLA_API_URL', VALHALLA_DEFAULT_URL);
  switch (request.travelMode) {
    case 'drive': {
      const osrm = await askOsrm(env('OSRM_API_URL', OSRM_DEFAULT_URL), request.waypoints);
      if (osrm.kind === 'route') return { answer: osrm, fallback: false };
      // BR-ROTA-006 item 2.c: the second try stays on our engines, never Google.
      const second = await askValhalla(valhalla, request.waypoints, 'auto');
      if (second.kind === 'route') return { answer: second, fallback: true };
      // Both failed: no_route if either engine said the path does not exist, otherwise failed.
      const noRoute = osrm.kind === 'no_route' || second.kind === 'no_route';
      return { answer: noRoute ? { kind: 'no_route' } : second, fallback: true };
    }
    case 'walk':
      return { answer: await askOsrm(env('OSRM_FOOT_API_URL', OSRM_FOOT_DEFAULT_URL), request.waypoints), fallback: false };
    case 'bike':
      return { answer: await askValhalla(valhalla, request.waypoints, 'bicycle'), fallback: false };
  }
}

function done(status: number, body: unknown, outcome: string): Response {
  console.log(`[${FUNCTION_NAME}] status=${status} outcome=${outcome}`);
  return json(status, body);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return done(405, { error: 'method_not_allowed' }, 'method_not_allowed');

  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
  let userId: string | null = null;
  if (token && isOwnMachineKey(token)) {
    userId = viewAsUserId(req.headers.get(VIEW_AS_HEADER));
  } else if (token) {
    const { data, error } = await createAdminClient().auth.getUser(token);
    // Only the partner portal calls this, and it never runs on a guest session: an anonymous
    // account would let anyone with the publishable key spend our share of the public routers.
    userId = error || data.user?.is_anonymous ? null : data.user?.id ?? null;
  }
  if (!userId) return done(401, { error: 'unauthorized' }, 'unauthorized');

  // Keyed by the account getUser just verified, never by the decoded token or the IP.
  const limit = RATE_LIMIT_CONFIG[FUNCTION_NAME];
  if (!checkRateLimit(req, FUNCTION_NAME, limit.maxRequests, limit.windowSeconds, userId).allowed) {
    return done(429, { error: 'rate_limited' }, 'rate_limited');
  }

  const request = parseBody(await req.json().catch(() => null));
  if (!request) return done(400, { error: 'invalid_request' }, 'invalid_request');

  const where = `mode=${request.travelMode} points=${request.waypoints.length}`;
  const { answer, fallback } = await askProvider(request);
  const engine = fallback ? ' engine=route_valhalla_fallback' : '';
  if (answer.kind === 'no_route') return done(404, { error: 'no_route' }, `no_route ${where}${engine}`);
  if (answer.kind === 'failed') return done(502, { error: 'provider_failed' }, `provider_failed reason=${answer.reason} ${where}${engine}`);
  return done(200, { polyline: answer.polyline, distance_m: answer.distanceM, duration_s: answer.durationS }, `${fallback ? 'route_valhalla_fallback' : 'ok'} ${where}`);
});
