/**
 * #1577, BR-EVENTO-002 as amended on 2026-12-14: the story of an event linked to a place opens with the EVENT (what it
 * is, when, who performs) and closes with ONE sentence about the place (item 2). Item 5: without a program in the
 * event's source, the story names no performer, music genre or attraction, with or without a host. The stories
 * composed the old way (host first) are redone once, on their next opening, and a row written by hand with the
 * current mark is kept.
 *
 * No supplier is reached: `fetch` is the harness stub, and the database is the fake client.
 *
 * Run (from supabase/functions): deno test --allow-all --no-check --import-map=_tests/import_map.json \
 *   _tests/event-venue-first-1577.test.ts
 */
import { assert, assertEquals } from './assert.ts';
import { fetchBodies, loadHandler, network, PERMANENT, request, scenario } from './harness.ts';
import {
  composeNarration,
  EVENT_PROGRAM_RULE,
  EVENT_PROGRAM_SEARCH_RULE,
  EVENT_PROMPT_VERSION,
  FULL_PROMPT_VERSION,
  generateMasterPack,
} from '../_shared/masterPackGenerator.ts';
import {
  carriedVenueMark,
  isComposedWithVenue,
  VENUE_COMPOSITION_VERSION,
  venueCompositionMeta,
} from '../_shared/venueComposition.ts';

const handler = await loadHandler('generate-description');

const EVENT_ID = '70370908-2c3a-4432-92ca-f0461f01f7d4';
const VENUE_ID = '0978e8e1-a3f5-41b0-b632-56a1e1a774ed';
const EVENT_NAME = 'Aniversario de Braganca Paulista';
const VENUE_NAME = 'Parque de Exposicoes';
const LINKED = { kind: 'event' as const, startsAt: '2027-12-15T03:00:00Z', endsAt: '2027-12-16T02:59:59Z', category: 'party' };

const isSearch = (body: string | null) => (body ?? '').includes('google_search');
const writingBodies = () => fetchBodies.filter((b) => b !== null && !isSearch(b) && b.includes('master_description'));

function geminiAnswers() {
  network.reply = () => {
    const search = isSearch(fetchBodies[fetchBodies.length - 1]);
    const text = search
      ? '[type] The city birthday party, with a free show.'
      : '<master_description>Story.</master_description>\n<master_facts>Type|City birthday</master_facts>';
    return new Response(
      JSON.stringify({
        candidates: [{
          finishReason: 'STOP',
          content: { parts: [{ text }] },
          groundingMetadata: search
            ? { webSearchQueries: ['q1'], groundingChunks: [{ web: { uri: 'https://a.test', title: 'A' } }] }
            : undefined,
        }],
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
      }),
      { status: 200 },
    );
  };
}

/** The system instruction and the user turn of the writing call. */
function writingPrompt(): { system: string; user: string } {
  const body = JSON.parse(writingBodies()[0] ?? 'null');
  return { system: body.system_instruction.parts[0].text, user: body.contents[0].parts[0].text };
}

// ── The prompt ──────────────────────────────────────────────────────────────────────────────────

Deno.test('#1577 BR-EVENTO-002 item 2: with a host, the story opens with the event name and closes at the host', async () => {
  geminiAnswers();
  fetchBodies.length = 0;
  const out = await composeNarration(EVENT_NAME, 'pt-br', 'k', { facts: '[type] City birthday.' }, 25, {
    ...LINKED,
    venue: { name: VENUE_NAME, facts: 'Donated to the town in 1950.' },
  });
  const { system, user } = writingPrompt();
  assert(
    system.includes(`the narration's literal first words are the event's name, "${EVENT_NAME}" — never the venue's`),
    'rule 1 opens with the event',
  );
  assert(!system.includes(`literal first words are "${VENUE_NAME}"`), 'the host no longer opens the narration');
  assert(!system.includes('ONE short brushstroke'), 'the old host-first framing is gone');
  assert(system.includes(`Only the LAST sentence is about ${VENUE_NAME}`), 'the framing keeps the host for the end');
  assert(user.includes('Tell the EVENT first: open with its name'), 'the venue block puts the event first');
  assert(user.includes(`CLOSE with ONE sentence that says it all happens here, at ${VENUE_NAME}, using ONE detail from venue_context`));
  assert(user.includes('Use ONLY venue_context for the venue'), 'the host facts still come only from venue_context');
  assert(!user.includes('OPEN the narration at'), 'the old opening at the host is gone');
  assertEquals(out.promptVersion, EVENT_PROMPT_VERSION);
});

