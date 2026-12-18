/**
 * #1612 (W4 of #1607), BR-ROTA-014 item 9 and BR-ROTA-013 item 3.b: the import that reads a post of tips. The database,
 * the model and the geocoder are faked; the fixture is the caption of a post of tips, with a coupon and a loose tip.
 *
 * Run (in supabase/functions): ~/.deno/bin/deno test --allow-all --no-check \
 *   --import-map=_tests/import_map.json _tests/import-route-tips.test.ts
 */
import { assert, assertEquals } from './assert.ts';
import { buildInstructions, extractionSchemaFor } from '../_shared/route-import-io.ts';
import {
  type ExtractionInput,
  type FinishArgs,
  GEOCODE_OUTCOMES,
  type GeocodeOutcome,
  type ImportJob,
  type PipelineDeps,
  ROUTE_IMPORT_PROMPT_VERSION,
  runRouteImport,
} from '../_shared/route-import.ts';
import { parseImportRequest } from '../_shared/route-import.ts';
import { detectPromoSignal, readPromo, TIPS_IMPORT_PROMPT_VERSION, TIPS_MAX, type TipsImportResult } from '../_shared/tips-import.ts';

const CAPTION = [
  'Búzios em 5 dicas! Almoce no Restaurante do Gabi, o peixe é maravilhoso.',
  'Não perca o Festival de Verão de Búzios, com shows na orla.',
  'Passeio de barco pela Praia da Azeda: vá cedo, a água fica azul. Cupom BUZIOS10 no site https://barco.test/buzios',
  'Antes de embarcar, compre um eSIM para ter internet em Búzios.',
  'Publi. Use o código VERAO15 na loja de biquínis.',
].join('\n');

const LIMITS = { dailyImports: 10, videoMaxSeconds: 180, tipMaxChars: 500 };
const noOutcomes = () => Object.fromEntries(GEOCODE_OUTCOMES.map((o) => [o, 0])) as Record<GeocodeOutcome, number>;

const MODEL_ANSWER = () => ({
  title: 'Búzios em 5 dicas',
  text_language: 'pt-br',
  looks_like: 'tips',
  area: { locality: 'Búzios', admin_area: 'RJ', country_code: 'br' },
  places: [
    { name: 'Restaurante do Gabi', author_text: 'Almoce no Restaurante do Gabi, o peixe é maravilhoso.', point_type: 'establishment', establishment_type: 'restaurant', evidence: 'caption' },
    { name: 'Festival de Verão de Búzios', author_text: 'Não perca o Festival de Verão de Búzios, com shows na orla.', point_type: 'attraction', evidence: 'caption', is_event: true },
    {
      name: 'Praia da Azeda',
      author_text: 'Passeio de barco pela Praia da Azeda: vá cedo, a água fica azul. Cupom BUZIOS10 no site https://barco.test/buzios',
      point_type: 'attraction',
      evidence: 'caption',
      promo: { code: 'BUZIOS10', link: 'https://barco.test/buzios', marker: 'Cupom' },
    },
    { name: 'Lugar Inventado', author_text: '', point_type: 'attraction', evidence: 'caption' },
  ],
  city_tips: [
    { title: 'Internet', author_text: 'Antes de embarcar, compre um eSIM para ter internet em Búzios.' },
    { title: 'Inventada', author_text: 'Texto que a fonte não tem.' },
  ],
  loose_offers: [{ code: 'VERAO15', link: null, marker: 'Publi' }],
});

