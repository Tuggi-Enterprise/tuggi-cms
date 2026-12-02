/**
 * #1120: the author's push after a curator decided a version, `_shared/route-revision-push.ts` and
 * the `/route-revision` path of `firebase-push-notification`. BR-ROTA-006 item 3. Copy:
 * `docs/design/copy/diario-estado-erro-e-push-2026-11.md` §6; contract `docs/contracts/notificacoes.md` §17.
 *
 * The module gets a fake client (rows by table), a fake `drive` (the campaign bundle, epic #1312,
 * #1316) and a fake `send`. The texts are the campaign's; the ones below are test fixtures. The
 * handler test proves the path refuses a bad id before any read.
 */
import { assert, assertEquals } from './assert.ts';
import { loadHandler, request } from './harness.ts';
import { type DriveRpc, PUSH_KINDS } from '../_shared/push-gate.ts';
import { bundleAnswer, bundleOf, CAMPAIGN_ID, forms } from './fakes/campaign-bundle.ts';
import {
  ROUTE_NAME_MAX,
  type RouteRevisionDb,
  type RouteRevisionDeps,
  type RouteRevisionQuery,
  routeNameForPush,
  routeRevisionDeeplink,
  runRouteRevisionPush,
} from '../_shared/route-revision-push.ts';

const REVISION = '11111111-2222-4333-8444-555555555555';
const OLDER = '66666666-2222-4333-8444-555555555555';
const ROUTE = '22222222-3333-4444-8555-666666666666';
const AUTHOR = '33333333-4444-4555-8666-777777777777';
const NAME_40 = 'Mirantes e praias escondidas de Búzios R';

type Answer = { data: unknown; error: { code?: string } | null };

interface Rows {
  revision: Record<string, unknown> | null;
  route: Record<string, unknown> | null;
  /** Other approved versions of the route. */
  approvedBefore: Array<{ id: string }>;
  language: unknown;
  /** A table whose read answers this error. */
  failing?: string;
  /** The code the Correio insert answers. */
  insertError?: string;
}

function fakeDb(rows: Rows, reads: string[], inserts: Array<Record<string, unknown>> = []): RouteRevisionDb {
  const query = (schema: string, table: string): RouteRevisionQuery => {
    const filters: Array<[string, string, unknown]> = [];
    let inserting = false;
    const answer = (): Answer => {
      if (inserting) return rows.insertError ? { data: null, error: { code: rows.insertError } } : { data: null, error: null };
      reads.push(`${schema}.${table} ${JSON.stringify(filters)}`);
      if (rows.failing === table) return { data: null, error: { code: '57014' } };
      if (table === 'custom_route_revisions') {
        const byId = filters.find(([op, col]) => op === 'eq' && col === 'id');
        return { data: byId ? rows.revision : rows.approvedBefore, error: null };
      }
      if (table === 'custom_routes') return { data: rows.route, error: null };
      if (table === 'profiles') return { data: { language: rows.language }, error: null };
      return { data: null, error: { code: 'unexpected' } };
    };
    const q: RouteRevisionQuery = {
      select: () => q,
      insert: (values) => (inserting = true, reads.push(`insert ${schema}.${table}`), inserts.push(values), q),
      eq: (col, value) => (filters.push(['eq', col, value]), q),
      neq: (col, value) => (filters.push(['neq', col, value]), q),
      limit: () => q,
      maybeSingle: () => Promise.resolve(answer()),
      then: (ok, ko) => Promise.resolve(answer()).then(ok, ko),
    };
    return q;
  };
  return { schema: (schema) => ({ from: (table) => query(schema, table) }) };
}

function rowsOf(over: Partial<Rows> = {}): Rows {
  return {
    revision: { id: REVISION, route_id: ROUTE, state: 'approved', name: 'Orla de Búzios' },
    route: { id: ROUTE, owner_user_id: AUTHOR, live_revision_id: REVISION },
    approvedBefore: [],
    language: 'pt-BR',
    ...over,
  };
}

const TEXTS = {
  approved: {
    pt: forms('Seu roteiro foi aprovado', '“{{name}}” já está no ar, com uma imagem pronta para compartilhar.'),
    en: forms('Your route was approved', '“{{name}}” is live.'),
  },
  approved_edit: { de: forms('Deine Änderung ist freigegeben', '„{{name}}“ ist online.'), en: forms('Your edit was approved', '“{{name}}” is live.') },
  rejected: { fr: forms('Ton itinéraire est à revoir', 'Ouvre «\u00a0{{name}}\u00a0» pour voir quoi changer et le renvoyer.'), en: forms('Your route needs changes', 'Open “{{name}}”.') },
  rejected_edit: { en: forms('Your edit needs changes', '“{{name}}” stays as it was.') },
};

