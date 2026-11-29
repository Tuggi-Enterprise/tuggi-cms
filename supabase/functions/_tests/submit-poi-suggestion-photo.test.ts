/**
 * #1338: the photo of a POI suggestion, `submit-poi-suggestion-photo` (BR-ROTA-010 item 2.b). The
 * user is the token's, never the body's; a file with place, date or device is deleted and refused
 * before the provider sees it; an improper photo is deleted and refused; the provider down
 * registers nothing and deletes nothing (fail closed); the same suggestion id sent again answers
 * the same row (retry after a lost answer). Bucket, provider and RPC are faked: no call leaves the
 * process. The JPEG fixtures are the app's (`tuggi-drive-v2/src/__tests__/fixtures/diaryPhoto`),
 * written by Apple's ImageIO, so the server check is proven on the same files as the app's twin.
 *
 * Run (in supabase/functions): ~/.deno/bin/deno test --allow-all --no-check \
 *   --import-map=_tests/import_map.json _tests/submit-poi-suggestion-photo.test.ts
 */
import { assert, assertEquals } from './assert.ts';
import {
  handlePoiSuggestionPhoto,
  parsePoiSuggestionPhotoBody,
  suggestionPhotoKey,
  type SubmitResult,
} from '../_shared/poi-suggestion-photo-registration.ts';
import { findPhotoMetadataProblem } from '../_shared/photo-metadata.ts';
import { parseSafeSearchResponse } from '../_shared/photo-moderation.ts';
import { RATE_LIMIT_CONFIG } from '../_shared/rate-limiter.ts';

const USER = '11111111-2222-4333-8444-555555555555';
const OTHER = '99999999-2222-4333-8444-555555555555';
const SUGGESTION = '33333333-4444-4555-8666-777777777777';
const POI = '44444444-5555-4666-8777-888888888888';
const KEY = `${USER}/poi-suggestions/${SUGGESTION}.jpg`;
const SCREENED_AT = '2026-11-29T12:05:00.000Z';

const fixture = (name: string) =>
  Deno.readFileSync(new URL(`./fixtures/photo-metadata/${name}`, import.meta.url));
const CLEAN_PHOTO = fixture('ios-camera.jpg');
const GPS_PHOTO = fixture('gallery-gps-only.jpg');
const DEVICE_PHOTO = fixture('gallery-original.jpg');

const level = (a: Record<string, string>) => ({ responses: [{ safeSearchAnnotation: a }] });
const SAFE = level({ adult: 'VERY_UNLIKELY', spoof: 'UNLIKELY', medical: 'UNLIKELY', violence: 'UNLIKELY', racy: 'POSSIBLE' });
const IMPROPER = level({ adult: 'VERY_LIKELY', spoof: 'UNLIKELY', medical: 'UNLIKELY', violence: 'UNLIKELY', racy: 'VERY_LIKELY' });

const body = (over: Record<string, unknown> = {}) => ({
  suggestionId: SUGGESTION,
  attractionId: POI,
  storageKey: KEY,
  ...over,
});

/** A fake RPC keyed by suggestion id, like the database: the second send of an id is not a new row. */
function fakes(opts: {
  vision?: unknown | Error;
  read?: 'found' | 'missing' | Error;
  bytes?: Uint8Array;
  rpcError?: string | null;
  removed?: boolean;
} = {}) {
  const rows = new Map<string, { user: string; poi: string }>();
  const trail = { classified: 0, removed: [] as string[], submitted: [] as Array<{ uid: string; at: string }> };
  const deps = {
    hasApiKey: true,
    now: () => new Date(SCREENED_AT),
    readPhoto: async () => {
      if (opts.read instanceof Error) throw opts.read;
      if (opts.read === 'missing') return { kind: 'missing' as const };
      return { kind: 'found' as const, bytes: opts.bytes ?? CLEAN_PHOTO };
    },
    classify: async () => {
      trail.classified++;
      const v = opts.vision ?? SAFE;
      if (v instanceof Error) throw v;
      return parseSafeSearchResponse(v);
    },
    removePhoto: async (key: string) => {
      trail.removed.push(key);
      return opts.removed ?? true;
    },
    submit: async (uid: string, photo: { suggestionId: string; attractionId: string }, at: string): Promise<SubmitResult> => {
      trail.submitted.push({ uid, at });
      if (opts.rpcError !== undefined) return { ok: false, code: opts.rpcError };
      const existing = rows.get(photo.suggestionId);
      if (existing && (existing.user !== uid || existing.poi !== photo.attractionId)) return { ok: false, code: 'TGQ01' };
      if (!existing) rows.set(photo.suggestionId, { user: uid, poi: photo.attractionId });
      return { ok: true, suggestionId: photo.suggestionId, status: 'pending', created: !existing };
    },
  };
  return { deps, trail, rows };
}

