/**
 * #1417: `register-diary-photo` registers the photo of a route draft of the places portal
 * (contract `portal-roteiros.md` §8.2), with the filter and the limit of the diary photo
 * (BR-ROTA-008 item 4). The handler is loaded as the platform runs it; bucket, SafeSearch and RPCs
 * are faked, and the trail shows which RPC ran with which arguments. The two bodies of the app
 * (`annotationId`, `diaryId`) still reach their own RPCs. The shared rules (formats, fail closed,
 * key fences) are proven in `tests/api/edge-diary-photo-registration.test.ts`.
 *
 * Run (in supabase/functions): ~/.deno/bin/deno test --allow-all --no-check \
 *   --import-map=_tests/import_map.json _tests/register-diary-photo.test.ts
 */
import { assert, assertEquals } from './assert.ts';
import { fetchCalls, loadHandler, network, request, scenario } from './harness.ts';
import { RATE_LIMIT_CONFIG } from '../_shared/rate-limiter.ts';

Deno.env.set('GOOGLE_VISION_API_KEY', 'test-vision-key');
const handler = await loadHandler('register-diary-photo');

const USER = '11111111-2222-4333-8444-555555555555';
const DRAFT = '22222222-3333-4444-8555-666666666666';
const POINT = '33333333-4444-4555-8666-777777777777';
const PHOTO = '44444444-5555-4666-8777-888888888888';
const OLD_COVER = `${USER}/route-drafts/${DRAFT}/55555555-6666-4777-8888-999999999999.jpg`;
const KEY = `${USER}/route-drafts/${DRAFT}/${PHOTO}.jpg`;
const TAKEN_AT = '2026-12-02T14:01:00.000Z';
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

const level = (a: Record<string, string>) => ({ responses: [{ safeSearchAnnotation: a }] });
const CLEAN = level({ adult: 'VERY_UNLIKELY', spoof: 'UNLIKELY', medical: 'UNLIKELY', violence: 'UNLIKELY', racy: 'POSSIBLE' });
const IMPROPER = level({ adult: 'VERY_LIKELY', spoof: 'UNLIKELY', medical: 'UNLIKELY', violence: 'UNLIKELY', racy: 'VERY_LIKELY' });

interface Trail {
  rpcArgs: Record<string, Record<string, unknown> | undefined>;
  downloaded: string[];
  removed: string[][];
}

/** The user, the bucket, the provider and each RPC's answer; returns what they were asked. */
function setUp(opts: {
  user?: string | null;
  vision?: unknown;
  rpc?: { data: unknown; error: { code?: string } | null };
} = {}): Trail {
  const trail: Trail = { rpcArgs: {}, downloaded: [], removed: [] };
  scenario.user = opts.user === null ? null : { id: opts.user ?? USER, is_anonymous: false };
  const answer = (name: string, fallback: unknown) => (args: Record<string, unknown> | undefined) => {
    trail.rpcArgs[name] = args;
    return opts.rpc ?? { data: fallback, error: null };
  };
  scenario.rpcs = {
    add_route_draft_photo_as: answer('add_route_draft_photo_as', [{ photo_id: PHOTO, created: true, replaced_storage_keys: [] }]),
    add_annotation_photo_as: answer('add_annotation_photo_as', [{ photo_id: PHOTO, created: true }]),
    add_diary_cover_photo_as: answer('add_diary_cover_photo_as', [{ photo_id: PHOTO, created: true, replaced_storage_keys: [] }]),
  };
  scenario.storage = {
    download: (_bucket, args) => {
      trail.downloaded.push(String(args[0]));
      return { data: new Blob([JPEG]), error: null };
    },
    remove: (_bucket, args) => {
      trail.removed.push(args[0] as string[]);
      return { data: [], error: null };
    },
  };
  network.reply = () => new Response(JSON.stringify(opts.vision ?? CLEAN), { status: 200 });
  return trail;
}

const draftBody = (over: Record<string, unknown> = {}) => ({
  photoId: PHOTO,
  draftId: DRAFT,
  pointId: POINT,
  storageKey: KEY,
  takenAt: TAKEN_AT,
  ...over,
});

async function call(body: unknown) {
  const res = await handler(request(body));
  return { status: res.status, body: await res.json() };
}