Deno.test('#1577 BR-EVENTO-002 item 2: a host without facts is still closed by name', async () => {
  geminiAnswers();
  fetchBodies.length = 0;
  await composeNarration(EVENT_NAME, 'pt-br', 'k', { facts: '[type] City birthday.' }, 25, {
    ...LINKED,
    venue: { name: VENUE_NAME, facts: null },
  });
  const { user } = writingPrompt();
  assert(user.includes(`CLOSE with ONE sentence that says it all happens here, at ${VENUE_NAME}, by name`));
  assert(!user.includes('<venue_context'));
});

Deno.test('#1577 BR-EVENTO-002 item 5: the program rule binds every event, with a host or without, at the search and at the writing', async () => {
  geminiAnswers();
  for (const entity of [{ ...LINKED, venue: { name: VENUE_NAME, facts: 'Old park.' } }, LINKED]) {
    fetchBodies.length = 0;
    await generateMasterPack(EVENT_NAME, 'Braganca Paulista, SP, Brazil', 'hint', 'pt-br', 'k', undefined, 25, [], [], entity);
    assert(writingPrompt().system.includes(EVENT_PROGRAM_RULE), 'the writing carries the program rule');
    assert((fetchBodies.find(isSearch) ?? '').includes(JSON.stringify(EVENT_PROGRAM_SEARCH_RULE).slice(1, -1)), 'the search carries it');
  }
  assert(EVENT_PROGRAM_RULE.includes('performer, artist, band, music genre, dance or attraction ONLY if <verified_facts> states it'));
  assert(EVENT_PROGRAM_RULE.includes("Facts about the venue are never the event's program"));
});

Deno.test('#1577: a POI keeps its prompt and its version; the program rule is only for events', async () => {
  geminiAnswers();
  fetchBodies.length = 0;
  const out = await composeNarration('Capela', 'pt-br', 'k', { facts: '[type] Chapel.' }, 25, { kind: 'poi' });
  assert(!writingPrompt().system.includes('PROGRAM RULE'));
  assertEquals(out.promptVersion, FULL_PROMPT_VERSION);
});

// ── The mark: the old composition is redone once, the new one and a hand-written row are kept ─────────────────────

/** The shape read from production on 2026-12-14 for the pt-br story of this event: composed host first. */
const OLD_META = {
  kind: 'master_2step',
  grounded: true,
  safe_mode: false,
  venue_composed: true,
  venue_attraction_id: VENUE_ID,
  venue_facts_language: 'pt-br',
};

/** What a migration writing the story by hand puts in `generation_meta` (the JSON the card asks for). */
const HAND_WRITTEN_META = {
  kind: 'manual',
  venue_attraction_id: VENUE_ID,
  venue_composition: 'event-first-1577',
  venue_composed: true,
  venue_facts_language: 'pt-br',
};

Deno.test('#1577 BR-EVENTO-002: the meta of the old composition stops counting, the new one counts', () => {
  assertEquals(isComposedWithVenue(OLD_META, VENUE_ID), false);
  assertEquals(isComposedWithVenue(venueCompositionMeta(VENUE_ID, 'pt-br', true), VENUE_ID), true);
  assertEquals(isComposedWithVenue(HAND_WRITTEN_META, VENUE_ID), true);
  assertEquals(HAND_WRITTEN_META.venue_composition, VENUE_COMPOSITION_VERSION);
  assertEquals(isComposedWithVenue({ ...HAND_WRITTEN_META, venue_composition: 'event-first-0' }, VENUE_ID), false);
  assertEquals(isComposedWithVenue(HAND_WRITTEN_META, '00000000-0000-4000-8000-000000000000'), false);
});

