/**
 * BR-AUDIO-020: the POI name in the chosen language comes from OSM's `name:<lang>` when it exists,
 * and from Gemini only without it (`_shared/osmPoiName.ts#pickOsmPoiName`,
 * `_shared/translationUtility.ts#localizePoiName`). No database, no network: fetch is stubbed.
 *
 * Run: deno test --allow-all --no-check --import-map=_tests/import_map.json _tests/osm-poi-name.test.ts
 */
import { assertEquals } from './assert.ts';
import { OSM_NAME_TAGS, pickOsmPoiName } from '../_shared/osmPoiName.ts';
import { localizePoiName } from '../_shared/translationUtility.ts';
import { SYSTEM_AUDIO_LOCALES } from '../_shared/systemAudioScripts.ts';

const pick = (language: string, osmTags: unknown, localName = 'Gyeongbokgung', curatedName?: string | null) =>
  pickOsmPoiName({ osmTags, language, localName, curatedName });

Deno.test('BR-AUDIO-020: every app audio language maps to OSM tags, in order of preference', () => {
  assertEquals(Object.keys(OSM_NAME_TAGS).sort(), [...SYSTEM_AUDIO_LOCALES].sort());
  assertEquals(OSM_NAME_TAGS['pt-br'], ['name:pt-BR', 'name:pt']);
  assertEquals(OSM_NAME_TAGS['pt-pt'], ['name:pt-PT', 'name:pt']);
  assertEquals(OSM_NAME_TAGS['en-us'], ['name:en-US', 'name:en']);
  assertEquals(OSM_NAME_TAGS['en-gb'], ['name:en-GB', 'name:en']);
  assertEquals(OSM_NAME_TAGS['ko-kr'], ['name:ko']);
  assertEquals(OSM_NAME_TAGS['cmn-cn'], ['name:zh-Hans']);
});

Deno.test('BR-AUDIO-020: the regional tag wins over the base tag, and the base is the fallback', () => {
  const tags = { name: 'Pão de Açúcar', 'name:pt': 'Pão de Açúcar', 'name:pt-PT': 'Pão de Açúcar (PT)' };
  assertEquals(pick('pt-pt', tags, 'Morro do Pão de Açúcar'), 'Pão de Açúcar (PT)');
  assertEquals(pick('pt-br', tags, 'Morro do Pão de Açúcar'), 'Pão de Açúcar');
  assertEquals(pick('EN-US', { 'name:en': 'Sugarloaf Mountain' }, 'Pão de Açúcar'), 'Sugarloaf Mountain');
});

Deno.test('BR-AUDIO-020: empty, absent, non-string tag or unknown language gives null', () => {
  assertEquals(pick('en-us', { 'name:en': '   ' }), null);
  assertEquals(pick('en-us', { 'name:fr': 'Palais' }), null);
  assertEquals(pick('en-us', { 'name:en': 42 }), null);
  assertEquals(pick('en-us', null), null);
  assertEquals(pick('sv-se', { 'name:sv': 'Slott' }), null);
});

Deno.test('BR-AUDIO-020: a curated name stored for the language is never replaced by the tag', () => {
  assertEquals(pick('en-us', { 'name:en': 'Gyeongbok Palace' }, 'Gyeongbokgung', 'Gyeongbokgung Palace'), null);
  assertEquals(pick('en-us', { 'name:en': 'Gyeongbok Palace' }, 'Gyeongbokgung', '  '), 'Gyeongbok Palace');
});

Deno.test('BR-AUDIO-020: a tag equal to the local name is a copy, unless the target is the local language', () => {
  assertEquals(pick('en-us', { 'name:en': 'Museu do Amanhã' }, 'Museu do Amanhã'), null);
  assertEquals(pick('ko-kr', { 'name:ko': '경복궁' }, '경복궁'), '경복궁');
  assertEquals(pick('ja-jp', { 'name:ja': 'ハチ公' }, 'ハチ公'), 'ハチ公');
  assertEquals(pick('ko-kr', { 'name:ko': 'Seoul Tower' }, 'Seoul Tower'), null);
});

Deno.test('BR-AUDIO-020: cmn-cn reads only name:zh-Hans; name:zh may be Traditional and is never used', () => {
  assertEquals(pick('cmn-cn', { 'name:zh': '景福宮' }, '경복궁'), null);
  assertEquals(pick('cmn-cn', { 'name:zh': '景福宮', 'name:zh-Hans': '景福宫' }, '경복궁'), '景福宫');
  assertEquals(pick('cmn-cn', { 'name:zh-Hans': '故宫' }, '故宫'), '故宫');
  assertEquals(pick('cmn-cn', { 'name:zh-Hans': '東京タワー' }, '東京タワー'), null);
});

Deno.test('BR-AUDIO-020: localizePoiName uses the tag without calling Gemini, and falls back to Gemini without it', async () => {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = ((input: string | URL | Request) => {
    calls.push(String(input));
    return Promise.resolve(new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: 'Palácio Gyeongbokgung' }] }, finishReason: 'STOP' }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  }) as typeof fetch;
  try {
    const fromOsm = await localizePoiName({
      name: '경복궁', targetLanguage: 'en-us', apiKey: 'k', osmTags: { 'name:en': 'Gyeongbokgung Palace' },
    });
    assertEquals(fromOsm, { text: 'Gyeongbokgung Palace', usage: null, source: 'osm_tag' });
    assertEquals(calls.length, 0);

    const fromGemini = await localizePoiName({
      name: '경복궁', targetLanguage: 'pt-br', apiKey: 'k', osmTags: { 'name:en': 'Gyeongbokgung Palace' },
    });
    assertEquals(fromGemini.source, 'gemini');
    assertEquals(fromGemini.text, 'Palácio Gyeongbokgung');
    assertEquals(calls.length > 0, true);
  } finally {
    globalThis.fetch = original;
  }
});
