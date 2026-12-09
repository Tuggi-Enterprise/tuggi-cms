/**
 * #1512: the handler of `places-draft-reminder` (BR-B2B-077). The round itself is proven under Node in
 * `tests/api/edge-places-draft-reminder-1512.test.ts`; here, what only the wired function does: the machine key in
 * front, the claim and the step read on the service role, and Resend reached with the one-click headers.
 */
import { assert, assertEquals } from './assert.ts';
import { fetchBodies, fetchCalls, loadHandler, network, scenario } from './harness.ts';

const SID = '11111111-2222-4333-8444-555555555555';
const RESUME = 'UmVzdW1lVG9rZW4tZm9yLXRoZS1kcmFmdC1yZW1pbmQ';
const STOP = 'U3RvcFRva2VuLWZvci10aGUtZHJhZnQtcmVtaW5kZXJ';
const EMAIL = 'dono@exemplo.com.br';

const handler = await loadHandler('places-draft-reminder');

function call(authorization: string | null, method = 'POST'): Promise<Response> {
  scenario.calls.length = 0;
  fetchCalls.length = 0;
  fetchBodies.length = 0;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (authorization !== null) headers.authorization = authorization;
  return Promise.resolve(handler(new Request('http://edge.test/places-draft-reminder', { method, headers, body: method === 'POST' ? '{}' : undefined })));
}

Deno.test('#1512: without the machine key nothing is claimed and nothing is sent', async () => {
  Deno.env.set('RESEND_API_KEY', 're_test');
  for (const auth of [null, 'Bearer user-session-token', 'Bearer sb_publishable_xyz']) {
    const res = await call(auth);
    assertEquals([auth, res.status], [auth, 401]);
    assertEquals([auth, scenario.calls, fetchCalls], [auth, [], []]);
  }
  assertEquals((await call('Bearer test-service-role-key', 'GET')).status, 405);
});

Deno.test('BR-B2B-077 items 4 and 5 (#1512): claim on the service role, one e-mail to Resend with the one-click headers', async () => {
  Deno.env.set('RESEND_API_KEY', 're_test');
  Deno.env.set('PLACES_PORTAL_ORIGIN', 'https://partner.tuggi.app');
  scenario.rpcs = {
    claim_places_draft_reminders: {
      data: [{ submission_id: SID, reminder_number: 1, email: EMAIL, access: 'anonymous', unsubscribe_token: STOP, resume_token: RESUME }],
      error: null,
    },
  };
  scenario.tables = { place_submissions: [{ id: SID, wizard_step: '3', plan_choice: 'map_only' }] };
  network.reply = (url) => (url === 'https://api.resend.com/emails' ? new Response('{"id":"r1"}', { status: 200 }) : new Response('{}', { status: 400 }));
  const res = await call('Bearer test-service-role-key');
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { claimed: 1, sent: 1, released: 0, release_failed: 0, invalid: 0, already_sent: 0, uncertain: 0 });
  assertEquals(scenario.calls, ['rpc:claim_places_draft_reminders', 'from:place_submissions']);
  assertEquals(fetchCalls, ['https://api.resend.com/emails']);
  const body = JSON.parse(fetchBodies[0] ?? '{}');
  assertEquals(body.to, [EMAIL]);
  assertEquals(body.headers['List-Unsubscribe'], `<https://partner.tuggi.app/api/portal/reminder-stop?t=${STOP}>`);
  assertEquals(body.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert(String(body.html).includes('Você parou no CNPJ e no endereço'), 'the step reached the preheader');
});

Deno.test('#1512: Resend refusing hands the reservation back', async () => {
  Deno.env.set('RESEND_API_KEY', 're_test');
  scenario.rpcs = {
    claim_places_draft_reminders: {
      data: [{ submission_id: SID, reminder_number: 2, email: EMAIL, access: 'account', unsubscribe_token: STOP, resume_token: RESUME }],
      error: null,
    },
    release_places_draft_reminder: { data: true, error: null },
  };
  network.reply = () => new Response('{"name":"rate_limit_exceeded"}', { status: 429 });
  const res = await call('Bearer test-service-role-key');
  assertEquals((await res.json()).released, 1);
  assert(scenario.calls.includes('rpc:release_places_draft_reminder'));
});

Deno.test('BR-B2B-077 item 2 (#1512): Resend not answering (network, timeout) keeps the reservation, never released', async () => {
  Deno.env.set('RESEND_API_KEY', 're_test');
  scenario.rpcs = {
    claim_places_draft_reminders: {
      data: [{ submission_id: SID, reminder_number: 1, email: EMAIL, access: 'account', unsubscribe_token: STOP, resume_token: RESUME }],
      error: null,
    },
    release_places_draft_reminder: { data: true, error: null },
  };
  network.reply = () => {
    throw new TypeError('network down');
  };
  const res = await call('Bearer test-service-role-key');
  const body = await res.json();
  assertEquals([body.uncertain, body.released, body.sent], [1, 0, 0]);
  assert(!scenario.calls.includes('rpc:release_places_draft_reminder'), 'an unanswered send is not handed back');
});

Deno.test('#1512: before the migration the claim answers not_migrated and nothing is sent', async () => {
  Deno.env.set('RESEND_API_KEY', 're_test');
  scenario.rpcs = { claim_places_draft_reminders: { data: null, error: { code: 'PGRST202' } } };
  const res = await call('Bearer test-service-role-key');
  assertEquals([res.status, await res.json()], [409, { error: 'not_migrated' }]);
  assertEquals(fetchCalls, []);
});
