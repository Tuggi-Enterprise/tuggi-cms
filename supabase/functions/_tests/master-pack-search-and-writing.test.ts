/**
 * #1404: the search and the writing of a narration are two stages, and the facts of the search are kept.
 * BR-CONTEUDO-011 item 3: the search does not know the tier, runs fixed on the target of the long, and runs only when
 * the POI has no facts kept. The long the paid account hears keeps the prompt it had before the split.
 *
 * No supplier is reached: `fetch` is the harness stub, and the database is the fake client.
 *
 * Run (from supabase/functions): deno test --allow-all --no-check --import-map=_tests/import_map.json \
 *   _tests/master-pack-search-and-writing.test.ts
 */
import { assert, assertEquals } from './assert.ts';
import { fetchBodies, loadHandler, network, PERMANENT, request, scenario } from './harness.ts';
import {
  composeNarration,
  FULL_PROMPT_VERSION,
  generateMasterPack,
  type MasterPackStages,
} from '../_shared/masterPackGenerator.ts';

const handler = await loadHandler('generate-description');

const POI_ID = '44444444-4444-4444-8444-444444444444';
const SEARCHED_FACTS = '[character] A fisherman named Joao built it.\n[type] Chapel, 1750.\n[area] The street was the first paved road.';
const KEPT_FACTS = '[type] Lighthouse lit in 1836.\n[curiosity] Its lamp was carried up by mule.';

const isSearch = (body: string | null) => (body ?? '').includes('google_search');
const searches = () => fetchBodies.filter(isSearch).length;
const writings = () => fetchBodies.filter((b) => b !== null && !isSearch(b) && b.includes('master_description')).length;

/** Gemini answers by stage: the search gives tagged bullets with one source, the writing gives the envelope. */
function geminiAnswers() {
  network.reply = () => {
    const body = fetchBodies[fetchBodies.length - 1];
    const search = isSearch(body);
    const text = search
      ? SEARCHED_FACTS
      : '<master_description>Capela story.</master_description>\n<master_facts>History|Built in 1750</master_facts>';
    return new Response(
      JSON.stringify({
        candidates: [{
          finishReason: 'STOP',
          content: { parts: [{ text }] },
          groundingMetadata: search
            ? { webSearchQueries: ['q1', 'q2'], groundingChunks: [{ web: { uri: 'https://a.test', title: 'A' } }] }
            : undefined,
        }],
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
      }),
      { status: 200 },
    );
  };
}

function clearTrail() {
  fetchBodies.length = 0;
}

// ── The generator ───────────────────────────────────────────────────────────────────────────────

Deno.test('BR-CONTEUDO-011 item 3: with facts kept, the writing runs with zero searches and reads those facts', async () => {
  geminiAnswers();
  clearTrail();
  const stages: MasterPackStages = { storedFacts: { facts_text: KEPT_FACTS, sources: [{ uri: 'https://k.test' }] } };
  const out = await generateMasterPack('Farol', 'Arraial do Cabo, RJ, Brazil', 'App Batch Generation', 'pt-br', 'k', undefined, 25, [], [], { kind: 'poi' }, stages);
  assertEquals(searches(), 0);
  assertEquals(writings(), 1);
  assert(fetchBodies.some((b) => (b ?? '').includes('Its lamp was carried up by mule')), 'the writing read the kept facts');
  assertEquals(out.factsReused, true);
  assertEquals(out.searchQueryCount, 0);
  assertEquals(out.retrievalAttempts, 0);
  assertEquals(out.grounded, true, 'facts kept with a source are grounded');
  assertEquals(out.promptVersion, FULL_PROMPT_VERSION);
});

Deno.test('BR-CONTEUDO-011 item 3: without facts, the search runs once and hands its raw output to be kept, before the writing', async () => {
  geminiAnswers();
  clearTrail();
  const order: string[] = [];
  const kept: { facts_text: string; sources: unknown[]; model: string | null }[] = [];
  const out = await generateMasterPack('Capela', 'Buzios, RJ, Brazil', 'App Batch Generation', 'pt-br', 'k', undefined, 25, [], [], { kind: 'poi' }, {
    storedFacts: null,
    onFacts: (facts) => {
      order.push(`kept after ${writings()} writings`);
      kept.push(facts);
      return Promise.resolve();
    },
  });
  assertEquals(searches(), 1);
  assertEquals(kept.length, 1);
  assertEquals(kept[0].facts_text, SEARCHED_FACTS);
  assertEquals(kept[0].sources, [{ uri: 'https://a.test', title: 'A' }]);
  assertEquals(order, ['kept after 0 writings']);
  assertEquals(out.factsReused, false);
  assertEquals(out.searchQueryCount, 2);
});

Deno.test('#1404: the search ignores the asked length; it is fixed on the target of the long', async () => {
  geminiAnswers();
  clearTrail();
  await generateMasterPack('Capela', 'Buzios, RJ, Brazil', 'hint', 'pt-br', 'k', undefined, 12);
  const search = fetchBodies.find(isSearch) ?? '';
  assert(search.includes('~25s spoken story'), 'the search asks for the long');
  assert(!search.includes('~12s'), 'the search never learns the asked length');
  const writing = fetchBodies.find((b) => b !== null && !isSearch(b)) ?? '';
  assert(writing.includes('UNDER 216 characters'), 'the writing takes the asked length (12 s x 18 chars)');
});

