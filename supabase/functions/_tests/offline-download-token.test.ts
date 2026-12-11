/**
 * #1522, BR-CONTEUDO-010 item 1 (amended 2026-12-10): the offline mark exempts only with the token `get_offline_area`
 * signs, for this account, this language and exactly these ids, before it expires.
 *
 * Run (from supabase/functions): deno test --allow-all --no-check --import-map=_tests/import_map.json \
 *   _tests/offline-download-token.test.ts
 */
import { assertEquals } from './assert.ts';
import {
  checkOfflineToken,
  OFFLINE_DOWNLOAD_SECRET_ENV,
  OFFLINE_TOKEN_TTL_SECONDS,
  offlineTokenMessage,
  signOfflineToken,
} from '../_shared/offline-download-token.ts';
import { provenOfflineDownload } from '../_shared/content-production-gate.ts';

const SECRET = 'test-offline-secret';
const SUB = '22222222-2222-4222-8222-222222222222';
const IDS = ['00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001'];
const NOW = 1_800_000_000;
const EXP = NOW + OFFLINE_TOKEN_TTL_SECONDS;
const claims = { sub: SUB, language: 'pt-br', poiIds: IDS, exp: EXP };
const expected = { sub: SUB, language: 'pt-br', poiIds: IDS };

Deno.test('#1522 contract vector: the same token tuggi-drive-v2 get_offline_area signs (docs/contracts/edge-functions.md)', async () => {
  const vector = { sub: '44444444-4444-4444-4444-444444444444', language: 'PT-BR ', poiIds: ['poi-b', 'poi-a', 'poi-c'], exp: 1765000000 };
  assertEquals(
    offlineTokenMessage(vector),
    '["tuggi-offline-download","v1","44444444-4444-4444-4444-444444444444","pt-br",1765000000,["poi-a","poi-b","poi-c"]]',
  );
  assertEquals(await signOfflineToken('contract-vector-secret', vector), 'v1.1765000000.NQPLKkiHYJyO2duxzl69K2wmQy6J1VZoZehqbIy2I5o');
});

Deno.test('BR-CONTEUDO-010 (#1522): a token signed for this account, language and ids is valid, in any order of the batch', async () => {
  const token = await signOfflineToken(SECRET, claims);
  assertEquals(await checkOfflineToken(token, expected, SECRET, NOW), 'valid');
  assertEquals(await checkOfflineToken(token, { ...expected, poiIds: [...IDS].reverse() }, SECRET, NOW), 'valid');
  assertEquals(await checkOfflineToken(token, { ...expected, language: ' PT-BR' }, SECRET, NOW), 'valid');
});

Deno.test('BR-CONTEUDO-010 (#1522): the token of another account, language or set of ids does not exempt', async () => {
  const token = await signOfflineToken(SECRET, claims);
  const otherSub = { ...expected, sub: '33333333-3333-4333-8333-333333333333' };
  assertEquals(await checkOfflineToken(token, otherSub, SECRET, NOW), 'mismatch', 'another sub');
  assertEquals(await checkOfflineToken(token, { ...expected, language: 'en-us' }, SECRET, NOW), 'mismatch', 'another language');
  assertEquals(await checkOfflineToken(token, { ...expected, poiIds: [IDS[0]] }, SECRET, NOW), 'mismatch', 'a subset');
  const superset = [...IDS, '00000000-0000-4000-8000-000000000003'];
  assertEquals(await checkOfflineToken(token, { ...expected, poiIds: superset }, SECRET, NOW), 'mismatch', 'a superset');
  const swapped = [IDS[0], '00000000-0000-4000-8000-000000000009'];
  assertEquals(await checkOfflineToken(token, { ...expected, poiIds: swapped }, SECRET, NOW), 'mismatch', 'one id swapped');
  assertEquals(await checkOfflineToken(token, expected, 'another-secret', NOW), 'mismatch', 'another secret');
});

