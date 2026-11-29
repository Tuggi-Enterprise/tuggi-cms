/**
 * #1182: the founder's welcome, `_shared/account-welcome-push.ts`. BR-COMUNICACAO-019 item 3.r.
 * Copy: `docs/design/copy/boas-vindas-do-fundador-2026-11.md`; contract `docs/contracts/notificacoes.md` §18.
 *
 * The module gets a fake client (the profile read and the row insert), a fake `drive` (the campaign
 * bundle, epic #1312, #1316: variants `push` and `inbox`) and a fake `send`. The path
 * `/account-welcome`, end to end through the gate and FCM, is in `firebase-push-notification.test.ts`.
 */
import { assert, assertEquals } from './assert.ts';
import { type DriveRpc, PUSH_KINDS } from '../_shared/push-gate.ts';
import { bundleAnswer, bundleOf, CAMPAIGN_ID, forms } from './fakes/campaign-bundle.ts';
import {
  type AccountWelcomeDb,
  type AccountWelcomeDeps,
  type AccountWelcomeQuery,
  runAccountWelcomePush,
} from '../_shared/account-welcome-push.ts';

const USER = '33333333-4444-4555-8666-777777777777';
const ROW = '44444444-5555-4666-8777-888888888888';

type Answer = { data: unknown; error: { code?: string } | null };

interface Rows {
  /** `drive.profiles.language`; `undefined` is no profile row. */
  language?: unknown;
  profileError?: string;
  insertError?: string;
}

function fakeDb(rows: Rows, inserts: Array<Record<string, unknown>>): AccountWelcomeDb {
  const query = (table: string): AccountWelcomeQuery => {
    let inserting = false;
    const answer = (): Answer => {
      if (table === 'profiles') {
        if (rows.profileError) return { data: null, error: { code: rows.profileError } };
        return { data: rows.language === undefined ? null : { language: rows.language }, error: null };
      }
      if (table === 'user_notifications' && inserting) {
        return rows.insertError ? { data: null, error: { code: rows.insertError } } : { data: { id: ROW }, error: null };
      }
      return { data: null, error: { code: 'unexpected' } };
    };
    const q: AccountWelcomeQuery = {
      select: () => q,
      insert: (values) => (inserting = true, inserts.push(values), q),
      eq: () => q,
      maybeSingle: () => Promise.resolve(answer()),
      single: () => Promise.resolve(answer()),
      then: (ok, ko) => Promise.resolve(answer()).then(ok, ko),
    };
    return q;
  };
  return { schema: () => ({ from: (table) => query(table) }) };
}

const TEXTS = {
  push: {
    pt: forms('Boas-vindas ao Tuggi', 'Leandro Ramos, fundador do Tuggi, deixou uma mensagem para você. Toque para ler.'),
    en: forms('Welcome to Tuggi', 'A message from the founder.'),
    de: forms('Willkommen bei Tuggi', 'Eine Nachricht des Gründers.'),
  },
  inbox: {
    pt: forms('Boas-vindas ao Tuggi', 'Parabéns.\n\nBoa viagem,\nLeandro Ramos'),
    en: forms('Welcome to Tuggi', 'Congratulations.\n\nHave a good trip'),
    de: forms('Willkommen bei Tuggi', 'Glückwunsch.\n\nGute Reise'),
  },
};

function gateAnswer(outcome: string, status = 200) {
  return { status, body: { success: true, gate: { [outcome]: 1 } } };
}

function run(
  rows: Rows,
  reply: () => Promise<{ status: number; body: unknown }> = async () => gateAnswer('sent'),
  bundle: Answer = bundleAnswer(bundleOf('account_welcome', TEXTS)),
) {
  const sends: Array<{ body: Record<string, unknown>; inboxRowId: string }> = [];
  const inserts: Array<Record<string, unknown>> = [];
  const logs: string[] = [];
  const drive: DriveRpc = {
    rpc: (fn) => Promise.resolve(fn === 'push_campaign_bundle' ? bundle : { data: null, error: { code: 'unexpected' } }),
  };
  const deps: AccountWelcomeDeps = {
    db: fakeDb(rows, inserts),
    drive,
    send: async (body, internal) => {
      sends.push({ body, inboxRowId: internal.inboxRowId });
      return await reply();
    },
    log: (line) => logs.push(line),
  };
  return { deps, sends, inserts, logs };
}