Deno.test('#1577: voicing a stored text carries its venue mark, and carries nothing for the old composition', () => {
  assertEquals(carriedVenueMark(HAND_WRITTEN_META, VENUE_ID), venueCompositionMeta(VENUE_ID, 'pt-br', true));
  assertEquals(carriedVenueMark(OLD_META, VENUE_ID), {});
  assertEquals(carriedVenueMark(HAND_WRITTEN_META, null), {});
});

/** A paid account opening the linked event, whose pt-br row is `stored`. */
function linkedEventWith(stored: Record<string, unknown>) {
  scenario.user = PERMANENT;
  scenario.entitlement = { data: [{ state: 'metered' }], error: null };
  scenario.rpcs = { take_generation_slot: { data: true, error: null } };
  scenario.tableErrors = {};
  let attractionReads = 0;
  scenario.tables = {
    // First read: the event with its link. Any later read: the host.
    attractions: () =>
      attractionReads++ === 0
        ? {
          id: EVENT_ID,
          name: EVENT_NAME,
          city: 'Braganca Paulista',
          state: 'SP',
          country: 'Brazil',
          entity_kind: 'event',
          event_details: [{ starts_at: LINKED.startsAt, ends_at: LINKED.endsAt, event_category: 'party', venue_attraction_id: VENUE_ID }],
          place_details: null,
        }
        : { name: VENUE_NAME },
    attraction_grounding_facts: null,
    attraction_descriptions: (chain: string[]) => {
      if (chain.includes('upsert') && chain.includes('single')) return { id: 'row-1' };
      if (chain.includes('update')) return null;
      if (chain.includes('maybeSingle')) return stored;
      return [];
    },
  };
}

const storedRow = (meta: Record<string, unknown>) => ({
  id: 'row-1',
  description: 'Texto do evento.',
  facts_pack_json: [{ category: 'Type', text: 'City birthday' }],
  audio_url: null,
  updated_at: new Date().toISOString(),
  generation_meta: meta,
  name: EVENT_NAME,
  verification_status: 'approved',
  is_original: false,
  generation_kind: 'master',
});

const lastMetaWrite = () =>
  [...scenario.writes].reverse().find((w) => (w.values as Record<string, unknown>)?.generation_meta)
    ?.values as { generation_meta: Record<string, unknown> } | undefined;

Deno.test('#1577 BR-EVENTO-002: a story composed host first is written again on its next opening, with the new mark', async () => {
  linkedEventWith(storedRow(OLD_META));
  geminiAnswers();
  const response = await handler(request({ poi_id: EVENT_ID, language: 'pt-br', generate_audio: false }));
  assertEquals(response.status, 200);
  assertEquals(writingBodies().length, 1, 'one fresh writing');
  assert(writingPrompt().system.includes(`literal first words are the event's name, "${EVENT_NAME}"`));
  const meta = lastMetaWrite()?.generation_meta;
  assertEquals(meta?.venue_composition, VENUE_COMPOSITION_VERSION);
  assertEquals(meta?.venue_attraction_id, VENUE_ID);
  assertEquals(meta?.prompt_version, EVENT_PROMPT_VERSION);
});

Deno.test('#1577 BR-EVENTO-002: a row written by hand with the current mark is a hit, nothing is written', async () => {
  linkedEventWith(storedRow(HAND_WRITTEN_META));
  geminiAnswers();
  const response = await handler(request({ poi_id: EVENT_ID, language: 'pt-br', generate_audio: false }));
  assertEquals(response.status, 200);
  assertEquals((await response.json()).data.status, 'hit');
  assertEquals(fetchBodies.filter((b) => b !== null).length, 0, 'no model call');
  assertEquals(scenario.writes.filter((w) => w.table === 'attraction_descriptions').length, 0);
});

Deno.test('#1577: an old-composition row without audio is rewritten, not voiced as it is', async () => {
  linkedEventWith(storedRow(OLD_META));
  geminiAnswers();
  network.reply = ((reply) => (url: string) =>
    url.includes('texttospeech') ? new Response(JSON.stringify({ audioContent: btoa('mp3') }), { status: 200 }) : reply(url))(network.reply);
  await handler(request({ poi_id: EVENT_ID, language: 'pt-br', generate_audio: true }));
  assertEquals(writingBodies().length, 1, 'the text is written again before any voice');
});
