// Edge Function: route-path (#1343, #1354, epic #1322)
//
// The path from where the person is to the next stop of a route she follows, on foot, by bicycle or
// by car (#1354: the way she answers in the app decides the mode, not the route label). Born as
// `walking-route` in #1343 and renamed when it started serving cars, so the name would not lie. The
// app cannot hold the Google key (its bundle is public), so it calls here with the session JWT and
// this function asks Google Routes `computeRoutes`. The interface is fixed by #1354 and written in
// `docs/contracts/edge-functions.md`, section `route-path`.
//
// POST { origin: { lat, lng }, destination: { lat, lng }, travel_mode: 'walk' | 'bike' | 'drive' }
//   200 { polyline, distance_m, duration_s }   polyline: Google encoded polyline, precision 5
//   400 { error: 'invalid_request' }            body out of shape, or a coordinate out of range
//   400 { error: 'too_far' }                    origin and destination past the mode's maxStraightLineM
//   401 { error: 'unauthorized' }               no user behind the token (our machine keys included)
//   404 { error: 'no_route' }                   Google answered without a route
//   429 { error: 'rate_limited' }               past RATE_LIMIT_CONFIG['route-path'] for the account
//   502 { error: 'provider_failed' }            secret missing, Google down, refused or out of shape
//
// SKU: every request stays in Compute Routes Essentials. Only basic features go out: no waypoints,
// no modifiers, no extra computations. WALK and BICYCLE send no routingPreference (Google refuses it
// for them). DRIVE sends routingPreference TRAFFIC_UNAWARE, written out instead of left to the
// default so a future default never moves the bill. Read 2026-11-30:
// - https://developers.google.com/maps/documentation/routes/reference/rest/v2/RoutingPreference:
//   ROUTING_PREFERENCE_UNSPECIFIED "No routing preference specified. Default to TRAFFIC_UNAWARE.";
//   TRAFFIC_UNAWARE "Computes routes without taking live traffic conditions into consideration."
// - https://developers.google.com/maps/documentation/routes/reference/rest/v2/TopLevel/computeRoutes:
//   routingPreference "You can specify this option only when the travelMode is DRIVE or TWO_WHEELER,
//   otherwise the request fails."
// - https://developers.google.com/maps/billing-and-pricing/sku-details/routes: Pro is "Set
//   routingPreference to TRAFFIC_AWARE or TRAFFIC_AWARE_OPTIMAL", 11 to 25 waypoints,
//   optimizeWaypointOrder, location modifiers; Enterprise is two-wheeled routing (TWO_WHEELER, the
//   motorized one, not BICYCLE), tolls, traffic on polylines, large vehicles.
// No live traffic, then, and no arrival time shown: the app draws a line, never navigation
// (BR-MAPA-005).
//
// The key `GOOGLE_ROUTES_KEY` lives only in the Edge Function secrets and is read per request. A
// position is personal data: no coordinate and no user id reach the log, only status and outcome.
//
// The limit is the in-memory one of `_shared/rate-limiter.ts`, per isolate: a ceiling against a
// runaway client, not an exact quota.
//
// Deploy: npx supabase functions deploy route-path (verify_jwt stays on).

import { corsHeaders } from '../_shared/cors.ts';
import { isOwnMachineKey } from '../_shared/auth-middleware.ts';
import { checkRateLimit, RATE_LIMIT_CONFIG } from '../_shared/rate-limiter.ts';
import { createAdminClient } from '../_shared/supabase-client.ts';

const FUNCTION_NAME = 'route-path';

const ROUTES_URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';
const ROUTES_FIELD_MASK = 'routes.polyline.encodedPolyline,routes.distanceMeters,routes.duration';

/** Google has this long to answer before the call counts as a provider failure. */
const PROVIDER_TIMEOUT_MS = 8_000;

/**
 * What each mode asks of Google (#1354). `maxStraightLineM` is the straight-line ceiling between
 * origin and destination: past it the request is not a way to the next stop. Only DRIVE carries a
 * routingPreference, and only the Essentials one (see the header).
 */
const TRAVEL_MODES = {
  walk: { googleMode: 'WALK', maxStraightLineM: 30_000 },
  bike: { googleMode: 'BICYCLE', maxStraightLineM: 30_000 },
  drive: { googleMode: 'DRIVE', maxStraightLineM: 200_000, routingPreference: 'TRAFFIC_UNAWARE' },
} as const satisfies Record<string, { googleMode: string; maxStraightLineM: number; routingPreference?: string }>;
type TravelMode = keyof typeof TRAVEL_MODES;

interface Point {
  lat: number;
  lng: number;
}

interface RouteRequest {
  origin: Point;
  destination: Point;
  travelMode: TravelMode;
}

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

