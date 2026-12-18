/**
 * #1623: the hourly sweep of the routes whose events ended (BR-ROTA-006 item 2.i). The round is proven on fakes of the
 * database and of the engines: an engine that fails writes nothing (never a straight line), a mark that answers `false`
 * sends nothing, one that answers `true` sends once, and the push is the refusal's kind and Correio row. The handler is
 * proven only at the door: the machine key, nothing else.
 *
 * Run (in supabase/functions): ~/.deno/bin/deno test --allow-all --no-check \
 *   --import-map=_tests/import_map.json _tests/route-event-stops-sweep.test.ts
 */
import { assert, assertEquals } from './assert.ts';
import { loadHandler } from './harness.ts';
import {
  type EndedNotice,
  type NoticeOutcome,
  runRouteEventStopsSweep,
  STOPS_ENDED_TEXT,
  STOPS_ENDED_TYPE,
  stopsEndedSendBody,
  type SweepDeps,
} from '../_shared/route-event-stops-sweep.ts';
import type { ProviderAnswer } from '../_shared/route-line.ts';

const REV = '3c2a0000-1623-4623-8623-000000001623';
const ROUTE = '4d3b0000-1623-4623-8623-000000001623';
const OWNER = '5e4c0000-1623-4623-8623-000000001623';
const ENDED = '6f5d0000-1623-4623-8623-000000001623';

const redrawRow = (over: Record<string, unknown> = {}) => ({
  route_id: ROUTE, revision_id: REV, travel_mode: 'walk', skip_refs: [ENDED],
  stops: [{ ref: 'a', kind: 'poi', lat: -22.74, lng: -41.88 }, { ref: 'b', kind: 'event', lat: -22.75, lng: -41.89 }],
  ...over,
});
const noticeRow = { route_id: ROUTE, revision_id: REV, owner_user_id: OWNER, slug: 'x', name: 'Festivais', stops_valid_until: '2026-12-20T00:00:00Z' };
const ok = (data: unknown) => Promise.resolve({ data, error: null });
const refused = (code: string) => Promise.resolve({ data: null, error: { code } });
const ROUTE_ANSWER: ProviderAnswer = { kind: 'route', polyline: '_p~iF~ps|U_ulLnnqC_mqNvxq`@', distanceM: 1234.4, durationS: 1003.6 };

function fakeDeps(over: Partial<SweepDeps> = {}) {
  const lines: Array<Record<string, unknown>> = [];
  const marks: string[] = [];
  const sent: EndedNotice[] = [];
  const logs: string[] = [];
  const deps: SweepDeps = {
    listToRedraw: () => ok([]),
    setLine: (a) => { lines.push(a); return ok({}); },
    listNotices: () => ok([]),
    mark: (routeId, revisionId) => { marks.push(`${routeId}|${revisionId}`); return ok(true); },
    draw: () => Promise.resolve(ROUTE_ANSWER),
    notify: (n): Promise<NoticeOutcome> => { sent.push(n); return Promise.resolve('sent'); },
    log: (l) => logs.push(l),
    ...over,
  };
  return { deps, lines, marks, sent, logs };
}

Deno.test('BR-ROTA-006 2.i (#1623): the line is drawn again with the stops that stayed and stored on the live version', async () => {
  const f = fakeDeps({ listToRedraw: () => ok([redrawRow()]) });
  const { report, failed } = await runRouteEventStopsSweep(f.deps);
  assertEquals(failed, []);
  assertEquals(report.redraw.stored, 1);
  assertEquals(f.lines, [{ revisionId: REV, polyline: ROUTE_ANSWER.kind === 'route' ? ROUTE_ANSWER.polyline : '', distanceM: 1234, durationS: 1004, skipRefs: [ENDED] }]);
});

Deno.test('BR-ROTA-006 2.i (#1623): an engine that fails or finds no path writes nothing: the old line stays, never a straight one', async () => {
  for (const answer of [{ kind: 'failed', reason: 'timeout' }, { kind: 'no_route' }] as ProviderAnswer[]) {
    const f = fakeDeps({ listToRedraw: () => ok([redrawRow()]), draw: () => Promise.resolve(answer) });
    const { report } = await runRouteEventStopsSweep(f.deps);
    assertEquals(f.lines, [], answer.kind);
    assertEquals([report.redraw.stored, report.redraw.engine_failed], [0, 1]);
  }
});

