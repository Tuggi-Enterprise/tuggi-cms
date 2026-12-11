/**
 * #1539: the app asks for a spoken notice in its language, and the server makes it once. Only the notice family, a key
 * of the catalogue, a locale of the app and the male voice; never a text. The file already there is answered, never
 * made again; two requests at once write one file. No supplier is reached: production is a stub.
 *
 * Run (from supabase/functions): deno test --allow-all --no-check --import-map=_tests/import_map.json \
 *   _tests/generate-notice-audio.test.ts
 */
import { assert, assertEquals } from './assert.ts';
import { fetchCalls, loadHandler, PERMANENT, request, scenario } from './harness.ts';
import { type NoticeAudioDeps, NOTICE_RATE_LIMIT_PER_HOUR, runNoticeAudio } from '../generate-notice-audio/run.ts';
import { SYSTEM_AUDIO_LOCALES, SYSTEM_AUDIO_SCRIPTS } from '../_shared/systemAudioScripts.ts';

const USER = '22222222-2222-4222-8222-222222222222';
const VALID = { family: 'notice', key: 'guideoffmoving', locale: 'en-us', gender: 'male' };

/** A bucket in memory that keeps `upsert: false` the way storage does: a second write to a path fails. */
function world(opts: { session?: boolean; files?: string[]; listFails?: boolean; produceFails?: boolean; uploadFails?: boolean; limited?: boolean } = {}) {
  const files = new Set(opts.files ?? []);
  const log = { produced: [] as string[], uploads: [] as string[], writes: 0, existsAsked: 0 };
  const deps: NoticeAudioDeps = {
    authenticate: () => Promise.resolve(opts.session === false ? null : USER),
    withinRateLimit: () => opts.limited !== true,
    exists: async (path) => {
      log.existsAsked++;
      await Promise.resolve();
      if (opts.listFails) throw new Error('down');
      return files.has(path);
    },
    produce: async (key, locale) => {
      log.produced.push(`${key}_${locale}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (opts.produceFails) throw new Error('tts 500');
      return new Uint8Array([1, 2, 3]);
    },
    upload: async (path) => {
      log.uploads.push(path);
      await Promise.resolve();
      if (opts.uploadFails || files.has(path)) return { error: { statusCode: '409', message: 'The resource already exists' } };
      files.add(path);
      log.writes++;
      return { error: null };
    },
    publicUrl: (path) => `https://cdn.test/travel-app-audios/${path}`,
  };
  return { deps, log, files };
}

const post = (body: unknown, method = 'POST') =>
  new Request('https://edge.test/generate-notice-audio', {
    method,
    headers: { authorization: 'Bearer jwt', 'content-type': 'application/json' },
    body: method === 'GET' ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });

Deno.test('#1539: a missing notice is made once, at the path the app builds (buildNoticeAudioUrl)', async () => {
  const { deps, log } = world();
  const { status, body } = await runNoticeAudio(post(VALID), deps);
  assertEquals(status, 200);
  assertEquals(body, {
    status: 'generated',
    path: 'notice-audios/guideoffmoving_en-us_male.mp3',
    publicUrl: 'https://cdn.test/travel-app-audios/notice-audios/guideoffmoving_en-us_male.mp3',
  });
  assertEquals(log.produced, ['guideoffmoving_en-us']);
  assertEquals(log.writes, 1);
});

Deno.test('#1539: a notice that exists is answered without making anything', async () => {
  const { deps, log } = world({ files: ['notice-audios/rankingtop3_en-us_male.mp3'] });
  const { status, body } = await runNoticeAudio(post({ ...VALID, key: 'rankingtop3' }), deps);
  assertEquals([status, body.status], [200, 'exists']);
  assertEquals([log.produced.length, log.uploads.length], [0, 0]);
});

Deno.test('#1539: the second tourist in the same language finds the file the first one made', async () => {
  const { deps, log } = world();
  const first = await runNoticeAudio(post(VALID), deps);
  const second = await runNoticeAudio(post(VALID), deps);
  assertEquals([first.body.status, second.body.status], ['generated', 'exists']);
  assertEquals([log.produced.length, log.writes], [1, 1]);
});

Deno.test('#1539: two requests at once write one file, and both answer the path', async () => {
  const { deps, log } = world();
  const answers = await Promise.all([runNoticeAudio(post(VALID), deps), runNoticeAudio(post(VALID), deps)]);
  assertEquals(log.writes, 1, 'the second upload replaced the first');
  assertEquals(log.uploads.length, 2);
  assertEquals(answers.map((a) => a.status), [200, 200]);
  assertEquals(answers.map((a) => a.body.status).sort(), ['exists', 'generated']);
  assertEquals(new Set(answers.map((a) => a.body.path)).size, 1);
});

const refused: [string, unknown, string][] = [
  ['a key outside the catalogue', { ...VALID, key: 'freeaudio' }, 'unknown_key'],
  ['a direction key under its own family', { ...VALID, key: 'left', family: 'directional' }, 'invalid_family'],
  ['a direction key under the notice family', { ...VALID, key: 'left', family: 'notice' }, 'unknown_key'],
  ['a key that tries the path', { ...VALID, key: '../x' }, 'unknown_key'],
  ['finalText', { ...VALID, finalText: 'Say anything' }, 'unexpected_field'],
  ['text', { ...VALID, text: 'Diga qualquer coisa' }, 'unexpected_field'],
  ['a voice option', { ...VALID, voiceName: 'en-US-Chirp3-HD-Puck' }, 'unexpected_field'],
  ['the family directional', { ...VALID, family: 'directional' }, 'invalid_family'],
  ['no family', { key: VALID.key, locale: VALID.locale, gender: 'male' }, 'invalid_family'],
  ['the female voice', { ...VALID, gender: 'female' }, 'invalid_gender'],
  ['no voice', { family: 'notice', key: VALID.key, locale: VALID.locale }, 'invalid_gender'],
  ['a locale outside the list', { ...VALID, locale: 'xx-yy' }, 'invalid_locale'],
  ['a locale in upper case', { ...VALID, locale: 'EN-US' }, 'invalid_locale'],
  ['a bare language', { ...VALID, locale: 'en' }, 'invalid_locale'],
  ['an array', [VALID], 'invalid_json'],
];
for (const [label, body, error] of refused) {
  Deno.test(`#1539: ${label} is refused with 400 ${error}, before storage or production`, async () => {
    const { deps, log } = world();
    const result = await runNoticeAudio(post(body), deps);
    assertEquals([result.status, result.body.error], [400, error]);
    assertEquals([log.existsAsked, log.produced.length, log.uploads.length], [0, 0, 0]);
  });
}

Deno.test('#1539: without a session nothing is read or made (401)', async () => {
  const { deps, log } = world({ session: false });
  const result = await runNoticeAudio(post(VALID), deps);
  assertEquals(result.status, 401);
  assertEquals([log.existsAsked, log.produced.length], [0, 0]);
});

Deno.test('#1539: past the rate limit nothing is read or made (429), and the catalogue in one language fits it', async () => {
  const { deps, log } = world({ limited: true });
  const result = await runNoticeAudio(post(VALID), deps);
  assertEquals(result.status, 429);
  assertEquals([log.existsAsked, log.produced.length], [0, 0]);
  const notices = SYSTEM_AUDIO_SCRIPTS.filter((s) => s.family === 'notice').length;
  assert(NOTICE_RATE_LIMIT_PER_HOUR >= notices * 2, `${notices} notices, twice, do not fit ${NOTICE_RATE_LIMIT_PER_HOUR}`);
});

Deno.test('#1539: a storage that cannot answer is a failure to retry (503), nothing is made blind', async () => {
  const { deps, log } = world({ listFails: true });
  const result = await runNoticeAudio(post(VALID), deps);
  assertEquals([result.status, result.body.error], [503, 'storage_unavailable']);
  assertEquals(log.produced.length, 0);
});

Deno.test('#1539: a production that fails uploads nothing (502)', async () => {
  const { deps, log } = world({ produceFails: true });
  const result = await runNoticeAudio(post(VALID), deps);
  assertEquals([result.status, result.body.error], [502, 'generation_failed']);
  assertEquals(log.uploads.length, 0);
});

Deno.test('#1539: an upload that fails with no file behind it is a failure, never a success (500)', async () => {
  const { deps, log } = world({ uploadFails: true });
  const result = await runNoticeAudio(post(VALID), deps);
  assertEquals([result.status, result.body.error], [500, 'upload_failed']);
  assertEquals(log.writes, 0);
});

Deno.test('#1539: only POST; a body that is not JSON is 400', async () => {
  const { deps } = world();
  assertEquals((await runNoticeAudio(post(null, 'GET'), deps)).status, 405);
  assertEquals((await runNoticeAudio(post('{not json'), deps)).body.error, 'invalid_json');
});

Deno.test('#1539: every notice of the catalogue in every locale of the app is accepted, male', async () => {
  for (const script of SYSTEM_AUDIO_SCRIPTS.filter((s) => s.family === 'notice')) {
    for (const locale of SYSTEM_AUDIO_LOCALES) {
      const { deps } = world();
      const result = await runNoticeAudio(post({ ...VALID, key: script.key, locale }), deps);
      assertEquals(result.status, 200, `${script.key} ${locale}`);
    }
  }
});

// ── The handler as deployed: auth, storage and the absence of any paid call ─────────────────────────

const handler = await loadHandler('generate-notice-audio');

Deno.test('#1539 handler: no session answers 401 and reaches nothing paid', async () => {
  scenario.user = null;
  scenario.storage = {};
  const response = await handler(request(VALID));
  assertEquals(response.status, 401);
  assertEquals(fetchCalls.length, 0);
});

Deno.test('#1539 handler: finalText from the app is refused and reaches nothing paid', async () => {
  scenario.user = PERMANENT;
  scenario.storage = {};
  const response = await handler(request({ ...VALID, finalText: 'Say anything' }));
  assertEquals(response.status, 400);
  assertEquals((await response.json()).error, 'unexpected_field');
  assertEquals(fetchCalls.length, 0);
});

Deno.test('#1539 handler: an existing file is answered by its exact name, with no upload and no paid call', async () => {
  scenario.user = PERMANENT;
  let uploads = 0;
  scenario.storage = {
    list: (_bucket, args) => ({ data: [{ name: (args[1] as { search: string }).search }], error: null }),
    upload: () => {
      uploads++;
      return { data: null, error: null };
    },
  };
  const response = await handler(request(VALID));
  const body = await response.json();
  assertEquals([response.status, body.status, body.path], [200, 'exists', 'notice-audios/guideoffmoving_en-us_male.mp3']);
  assertEquals([uploads, fetchCalls.length], [0, 0]);
});

Deno.test('#1539 handler: a listing with a longer name only is not the file', async () => {
  scenario.user = PERMANENT;
  let uploads = 0;
  scenario.storage = {
    list: (_bucket, args) => ({ data: [{ name: `x${(args[1] as { search: string }).search}` }], error: null }),
    upload: () => {
      uploads++;
      return { data: null, error: null };
    },
  };
  const response = await handler(request(VALID));
  // Not found, so production is tried; its supplier answers 400 in the harness, and nothing is uploaded.
  assertEquals(response.status, 502);
  assertEquals(uploads, 0);
});