function run(opts: { intent?: ImportJob['intent']; activation?: boolean; raw?: unknown; text?: string }) {
  const trail = { finishes: [] as FinishArgs[], extracts: [] as ExtractionInput[], located: [] as unknown[][], logs: [] as string[] };
  const deps: PipelineDeps = {
    setState: (s) => Promise.resolve(s),
    finish: (f) => {
      trail.finishes.push(f);
      return Promise.resolve();
    },
    social: () => {
      throw new Error('no post');
    },
    probeSeconds: () => Promise.resolve(null),
    fetchPage: () => Promise.reject(new Error('no page')),
    extract: (input) => {
      trail.extracts.push(input);
      return Promise.resolve({ raw: opts.raw ?? MODEL_ANSWER(), model: 'fake', tokensIn: 10, tokensOut: 5 });
    },
    locate: (places) => {
      trail.located.push(places);
      return Promise.resolve({
        places: places.map((p) => ({
          ...p,
          match: p.name === 'Praia da Azeda'
            ? { kind: 'poi', attraction_id: 'a1', name: 'Praia da Azeda', lat: -22.7, lng: -41.9, score: 0.9, confirmed: true }
            : { kind: 'geocoded', lat: -22.7, lng: -41.9, precision: 'poi', provider: 'google', label: null, confirmed: true },
          candidates: [],
        })),
        skippedArea: 0,
        geocodeCalls: 2,
        geocodeOutcomes: noOutcomes(),
      });
    },
    log: (l) => trail.logs.push(l),
  };
  const job: ImportJob = {
    userId: '11111111-2222-4333-8444-555555555555',
    importId: '99999999-2222-4333-8444-555555555555',
    source: { kind: 'text', text: opts.text ?? CAPTION },
    limits: LIMITS,
    intent: opts.intent,
    activation: opts.activation,
  };
  return runRouteImport(job, deps).then((outcome) => ({ outcome, trail, result: trail.finishes[0]?.result as unknown as TipsImportResult }));
}

Deno.test('BR-ROTA-014 item 9 (#1612): a post of tips returns the package: places in the order of the source, the four anchors, the city tip, no line', async () => {
  const { outcome, trail, result } = await run({ intent: 'tips' });
  assertEquals(outcome, 'ready');
  assertEquals(result.kind, 'tips');
  assertEquals(result.places.map((t) => [t.position, t.anchor, t.name]), [
    [0, 'new_place', 'Restaurante do Gabi'],
    [1, 'event', 'Festival de Verão de Búzios'],
    [2, 'catalog_point', 'Praia da Azeda'],
    [3, 'city', 'Internet'],
  ]);
  assertEquals(result.dropped.invented_name, 1, 'the invented place leaves');
  assertEquals(result.dropped.not_literal, 1, 'the city tip the source does not have leaves');
  assertEquals(trail.located[0].map((p) => (p as { name: string }).name), ['Restaurante do Gabi', 'Praia da Azeda'], 'an event is not searched on the map');
  assertEquals(trail.finishes[0].promptVersion, TIPS_IMPORT_PROMPT_VERSION);
  // the city tip waits for the author's city (item 9.b); the event has nothing certain until he fills it in
  assertEquals(result.places.filter((t) => t.confirmed).map((t) => t.name), ['Restaurante do Gabi', 'Praia da Azeda']);
});

Deno.test('BR-ROTA-014 item 9.c (#1612): the sign of coupon becomes a suggestion with the code and the link, no seal; the loose one is its own line', async () => {
  const { result } = await run({ intent: 'tips' });
  const beach = result.places.find((t) => t.name === 'Praia da Azeda')!;
  assertEquals(beach.offer_suggestion, { code: 'BUZIOS10', link: 'https://barco.test/buzios', marker: 'Cupom' });
  assert(!('seal' in (beach.offer_suggestion as object)), 'the author picks the seal (BR-B2B-079 item 4.b)');
  assertEquals(result.loose_offers, [{ code: 'VERAO15', link: null, marker: 'Publi' }]);
  assertEquals(result.places.find((t) => t.name === 'Restaurante do Gabi')!.offer_suggestion, null);
  assertEquals(beach.description.includes('BUZIOS10'), true, 'the text stays literal; the author takes the sale out (item 10)');
});

Deno.test('BR-ROTA-013 item 3.b, BR-ROTA-014 item 9.d (#1612): the activation suggests no offer and leaves out the tip with a sign of publicity', async () => {
  const { result } = await run({ intent: 'tips', activation: true });
  assertEquals(result.places.map((t) => t.name), ['Restaurante do Gabi', 'Festival de Verão de Búzios', 'Internet']);
  assertEquals(result.loose_offers, []);
  assert(result.places.every((t) => t.offer_suggestion === null));
  assertEquals(result.dropped.promo_in_activation, 1);
});