Deno.test('BR-ROTA-008 item 4 (#1417): a clean photo of a draft point is screened once and registered by add_route_draft_photo_as with the verified user', async () => {
  const trail = setUp();
  const out = await call(draftBody());
  assertEquals(out.status, 200);
  assertEquals(out.body, { photoId: PHOTO, created: true, replacedStorageKeys: [] });
  assertEquals(trail.downloaded, [KEY]);
  assertEquals(fetchCalls.filter((u) => u.startsWith('https://vision.googleapis.com/')).length, 1);
  const args = trail.rpcArgs.add_route_draft_photo_as as Record<string, unknown>;
  assertEquals({ ...args, p_screened_at: typeof args.p_screened_at }, {
    p_user_id: USER,
    p_photo_id: PHOTO,
    p_draft_id: DRAFT,
    p_point_id: POINT,
    p_storage_key: KEY,
    p_taken_at: TAKEN_AT,
    p_screened_at: 'string',
    p_attraction_id: null,
  });
  assertEquals(Object.keys(trail.rpcArgs), ['add_route_draft_photo_as']);
  assertEquals(trail.removed, []);
});

// ── #1495: the photo of a POI stop of the draft ─────────────────────────────

const POI = '77777777-8888-4999-8aaa-bbbbbbbbbbbb';

Deno.test('BR-ROTA-009 item 7.a (#1495): a clean photo of a POI stop is screened like a point photo and goes to the RPC with p_attraction_id and p_point_id null', async () => {
  const trail = setUp();
  const out = await call(draftBody({ pointId: undefined, attractionId: POI }));
  assertEquals(out.status, 200);
  assertEquals(out.body, { photoId: PHOTO, created: true, replacedStorageKeys: [] });
  assertEquals(trail.downloaded, [KEY]);
  assertEquals(fetchCalls.filter((u) => u.startsWith('https://vision.googleapis.com/')).length, 1);
  const args = trail.rpcArgs.add_route_draft_photo_as as Record<string, unknown>;
  assertEquals([args.p_point_id, args.p_attraction_id, args.p_draft_id, args.p_user_id], [null, POI, DRAFT, USER]);
  assertEquals(Object.keys(args).length, 8, 'the eight arguments of the signature of 20261208110000');
  assertEquals(trail.removed, []);
});

for (const [name, body] of [
  ['a point id and a POI id together', draftBody({ attractionId: POI })],
  ['a POI id that is not a uuid', draftBody({ pointId: null, attractionId: 'museum' })],
  ['a POI id without a draft id', { photoId: PHOTO, annotationId: POINT, attractionId: POI, storageKey: `${USER}/${DRAFT}/${PHOTO}.jpg`, takenAt: TAKEN_AT }],
] as const) {
  Deno.test(`#1495: ${name} is 400 invalid_body before the bucket and the RPC`, async () => {
    const trail = setUp();
    const out = await call(body);
    assertEquals(out.status, 400);
    assertEquals(out.body, { error: 'invalid_body' });
    assertEquals(trail.downloaded, []);
    assertEquals(Object.keys(trail.rpcArgs), []);
  });
}

Deno.test('BR-ROTA-009 item 7.a (#1495): a POI that is not a stop of the draft (TGW19) and a 4th photo of the stop (TGW16) are 409 with the code', async () => {
  for (const code of ['TGW19', 'TGW16']) {
    const trail = setUp({ rpc: { data: null, error: { code } } });
    const out = await call(draftBody({ pointId: null, attractionId: POI }));
    assertEquals(out.status, 409);
    assertEquals(out.body, { error: 'rpc_refused', code });
    assertEquals(trail.removed, [], 'a refused registration deletes nothing');
  }
});

Deno.test('BR-ROTA-009 item 7.a (#1495): an improper photo of a POI stop is deleted from the bucket and never registered', async () => {
  const trail = setUp({ vision: IMPROPER });
  const out = await call(draftBody({ pointId: null, attractionId: POI }));
  assertEquals(out.status, 422);
  assertEquals(trail.removed, [[KEY]]);
  assertEquals(Object.keys(trail.rpcArgs), []);
});

for (const [name, over] of [['pointId null', { pointId: null }], ['pointId absent', { pointId: undefined }]] as const) {
  Deno.test(`BR-ROTA-008 item 5 (#1417): ${name} is the draft's own cover, p_point_id null, and the replaced cover leaves the bucket`, async () => {
    const foreign = `99999999-2222-4333-8444-555555555555/route-drafts/${DRAFT}/x.jpg`;
    const otherDraft = `${USER}/route-drafts/66666666-7777-4888-8999-aaaaaaaaaaaa/x.jpg`;
    const trail = setUp({
      rpc: { data: [{ photo_id: PHOTO, created: true, replaced_storage_keys: [OLD_COVER, foreign, otherDraft, KEY] }], error: null },
    });
    const out = await call(draftBody(over));
    assertEquals(out.status, 200);
    assertEquals(out.body, { photoId: PHOTO, created: true, replacedStorageKeys: [OLD_COVER] });
    assertEquals((trail.rpcArgs.add_route_draft_photo_as as Record<string, unknown>).p_point_id, null);
    assertEquals(trail.removed, [[OLD_COVER]], 'only the old cover of this draft, never another folder nor the new key');
  });
}

