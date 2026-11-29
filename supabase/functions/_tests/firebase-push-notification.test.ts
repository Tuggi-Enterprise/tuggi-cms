/**
 * #1052, BR-COMUNICACAO-022: a direct push nobody received is written on its inbox row, in
 * `drive.user_notifications.delivery_failed_at` and `delivery_error`, and writing it never takes
 * the send down. FCM and the OAuth exchange are faked through `fetch`; the database through the
 * supabase-js fake.
 *
 * Run: deno test --allow-env --allow-read --import-map=supabase/functions/_tests/import_map.json \
 *   supabase/functions/_tests/
 */
import { assert, assertEquals } from './assert.ts';
import { fetchBodies, fetchCalls, loadHandler, network, scenario } from './harness.ts';
import { routeRevisionSendBody } from '../_shared/route-revision-push.ts';
import { PUSH_KINDS } from '../_shared/push-gate.ts';
import { parsePushCampaignBundle } from '../_shared/push-campaign.ts';
import { bundleAnswer, bundleOf, CAMPAIGN_ID, forms } from './fakes/campaign-bundle.ts';

const USER = '55555555-5555-4555-8555-555555555555';
const INBOX_ID = '66666666-6666-4666-8666-666666666666';
const TOKENS = ['tok-aaaaaaaa-device-one', 'tok-bbbbbbbb-device-two'];

// A real RSA key, because the function signs its OAuth assertion with WebCrypto before `fetch`.
const keyPair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true,
  ['sign', 'verify'],
);
const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keyPair.privateKey));
Deno.env.set('FIREBASE_PRIVATE_KEY', btoa(String.fromCharCode(...pkcs8)));
Deno.env.set('FIREBASE_PROJECT_ID', 'tuggi-test');
Deno.env.set('FIREBASE_CLIENT_EMAIL', 'push@tuggi-test.iam.gserviceaccount.test');

const handler = await loadHandler('firebase-push-notification');

function fcmRefusal(errorCode: string): Response {
  return new Response(
    JSON.stringify({
      error: {
        code: 404,
        status: 'NOT_FOUND',
        message: 'Requested entity was not found.',
        details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode }],
      },
    }),
    { status: 404 },
  );
}

/** FCM answers the n-th send with `answers[n]`; the OAuth exchange always succeeds. */
function scriptFcm(answers: Array<() => Response>): void {
  let sent = 0;
  network.reply = (url) => {
    if (url.startsWith('https://oauth2.googleapis.com/')) {
      return new Response(JSON.stringify({ access_token: 'test-access-token' }), { status: 200 });
    }
    if (url.includes('fcm.googleapis.com')) return answers[sent++]();
    return new Response('{}', { status: 400 });
  };
}

function setDevices(tokens: string[]): void {
  scenario.tables = {
    fcm_tokens: tokens.map((fcm_token) => ({ user_id: USER, fcm_token })),
    profiles: [],
    user_notifications: (chain: string[]) => (chain.includes('insert') ? { id: INBOX_ID } : null),
  };
  scenario.rpcs = { push_allowed: { data: true, error: null } };
  scenario.tableErrors = {};
}

async function sendDirect(): Promise<{ status: number; body: Record<string, unknown> }> {
  scenario.calls.length = 0;
  scenario.writes.length = 0;
  fetchCalls.length = 0;
  const res = await handler(
    new Request('http://edge.test/functions/v1/firebase-push-notification/send', {
      method: 'POST',
      headers: { authorization: 'Bearer test-service-role-key', 'content-type': 'application/json' },
      body: JSON.stringify({
        type: 'user',
        userIds: [USER],
        notification: { title: 'Hoje em Búzios', body: 'Toque para ver.', data: { type: 'generic' } },
      }),
    }),
  );
  return { status: res.status, body: await res.json() };
}

function deliveryWrites(): Array<Record<string, unknown>> {
  return scenario.writes
    .filter((w) => w.table === 'user_notifications' && w.op === 'update')
    .map((w) => w.values as Record<string, unknown>);
}