Deno.test('BR-ROTA-006 2.i (#1623): a row out of shape never reaches the engine, and a refused write is counted, not hidden', async () => {
  let drawn = 0;
  const f = fakeDeps({
    listToRedraw: () => ok([redrawRow({ stops: [{ lat: 1, lng: 1 }] }), redrawRow({ travel_mode: 'drive' }), redrawRow({ skip_refs: [] }), redrawRow({ stops: [{ lat: 99, lng: 1 }, { lat: 1, lng: 1 }] }), redrawRow()]),
    draw: () => { drawn += 1; return Promise.resolve(ROUTE_ANSWER); },
    setLine: () => refused('22023'),
  });
  const { report } = await runRouteEventStopsSweep(f.deps);
  assertEquals(drawn, 1);
  assertEquals([report.redraw.invalid, report.redraw.store_refused, report.redraw.stored], [4, 1, 0]);
});

Deno.test('BR-ROTA-006 2.i (#1623): a car route of the bank is drawn with the drive engine', async () => {
  const modes: string[] = [];
  const f = fakeDeps({
    listToRedraw: () => ok([redrawRow({ travel_mode: 'car' }), redrawRow({ travel_mode: 'bike' })]),
    draw: (_w, mode) => { modes.push(mode); return Promise.resolve(ROUTE_ANSWER); },
  });
  const { report } = await runRouteEventStopsSweep(f.deps);
  assertEquals(modes, ['drive', 'bike']);
  assertEquals(report.redraw.invalid, 0);
});

Deno.test('BR-ROTA-006 2.i (#1623): the mark comes before the send; false sends nothing, true sends once', async () => {
  const order: string[] = [];
  const f = fakeDeps({
    listNotices: () => ok([noticeRow, { ...noticeRow, route_id: ENDED }]),
    mark: (routeId) => { order.push('mark'); return ok(routeId === ROUTE); },
    notify: (n) => { order.push('send'); f.sent.push(n); return Promise.resolve('sent'); },
  });
  const { report } = await runRouteEventStopsSweep(f.deps);
  assertEquals(order, ['mark', 'send', 'mark']);
  assertEquals(f.sent, [{ routeId: ROUTE, ownerUserId: OWNER }]);
  assertEquals([report.notice.sent, report.notice.already_sent], [1, 1]);
});

Deno.test('BR-ROTA-006 2.i (#1623): a mark that fails sends nothing; a send that fails is counted and not repeated', async () => {
  const noSend = fakeDeps({ listNotices: () => ok([noticeRow]), mark: () => refused('TGW08') });
  const a = await runRouteEventStopsSweep(noSend.deps);
  assertEquals([noSend.sent, a.report.notice.mark_failed], [[], 1]);
  let calls = 0;
  const failing = fakeDeps({ listNotices: () => ok([noticeRow]), notify: () => { calls += 1; return Promise.resolve('failed'); } });
  const b = await runRouteEventStopsSweep(failing.deps);
  assertEquals([calls, b.report.notice.failed], [1, 1]);
});

Deno.test('#1623: a list that cannot be read fails the run but not the other job', async () => {
  const f = fakeDeps({ listToRedraw: () => refused('PGRST202'), listNotices: () => ok([noticeRow]) });
  const { report, failed } = await runRouteEventStopsSweep(f.deps);
  assertEquals(failed, ['redraw']);
  assertEquals(report.notice.sent, 1);
});

Deno.test('BR-ROTA-006 3 and 2.i (#1623): the notice goes to the author through the refusal kind, with the Correio and the deeplink to their routes, and no PII in the text', () => {
  const body = stopsEndedSendBody({ routeId: ROUTE, ownerUserId: OWNER }) as { type: string; userIds: string[]; push_kind: string; notification: { title: string; body: string; data: Record<string, string> } };
  assertEquals([body.type, body.userIds, body.push_kind], ['user', [OWNER], 'route_revision']);
  assertEquals(body.notification.data, { type: STOPS_ENDED_TYPE, deeplink: `tuggi://my-routes?route_id=${ROUTE}` });
  assert(body.notification.title === STOPS_ENDED_TEXT.title && !body.notification.body.includes(OWNER));
});

Deno.test('#1623: the handler answers only to the machine key', async () => {
  const handler = await loadHandler('route-event-stops-sweep');
  const call = (auth: string | null, method = 'POST') =>
    Promise.resolve(handler(new Request('http://edge.test/route-event-stops-sweep', { method, headers: auth ? { authorization: auth } : {}, body: method === 'POST' ? '{}' : undefined })));
  assertEquals((await call(null)).status, 401);
  assertEquals((await call('Bearer user-session-token')).status, 401);
  assertEquals((await call(null, 'GET')).status, 405);
});
