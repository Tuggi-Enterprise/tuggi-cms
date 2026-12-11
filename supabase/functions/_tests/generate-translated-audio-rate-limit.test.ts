/**
 * #1522 (operator, 2026-12-10): `generate-description` and `generate-translated-audio` have no per-hour limit. A valid
 * session of the app is the entry; what holds an account back is the daily lock of BR-CONTEUDO-010, taken per item
 * produced. Before, five requests an hour (#1112) refused a paying tourist from the sixth on, on a long route or in the
 * native prefetch.
 *
 * Run (from supabase/functions): deno test --allow-all --no-check --import-map=_tests/import_map.json \
 *   _tests/generate-translated-audio-rate-limit.test.ts
 */
import { assert, assertEquals } from './assert.ts';
import { loadHandler, PERMANENT, scenario } from './harness.ts';
import { RATE_LIMIT_CONFIG } from '../_shared/rate-limiter.ts';

const translatedAudio = await loadHandler('generate-translated-audio');
const description = await loadHandler('generate-description');

/** Six times the five an hour of before, all from one address and one account. */
const CALLS = 30;

/** One call from a fixed address: the token is not a JWT, so a limiter keyed on the IP would see them all as one. */
async function callFrom(
  handler: (req: Request) => Promise<Response>,
  body: unknown,
  ip: string,
  token: string,
): Promise<number> {
  scenario.calls.length = 0;
  scenario.writes.length = 0;
  const response = await handler(new Request('http://edge.test/fn', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify(body),
  }));
  await response.body?.cancel();
  return response.status;
}

async function statusesOf(
  handler: (req: Request) => Promise<Response>,
  body: unknown,
  ip: string,
  token = 'user-session-token',
): Promise<number[]> {
  const statuses: number[] = [];
  for (let i = 0; i < CALLS; i += 1) statuses.push(await callFrom(handler, body, ip, token));
  return statuses;
}

function metered(cmsRole?: string) {
  scenario.user = PERMANENT;
  scenario.entitlement = { data: [{ state: 'metered' }], error: null };
  scenario.rpcs = { take_generation_slot: { data: true, error: null } };
  scenario.tables = {
    ...(cmsRole ? { cms_users: { role: cmsRole } } : {}),
    attraction_descriptions: { description: 'Texto de origem.', language: 'pt-br' },
    attractions: { name: 'Praia' },
  };
}

const AUDIO_BODY = {
  attractionId: '33333333-3333-4333-8333-333333333333',
  targetLanguage: 'fr-fr',
  voiceGender: 'female',
};
const DESCRIPTION_BODY = { poi_id: '33333333-3333-4333-8333-333333333333', language: 'fr-fr' };

Deno.test('#1522: the two generation functions have no entry in the per-hour limits', () => {
  assertEquals(RATE_LIMIT_CONFIG['generate-translated-audio'], undefined);
  assertEquals(RATE_LIMIT_CONFIG['generate-description'], undefined);
});

Deno.test('#1522: the paying app user is never refused 429 by generate-translated-audio in the same hour', async () => {
  metered();
  const statuses = await statusesOf(translatedAudio, AUDIO_BODY, '192.0.2.10');
  scenario.tables = {};
  assertEquals(statuses.filter((s) => s === 429), [], `refused: ${statuses}`);
});

Deno.test('#1522: the paying app user is never refused 429 by generate-description in the same hour', async () => {
  metered();
  const statuses = await statusesOf(description, DESCRIPTION_BODY, '192.0.2.11');
  scenario.tables = {};
  assertEquals(statuses.filter((s) => s === 429), [], `refused: ${statuses}`);
  assert(scenario.calls.includes('rpc:get_entitlement'), 'the session still goes through the production gate');
});

Deno.test('#1112: the CMS admin is not refused and stays out of the production gate', async () => {
  metered('admin');
  const statuses = await statusesOf(translatedAudio, AUDIO_BODY, '192.0.2.20');
  scenario.tables = {};
  assertEquals(statuses.filter((s) => s === 429), [], `admin refused: ${statuses}`);
  assert(scenario.calls.includes('from:cms_users'), 'the operator was not looked up');
  assert(!scenario.calls.includes('rpc:get_entitlement'), 'the operator is out of the production gate');
});

Deno.test('#1522: without a valid session there is still no entry (401)', async () => {
  scenario.user = null;
  assertEquals(await callFrom(translatedAudio, AUDIO_BODY, '192.0.2.30', 'user-session-token'), 401);
  assertEquals(await callFrom(description, DESCRIPTION_BODY, '192.0.2.31', 'user-session-token'), 401);
});