Deno.test('BR-COMUNICACAO-022 (#1052): FCM refusing every token writes delivery_failed_at and the FCM codes, no token', async () => {
  setDevices(TOKENS);
  scriptFcm([() => fcmRefusal('UNREGISTERED'), () => fcmRefusal('QUOTA_EXCEEDED')]);

  const { status, body } = await sendDirect();

  assertEquals(status, 200);
  assertEquals((body.gate as Record<string, number>).not_delivered, 1);
  const writes = deliveryWrites();
  assertEquals(writes.length, 1);
  assertEquals(writes[0].delivery_error, 'QUOTA_EXCEEDED,UNREGISTERED');
  assert(!Number.isNaN(Date.parse(String(writes[0].delivery_failed_at))), 'delivery_failed_at is a timestamp');
  for (const token of TOKENS) {
    assert(!JSON.stringify(writes).includes(token.slice(0, 8)), 'no token reaches the row');
  }
});

Deno.test('BR-COMUNICACAO-022 (#1052): one device accepted means received, nothing is written', async () => {
  setDevices(TOKENS);
  scriptFcm([() => new Response('{"name":"projects/x/messages/1"}', { status: 200 }), () => fcmRefusal('UNREGISTERED')]);

  const { status, body } = await sendDirect();

  assertEquals(status, 200);
  assertEquals((body.gate as Record<string, number>).sent, 1);
  assertEquals(deliveryWrites(), []);
});

Deno.test('BR-COMUNICACAO-022 (#1052): no active device is the gate not_delivered too, written as NO_ACTIVE_TOKEN', async () => {
  setDevices([]);
  scriptFcm([]);

  const { status, body } = await sendDirect();

  assertEquals(status, 200);
  assertEquals((body.gate as Record<string, number>).not_delivered, 1);
  assertEquals(deliveryWrites().map((w) => w.delivery_error), ['NO_ACTIVE_TOKEN']);
  assertEquals(fetchCalls.filter((u) => u.includes('fcm.googleapis.com')), []);
});

Deno.test('BR-COMUNICACAO-022 (#1052): a failed write is logged and the send still answers its tally', async () => {
  setDevices(TOKENS);
  scenario.tableErrors = {
    user_notifications: (chain) => (chain.includes('update') ? { code: 'PGRST204' } : null),
  };
  scriptFcm([() => fcmRefusal('UNREGISTERED'), () => fcmRefusal('UNREGISTERED')]);

  const logged: string[] = [];
  const realError = console.error;
  console.error = (...args: unknown[]) => logged.push(args.map(String).join(' '));
  let result: { status: number; body: Record<string, unknown> };
  try {
    result = await sendDirect();
  } finally {
    console.error = realError;
  }

  assertEquals(result.status, 200);
  assertEquals(result.body.success, true);
  assertEquals((result.body.gate as Record<string, number>).not_delivered, 1);
  assertEquals(deliveryWrites().length, 1);
  const line = logged.find((l) => l.includes('delivery failure not recorded'));
  assert(line, 'the failed write is logged');
  assert(line.includes('PGRST204') && !line.includes(USER) && !line.includes(TOKENS[0].slice(0, 8)), line);
});

/**
 * #1123, BR-COMUNICACAO-019 3.o (operator, 2026-11-08): the route revision row reaches the Correio
 * with push on or off; the push itself still needs the gate's yes. One row per call, never two.
 */
const ROUTE = '77777777-7777-4777-8777-777777777777';
const ROUTE_BUNDLE = parsePushCampaignBundle(
  'route_revision',
  bundleOf('route_revision', { approved: { pt: forms('Seu roteiro foi aprovado', '“{{name}}” está no ar.') } }),
)!;
const routeRevisionBuilt = routeRevisionSendBody({
  decision: 'approved',
  edit: false,
  routeId: ROUTE,
  routeName: 'Praias de Búzios',
  authorId: USER,
  language: 'pt',
}, ROUTE_BUNDLE);
if (!('body' in routeRevisionBuilt)) throw new Error('the route revision fixture has no text');
const routeRevisionBody = routeRevisionBuilt.body;