function gateAnswer(outcome: string, status = 200) {
  return { status, body: { success: true, gate: { [outcome]: 1 } } };
}

function run(
  rows: Rows,
  reply: () => Promise<{ status: number; body: unknown }> = async () => gateAnswer('sent'),
  bundle: Answer = bundleAnswer(bundleOf('route_revision', TEXTS)),
) {
  const sends: Array<Record<string, unknown>> = [];
  const logs: string[] = [];
  const reads: string[] = [];
  const inserts: Array<Record<string, unknown>> = [];
  const drive: DriveRpc = {
    rpc: (fn, args) => {
      reads.push(`rpc:${fn} ${JSON.stringify(args)}`);
      return Promise.resolve(fn === 'push_campaign_bundle' ? bundle : { data: null, error: { code: 'unexpected' } });
    },
  };
  const deps: RouteRevisionDeps = {
    db: fakeDb(rows, reads, inserts),
    drive,
    send: async (body) => {
      sends.push(body);
      return await reply();
    },
    log: (line) => logs.push(line),
  };
  return { deps, sends, logs, reads, inserts };
}

const notification = (body: Record<string, unknown>) =>
  body.notification as { title: string; body: string; data: Record<string, string> };

// ---- the campaign (epic #1312, #1316) ----

Deno.test('BR-ROTA-006 item 3 (#1316): the text is the campaign variant of the decision, with {{name}}, and the send names the campaign', async () => {
  const { deps, sends, reads } = run(rowsOf());
  assertEquals(await runRouteRevisionPush(deps, REVISION), 'sent');
  assert(reads.includes('rpc:push_campaign_bundle {"p_push_kind":"route_revision"}'), reads.join('\n'));
  assertEquals(sends[0].campaign, { campaign_id: CAMPAIGN_ID, variant: 'approved', language: 'pt' });
});

Deno.test('#1316: a missing variant or an unreadable campaign writes nothing and sends nothing', async () => {
  const noVariant = run(rowsOf(), undefined, bundleAnswer(bundleOf('route_revision', { rejected: TEXTS.rejected })));
  assertEquals(await runRouteRevisionPush(noVariant.deps, REVISION), 'no_text');
  const unreadable = run(rowsOf(), undefined, { data: null, error: { code: '57014' } });
  assertEquals(await runRouteRevisionPush(unreadable.deps, REVISION), 'bundle_unreadable');
  assertEquals(noVariant.sends.length + unreadable.sends.length + noVariant.inserts.length + unreadable.inserts.length, 0);
  assert(noVariant.logs.some((l) => l === '[push-campaign] route_revision not sent: no_text'), noVariant.logs.join('\n'));
});

Deno.test('BR-COMUNICACAO-019 12.j, 3.o.6 (#1316): switched off takes only the push; the Correio row is written as send writes it, marked CAMPAIGN_OFF', async () => {
  const off = run(rowsOf(), undefined, bundleAnswer(bundleOf('route_revision', TEXTS, { is_active: false })));
  assertEquals(await runRouteRevisionPush(off.deps, REVISION), 'campaign_off');
  assertEquals(off.sends.length, 0);
  assertEquals(off.inserts.length, 1);
  const { delivery_failed_at, ...row } = off.inserts[0];
  const deeplink = `tuggi://route?id=${ROUTE}&share=1`;
  assertEquals(row, {
    user_id: AUTHOR,
    type: 'route_revision_approved',
    title: 'Seu roteiro foi aprovado',
    body: '“Orla de Búzios” já está no ar, com uma imagem pronta para compartilhar.',
    data: { type: 'route_revision_approved', deeplink },
    deeplink,
    delivery_error: 'CAMPAIGN_OFF',
  });
  assert(!Number.isNaN(Date.parse(String(delivery_failed_at))), 'delivery_failed_at is a timestamp');
  assert(off.reads.includes('insert drive.user_notifications'), off.reads.join('\n'));
  assert(off.logs.includes('[push-campaign] route_revision not sent: campaign_off'), off.logs.join('\n'));
  for (const line of off.logs) assert(!line.includes(AUTHOR) && !line.includes('Orla'), line);
  // The same row the on path writes: send persists type, title, body, data and deeplink of the push.
  const on = run(rowsOf());
  assertEquals(await runRouteRevisionPush(on.deps, REVISION), 'sent');
  const pushed = notification(on.sends[0]);
  assertEquals([row.type, row.title, row.body, row.data], [pushed.data.type, pushed.title, pushed.body, pushed.data]);
  assertEquals(on.inserts.length, 0, 'with the campaign on, send writes the row, not this module');
});