Deno.test('BR-ROTA-010 item 2.b: a clean photo without metadata becomes one pending suggestion, under the token user', async () => {
  const { deps, trail, rows } = fakes();
  const res = await handlePoiSuggestionPhoto(body(), USER, deps);
  assertEquals(res.status, 200);
  assertEquals(res.body, { suggestionId: SUGGESTION, status: 'pending', created: true });
  assertEquals(trail.submitted, [{ uid: USER, at: SCREENED_AT }]);
  assertEquals(rows.size, 1);
  assertEquals(trail.removed, []);
});

Deno.test('BR-ROTA-010 item 2.b: the same suggestion id sent again answers the same row, created false, no second row', async () => {
  const { deps, rows } = fakes();
  const first = await handlePoiSuggestionPhoto(body(), USER, deps);
  const again = await handlePoiSuggestionPhoto(body(), USER, deps);
  assertEquals(first.body.created, true);
  assertEquals(again.status, 200);
  assertEquals(again.body, { suggestionId: SUGGESTION, status: 'pending', created: false });
  assertEquals(rows.size, 1);
});

Deno.test('the user is the token\'s: a userId in the body is ignored, and a key in another folder is refused', async () => {
  const { deps, trail } = fakes();
  const spoof = await handlePoiSuggestionPhoto(body({ userId: OTHER, p_user_id: OTHER }), USER, deps);
  assertEquals(spoof.status, 200);
  assertEquals(trail.submitted[0].uid, USER);

  const foreign = await handlePoiSuggestionPhoto(
    body({ storageKey: `${OTHER}/poi-suggestions/${SUGGESTION}.jpg` }),
    USER,
    deps,
  );
  assertEquals(foreign.status, 400);
  assertEquals(trail.submitted.length, 1);
});

Deno.test('no user behind the token is 401, and nothing is read', async () => {
  const { deps, trail } = fakes();
  for (const uid of [null, '', 'not-a-uuid']) {
    const res = await handlePoiSuggestionPhoto(body(), uid, deps);
    assertEquals(res.status, 401);
  }
  assertEquals(trail.classified, 0);
  assertEquals(trail.submitted, []);
});

Deno.test('the key is the one the contract fixes, whole: another id, folder, traversal or format is 400', () => {
  const bad = [
    `${USER}/poi-suggestions/${POI}.jpg`,
    `${USER}/poi-suggestions/${SUGGESTION}.png`,
    `${USER}/poi-suggestions/${SUGGESTION}.heic`,
    `${USER}/poi-suggestions/${SUGGESTION}.jpg/../x.jpg`,
    `${USER}/diary/${SUGGESTION}.jpg`,
    `${USER}/poi-suggestions/../poi-suggestions/${SUGGESTION}.jpg`,
    `/${USER}/poi-suggestions/${SUGGESTION}.jpg`,
  ];
  for (const storageKey of bad) assertEquals(parsePoiSuggestionPhotoBody(body({ storageKey }), USER), null, storageKey);
  assertEquals(parsePoiSuggestionPhotoBody(body({ suggestionId: 'x' }), USER), null);
  assertEquals(parsePoiSuggestionPhotoBody(body({ attractionId: 42 }), USER), null);
  assertEquals(parsePoiSuggestionPhotoBody(null, USER), null);
  assert(parsePoiSuggestionPhotoBody(body({ storageKey: suggestionPhotoKey(USER, SUGGESTION, 'jpeg') }), USER));
});