const notification = (body: Record<string, unknown>) =>
  body.notification as { title: string; body: string; data: Record<string, string> };

// ---- policy and the campaign ----

Deno.test('BR-COMUNICACAO-019 3.r.4, 3.r.5 (#1316): account_welcome is a push the person asked for, consent only, Correio row always', () => {
  assertEquals(PUSH_KINDS.account_welcome, { requested: true, inboxAlways: true });
});

Deno.test('#1316: the push is the `push` variant and the row the `inbox` variant; the send names the push variant', async () => {
  const { deps, sends, inserts } = run({ language: 'pt' });
  assertEquals(await runAccountWelcomePush(deps, USER), 'sent');
  assertEquals(inserts[0].body, 'Parabéns.\n\nBoa viagem,\nLeandro Ramos');
  assertEquals(sends[0].body.campaign, { campaign_id: CAMPAIGN_ID, variant: 'push', language: 'pt' });
});

Deno.test('#1316: unreadable or without one of the two texts, no row and no push', async () => {
  const cases: Array<[Answer, string]> = [
    [{ data: null, error: { code: '57014' } }, 'bundle_unreadable'],
    [bundleAnswer(bundleOf('account_welcome', { push: TEXTS.push })), 'no_text'],
    [bundleAnswer(bundleOf('account_welcome', { inbox: TEXTS.inbox })), 'no_text'],
  ];
  for (const [bundle, outcome] of cases) {
    const { deps, sends, inserts, logs } = run({ language: 'pt' }, undefined, bundle);
    assertEquals(await runAccountWelcomePush(deps, USER), outcome);
    assertEquals([inserts.length, sends.length], [0, 0], outcome);
    assert(logs.some((l) => l.includes(`account_welcome not sent: ${outcome}`)), logs.join('\n'));
  }
});

Deno.test('BR-COMUNICACAO-019 12.j, 3.r.4 (#1316): switched off takes only the push; the row is written with the letter, marked CAMPAIGN_OFF', async () => {
  for (const texts of [TEXTS, { inbox: TEXTS.inbox }]) {
    const { deps, sends, inserts, logs } = run({ language: 'de' }, undefined, bundleAnswer(bundleOf('account_welcome', texts, { is_active: false })));
    assertEquals(await runAccountWelcomePush(deps, USER), 'campaign_off');
    assertEquals(sends.length, 0);
    assertEquals(inserts.length, 1);
    const { delivery_failed_at, ...row } = inserts[0];
    assertEquals(row, {
      user_id: USER,
      type: 'account_welcome',
      title: 'Willkommen bei Tuggi',
      body: 'Glückwunsch.\n\nGute Reise',
      data: { type: 'account_welcome' },
      deeplink: 'tuggi://map',
      delivery_error: 'CAMPAIGN_OFF',
    });
    assert(!Number.isNaN(Date.parse(String(delivery_failed_at))), 'delivery_failed_at is a timestamp');
    assert(logs.includes('[account-welcome] de: row written, push campaign_off'), logs.join('\n'));
    for (const line of logs) assert(!line.includes(USER), line);
  }
});

Deno.test('#1316: switched off and the row refused by the unique index (23505) is already_welcomed, nothing else', async () => {
  const { deps, sends } = run({ language: 'pt', insertError: '23505' }, undefined, bundleAnswer(bundleOf('account_welcome', TEXTS, { is_active: false })));
  assertEquals(await runAccountWelcomePush(deps, USER), 'already_welcomed');
  assertEquals(sends.length, 0);
});

// ---- the row, then the push ----

Deno.test('BR-COMUNICACAO-019 3.r.4: the first call writes the Correio row and pushes once with its id', async () => {
  const { deps, sends, inserts } = run({ language: 'pt-BR' });
  assertEquals(await runAccountWelcomePush(deps, USER), 'sent');

  assertEquals(inserts, [{
    user_id: USER,
    type: 'account_welcome',
    title: 'Boas-vindas ao Tuggi',
    body: 'Parabéns.\n\nBoa viagem,\nLeandro Ramos',
    data: { type: 'account_welcome' },
    deeplink: 'tuggi://map',
  }]);
  assertEquals(sends.length, 1);
  assertEquals(sends[0].inboxRowId, ROW);
  assertEquals(sends[0].body.type, 'user');
  assertEquals(sends[0].body.userIds, [USER]);
  assertEquals(sends[0].body.push_kind, 'account_welcome');
  const n = notification(sends[0].body);
  assertEquals(n.title, 'Boas-vindas ao Tuggi');
  assertEquals(n.body, 'Leandro Ramos, fundador do Tuggi, deixou uma mensagem para você. Toque para ler.');
});