Deno.test('#1404: the long keeps the prompts it had before the split, word for word (search and writing)', async () => {
  geminiAnswers();
  const before = await Deno.readTextFile(new URL('./fixtures/master-pack-prompts-before-1404.json', import.meta.url));
  const cases: Record<string, () => Promise<unknown>> = {
    poi_default: () => generateMasterPack('Capela Teste', 'Buzios, RJ, Brazil', 'App Batch Generation', 'pt-br', 'k'),
    poi_links_members: () => generateMasterPack('Capela Teste', 'Buzios, RJ, Brazil', 'hint', 'ja', 'k', undefined, 25, [{ name: 'Tower', category: 'tower' }], ['https://ref.test']),
    place: () => generateMasterPack('Hotel Mar', 'Paraty, RJ, Brazil', 'App Batch Generation', 'en', 'k', undefined, 25, [], [], { kind: 'place', placeType: 'hotel' }),
    event_venue: () => generateMasterPack('Festival', 'Paraty, RJ, Brazil', 'App Batch Generation', 'es', 'k', undefined, 25, [], [], { kind: 'event', startsAt: '2027-01-10T20:00:00Z', endsAt: '2027-01-12T20:00:00Z', category: 'music', venue: { name: 'Praca', facts: 'Old square.' } }),
  };
  const now: Record<string, unknown[]> = {};
  for (const [name, run] of Object.entries(cases)) {
    clearTrail();
    await run();
    now[name] = fetchBodies.map((b) => JSON.parse(b ?? 'null'));
  }
  const today = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  const expected = JSON.parse(before.split('{{TODAY}}').join(today));
  assertEquals(now, expected);
});

Deno.test('#1404: the writing also writes from an existing narration, and searches nothing', async () => {
  geminiAnswers();
  clearTrail();
  const out = await composeNarration('Farol', 'en', 'k', { narration: 'O farol guia os barcos desde 1836.', language: 'pt-br' }, 25);
  assertEquals(searches(), 0);
  assert((fetchBodies[0] ?? '').includes('O farol guia os barcos desde 1836.'));
  assertEquals(out.description, 'Capela story.');
});

// ── generate-description, end to end ───────────────────────────────────────────────────────────

function paidPoiWithoutText(kept: Record<string, unknown> | null) {
  scenario.user = PERMANENT;
  scenario.entitlement = { data: [{ state: 'metered' }], error: null };
  scenario.rpcs = { take_generation_slot: { data: true, error: null } };
  scenario.tableErrors = {};
  scenario.tables = {
    attractions: { name: 'Capela', city: 'Buzios', state: 'RJ', country: 'Brazil', entity_kind: 'poi' },
    attraction_grounding_facts: (chain: string[]) => chain.includes('maybeSingle') ? kept : null,
    attraction_descriptions: (chain: string[]) => {
      if (chain.includes('upsert') && chain.includes('single')) return { id: 'row-1' };
      if (chain.includes('maybeSingle')) return null;
      return [];
    },
  };
}

const factWrites = () => scenario.writes.filter((w) => w.table === 'attraction_grounding_facts');
const metaWrite = () =>
  scenario.writes.find((w) => w.table === 'attraction_descriptions' && (w.values as Record<string, unknown>).generation_meta)
    ?.values as { generation_meta: Record<string, unknown> } | undefined;

Deno.test('BR-CONTEUDO-011 item 3: generate-description with facts kept writes the long with zero searches and keeps nothing new', async () => {
  paidPoiWithoutText({ facts_text: KEPT_FACTS, sources: [{ uri: 'https://k.test' }] });
  geminiAnswers();
  const response = await handler(request({ poi_id: POI_ID, language: 'pt-br', generate_audio: false }));
  assertEquals(response.status, 200);
  assertEquals(searches(), 0);
  assertEquals(factWrites().length, 0);
  assertEquals(metaWrite()?.generation_meta.facts_reused, true);
  assertEquals(metaWrite()?.generation_meta.prompt_version, FULL_PROMPT_VERSION);
  assertEquals(metaWrite()?.generation_meta.search_queries, 0);
});

Deno.test('BR-CONTEUDO-011 item 3: generate-description without facts searches once and keeps facts_text', async () => {
  paidPoiWithoutText(null);
  geminiAnswers();
  const response = await handler(request({ poi_id: POI_ID, language: 'pt-br', generate_audio: false }));
  assertEquals(response.status, 200);
  assertEquals(searches(), 1);
  const writes = factWrites();
  assertEquals(writes.length, 1);
  const kept = writes[0].values as Record<string, unknown>;
  assertEquals(kept.attraction_id, POI_ID);
  assertEquals(kept.facts_text, SEARCHED_FACTS);
  assertEquals(kept.language, 'en');
  assertEquals((writes[0].options as { onConflict: string }).onConflict, 'attraction_id');
  assertEquals(metaWrite()?.generation_meta.facts_reused, false);
});

Deno.test('#1404: a curator force searches again over the facts kept and replaces them', async () => {
  paidPoiWithoutText({ facts_text: KEPT_FACTS, sources: [] });
  scenario.tables.cms_users = { role: 'editor' };
  geminiAnswers();
  const response = await handler(request({ poi_id: POI_ID, language: 'pt-br', generate_audio: false, force: true }));
  assertEquals(response.status, 200);
  assertEquals(searches(), 1);
  assertEquals(factWrites().length, 1);
});

Deno.test('#1404: an app account with force keeps the facts kept, and searches nothing', async () => {
  paidPoiWithoutText({ facts_text: KEPT_FACTS, sources: [] });
  // The batch reads every POI of the request in one query.
  scenario.tables.attractions = [{ id: POI_ID, name: 'Capela', city: 'Buzios', state: 'RJ', country: 'Brazil', entity_kind: 'poi' }];
  geminiAnswers();
  const response = await handler(request({ requests: [{ poi_id: POI_ID }], language: 'pt-br', generate_audio: false, force: true }));
  assertEquals(response.status, 200);
  assertEquals(searches(), 0);
  assertEquals(factWrites().length, 0);
});