for (const [name, over] of [
  ['a key in the user folder but outside the draft', { storageKey: `${USER}/${DRAFT}/${PHOTO}.jpg` }],
  ['a key in another draft', { storageKey: `${USER}/route-drafts/66666666-7777-4888-8999-aaaaaaaaaaaa/${PHOTO}.jpg` }],
  ['a key in another user draft folder', { storageKey: `99999999-2222-4333-8444-555555555555/route-drafts/${DRAFT}/${PHOTO}.jpg` }],
  ['a climb out of the draft folder', { storageKey: `${USER}/route-drafts/${DRAFT}/../x/${PHOTO}.jpg` }],
  ['the bare draft folder', { storageKey: `${USER}/route-drafts/${DRAFT}/` }],
  ['a draft id that is not a uuid', { draftId: 'x' }],
  ['a point id that is not a uuid', { pointId: 7 }],
  ['a draft id with an annotation id', { annotationId: POINT }],
  ['a draft id with a diary id', { diaryId: DRAFT }],
] as const) {
  Deno.test(`#1417: ${name} is 400 invalid_body, nothing read and no RPC`, async () => {
    const trail = setUp();
    const out = await call(draftBody(over));
    assertEquals(out.status, 400);
    assertEquals(out.body, { error: 'invalid_body' });
    assertEquals(trail.downloaded, []);
    assertEquals(Object.keys(trail.rpcArgs), []);
  });
}

Deno.test('#1417: a point id without a draft id is 400, it never turns an app body into something else', async () => {
  const trail = setUp();
  const out = await call({ photoId: PHOTO, annotationId: POINT, pointId: POINT, storageKey: `${USER}/${DRAFT}/${PHOTO}.jpg`, takenAt: TAKEN_AT });
  assertEquals(out.status, 400);
  assertEquals(Object.keys(trail.rpcArgs), []);
});

Deno.test('BR-ROTA-008 item 4 (#1417): an improper draft photo is deleted from the bucket and never registered', async () => {
  const trail = setUp({ vision: IMPROPER });
  const out = await call(draftBody());
  assertEquals(out.status, 422);
  assertEquals(out.body, { error: 'photo_refused', categories: ['adult', 'racy'] });
  assertEquals(trail.removed, [[KEY]]);
  assertEquals(Object.keys(trail.rpcArgs), []);
});

Deno.test('#1417: TGW19 and TGW16 of the draft RPC are 409 with the code; the RPC not deployed yet is 503 (fail closed)', async () => {
  for (const code of ['TGW19', 'TGW16']) {
    setUp({ rpc: { data: null, error: { code } } });
    const out = await call(draftBody());
    assertEquals(out.status, 409);
    assertEquals(out.body, { error: 'rpc_refused', code });
  }
  const trail = setUp({ rpc: { data: null, error: { code: 'PGRST202' } } });
  const out = await call(draftBody());
  assertEquals(out.status, 503);
  assertEquals(trail.removed, []);
});

Deno.test('#1417: the app bodies are unchanged, annotationId reaches add_annotation_photo_as and diaryId add_diary_cover_photo_as', async () => {
  let trail = setUp();
  let out = await call({ photoId: PHOTO, annotationId: POINT, storageKey: `${USER}/${DRAFT}/${PHOTO}.jpg`, takenAt: TAKEN_AT });
  assertEquals(out.status, 200);
  assertEquals(out.body, { photoId: PHOTO, created: true });
  assertEquals(Object.keys(trail.rpcArgs), ['add_annotation_photo_as']);

  trail = setUp();
  out = await call({ photoId: PHOTO, diaryId: DRAFT, storageKey: `${USER}/${DRAFT}/${PHOTO}.jpg`, takenAt: TAKEN_AT });
  assertEquals(out.status, 200);
  assertEquals(out.body, { photoId: PHOTO, created: true });
  assertEquals(Object.keys(trail.rpcArgs), ['add_diary_cover_photo_as']);
});

Deno.test('#1417: no user behind the token is 401, nothing read', async () => {
  const trail = setUp({ user: null });
  const out = await call(draftBody());
  assertEquals(out.status, 401);
  assertEquals(trail.downloaded, []);
});

Deno.test('#1417: 120 calls per hour per account, counted by the verified account even when every call comes from another IP', async () => {
  const limit = RATE_LIMIT_CONFIG['register-diary-photo'];
  assertEquals([limit.maxRequests, limit.windowSeconds], [120, 3600]);
  const account = '77777777-8888-4999-8aaa-bbbbbbbbbbbb';
  setUp({ user: account });
  // a body out of shape still counts: the limit runs before the body is read
  for (let i = 0; i < limit.maxRequests; i++) {
    const res = await handler(request({}));
    assert(res.status !== 429, `call ${i + 1} was limited`);
    await res.body?.cancel();
  }
  const out = await call(draftBody());
  assertEquals(out.status, 429);
  assertEquals(out.body, { error: 'rate_limited' });

  setUp({ user: USER });
  const other = await call(draftBody());
  assertEquals(other.status, 200, 'another account is not limited by the first one');
});

