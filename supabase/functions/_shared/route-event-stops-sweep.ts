/**
 * route-event-stops-sweep: the hourly pass over the routes whose events ended (BR-ROTA-006 item 2.i, #1623; contract
 * `docs/contracts/portal-roteiros.md` section 18.7). Two jobs, each on the database's list:
 *
 *   1. LINE. `core.list_routes_to_redraw_v1` names the routes on the air whose line still passes through an ended
 *      event. The line is drawn again with the stops that stayed, by the same engines as `route-preview`
 *      (`_shared/route-line.ts`), and `core.set_route_line_v1` stores it on the live version: no new version, no
 *      approval. An engine that fails writes nothing and the route comes back on the next hour. A straight line is
 *      never stored: with no path there is no write.
 *   2. NOTICE. `core.list_route_stops_ended_notices_v1` names the authors whose route is left with fewer than two active
 *      stops. `core.mark_route_stops_ended_notice_v1` is called BEFORE the send: `true` sends, `false` means a previous
 *      run already did. At most once: a send that fails after the mark is not repeated, because repeating costs more
 *      than losing one push (the decision of `first-story-push`).
 *
 * Pure: no remote import and no `Deno` global, so `_tests/route-event-stops-sweep.test.ts` drives it. Logs carry counts
 * and error codes, never a user id, a route name or a coordinate.
 */
import { MAX_WAYPOINTS } from './route-line.ts';
import type { Point, ProviderAnswer, TravelMode } from './route-line.ts';

export const REDRAW_LIMIT = 50;
export const NOTICE_LIMIT = 100;

/** The bank's vocabulary (`core.custom_routes.travel_mode` CHECK: car, walk, bike) to the engine's; the portal maps the same way (`previewMode`). */
const ENGINE_MODE: Readonly<Record<string, TravelMode>> = { car: 'drive', walk: 'walk', bike: 'bike' };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Answer = { data: unknown; error: { code?: string } | null };

export type NoticeOutcome = 'sent' | 'denied' | 'not_delivered' | 'failed';

export interface SweepDeps {
  listToRedraw(limit: number): PromiseLike<Answer>;
  setLine(args: { revisionId: string; polyline: string; distanceM: number; durationS: number; skipRefs: string[] }): PromiseLike<Answer>;
  listNotices(limit: number): PromiseLike<Answer>;
  mark(routeId: string, revisionId: string): PromiseLike<Answer>;
  /** The engines of `route-preview`; never throws. */
  draw(waypoints: Point[], travelMode: TravelMode): Promise<ProviderAnswer>;
  /** The push and the Correio row of the author; never throws. */
  notify(notice: EndedNotice): Promise<NoticeOutcome>;
  log: (line: string) => void;
}

export interface EndedNotice {
  routeId: string;
  ownerUserId: string;
}

export interface SweepReport {
  redraw: { listed: number; stored: number; engine_failed: number; store_refused: number; invalid: number };
  notice: { listed: number; sent: number; denied: number; not_delivered: number; failed: number; already_sent: number; mark_failed: number; invalid: number };
}

const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);
const isCoordinate = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= max;

interface Redraw {
  revisionId: string;
  travelMode: TravelMode;
  skipRefs: string[];
  waypoints: Point[];
}

/** One row of `list_routes_to_redraw_v1`, or `null` when it is out of shape. */
function parseRedraw(row: unknown): Redraw | null {
  if (!row || typeof row !== 'object') return null;
  const r = row as Record<string, unknown>;
  if (!isUuid(r.revision_id) || typeof r.travel_mode !== 'string' || !Object.hasOwn(ENGINE_MODE, r.travel_mode)) return null;
  if (!Array.isArray(r.stops) || r.stops.length < 2 || r.stops.length > MAX_WAYPOINTS) return null;
  if (!Array.isArray(r.skip_refs) || r.skip_refs.length === 0 || !r.skip_refs.every(isUuid)) return null;
  const waypoints: Point[] = [];
  for (const s of r.stops) {
    const { lat, lng } = (s ?? {}) as Record<string, unknown>;
    if (!isCoordinate(lat, 90) || !isCoordinate(lng, 180)) return null;
    waypoints.push({ lat, lng });
  }
  return { revisionId: r.revision_id, travelMode: ENGINE_MODE[r.travel_mode], skipRefs: r.skip_refs as string[], waypoints };
}

