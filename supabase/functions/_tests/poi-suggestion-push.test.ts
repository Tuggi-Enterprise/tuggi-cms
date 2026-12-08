/**
 * #1336: the author's push after a curator decided a suggestion for a POI,
 * `_shared/poi-suggestion-push.ts` and the `/poi-suggestion` path of `firebase-push-notification`.
 * BR-ROTA-010 item 6. Copy: `docs/design/copy/sugerir-melhoria-poi-2026-11.md`, "Push ao autor";
 * contract `docs/contracts/notificacoes.md` §22.
 *
 * The module gets a fake client (rows by table), a fake `drive` (the campaign bundle) and a fake
 * `send`. The texts are the campaign's; the ones below are test fixtures.
 *
 * Run (in supabase/functions): deno test --allow-all --no-check --import-map=_tests/import_map.json \
 *   _tests/poi-suggestion-push.test.ts
 */
import { assert, assertEquals } from './assert.ts';
import { loadHandler, request } from './harness.ts';
import { type DriveRpc, PUSH_KINDS } from '../_shared/push-gate.ts';
import { bundleAnswer, bundleOf, CAMPAIGN_ID, forms } from './fakes/campaign-bundle.ts';
import type { RouteRevisionDb, RouteRevisionQuery } from '../_shared/route-revision-push.ts';
import {
  poiSuggestionDeeplink,
  poiSuggestionPiece,
  type PoiSuggestionDeps,
  runPoiSuggestionPush,
} from '../_shared/poi-suggestion-push.ts';

const SUGGESTION = '11111111-2222-4333-8444-555555555555';
const POI = '22222222-3333-4444-8555-666666666666';
const AUTHOR = '33333333-4444-4555-8666-777777777777';

type Answer = { data: unknown; error: { code?: string } | null };

interface Rows {
  suggestion: Record<string, unknown> | null;
  poiName: string | null;
  language: unknown;
  failing?: string;
  insertError?: string;
}

function fakeDb(rows: Rows, reads: string[], inserts: Array<Record<string, unknown>>): RouteRevisionDb {
  const query = (schema: string, table: string): RouteRevisionQuery => {
    let inserting = false;
    const answer = (): Answer => {
      if (inserting) return rows.insertError ? { data: null, error: { code: rows.insertError } } : { data: null, error: null };
      reads.push(`${schema}.${table}`);
      if (rows.failing === table) return { data: null, error: { code: '57014' } };
      if (table === 'poi_suggestions') return { data: rows.suggestion, error: null };
      if (table === 'attractions') return { data: rows.poiName === null ? null : { name: rows.poiName }, error: null };
      if (table === 'profiles') return { data: { language: rows.language }, error: null };
      return { data: null, error: { code: 'unexpected' } };
    };
    const q: RouteRevisionQuery = {
      select: () => q,
      insert: (values) => (inserting = true, reads.push(`insert ${schema}.${table}`), inserts.push(values), q),
      eq: () => q,
      neq: () => q,
      limit: () => q,
      maybeSingle: () => Promise.resolve(answer()),
      then: (ok, ko) => Promise.resolve(answer()).then(ok, ko),
    };
    return q;
  };
  return { schema: (schema) => ({ from: (table) => query(schema, table) }) };
}

function rowsOf(status: string, kind: string, over: Partial<Rows> = {}): Rows {
  return {
    suggestion: { id: SUGGESTION, status, kind, attraction_id: POI, author_user_id: AUTHOR },
    poiName: 'Mirante do Pontal',
    language: 'pt-BR',
    ...over,
  };
}

const TEXTS = {
  approved_text: { pt: forms('Seu texto foi aprovado', 'Quem abrir {{name}} no Tuggi agora lê o seu texto.') },
  approved_photo: { pt: forms('Sua foto foi aprovada', '{{name}} agora mostra a sua foto.') },
  approved_facts: { pt: forms('Sua sugestão foi aprovada', 'Quem abrir {{name}} vê o que você marcou.') },
  rejected: { pt: forms('Sua sugestão não entrou desta vez', 'Abra para ver o que a equipe disse sobre {{name}}.') },
};

function run(rows: Rows, bundle: Answer = bundleAnswer(bundleOf('poi_suggestion', TEXTS))) {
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
  const deps: PoiSuggestionDeps = {
    db: fakeDb(rows, reads, inserts),
    drive,
    send: (body) => (sends.push(body), Promise.resolve({ status: 200, body: { success: true, gate: { sent: 1 } } })),
    log: (line) => logs.push(line),
  };
  return { deps, sends, logs, reads, inserts };
}

