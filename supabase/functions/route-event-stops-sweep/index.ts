/**
 * route-event-stops-sweep: the hourly pass that redraws the line of a route whose event ended and warns the author
 * of a route left with fewer than two active stops (BR-ROTA-006 item 2.i, #1623; contract `portal-roteiros.md` §18.7).
 *
 *   POST, any body, machine key only (pg_cron job, once an hour)
 *   -> 200 { redraw: {...counts}, notice: {...counts} }
 *   -> 500 with the same report when a list could not be read (`failed` names which)
 *   -> 401 any other caller, 405 any other method
 *
 * The work lives in `_shared/route-event-stops-sweep.ts`; this file authenticates and wires the service-role client, the
 * engines of `route-preview` (`_shared/route-line.ts`) and the in-process push sender (`_shared/push-send.ts`).
 * Deploy with `--no-verify-jwt`: the cron presents `ef_secret_key`, which is not a JWT.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { isOwnMachineKey } from '../_shared/auth-middleware.ts';
import { askProvider } from '../_shared/route-line.ts';
import {
  type EndedNotice,
  type NoticeOutcome,
  runRouteEventStopsSweep,
  stopsEndedSendBody,
} from '../_shared/route-event-stops-sweep.ts';
import { createPushSender } from '../_shared/push-send.ts';
import { singleGateOutcome } from '../_shared/push-gate.ts';
import { getSecretKey } from '../_shared/secret-key.ts';

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const bearer = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '';
  if (!isOwnMachineKey(bearer)) return json({ error: 'unauthorized' }, 401);

  const supabase = createClient((Deno.env.get('SUPABASE_URL') ?? '').trim(), getSecretKey().trim(), {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const core = supabase.schema('core');
  const { send } = createPushSender(supabase, crypto.randomUUID());

  const notify = async (notice: EndedNotice): Promise<NoticeOutcome> => {
    try {
      const answer = await send(stopsEndedSendBody(notice));
      const gate = singleGateOutcome(answer.body);
      if (answer.status >= 200 && answer.status < 300 && (gate === 'sent' || gate === 'denied' || gate === 'not_delivered')) return gate;
      console.error(`[route-event-stops-sweep] send failed: status=${answer.status} gate=${gate ?? 'none'}`);
    } catch (error) {
      console.error(`[route-event-stops-sweep] send failed: ${(error as Error)?.name ?? 'Error'}`);
    }
    return 'failed';
  };

  const { report, failed } = await runRouteEventStopsSweep({
    listToRedraw: (limit) => core.rpc('list_routes_to_redraw_v1', { p_limit: limit }),
    setLine: (a) =>
      core.rpc('set_route_line_v1', {
        p_revision_id: a.revisionId, p_polyline: a.polyline, p_distance_m: a.distanceM, p_duration_s: a.durationS, p_skip_refs: a.skipRefs,
      }),
    listNotices: (limit) => core.rpc('list_route_stops_ended_notices_v1', { p_limit: limit }),
    mark: (routeId, revisionId) => core.rpc('mark_route_stops_ended_notice_v1', { p_route_id: routeId, p_revision_id: revisionId }),
    draw: async (waypoints, travelMode) => (await askProvider({ waypoints, travelMode })).answer,
    notify,
    log: (line) => console.error(line),
  });
  // Counts only: no user id, route name or coordinate.
  console.log('[route-event-stops-sweep]', JSON.stringify(report), failed.length ? `failed=${failed.join(',')}` : '');
  return json({ ...report, failed }, failed.length ? 500 : 200);
});
