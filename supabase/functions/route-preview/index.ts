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
import { askProvider, MAX_WAYPOINTS, TRAVEL_MODES, type Point, type PreviewRequest, type TravelMode } from '../_shared/route-line.ts';

const FUNCTION_NAME = 'route-preview';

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