Deno.test('BR-ROTA-010 item 2.b: a file with GPS or device data is deleted and refused, and the provider never sees it', async () => {
  for (const [bytes, problem] of [[GPS_PHOTO, 'gps'], [DEVICE_PHOTO, 'device']] as const) {
    const { deps, trail } = fakes({ bytes });
    const res = await handlePoiSuggestionPhoto(body(), USER, deps);
    assertEquals(res.status, 422);
    assertEquals(res.body, { error: 'photo_metadata', problem });
    assertEquals(trail.removed, [KEY]);
    assertEquals(trail.classified, 0);
    assertEquals(trail.submitted, []);
  }
});

Deno.test('a metadata refusal whose delete fails is 503, not a refusal, and nothing is registered', async () => {
  const { deps, trail } = fakes({ bytes: GPS_PHOTO, removed: false });
  const res = await handlePoiSuggestionPhoto(body(), USER, deps);
  assertEquals(res.status, 503);
  assertEquals(trail.submitted, []);
});

Deno.test('BR-ROTA-010 item 2.b: an improper photo is deleted and refused with its categories, and never queued', async () => {
  const { deps, trail } = fakes({ vision: IMPROPER });
  const res = await handlePoiSuggestionPhoto(body(), USER, deps);
  assertEquals(res.status, 422);
  assertEquals(res.body, { error: 'photo_refused', categories: ['adult', 'racy'] });
  assertEquals(trail.removed, [KEY]);
  assertEquals(trail.submitted, []);
});

Deno.test('BR-ROTA-010 item 2.b, fail closed: provider down, no key or bucket down register nothing and delete nothing', async () => {
  const cases = [
    fakes({ vision: new Error('vision 500') }),
    fakes({ read: new Error('storage 500') }),
  ];
  const noKey = fakes();
  noKey.deps.hasApiKey = false;
  cases.push(noKey);
  for (const { deps, trail } of cases) {
    const res = await handlePoiSuggestionPhoto(body(), USER, deps);
    assertEquals(res.status, 503);
    assertEquals(trail.submitted, []);
    assertEquals(trail.removed, []);
  }
});

Deno.test('an object not in the bucket answers TGQ06, the code the app reads as "upload again"', async () => {
  const { deps, trail } = fakes({ read: 'missing' });
  const res = await handlePoiSuggestionPhoto(body(), USER, deps);
  assertEquals(res.status, 409);
  assertEquals(res.body, { error: 'rpc_refused', code: 'TGQ06' });
  assertEquals(trail.submitted, []);
});

Deno.test('the refusals of the RPC reach the app with their code; anything else is 503', async () => {
  for (const code of ['TGQ01', 'TGQ02', 'TGQ03', 'TGQ04', 'TGQ05', 'TGQ06']) {
    const { deps } = fakes({ rpcError: code });
    const res = await handlePoiSuggestionPhoto(body(), USER, deps);
    assertEquals(res.status, 409, code);
    assertEquals(res.body, { error: 'rpc_refused', code });
  }
  for (const code of ['42501', 'XX000', null]) {
    const { deps } = fakes({ rpcError: code });
    const res = await handlePoiSuggestionPhoto(body(), USER, deps);
    assertEquals(res.status, 503, String(code));
  }
});

Deno.test('the server metadata check agrees with the app twin on the shared fixtures', () => {
  assertEquals(findPhotoMetadataProblem(CLEAN_PHOTO), null);
  assertEquals(findPhotoMetadataProblem(fixture('ios-gallery-reencoded.jpg')), null);
  assertEquals(findPhotoMetadataProblem(GPS_PHOTO), 'gps');
  assertEquals(findPhotoMetadataProblem(DEVICE_PHOTO), 'device');
  assertEquals(findPhotoMetadataProblem(new Uint8Array([0x89, 0x50, 0x4e, 0x47])), 'not_jpeg');
  assertEquals(findPhotoMetadataProblem(CLEAN_PHOTO.slice(0, 30)), 'unreadable');
});

Deno.test('the function has its own rate limit', () => {
  const limit = RATE_LIMIT_CONFIG['submit-poi-suggestion-photo'];
  assert(limit && limit.maxRequests > 0 && limit.windowSeconds > 0);
});