Deno.test('#1316: switched off and the Correio row refused is inbox_failed, logged with the code only', async () => {
  const off = run(rowsOf({ insertError: '57014' }), undefined, bundleAnswer(bundleOf('route_revision', TEXTS, { is_active: false })));
  assertEquals(await runRouteRevisionPush(off.deps, REVISION), 'inbox_failed');
  assertEquals(off.sends.length, 0);
  assert(off.logs.includes('[route-revision-push] inbox failed: code=57014'), off.logs.join('\n'));
});

Deno.test('§6: the name is cut at 40 characters with the ellipsis, and a short one is kept', () => {
  assertEquals(routeNameForPush('  Orla  '), 'Orla');
  assertEquals(routeNameForPush(NAME_40), NAME_40);
  const long = routeNameForPush(`${NAME_40} e arredores`);
  // The space before the cut is trimmed, so a cut on a word break comes out one shorter.
  assertEquals(long, 'Mirantes e praias escondidas de Búzios…');
  assert([...long].length <= ROUTE_NAME_MAX, long);
  // An emoji at the cut is never split into half a surrogate pair.
  const emoji = routeNameForPush('🌊'.repeat(50));
  assertEquals([...emoji].length, ROUTE_NAME_MAX);
  assert(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(emoji), 'no lone surrogate');
});

Deno.test('BR-ROTA-006 item 3, BR-COMUNICACAO-019 3.o (#1123, #1316): a push the author asked for, consent only, Correio row always', () => {
  assertEquals(PUSH_KINDS.route_revision, { requested: true, inboxAlways: true });
});

// ---- who, what, where ----

Deno.test('BR-ROTA-006 item 3: an approved first version goes to the author, approved piece, opens the route', async () => {
  const { deps, sends } = run(rowsOf());
  assertEquals(await runRouteRevisionPush(deps, REVISION), 'sent');
  assertEquals(sends.length, 1);
  assertEquals(sends[0].type, 'user');
  assertEquals(sends[0].userIds, [AUTHOR]);
  assertEquals(sends[0].push_kind, 'route_revision');
  assert(!('localized' in sends[0]), 'the language of one person is already known');
  const n = notification(sends[0]);
  assertEquals(n.title, 'Seu roteiro foi aprovado');
  assertEquals(n.body, '“Orla de Búzios” já está no ar, com uma imagem pronta para compartilhar.');
  assertEquals(n.data, { type: 'route_revision_approved', deeplink: `tuggi://route?id=${ROUTE}&share=1` });
});

Deno.test('#1220: approved opens the route with share=1 (the author art); rejected keeps the author routes', () => {
  assertEquals(routeRevisionDeeplink('approved', ROUTE), `tuggi://route?id=${ROUTE}&share=1`);
  assertEquals(routeRevisionDeeplink('rejected', ROUTE), `tuggi://my-routes?route_id=${ROUTE}`);
  // The id is encoded, so nothing in it can add a parameter of its own.
  assertEquals(routeRevisionDeeplink('approved', 'a&share=0'), 'tuggi://route?id=a%26share%3D0&share=1');
});

Deno.test('BR-ROTA-006 items 3 and 10: an approved edit (another version approved before) reads approved_edit', async () => {
  const { deps, sends, reads } = run(rowsOf({ approvedBefore: [{ id: OLDER }], language: 'de-AT' }));
  assertEquals(await runRouteRevisionPush(deps, REVISION), 'sent');
  const n = notification(sends[0]);
  assertEquals(n.title, 'Deine Änderung ist freigegeben');
  assertEquals(n.data.type, 'route_revision_approved');
  assert(reads.some((r) => r.includes('["neq","id","' + REVISION + '"]') && r.includes('["eq","state","approved"]')), reads.join('\n'));
});