const notification = (body: Record<string, unknown>) =>
  body.notification as { title: string; body: string; data: Record<string, string> };

Deno.test('BR-ROTA-010 item 6 (#1336): an approval goes to the author with the variant of its kind, and opens the POI', async () => {
  for (const [kind, variant, title] of [
    ['text', 'approved_text', 'Seu texto foi aprovado'],
    ['photo', 'approved_photo', 'Sua foto foi aprovada'],
    ['attributes', 'approved_facts', 'Sua sugestão foi aprovada'],
  ] as const) {
    const { deps, sends, reads } = run(rowsOf('approved', kind));
    assertEquals(await runPoiSuggestionPush(deps, SUGGESTION), 'sent');
    assert(reads.includes('rpc:push_campaign_bundle {"p_push_kind":"poi_suggestion"}'), reads.join('\n'));
    assertEquals(sends.length, 1);
    assertEquals(sends[0].userIds, [AUTHOR]);
    assertEquals(sends[0].push_kind, 'poi_suggestion');
    assertEquals(sends[0].campaign, { campaign_id: CAMPAIGN_ID, variant, language: 'pt' });
    const n = notification(sends[0]);
    assertEquals(n.title, title);
    assertEquals(n.data, { type: 'poi_suggestion_approved', deeplink: `tuggi://poi?id=${POI}` });
  }
});

Deno.test('BR-ROTA-010 item 6 (#1336): the refusal is generic, never carries the reason, and opens the suggestion', async () => {
  const rows = rowsOf('rejected', 'text');
  (rows.suggestion as Record<string, unknown>).reason = 'Tem preço no texto e fala de promoção.';
  const { deps, sends, logs } = run(rows);
  assertEquals(await runPoiSuggestionPush(deps, SUGGESTION), 'sent');
  const n = notification(sends[0]);
  assertEquals(n.body, 'Abra para ver o que a equipe disse sobre Mirante do Pontal.');
  assertEquals(n.data, { type: 'poi_suggestion_rejected', deeplink: `tuggi://my-suggestions?suggestion_id=${SUGGESTION}` });
  assert(!JSON.stringify(sends[0]).includes('preço'), 'the reason went into the push');
  for (const line of logs) assert(!line.includes(AUTHOR) && !line.includes('Mirante'), line);
});

Deno.test('#1336: a pending, cancelled or superseded suggestion sends nothing, and an unknown id is not_found', async () => {
  for (const status of ['pending', 'cancelled', 'superseded']) {
    const { deps, sends } = run(rowsOf(status, 'text'));
    assertEquals(await runPoiSuggestionPush(deps, SUGGESTION), 'not_decided');
    assertEquals(sends.length, 0);
  }
  const missing = run(rowsOf('approved', 'text', { suggestion: null }));
  assertEquals(await runPoiSuggestionPush(missing.deps, SUGGESTION), 'not_found');
  const failing = run(rowsOf('approved', 'text', { failing: 'poi_suggestions' }));
  assertEquals(await runPoiSuggestionPush(failing.deps, SUGGESTION), 'read_failed');
  assertEquals(missing.sends.length + failing.sends.length, 0);
});

Deno.test('BR-COMUNICACAO-019 3.o.6 (#1336): campaign switched off writes the Correio row, no push; no campaign row writes nothing', async () => {
  const off = run(rowsOf('approved', 'photo'), bundleAnswer(bundleOf('poi_suggestion', TEXTS, { is_active: false })));
  assertEquals(await runPoiSuggestionPush(off.deps, SUGGESTION), 'campaign_off');
  assertEquals(off.sends.length, 0);
  assertEquals(off.inserts.length, 1);
  assertEquals(off.inserts[0].type, 'poi_suggestion_approved');
  assertEquals(off.inserts[0].deeplink, `tuggi://poi?id=${POI}`);
  assertEquals(off.inserts[0].delivery_error, 'CAMPAIGN_OFF');

  // Before the `data` adds the campaign row, the bundle is null: logged, nothing written, nothing sent.
  const none = run(rowsOf('approved', 'photo'), bundleAnswer(null));
  const outcome = await runPoiSuggestionPush(none.deps, SUGGESTION);
  assert(outcome === 'unknown_kind' || outcome === 'bundle_unreadable', outcome);
  assertEquals(none.sends.length + none.inserts.length, 0);
});