function parseBody(body: unknown): RouteRequest | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const raw = body as Record<string, unknown>;
  const origin = parsePoint(raw.origin);
  const destination = parsePoint(raw.destination);
  const mode = raw.travel_mode;
  if (!origin || !destination) return null;
  if (typeof mode !== 'string' || !Object.hasOwn(TRAVEL_MODES, mode)) return null;
  return { origin, destination, travelMode: mode as TravelMode };
}

/** Haversine distance in meters. */
function straightLineMeters(a: Point, b: Point): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const latLng = (p: Point) => ({ location: { latLng: { latitude: p.lat, longitude: p.lng } } });

type ProviderAnswer =
  | { kind: 'route'; polyline: string; distanceM: number; durationS: number }
  | { kind: 'no_route' }
  | { kind: 'failed'; reason: string };

/**
 * Reads the first route. proto3 JSON leaves out a zero, so a missing `distanceMeters` or `duration`
 * is 0; a present one out of shape is a provider failure, never a guess.
 */
function readRoutes(data: unknown): ProviderAnswer {
  const routes = (data && typeof data === 'object') ? (data as { routes?: unknown }).routes : undefined;
  if (routes === undefined || (Array.isArray(routes) && routes.length === 0)) return { kind: 'no_route' };
  if (!Array.isArray(routes)) return { kind: 'failed', reason: 'routes_not_array' };

  const route = routes[0] as { polyline?: { encodedPolyline?: unknown }; distanceMeters?: unknown; duration?: unknown };
  const polyline = route?.polyline?.encodedPolyline;
  if (typeof polyline !== 'string' || polyline.length === 0) return { kind: 'failed', reason: 'no_polyline' };

  const distance = route.distanceMeters ?? 0;
  if (typeof distance !== 'number' || !Number.isFinite(distance) || distance < 0) {
    return { kind: 'failed', reason: 'bad_distance' };
  }

  const duration = route.duration ?? '0s';
  const seconds = typeof duration === 'string' ? /^(\d+(?:\.\d+)?)s$/.exec(duration) : null;
  if (!seconds) return { kind: 'failed', reason: 'bad_duration' };

  return { kind: 'route', polyline, distanceM: Math.round(distance), durationS: Math.round(Number(seconds[1])) };
}

/** The computeRoutes body: origin, destination, the mode and, for DRIVE only, TRAFFIC_UNAWARE. */
function googleBody(request: RouteRequest): Record<string, unknown> {
  const mode: { googleMode: string; routingPreference?: string } = TRAVEL_MODES[request.travelMode];
  return {
    origin: latLng(request.origin),
    destination: latLng(request.destination),
    travelMode: mode.googleMode,
    ...(mode.routingPreference ? { routingPreference: mode.routingPreference } : {}),
  };
}

async function askGoogle(request: RouteRequest, apiKey: string): Promise<ProviderAnswer> {
  let response: Response;
  try {
    response = await fetch(ROUTES_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': ROUTES_FIELD_MASK,
      },
      body: JSON.stringify(googleBody(request)),
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
  } catch (e) {
    return { kind: 'failed', reason: e instanceof Error && e.name === 'TimeoutError' ? 'timeout' : 'network' };
  }

  if (!response.ok) {
    await response.body?.cancel();
    return { kind: 'failed', reason: `http_${response.status}` };
  }
  const data = await response.json().catch(() => null);
  if (data === null) return { kind: 'failed', reason: 'not_json' };
  return readRoutes(data);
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
  if (token && !isOwnMachineKey(token)) {
    const { data, error } = await createAdminClient().auth.getUser(token);
    userId = error ? null : data.user?.id ?? null;
  }
  if (!userId) return done(401, { error: 'unauthorized' }, 'unauthorized');

  // Keyed by the account getUser just verified, never by the decoded token or the IP.
  const limit = RATE_LIMIT_CONFIG[FUNCTION_NAME];
  if (!checkRateLimit(req, FUNCTION_NAME, limit.maxRequests, limit.windowSeconds, userId).allowed) {
    return done(429, { error: 'rate_limited' }, 'rate_limited');
  }

  const request = parseBody(await req.json().catch(() => null));
  if (!request) return done(400, { error: 'invalid_request' }, 'invalid_request');
  if (straightLineMeters(request.origin, request.destination) > TRAVEL_MODES[request.travelMode].maxStraightLineM) {
    return done(400, { error: 'too_far' }, `too_far mode=${request.travelMode}`);
  }

  const apiKey = Deno.env.get('GOOGLE_ROUTES_KEY') ?? '';
  if (!apiKey) return done(502, { error: 'provider_failed' }, 'missing_secret');

  const answer = await askGoogle(request, apiKey);
  if (answer.kind === 'no_route') return done(404, { error: 'no_route' }, `no_route mode=${request.travelMode}`);
  if (answer.kind === 'failed') {
    return done(502, { error: 'provider_failed' }, `provider_failed reason=${answer.reason}`);
  }
  return done(
    200,
    { polyline: answer.polyline, distance_m: answer.distanceM, duration_s: answer.durationS },
    `ok mode=${request.travelMode}`,
  );
});