Deno.test('BR-ROTA-014 item 9.c (#1612): a code or a link the source does not hold is dropped, and http is not a link', () => {
  const src = 'use o cupom abc123 em https://loja.test/x';
  assertEquals(readPromo({ code: 'abc123', link: 'https://loja.test/x', marker: 'cupom' }, src), { code: 'abc123', link: 'https://loja.test/x', marker: 'cupom' });
  assertEquals(readPromo({ code: 'ZZZ999', link: 'https://outra.test', marker: null }, src), null);
  assertEquals(readPromo({ code: null, link: 'http://loja.test/x', marker: null }, src), null);
  assertEquals(detectPromoSignal('Um dia lindo na praia, sem nada para vender.'), null);
  assertEquals(detectPromoSignal('Tudo certo #ad')?.marker, '#ad');
});

Deno.test('BR-ROTA-014 item 7 (#1612): the package stops at 50 and the rest stays marked for the panel', async () => {
  const names = Array.from({ length: 52 }, (_, i) => `Mirante Zeta${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}x`);
  const places = names.map((name) => ({ name, author_text: '', point_type: 'attraction', evidence: 'caption' }));
  const { outcome, result } = await run({ intent: 'tips', text: names.join('. '), raw: { title: 't', text_language: 'pt-br', looks_like: 'tips', places } });
  assertEquals(outcome, 'ready');
  assertEquals(TIPS_MAX, 50);
  assertEquals(result.places.length, 52);
  assertEquals(result.places.filter((t) => t.over_cap).map((t) => t.position), [50, 51]);
});

Deno.test('BR-ROTA-006 item 2.h (#1612): the route is untouched: no intent gives the route result, `auto` follows the model', async () => {
  const route = await run({});
  assert(Array.isArray((route.trail.finishes[0].result as { places?: unknown }).places));
  assertEquals(route.trail.finishes[0].promptVersion, ROUTE_IMPORT_PROMPT_VERSION);
  assertEquals(route.trail.extracts[0].intent, undefined);
  const auto = await run({ intent: 'auto' });
  assertEquals(auto.result.kind, 'tips');
  const asRoute = await run({ intent: 'auto', raw: { ...MODEL_ANSWER(), looks_like: 'route' } });
  assertEquals(asRoute.result.kind, undefined);
});

Deno.test('BR-ROTA-014 item 9 (#1612): the model is asked for the tips only when the intent is not the route', () => {
  const route: ExtractionInput = { kind: 'text', text: 'x' };
  const tips: ExtractionInput = { kind: 'text', text: 'x', intent: 'tips' };
  assertEquals(extractionSchemaFor(route).properties.city_tips, undefined);
  assert(extractionSchemaFor(tips).properties.city_tips !== undefined);
  assert(!buildInstructions(route).includes('city_tips'));
  assert(buildInstructions(tips).includes('city_tips'));
});

Deno.test('BR-ROTA-014 item 9 (#1612): the stored result has what drive.route_import_result_problem reads of a place (name 1..60, description, the two truncation flags, evidence, match)', async () => {
  const { result } = await run({ intent: 'tips' });
  assert(result.places.length > 0);
  for (const p of result.places) {
    assert(p.name.length >= 1 && p.name.length <= 60);
    assertEquals(typeof p.description, 'string');
    assertEquals(typeof p.name_truncated, 'boolean');
    assertEquals(typeof p.description_truncated, 'boolean');
    assert(['text', 'caption', 'speech', 'on_screen'].includes(p.evidence));
    assert(['poi', 'geocoded', 'none'].includes(String(p.match.kind)));
    assertEquals(p.index, p.position);
  }
});

Deno.test('portal-roteiros.md section 13.1 (#1612): the request takes an optional intent, route, tips or auto, and refuses another', () => {
  const base = { ownContent: true, importId: '3c2a0000-1479-4147-8147-000000001479', source: { kind: 'text', text: 'Praia da Azeda' } };
  for (const intent of ['route', 'tips', 'auto']) {
    const r = parseImportRequest({ ...base, intent });
    assert(r.ok && r.request.intent === intent);
  }
  const none = parseImportRequest(base);
  assert(none.ok && none.request.intent === undefined);
  assertEquals(parseImportRequest({ ...base, intent: 'offers' }).ok, false);
  assertEquals(parseImportRequest({ ...base, intent: 7 }).ok, false);
});