// ── #1433: the CMS server's entry, for the admin's "Ver como o parceiro" ──────────────────

const OWNER = '66666666-7777-4888-8999-aaaaaaaaaaaa';
const OWNER_KEY = `${OWNER}/route-drafts/${DRAFT}/${PHOTO}.jpg`;
const MACHINE_KEY = 'test-service-role-key';

/** The harness request, with the bearer and the view header swapped as the case needs. */
async function callAs(body: unknown, auth: { bearer: string; viewAs?: string }) {
  const base = request(body);
  const headers = new Headers(base.headers);
  headers.set('authorization', `Bearer ${auth.bearer}`);
  if (auth.viewAs !== undefined) headers.set('x-tuggi-view-as', auth.viewAs);
  const res = await handler(new Request(base.url, { method: 'POST', headers, body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
}

Deno.test('BR-B2B-062 item 4.b (#1433): a machine key with x-tuggi-view-as screens the draft photo and registers it for that account', async () => {
  const trail = setUp({ user: null });
  const out = await callAs(draftBody({ storageKey: OWNER_KEY }), { bearer: MACHINE_KEY, viewAs: OWNER.toUpperCase() });
  assertEquals(out.status, 200);
  assertEquals(trail.downloaded, [OWNER_KEY]);
  assertEquals(fetchCalls.filter((u) => u.startsWith('https://vision.googleapis.com/')).length, 1);
  const args = trail.rpcArgs.add_route_draft_photo_as as Record<string, unknown>;
  assertEquals([args.p_user_id, args.p_draft_id, args.p_point_id, args.p_storage_key], [OWNER, DRAFT, POINT, OWNER_KEY]);
});

Deno.test('BR-ROTA-008 item 4 (#1433): the view gets the same screening, an improper photo is deleted and never registered', async () => {
  const trail = setUp({ user: null, vision: IMPROPER });
  const out = await callAs(draftBody({ storageKey: OWNER_KEY }), { bearer: MACHINE_KEY, viewAs: OWNER });
  assertEquals(out.status, 422);
  assertEquals(trail.removed, [[OWNER_KEY]]);
  assertEquals(trail.rpcArgs, {});
});

Deno.test('#1433: a machine key without the header, or with one that is not a uuid, is 401 and reads nothing', async () => {
  for (const viewAs of [undefined, '', 'owner', `${OWNER}/x`]) {
    const trail = setUp({ user: null });
    const out = await callAs(draftBody({ storageKey: OWNER_KEY }), { bearer: MACHINE_KEY, viewAs });
    assertEquals(out.status, 401, String(viewAs));
    assertEquals(trail.downloaded, []);
    assertEquals(trail.rpcArgs, {});
  }
});

Deno.test("#1433: the view registers a route draft's photo only; the app's diary bodies are 400 and nothing is read", async () => {
  for (const body of [
    { photoId: PHOTO, annotationId: POINT, storageKey: `${OWNER}/${PHOTO}.jpg`, takenAt: TAKEN_AT },
    { photoId: PHOTO, diaryId: DRAFT, storageKey: `${OWNER}/${PHOTO}.jpg`, takenAt: TAKEN_AT },
  ]) {
    const trail = setUp({ user: null });
    const out = await callAs(body, { bearer: MACHINE_KEY, viewAs: OWNER });
    assertEquals(out.status, 400, JSON.stringify(Object.keys(body)));
    assertEquals(trail.downloaded, []);
    assertEquals(trail.rpcArgs, {});
  }
});

Deno.test('#1433: the view key outside the owner folder is 400, the header never widens the folder', async () => {
  const trail = setUp({ user: null });
  const out = await callAs(draftBody(), { bearer: MACHINE_KEY, viewAs: OWNER });
  assertEquals(out.status, 400);
  assertEquals(trail.downloaded, []);
});

Deno.test("#1433: a user's JWT with x-tuggi-view-as of another person registers in the JWT's own account, never the header's", async () => {
  let trail = setUp({ user: USER });
  let out = await callAs(draftBody(), { bearer: 'user-session-token', viewAs: OWNER });
  assertEquals(out.status, 200);
  assertEquals((trail.rpcArgs.add_route_draft_photo_as as Record<string, unknown>).p_user_id, USER);

  trail = setUp({ user: USER });
  out = await callAs(draftBody({ storageKey: OWNER_KEY }), { bearer: 'user-session-token', viewAs: OWNER });
  assertEquals(out.status, 400, "the header does not open the other person's folder");
  assertEquals(trail.rpcArgs, {});
});