Deno.test('BR-ROTA-006 item 3: a refused first version reads rejected, never the reason, and opens the author routes', async () => {
  const reason = 'Tire o telefone da anotação 3.';
  const { deps, sends } = run(rowsOf({
    revision: { id: REVISION, route_id: ROUTE, state: 'rejected', name: 'Orla', reason },
    route: { id: ROUTE, owner_user_id: AUTHOR, live_revision_id: null },
    language: 'fr',
  }));
  assertEquals(await runRouteRevisionPush(deps, REVISION), 'sent');
  assertEquals(sends[0].userIds, [AUTHOR]);
  const n = notification(sends[0]);
  assertEquals(n.title, 'Ton itinéraire est à revoir');
  assertEquals(n.body, 'Ouvre « Orla » pour voir quoi changer et le renvoyer.');
  assertEquals(n.data, { type: 'route_revision_rejected', deeplink: `tuggi://my-routes?route_id=${ROUTE}` });
  assert(!JSON.stringify(sends[0]).includes(reason), 'the reason stays in the app');
});

Deno.test('BR-ROTA-006 items 3 and 10: a refused edit (a version on the air) reads rejected_edit; outside the six reads English', async () => {
  const { deps, sends } = run(rowsOf({
    revision: { id: REVISION, route_id: ROUTE, state: 'rejected', name: 'Orla' },
    route: { id: ROUTE, owner_user_id: AUTHOR, live_revision_id: OLDER },
    language: 'zh-CN',
  }));
  assertEquals(await runRouteRevisionPush(deps, REVISION), 'sent');
  assertEquals(notification(sends[0]).title, 'Your edit needs changes');
});

Deno.test('BR-ROTA-006 item 3: a pending, cancelled or unknown version, or a route without author, sends nothing', async () => {
  for (const state of ['pending', 'cancelled']) {
    const { deps, sends } = run(rowsOf({ revision: { id: REVISION, route_id: ROUTE, state, name: 'Orla' } }));
    assertEquals(await runRouteRevisionPush(deps, REVISION), 'not_decided');
    assertEquals(sends.length, 0);
  }
  const unknown = run(rowsOf({ revision: null }));
  assertEquals(await runRouteRevisionPush(unknown.deps, REVISION), 'not_found');
  const cms = run(rowsOf({ route: { id: ROUTE, owner_user_id: null, live_revision_id: null } }));
  assertEquals(await runRouteRevisionPush(cms.deps, REVISION), 'no_author');
  assertEquals(unknown.sends.length + cms.sends.length, 0);
});

Deno.test('BR-ROTA-006 item 3: a failed send or read is an outcome, never a throw, and the log has no id, name or text', async () => {
  const cases: Array<[() => Promise<{ status: number; body: unknown }>, string]> = [
    [() => Promise.reject(new TypeError('network')), 'failed'],
    [async () => ({ status: 500, body: { error: 'x' } }), 'failed'],
    [async () => gateAnswer('denied'), 'denied'],
    [async () => gateAnswer('not_delivered'), 'not_delivered'],
  ];
  for (const [reply, expected] of cases) {
    const { deps, logs } = run(rowsOf({ revision: { id: REVISION, route_id: ROUTE, state: 'approved', name: 'Orla secreta' } }), reply);
    assertEquals(await runRouteRevisionPush(deps, REVISION), expected);
    for (const line of logs) {
      assert(!line.includes(AUTHOR) && !line.includes(ROUTE) && !line.includes(REVISION) && !line.includes('Orla'), line);
    }
  }
  const broken = run(rowsOf({ failing: 'custom_routes' }));
  assertEquals(await runRouteRevisionPush(broken.deps, REVISION), 'read_failed');
  assertEquals(broken.sends.length, 0);
  // A failed language read still sends, in English.
  const noLang = run(rowsOf({ failing: 'profiles' }));
  assertEquals(await runRouteRevisionPush(noLang.deps, REVISION), 'sent');
  assertEquals(notification(noLang.sends[0]).title, 'Your route was approved');
});

Deno.test('firebase-push-notification /route-revision: an id that is not a uuid is 400 before any read', async () => {
  const handler = await loadHandler('firebase-push-notification');
  const req = request({ revisionId: 'nope' });
  const res = await handler(
    new Request('http://edge.test/firebase-push-notification/route-revision', {
      method: 'POST',
      headers: { authorization: 'Bearer test-service-role-key', 'content-type': 'application/json' },
      body: await req.text(),
    }),
  );
  assertEquals(res.status, 400);
  assertEquals(await res.json(), { error: 'invalid_revision_id' });
});