Deno.test('BR-COMUNICACAO-019 3.r.7: the push carries no deeplink (the tap opens the Correio), the row carries tuggi://map', async () => {
  const { deps, sends, inserts } = run({ language: 'en' });
  await runAccountWelcomePush(deps, USER);
  assertEquals(notification(sends[0].body).data, { type: 'account_welcome' });
  assert(!('deeplink' in notification(sends[0].body).data), 'no data.deeplink');
  assertEquals(inserts[0].deeplink, 'tuggi://map');
});

Deno.test('BR-COMUNICACAO-019 3.r.4: push off still leaves the row, and answers denied', async () => {
  const { deps, inserts, sends } = run({ language: 'pt' }, async () => gateAnswer('denied'));
  assertEquals(await runAccountWelcomePush(deps, USER), 'denied');
  assertEquals(inserts.length, 1);
  assertEquals(sends.length, 1, 'the gate decides, inside send');
});

Deno.test('BR-COMUNICACAO-019 3.r.2: 23505 is "already welcomed", and nothing is pushed', async () => {
  const { deps, inserts, sends, logs } = run({ language: 'pt', insertError: '23505' });
  assertEquals(await runAccountWelcomePush(deps, USER), 'already_welcomed');
  assertEquals(inserts.length, 1);
  assertEquals(sends, []);
  assert(logs.some((l) => l.includes('already_welcomed')), logs.join('\n'));
});

Deno.test('BR-COMUNICACAO-019 3.r.6: a row that cannot be written pushes nothing, and says why without the id', async () => {
  for (const [code, outcome] of [['23503', 'no_user'], ['57014', 'inbox_failed']] as const) {
    const { deps, sends, logs } = run({ language: 'pt', insertError: code });
    assertEquals(await runAccountWelcomePush(deps, USER), outcome, code);
    assertEquals(sends, [], code);
    assert(logs.every((l) => !l.includes(USER)), logs.join('\n'));
  }
});

Deno.test('BR-COMUNICACAO-019 3.r.6: a failed push keeps the row and answers failed', async () => {
  for (const reply of [
    async () => gateAnswer('sent', 500),
    async () => gateAnswer('gate_error'),
    async () => { throw new TypeError('network'); },
  ]) {
    const { deps, inserts, logs } = run({ language: 'pt' }, reply);
    assertEquals(await runAccountWelcomePush(deps, USER), 'failed');
    assertEquals(inserts.length, 1);
    assert(logs.some((l) => l.includes('push failed')), logs.join('\n'));
    assert(logs.every((l) => !l.includes(USER)), logs.join('\n'));
  }
});

Deno.test('BR-COMUNICACAO-019 3.r.4: no device is not_delivered, row kept', async () => {
  const { deps, inserts } = run({ language: 'pt' }, async () => gateAnswer('not_delivered'));
  assertEquals(await runAccountWelcomePush(deps, USER), 'not_delivered');
  assertEquals(inserts.length, 1);
});

// ---- the language: item 11 ----

Deno.test('BR-COMUNICACAO-019 3.r.7, item 11: de is German in the push and in the row', async () => {
  const { deps, sends, inserts } = run({ language: 'de-AT' });
  await runAccountWelcomePush(deps, USER);
  assertEquals(notification(sends[0].body).title, 'Willkommen bei Tuggi');
  assertEquals(notification(sends[0].body).body, 'Eine Nachricht des Gründers.');
  assertEquals(inserts[0].title, 'Willkommen bei Tuggi');
  assertEquals(inserts[0].body, 'Glückwunsch.\n\nGute Reise');
});

Deno.test('BR-COMUNICACAO-019 item 11 (#1316): a language without text, no profile or a failed read is English', async () => {
  for (const rows of [{ language: 'ja' }, { language: null }, {}, { profileError: '57014' }] as Rows[]) {
    const { deps, sends, inserts } = run(rows);
    assertEquals(await runAccountWelcomePush(deps, USER), 'sent', JSON.stringify(rows));
    assertEquals(notification(sends[0].body).title, 'Welcome to Tuggi', JSON.stringify(rows));
    assertEquals(inserts[0].body, 'Congratulations.\n\nHave a good trip', JSON.stringify(rows));
  }
});