async function sendBody(body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  scenario.calls.length = 0;
  scenario.writes.length = 0;
  fetchCalls.length = 0;
  fetchBodies.length = 0;
  const res = await handler(
    new Request('http://edge.test/functions/v1/firebase-push-notification/send', {
      method: 'POST',
      headers: { authorization: 'Bearer test-service-role-key', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
  return { status: res.status, body: await res.json() };
}

function inboxInserts(): Array<Record<string, unknown>> {
  return scenario.writes
    .filter((w) => w.table === 'user_notifications' && w.op === 'insert')
    .map((w) => w.values as Record<string, unknown>);
}

function fcmSends(): string[] {
  return fetchCalls.filter((u) => u.includes('fcm.googleapis.com'));
}

const accepted = () => new Response('{"name":"projects/x/messages/1"}', { status: 200 });

Deno.test('BR-COMUNICACAO-019 3.o (#1123): route revision with push off writes the Correio row and sends nothing', async () => {
  setDevices(TOKENS);
  scenario.rpcs = { push_allowed: { data: false, error: null } };
  scriptFcm([]);

  const { status, body } = await sendBody(routeRevisionBody);

  assertEquals(status, 200);
  assertEquals((body.gate as Record<string, number>).denied, 1);
  const rows = inboxInserts();
  assertEquals(rows.length, 1);
  assertEquals(rows[0].user_id, USER);
  assertEquals(rows[0].type, 'route_revision_approved');
  assertEquals(rows[0].title, 'Seu roteiro foi aprovado');
  // #1220: the approval opens the route with the art to share.
  assertEquals(rows[0].deeplink, `tuggi://route?id=${ROUTE}&share=1`);
  assertEquals(fcmSends(), []);
  assertEquals(deliveryWrites().map((w) => w.delivery_error), ['PUSH_NOT_ALLOWED']);
});

Deno.test('BR-COMUNICACAO-019 3.o (#1123): route revision with push on writes one row and sends one push carrying its id', async () => {
  setDevices([TOKENS[0]]);
  scriptFcm([accepted]);

  const { status, body } = await sendBody(routeRevisionBody);

  assertEquals(status, 200);
  assertEquals((body.gate as Record<string, number>).sent, 1);
  assertEquals(inboxInserts().length, 1);
  const pushes = fetchBodies.filter((_, i) => fetchCalls[i].includes('fcm.googleapis.com'));
  assertEquals(pushes.length, 1);
  const data = JSON.parse(String(pushes[0])).message.data;
  assertEquals(data.notification_id, INBOX_ID);
  assertEquals(data.type, 'route_revision_approved');
  assertEquals(deliveryWrites(), []);
});

Deno.test('BR-COMUNICACAO-019 3.o.5 (#1123): route revision push refused by FCM keeps the row and marks the failure', async () => {
  setDevices([TOKENS[0]]);
  scriptFcm([() => fcmRefusal('UNREGISTERED')]);

  const { status, body } = await sendBody(routeRevisionBody);

  assertEquals(status, 200);
  assertEquals((body.gate as Record<string, number>).not_delivered, 1);
  assertEquals(inboxInserts().length, 1);
  assertEquals(deliveryWrites().map((w) => w.delivery_error), ['UNREGISTERED']);
});

Deno.test('BR-COMUNICACAO-019 3.o (#1123): route revision with the gate unavailable keeps the row and says so', async () => {
  setDevices(TOKENS);
  scenario.rpcs = { push_allowed: { data: null, error: { code: '57014' } } };
  scriptFcm([]);

  const { body } = await sendBody(routeRevisionBody);

  assertEquals((body.gate as Record<string, number>).gate_error, 1);
  assertEquals(inboxInserts().length, 1);
  assertEquals(fcmSends(), []);
  assertEquals(deliveryWrites().map((w) => w.delivery_error), ['PUSH_GATE_UNAVAILABLE']);
});

Deno.test('BR-COMUNICACAO-019 item 9 (#1123): any other kind with push off still writes no row', async () => {
  setDevices(TOKENS);
  scenario.rpcs = { push_allowed: { data: false, error: null } };
  scriptFcm([]);

  for (const pushKind of ['cms_direct', 'first_story', 'daily_summary', 'weekly_thursday_local', 'cms_campaign']) {
    const { body } = await sendBody({ ...routeRevisionBody, push_kind: pushKind });
    const gate = body.gate as Record<string, number>;
    assertEquals(gate.denied, 1, pushKind);
    assertEquals(inboxInserts(), [], pushKind);
    assertEquals(deliveryWrites(), [], pushKind);
    assertEquals(fcmSends(), [], pushKind);
  }
});

/**
 * #1182, BR-COMUNICACAO-019 3.r: `/account-welcome`, called by the database with the machine key.
 * The row is written first and once in a life; the push follows through the gate with its id.
 */
async function postWelcome(payload: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  scenario.calls.length = 0;
  scenario.writes.length = 0;
  fetchCalls.length = 0;
  fetchBodies.length = 0;
  const res = await handler(
    new Request('http://edge.test/functions/v1/firebase-push-notification/account-welcome', {
      method: 'POST',
      headers: { authorization: 'Bearer test-service-role-key', 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  );
  return { status: res.status, body: await res.json() };
}

const WELCOME_TEXTS = {
  push: { de: forms('Willkommen bei Tuggi', 'Eine Nachricht wartet.'), pt: forms('Boas-vindas ao Tuggi', 'Uma mensagem espera.'), en: forms('Welcome to Tuggi', 'A message waits.') },
  inbox: { de: forms('Willkommen bei Tuggi', 'Brief\n\nGründer von Tuggi'), pt: forms('Boas-vindas ao Tuggi', 'Carta'), en: forms('Welcome to Tuggi', 'Letter') },
};
const WELCOME_BUNDLE = bundleAnswer(bundleOf('account_welcome', WELCOME_TEXTS));

/** Devices as `setDevices`, the profile read of the welcome answers `language`, the campaign is on. */
function setWelcome(tokens: string[], language: string): void {
  setDevices(tokens);
  scenario.tables.profiles = (chain: string[]) => (chain.includes('maybeSingle') ? { language } : []);
  scenario.rpcs = { ...scenario.rpcs, push_campaign_bundle: WELCOME_BUNDLE, record_campaign_send: { data: null, error: null } };
}

function fcmData(): Array<Record<string, string>> {
  return fetchBodies
    .filter((_, i) => fetchCalls[i].includes('fcm.googleapis.com'))
    .map((b) => JSON.parse(String(b)).message.data);
}

Deno.test('BR-COMUNICACAO-019 3.r.4, 3.r.7 (#1182): push on writes one Correio row and sends one push with its id, no deeplink', async () => {
  setWelcome([TOKENS[0]], 'de');
  scriptFcm([accepted]);

  const { status, body } = await postWelcome({ user_id: USER });

  assertEquals(status, 200);
  assertEquals(body, { outcome: 'sent' });
  const rows = inboxInserts();
  assertEquals(rows.length, 1);
  assertEquals(rows[0].type, 'account_welcome');
  assertEquals(rows[0].title, 'Willkommen bei Tuggi');
  assertEquals(rows[0].deeplink, 'tuggi://map');
  // The row is the `inbox` variant, the push the `push` variant: one message, two texts (3.r.7).
  assertEquals(rows[0].body, 'Brief\n\nGründer von Tuggi');
  const data = fcmData();
  assertEquals(data.length, 1);
  assertEquals(data[0].notification_id, INBOX_ID);
  assertEquals(data[0].type, 'account_welcome');
  assert(!('deeplink' in data[0]), 'the tap opens the Correio');
  assert(scenario.calls.includes('rpc:push_allowed'), 'consent is asked');
  assert(!scenario.calls.includes('rpc:record_push_sent'), 'no cap: nothing counts a slot');
  assert(scenario.calls.indexOf('rpc:push_allowed') < scenario.calls.indexOf('rpc:record_campaign_send'), 'recorded after the gate');
  assertEquals(deliveryWrites(), []);
});

Deno.test('BR-COMUNICACAO-019 12.j, 3.r.4 (#1316): the welcome campaign switched off still writes the row, marked CAMPAIGN_OFF, and pushes nothing', async () => {
  setWelcome(TOKENS, 'pt');
  scenario.rpcs = { ...scenario.rpcs, push_campaign_bundle: bundleAnswer(bundleOf('account_welcome', WELCOME_TEXTS, { is_active: false })) };
  scriptFcm([accepted]);
  const { status, body } = await postWelcome({ user_id: USER });
  assertEquals([status, body], [200, { outcome: 'campaign_off' }]);
  const rows = inboxInserts();
  assertEquals(rows.map((r) => [r.type, r.title, r.body, r.delivery_error]), [['account_welcome', 'Boas-vindas ao Tuggi', 'Carta', 'CAMPAIGN_OFF']]);
  assert(!Number.isNaN(Date.parse(String(rows[0].delivery_failed_at))), 'delivery_failed_at is a timestamp');
  assertEquals(fcmSends(), []);
  assert(!scenario.calls.includes('rpc:push_allowed'), 'no push, so the gate is never asked');
  assert(!scenario.calls.includes('rpc:record_campaign_send'));
});

Deno.test('BR-COMUNICACAO-019 3.r.4 (#1182): push off writes the row, sends nothing and marks PUSH_NOT_ALLOWED', async () => {
  setWelcome(TOKENS, 'pt-BR');
  scenario.rpcs = { ...scenario.rpcs, push_allowed: { data: false, error: null } };
  scriptFcm([]);

  const { status, body } = await postWelcome({ user_id: USER });

  assertEquals(status, 200);
  assertEquals(body, { outcome: 'denied' });
  assertEquals(inboxInserts().map((r) => r.title), ['Boas-vindas ao Tuggi']);
  assertEquals(fcmSends(), []);
  assertEquals(deliveryWrites().map((w) => w.delivery_error), ['PUSH_NOT_ALLOWED']);
});

Deno.test('BR-COMUNICACAO-019 3.r.2 (#1182): the unique index refusing the row (23505) answers 200 and pushes nothing', async () => {
  setWelcome(TOKENS, 'pt');
  scenario.tableErrors = {
    user_notifications: (chain) => (chain.includes('insert') ? { code: '23505' } : null),
  };
  scriptFcm([accepted]);

  const { status, body } = await postWelcome({ user_id: USER });

  assertEquals(status, 200);
  assertEquals(body, { outcome: 'already_welcomed' });
  assertEquals(inboxInserts().length, 1);
  assertEquals(fcmSends(), []);
  assert(!scenario.calls.includes('rpc:push_allowed'), 'the gate is never asked');
  scenario.tableErrors = {};
});

Deno.test('BR-COMUNICACAO-019 3.r.6 (#1182): FCM refusing the device keeps the row and marks the failure', async () => {
  setWelcome([TOKENS[0]], 'en');
  scriptFcm([() => fcmRefusal('UNREGISTERED')]);

  const { status, body } = await postWelcome({ user_id: USER });

  assertEquals(status, 200);
  assertEquals(body, { outcome: 'not_delivered' });
  assertEquals(inboxInserts().length, 1);
  assertEquals(deliveryWrites().map((w) => w.delivery_error), ['UNREGISTERED']);
});

Deno.test('#1182: a user_id that is not a uuid is refused before any read', async () => {
  setWelcome(TOKENS, 'pt');
  for (const payload of [{}, { user_id: 'abc' }, { user_id: 7 }, null]) {
    const { status, body } = await postWelcome(payload);
    assertEquals(status, 400, JSON.stringify(payload));
    assertEquals(body, { error: 'invalid_user_id' });
    assertEquals(scenario.calls.filter((c) => c.startsWith('from:') || c.startsWith('rpc:')), [], JSON.stringify(payload));
  }
});

Deno.test('BR-COMUNICACAO-019 3.r.2 (#1182): /send refuses account_welcome, which only /account-welcome sends after its row', async () => {
  setWelcome(TOKENS, 'pt');
  scriptFcm([accepted]);

  const { status, body } = await sendBody({ ...routeRevisionBody, push_kind: 'account_welcome' });

  assertEquals(status, 400);
  assertEquals(body.error, 'ACCOUNT_WELCOME_NEEDS_ROW');
  assertEquals(inboxInserts(), []);
  assertEquals(fcmSends(), []);
});

Deno.test('BR-COMUNICACAO-019 (operator, 2026-11-24): the CMS direct push leaves the quiet hours, the broadcast keeps them', () => {
  assertEquals(PUSH_KINDS.cms_direct.requested, true);
  assertEquals(PUSH_KINDS.cms_broadcast.requested, false);
});

/** #1316: the campaign of a `/send` is recorded once per person, only after the gate said sent. */
const CAMPAIGN = { campaign_id: CAMPAIGN_ID, variant: 'default', language: 'pt' };

Deno.test('#1316: a sent push of a campaign calls record_campaign_send once, after push_allowed, with what left', async () => {
  setDevices([TOKENS[0]]);
  const recorded: Array<Record<string, unknown> | undefined> = [];
  scenario.rpcs = {
    push_allowed: { data: true, error: null },
    record_campaign_send: (args) => {
      recorded.push(args);
      return { data: null, error: null };
    },
  };
  scriptFcm([accepted]);
  const { status, body } = await sendBody({ ...routeRevisionBody, push_kind: 'first_story', campaign: CAMPAIGN });
  assertEquals([status, (body.gate as Record<string, number>).sent], [200, 1]);
  const rpcs = scenario.calls.filter((c) => c.startsWith('rpc:'));
  assertEquals(rpcs, ['rpc:push_allowed', 'rpc:record_campaign_send']);
  assertEquals(recorded.length, 1);
  assertEquals(recorded[0], {
    p_campaign_id: CAMPAIGN_ID,
    p_user_id: USER,
    p_variant: 'default',
    p_language: 'pt',
  });
});

Deno.test('#1316: denied, not delivered or failed never records the campaign send', async () => {
  for (const [allowed, fcm] of [[false, accepted], [true, () => fcmRefusal('UNREGISTERED')]] as const) {
    setDevices([TOKENS[0]]);
    scenario.rpcs = { push_allowed: { data: allowed, error: null }, record_campaign_send: { data: null, error: null } };
    scriptFcm([fcm]);
    await sendBody({ ...routeRevisionBody, push_kind: 'first_story', campaign: CAMPAIGN });
    assert(!scenario.calls.includes('rpc:record_campaign_send'), String(allowed));
  }
});

Deno.test('#1316: a malformed campaign is refused, and a cms_campaign push without one too', async () => {
  setDevices([TOKENS[0]]);
  scriptFcm([accepted]);
  for (const campaign of [{ campaign_id: 'x', variant: 'default', language: 'pt' }, { ...CAMPAIGN, language: 'xx' }, { ...CAMPAIGN, variant: 'A B' }, 'c']) {
    const { status, body } = await sendBody({ ...routeRevisionBody, push_kind: 'first_story', campaign });
    assertEquals([status, body.error], [400, 'INVALID_CAMPAIGN'], JSON.stringify(campaign));
  }
  const { campaign: _named, ...unnamed } = routeRevisionBody;
  const { status, body } = await sendBody({ ...unnamed, push_kind: 'cms_campaign' });
  assertEquals([status, body.error], [400, 'CAMPAIGN_REQUIRED']);
  assertEquals(fcmSends(), []);
});

/**
 * Epic #1312, Tech Lead items 7 and 19: "using the app" (BR-COMUNICACAO-019 item 2) is the audience
 * of the ranking, podium, referral, caravan and gift pushes, not a cap, so the gate still asks it;
 * and the podium is still written to `drive.push_send_log`, which the summary of 8h reads (3.j.2).
 */
function setPodium(active: unknown): void {
  setDevices([TOKENS[0]]);
  scenario.rpcs = {
    unrequested_push_policy: { data: [{ active_window_days: 7 }], error: null },
    user_active_within_days: { data: active, error: null },
    push_allowed: { data: true, error: null },
    record_push_sent: { data: null, error: null },
    record_campaign_send: { data: null, error: null },
  };
}

Deno.test('BR-COMUNICACAO-019 item 2, 3.j (#1316): a podium for someone using the app is asked, sent, then written to push_send_log', async () => {
  setPodium(true);
  scriptFcm([accepted]);
  const { status, body } = await sendBody({ ...routeRevisionBody, push_kind: 'weekly_podium', campaign: CAMPAIGN });
  assertEquals([status, (body.gate as Record<string, number>).sent], [200, 1]);
  assertEquals(scenario.calls.filter((c) => c.startsWith('rpc:')), [
    'rpc:unrequested_push_policy',
    'rpc:user_active_within_days',
    'rpc:push_allowed',
    'rpc:record_campaign_send',
    'rpc:record_push_sent',
  ]);
});

Deno.test('BR-COMUNICACAO-019 item 2, 3.e, 3.j, 3.p, 3.q (#1316): someone not using the app gets no push, and the gate says inactive', async () => {
  for (const kind of ['ranking_streak_at_risk', 'ranking_rank_at_risk', 'ranking_rank_drop', 'weekly_podium', 'referral_hours_credited', 'caravan_joined', 'hours_gifted']) {
    setPodium(false);
    scriptFcm([accepted]);
    const { status, body } = await sendBody({ ...routeRevisionBody, push_kind: kind });
    assertEquals([status, (body.gate as Record<string, number>).inactive], [200, 1], kind);
    assertEquals(fcmSends(), [], kind);
    assert(!scenario.calls.includes('rpc:push_allowed'), kind);
    assert(!scenario.calls.includes('rpc:record_push_sent'), kind);
  }
});

Deno.test('BR-COMUNICACAO-019 3.j.2 (#1316): only the podium is written to push_send_log; the other kinds ask no activity unless they need it', async () => {
  for (const kind of ['ranking_rank_drop', 'first_story', 'daily_summary', 'cms_direct']) {
    setPodium(true);
    scriptFcm([accepted]);
    const { body } = await sendBody({ ...routeRevisionBody, push_kind: kind });
    assertEquals((body.gate as Record<string, number>).sent, 1, kind);
    assert(!scenario.calls.includes('rpc:record_push_sent'), kind);
    const asksActivity = scenario.calls.includes('rpc:user_active_within_days');
    assertEquals(asksActivity, kind === 'ranking_rank_drop', kind);
  }
});

Deno.test('BR-COMUNICACAO-019 item 2 (#1316): the window unreadable is not "using the app": nothing leaves', async () => {
  setPodium(true);
  scenario.rpcs = { ...scenario.rpcs, unrequested_push_policy: { data: null, error: { code: '57014' } } };
  scriptFcm([accepted]);
  const { body } = await sendBody({ ...routeRevisionBody, push_kind: 'weekly_podium' });
  assertEquals((body.gate as Record<string, number>).gate_error, 1);
  assertEquals(fcmSends(), []);
  assert(!scenario.calls.includes('rpc:user_active_within_days'));
});