Deno.test('#1336: the pieces and the links', () => {
  assertEquals(poiSuggestionPiece('approved', 'attributes'), 'approved_facts');
  assertEquals(poiSuggestionPiece('rejected', 'photo'), 'rejected');
  assertEquals(poiSuggestionDeeplink('approved', POI, SUGGESTION), `tuggi://poi?id=${POI}`);
});

Deno.test('BR-ROTA-010 item 6, BR-COMUNICACAO-019 3.o.7 (#1336): a push the author asked for, consent only, Correio row always', () => {
  assertEquals(PUSH_KINDS.poi_suggestion, { requested: true, inboxAlways: true });
});

Deno.test('#1336: /poi-suggestion refuses an id out of the uuid format before any read', async () => {
  const handler = await loadHandler('firebase-push-notification');
  const req = request({ suggestionId: 'nope' });
  const res = await handler(
    new Request('http://edge.test/firebase-push-notification/poi-suggestion', {
      method: 'POST',
      headers: { authorization: 'Bearer test-service-role-key', 'content-type': 'application/json' },
      body: await req.text(),
    }),
  );
  assertEquals(res.status, 400);
  assertEquals(await res.json(), { error: 'invalid_suggestion_id' });
});

Deno.test('BR-ROTA-010 item 10.c (#1495): a route suggestion closed without promotion sends nothing and writes no Correio row', async () => {
  for (const kind of ['text', 'photo', 'category']) {
    const { deps, sends, inserts } = run(rowsOf('closed', kind));
    assertEquals(await runPoiSuggestionPush(deps, SUGGESTION), 'not_decided');
    assertEquals([sends.length, inserts.length], [0, 0], kind);
  }
});

Deno.test('BR-ROTA-010 item 4.d (#1495, notificacoes §22): an approved category has no variant yet, answers no_copy and sends nothing; a refused one is the generic refusal', async () => {
  const approved = run(rowsOf('approved', 'category'));
  assertEquals(await runPoiSuggestionPush(approved.deps, SUGGESTION), 'no_copy');
  assertEquals([approved.sends.length, approved.inserts.length], [0, 0]);
  assert(!approved.reads.some((r) => r.startsWith('rpc:push_campaign_bundle')), 'the campaign is not even read');
  assertEquals(poiSuggestionPiece('approved', 'category'), null);

  const refused = run(rowsOf('rejected', 'category'));
  assertEquals(await runPoiSuggestionPush(refused.deps, SUGGESTION), 'sent');
  assertEquals(notification(refused.sends[0]).data.type, 'poi_suggestion_rejected');
});

// ── #1496: the name suggested from the list of places of the portal ──────────

Deno.test('BR-ROTA-010 items 6 and 11.b (#1496): an approved name without the approved_name variant answers no_copy, sends nothing and writes no Correio row', async () => {
  const { deps, sends, inserts, logs } = run(rowsOf('approved', 'name'));
  assertEquals(await runPoiSuggestionPush(deps, SUGGESTION), 'no_copy');
  assertEquals([sends.length, inserts.length], [0, 0]);
  assert(logs.some((l) => l.includes('no_copy')), logs.join('\n'));
  assertEquals(poiSuggestionPiece('approved', 'name'), 'approved_name');
});

Deno.test('BR-ROTA-010 item 6 (#1496): with approved_name in the campaign, an approved name goes out with that variant, never another kind\'s', async () => {
  const texts = { ...TEXTS, approved_name: { pt: forms('Seu nome foi aprovado', '{{name}} agora aparece com o nome que você enviou.') } };
  const { deps, sends } = run(rowsOf('approved', 'name'), bundleAnswer(bundleOf('poi_suggestion', texts)));
  assertEquals(await runPoiSuggestionPush(deps, SUGGESTION), 'sent');
  assertEquals(sends[0].campaign, { campaign_id: CAMPAIGN_ID, variant: 'approved_name', language: 'pt' });
  assertEquals(notification(sends[0]).data, { type: 'poi_suggestion_approved', deeplink: `tuggi://poi?id=${POI}` });
});

Deno.test('BR-ROTA-010 items 6 and 11.b (#1496): a refused name is the generic refusal, as the app\'s', async () => {
  const { deps, sends } = run(rowsOf('rejected', 'name'));
  assertEquals(await runPoiSuggestionPush(deps, SUGGESTION), 'sent');
  assertEquals(sends[0].campaign, { campaign_id: CAMPAIGN_ID, variant: 'rejected', language: 'pt' });
});
