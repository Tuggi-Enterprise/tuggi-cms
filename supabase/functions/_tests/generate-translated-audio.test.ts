/**
 * #1007, #1021: `generate-translated-audio` decides the guest by his state like any tourist (BR-CONTEUDO-003 item 1)
 * and refuses when the entitlement cannot be read (BR-CONTEUDO-003 item 5), before any paid call.
 *
 * Run: deno test --allow-env --allow-read --import-map=supabase/functions/_tests/import_map.json \
 *   supabase/functions/_tests/
 */
import { assert, assertEquals } from './assert.ts';
import { callsPastTheGate, fetchBodies, fetchCalls, GUEST, loadHandler, PERMANENT, request as harnessRequest, scenario } from './harness.ts';

const handler = await loadHandler('generate-translated-audio');

/**
 * #1378, BR-CONTEUDO-010: every production for an app account takes a slot of its day first. This suite is about
 * other rules, so the day always has room unless a test scripts `take_generation_slot` itself.
 */
function request(body: unknown): Request {
  const built = harnessRequest(body);
  scenario.rpcs.take_generation_slot ??= { data: true, error: null };
  return built;
}
const BODY = {
  attractionId: '33333333-3333-4333-8333-333333333333',
  targetLanguage: 'fr-fr',
  voiceGender: 'female',
};

Deno.test('BR-CONTEUDO-003 item 1 (#1021): guest in free gets 403 content_production_not_entitled, nothing paid runs', async () => {
  scenario.user = GUEST;
  scenario.entitlement = { data: [{ state: 'free' }], error: null };
  const response = await handler(request(BODY));

  assertEquals(response.status, 403);
  assertEquals(await response.json(), { error: 'content_production_not_entitled', rule: 'BR-CONTEUDO-003', state: 'free' });
  assert(scenario.calls.includes('rpc:get_entitlement'), 'the guest is decided by his state');
  assert(!scenario.calls.includes('from:cms_users'), 'a guest has no operator row to look up');
  assertEquals(callsPastTheGate(), []);
  assertEquals(fetchCalls, []);
});

Deno.test('BR-CONTEUDO-003 item 1 (#1021): guest in metered passes the gate', async () => {
  scenario.user = GUEST;
  scenario.entitlement = { data: [{ state: 'metered' }], error: null };
  scenario.tables = {
    attraction_descriptions: [{ description: 'Texto de origem.', language: 'pt-br' }],
    attractions: { name: 'Praia' },
  };
  const response = await handler(request(BODY));
  await response.body?.cancel();
  scenario.tables = {};

  assert(scenario.calls.includes('rpc:get_entitlement'));
  assert(callsPastTheGate().length > 0, `stopped at the gate with ${response.status}`);
  assert(fetchCalls.length > 0, 'the paid generator was never reached');
});

Deno.test('BR-CONTEUDO-003 item 5: get_entitlement error gives 503 entitlement_unavailable and no generation', async () => {
  scenario.user = PERMANENT;
  scenario.entitlement = { data: null, error: { code: 'XX000' } };
  const response = await handler(request(BODY));

  assertEquals(response.status, 503);
  assertEquals(await response.json(), { error: 'entitlement_unavailable', rule: 'BR-CONTEUDO-003' });
  assertEquals(callsPastTheGate(), []);
  assertEquals(fetchCalls, []);
});

Deno.test('BR-CONTEUDO-003 item 1: free permanent account still gets 403 content_production_not_entitled', async () => {
  scenario.user = PERMANENT;
  scenario.entitlement = { data: [{ state: 'free' }], error: null };
  const response = await handler(request(BODY));

  assertEquals(response.status, 403);
  assertEquals((await response.json()).error, 'content_production_not_entitled');
  assertEquals(callsPastTheGate(), []);
  assertEquals(fetchCalls, []);
});

Deno.test('BR-CONTEUDO-003 item 1: permanent account in metered passes the gate', async () => {
  scenario.user = PERMANENT;
  scenario.entitlement = { data: [{ state: 'metered' }], error: null };
  scenario.tables = {
    attraction_descriptions: [{ description: 'Texto de origem.', language: 'pt-br' }],
    attractions: { name: 'Praia' },
  };
  const response = await handler(request(BODY));
  await response.body?.cancel();
  scenario.tables = {};

  assert(scenario.calls.includes('rpc:get_entitlement'));
  assert(callsPastTheGate().length > 0, `stopped at the gate with ${response.status}`);
  assert(fetchCalls.length > 0, 'the paid generator was never reached');
});

// #1336, BR-ROTA-010 item 4.a: the full POI package translates from the original, whatever its language.
Deno.test('BR-ROTA-010 item 4.a (#1336): the POI package translates from the original, not from the newest outdated row', async () => {
  scenario.user = PERMANENT;
  scenario.entitlement = { data: [{ state: 'metered' }], error: null };
  scenario.tables = {
    attraction_descriptions: (chain: string[]) =>
      chain.includes('order')
        ? [
          { description: 'Texto velho em português.', language: 'pt-br', updated_at: null, is_original: false,
            generation_meta: { outdated_by_suggestion: 'x' } },
          { description: 'The author wrote this in English.', language: 'en-us', updated_at: '2026-11-29T10:00:00Z',
            is_original: true, generation_meta: { kind: 'author_text' } },
        ]
        : null,
    attractions: { name: 'Mirante' },
  };
  const response = await handler(request(BODY));
  await response.body?.cancel();
  scenario.tables = {};

  const sent = fetchBodies.filter((b): b is string => typeof b === 'string');
  assert(sent.some((b) => b.includes('The author wrote this in English.')), `the original was not translated: ${fetchCalls}`);
  assert(sent.every((b) => !b.includes('Texto velho')), 'the outdated pt-br row reached the model');
});

Deno.test('BR-CONTEUDO-010 (#1378): an app account above the daily limit is refused with 429 before any paid call', async () => {
  scenario.user = PERMANENT;
  scenario.entitlement = { data: [{ state: 'metered' }], error: null };
  scenario.tables = {
    attraction_descriptions: [{ description: 'Texto de origem.', language: 'pt-br' }],
    attractions: { name: 'Praia' },
  };
  scenario.rpcs = { take_generation_slot: { data: false, error: null } };
  const response = await handler(request(BODY));
  const body = await response.json();
  scenario.tables = {};
  scenario.rpcs = {};

  assertEquals(response.status, 429);
  assertEquals([body.error, body.rule], ['generation_limit_reached', 'BR-CONTEUDO-010']);
  assertEquals(fetchCalls.length, 0, 'no translation nor voice was bought');
});