Deno.test('BR-CONTEUDO-010 (#1522): an expired token does not exempt, and the expiry cannot be pushed', async () => {
  const token = await signOfflineToken(SECRET, claims);
  assertEquals(await checkOfflineToken(token, expected, SECRET, EXP - 1), 'valid');
  assertEquals(await checkOfflineToken(token, expected, SECRET, EXP), 'expired');
  assertEquals(await checkOfflineToken(token, expected, SECRET, EXP + 3600), 'expired');
  const pushed = token.replace(`.${EXP}.`, `.${EXP + 3600}.`);
  assertEquals(await checkOfflineToken(pushed, expected, SECRET, EXP + 10), 'mismatch', 'a later expiry with the old signature');
});

Deno.test('BR-CONTEUDO-010 (#1522): a tampered, missing or malformed token does not exempt', async () => {
  const token = await signOfflineToken(SECRET, claims);
  const last = token.at(-1) === 'A' ? 'B' : 'A';
  assertEquals(await checkOfflineToken(token.slice(0, -1) + last, expected, SECRET, NOW), 'mismatch', 'one character changed');
  assertEquals(await checkOfflineToken(undefined, expected, SECRET, NOW), 'missing');
  assertEquals(await checkOfflineToken(null, expected, SECRET, NOW), 'missing');
  for (const bad of ['', 'offline', 42, {}, token.replace(/^v1/, 'v2'), `${token}.x`, `${token}${'A'.repeat(64)}`, `v1.-5.${token.split('.')[2]}`]) {
    assertEquals(await checkOfflineToken(bad, expected, SECRET, NOW), 'malformed', `token ${JSON.stringify(bad)}`);
  }
});

Deno.test('BR-CONTEUDO-010 (#1522): without the secret nobody is exempt, even with a token signed by the right one', async () => {
  const token = await signOfflineToken(SECRET, claims);
  assertEquals(await checkOfflineToken(token, expected, undefined, NOW), 'no_secret');
  assertEquals(await checkOfflineToken(token, expected, '', NOW), 'no_secret');
});

const OFFLINE_BODY = { requests: IDS.map((poi_id) => ({ poi_id })), language: 'pt-br', gender: 'male', force: false, origin: 'offline' };

Deno.test('BR-CONTEUDO-010 (#1522): the proven offline download is the plain offline body AND the token of this account', async () => {
  const previous = Deno.env.get(OFFLINE_DOWNLOAD_SECRET_ENV);
  Deno.env.set(OFFLINE_DOWNLOAD_SECRET_ENV, SECRET);
  try {
    const offline_token = await signOfflineToken(SECRET, claims);
    assertEquals(await provenOfflineDownload({ ...OFFLINE_BODY, offline_token }, SUB, 'test', NOW), true);
    assertEquals(await provenOfflineDownload(OFFLINE_BODY, SUB, 'test', NOW), false, 'the mark without the token');
    assertEquals(await provenOfflineDownload({ ...OFFLINE_BODY, offline_token }, undefined, 'test', NOW), false, 'no account');
    assertEquals(await provenOfflineDownload({ ...OFFLINE_BODY, offline_token, force: true }, SUB, 'test', NOW), false, 'force');
    assertEquals(await provenOfflineDownload({ ...OFFLINE_BODY, offline_token, origin: 'guide' }, SUB, 'test', NOW), false, 'no mark');
    const nonString = { ...OFFLINE_BODY, offline_token, requests: [{ poi_id: IDS[0] }, { poi_id: 7 }] };
    assertEquals(await provenOfflineDownload(nonString, SUB, 'test', NOW), false, 'an id that is not a string');
    Deno.env.delete(OFFLINE_DOWNLOAD_SECRET_ENV);
    assertEquals(await provenOfflineDownload({ ...OFFLINE_BODY, offline_token }, SUB, 'test', NOW), false, 'the secret missing');
  } finally {
    if (previous === undefined) Deno.env.delete(OFFLINE_DOWNLOAD_SECRET_ENV);
    else Deno.env.set(OFFLINE_DOWNLOAD_SECRET_ENV, previous);
  }
});