async function redrawLines(deps: SweepDeps, report: SweepReport['redraw']): Promise<void> {
  const listed = await deps.listToRedraw(REDRAW_LIMIT);
  if (listed.error) {
    deps.log(`[route-event-stops-sweep] redraw list refused: code=${listed.error.code ?? 'unknown'}`);
    throw new SweepListError('redraw', listed.error.code ?? 'unknown');
  }
  const rows = Array.isArray(listed.data) ? listed.data : [];
  report.listed = rows.length;
  for (const row of rows) {
    const redraw = parseRedraw(row);
    if (!redraw) {
      report.invalid += 1;
      continue;
    }
    const drawn = await deps.draw(redraw.waypoints, redraw.travelMode);
    if (drawn.kind !== 'route') {
      // The old line stays and the route comes back next hour (item 2.i): never a straight line.
      report.engine_failed += 1;
      continue;
    }
    const stored = await deps.setLine({
      revisionId: redraw.revisionId, polyline: drawn.polyline, distanceM: Math.round(drawn.distanceM), durationS: Math.round(drawn.durationS), skipRefs: redraw.skipRefs,
    });
    if (stored.error) {
      deps.log(`[route-event-stops-sweep] line refused: code=${stored.error.code ?? 'unknown'}`);
      report.store_refused += 1;
    } else {
      report.stored += 1;
    }
  }
}

async function warnAuthors(deps: SweepDeps, report: SweepReport['notice']): Promise<void> {
  const listed = await deps.listNotices(NOTICE_LIMIT);
  if (listed.error) {
    deps.log(`[route-event-stops-sweep] notice list refused: code=${listed.error.code ?? 'unknown'}`);
    throw new SweepListError('notice', listed.error.code ?? 'unknown');
  }
  const rows = Array.isArray(listed.data) ? listed.data : [];
  report.listed = rows.length;
  for (const row of rows) {
    const r = (row ?? {}) as Record<string, unknown>;
    if (!isUuid(r.route_id) || !isUuid(r.revision_id) || !isUuid(r.owner_user_id)) {
      report.invalid += 1;
      continue;
    }
    // Mark first, send after: a failed mark sends nothing and the author stays on the list for the next hour.
    const marked = await deps.mark(r.route_id, r.revision_id);
    if (marked.error) {
      deps.log(`[route-event-stops-sweep] mark refused: code=${marked.error.code ?? 'unknown'}`);
      report.mark_failed += 1;
      continue;
    }
    if (marked.data !== true) {
      report.already_sent += 1;
      continue;
    }
    report[await deps.notify({ routeId: r.route_id, ownerUserId: r.owner_user_id })] += 1;
  }
}

export class SweepListError extends Error {
  constructor(readonly part: 'redraw' | 'notice', readonly code: string) {
    super(`${part} list ${code}`);
  }
}

/** One pass. The two jobs are independent: a list that fails does not stop the other, and the failure is reported. */
export async function runRouteEventStopsSweep(deps: SweepDeps): Promise<{ report: SweepReport; failed: Array<'redraw' | 'notice'> }> {
  const report: SweepReport = {
    redraw: { listed: 0, stored: 0, engine_failed: 0, store_refused: 0, invalid: 0 },
    notice: { listed: 0, sent: 0, denied: 0, not_delivered: 0, failed: 0, already_sent: 0, mark_failed: 0, invalid: 0 },
  };
  const failed: Array<'redraw' | 'notice'> = [];
  for (const [part, job] of [['redraw', () => redrawLines(deps, report.redraw)], ['notice', () => warnAuthors(deps, report.notice)]] as const) {
    try {
      await job();
    } catch (error) {
      if (!(error instanceof SweepListError)) deps.log(`[route-event-stops-sweep] ${part} threw: ${(error as Error)?.name ?? 'Error'}`);
      failed.push(part);
    }
  }
  return { report, failed };
}

// ── the text of the notice (provisional: the `copy` owns the final words) ─────────────────────

/** `data.type` of the notice; the app of the field does not know it and falls back to the Correio (`notificacoes.md`). */
export const STOPS_ENDED_TYPE = 'route_stops_ended';

/** PROVISIONAL TEXT, pt only: the `copy` replaces it (and, with the `data`, moves it to the push campaigns). */
export const STOPS_ENDED_TEXT = {
  title: 'Seu roteiro saiu da descoberta',
  body: 'Os eventos do seu roteiro terminaram, e ele ficou com menos de duas paradas. Edite e envie uma versão nova para voltar.',
} as const;

/** The one-person `/send` body of the notice: the same gate, kind and Correio row as the refusal of a version (`route_revision`). */
export function stopsEndedSendBody(notice: EndedNotice): Record<string, unknown> {
  return {
    type: 'user',
    userIds: [notice.ownerUserId],
    push_kind: 'route_revision',
    notification: {
      title: STOPS_ENDED_TEXT.title,
      body: STOPS_ENDED_TEXT.body,
      data: { type: STOPS_ENDED_TYPE, deeplink: `tuggi://my-routes?route_id=${encodeURIComponent(notice.routeId)}` },
    },
    priority: 'high',
    ttl: 86400,
  };
}
