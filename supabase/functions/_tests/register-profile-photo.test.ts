/**
 * #1431 (BR-B2B-062 item 4.b): `register-profile-photo` has a second entry for the CMS server, for the
 * admin's "Ver como o parceiro": one of our machine keys plus `x-tuggi-view-as: <owner>`. The photo is
 * then screened and set for that account by the same path as the owner's (BR-USUARIO-052 item 2.e). A
 * machine key without the header is no one; a user's JWT never reads the header.
 *
 * Run (in supabase/functions): ~/.deno/bin/deno test --allow-all --no-check \
 *   --import-map=_tests/import_map.json _tests/register-profile-photo.test.ts
 */
import { assertEquals } from './assert.ts';
import { fetchCalls, loadHandler, network, request, scenario } from './harness.ts';

Deno.env.set('GOOGLE_VISION_API_KEY', 'test-vision-key');
const handler = await loadHandler('register-profile-photo');

const USER = '11111111-2222-4333-8444-555555555555';
const OWNER = '66666666-7777-4888-8999-aaaaaaaaaaaa';
const PHOTO = '44444444-5555-4666-8777-888888888888';
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const MACHINE_KEY = 'test-service-role-key';

const level = (a: Record<string, string>) => ({ responses: [{ safeSearchAnnotation: a }] });
const CLEAN = level({ adult: 'VERY_UNLIKELY', spoof: 'UNLIKELY', medical: 'UNLIKELY', violence: 'UNLIKELY', racy: 'POSSIBLE' });
const IMPROPER = level({ adult: 'VERY_LIKELY', spoof: 'UNLIKELY', medical: 'UNLIKELY', violence: 'UNLIKELY', racy: 'VERY_LIKELY' });

interface Trail {
  rpcArgs: Record<string, unknown>[];
  downloaded: string[];
  removed: string[][];
}

function setUp(opts: { user?: string | null; vision?: unknown } = {}): Trail {
  const trail: Trail = { rpcArgs: [], downloaded: [], removed: [] };
  scenario.user = opts.user === null ? null : { id: opts.user ?? USER, is_anonymous: false };
  scenario.rpcs = {
    set_profile_photo_as: (args: Record<string, unknown> | undefined) => {
      trail.rpcArgs.push(args ?? {});
      return { data: { photo_key: args?.p_key }, error: null };
    },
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

/** The harness request, with the bearer and the view header swapped as the case needs. */
function call(body: unknown, auth: { bearer: string; viewAs?: string }) {
  const base = request(body);
  const headers = new Headers(base.headers);
  headers.set('authorization', `Bearer ${auth.bearer}`);
  if (auth.viewAs !== undefined) headers.set('x-tuggi-view-as', auth.viewAs);
  return handler(new Request(base.url, { method: 'POST', headers, body: JSON.stringify(body) })).then(async (res) => ({ status: res.status, body: await res.json() }));
}

Deno.test('BR-B2B-062 item 4.b (#1431): a machine key with x-tuggi-view-as screens the photo and sets it for that account', async () => {
  const trail = setUp({ user: null });
  const key = `${OWNER}/${PHOTO}.jpg`;
  const out = await call({ storageKey: key }, { bearer: MACHINE_KEY, viewAs: OWNER.toUpperCase() });
  assertEquals(out.status, 200);
  assertEquals(out.body, { photoKey: key });
  assertEquals(trail.downloaded, [key]);
  assertEquals(fetchCalls.filter((u) => u.startsWith('https://vision.googleapis.com/')).length, 1);
  assertEquals(trail.rpcArgs.length, 1);
  assertEquals(trail.rpcArgs[0].p_user_id, OWNER);
  assertEquals(trail.rpcArgs[0].p_key, key);
});

Deno.test('BR-USUARIO-052 item 2.e (#1431): the view gets the same screening, an improper photo is deleted and never set', async () => {
  const trail = setUp({ user: null, vision: IMPROPER });
  const key = `${OWNER}/${PHOTO}.jpg`;
  const out = await call({ storageKey: key }, { bearer: MACHINE_KEY, viewAs: OWNER });
  assertEquals(out.status, 422);
  assertEquals(trail.removed, [[key]]);
  assertEquals(trail.rpcArgs, []);
});

Deno.test('#1431: a machine key without the header, or with one that is not a uuid, is 401 and reads nothing', async () => {
  for (const viewAs of [undefined, '', 'owner', `${OWNER}/x`]) {
    const trail = setUp({ user: null });
    const out = await call({ storageKey: `${OWNER}/${PHOTO}.jpg` }, { bearer: MACHINE_KEY, viewAs });
    assertEquals(out.status, 401, String(viewAs));
    assertEquals(trail.downloaded, []);
    assertEquals(trail.rpcArgs, []);
  }
});

Deno.test('#1431: the view key outside the owner folder is 400, the header never widens the folder', async () => {
  const trail = setUp({ user: null });
  const out = await call({ storageKey: `${USER}/${PHOTO}.jpg` }, { bearer: MACHINE_KEY, viewAs: OWNER });
  assertEquals(out.status, 400);
  assertEquals(trail.downloaded, []);
});

Deno.test("#1431: a user's JWT with x-tuggi-view-as of another person sets the JWT's own account, never the header's", async () => {
  let trail = setUp({ user: USER });
  const own = `${USER}/${PHOTO}.jpg`;
  let out = await call({ storageKey: own }, { bearer: 'user-session-token', viewAs: OWNER });
  assertEquals(out.status, 200);
  assertEquals(trail.rpcArgs[0].p_user_id, USER);

  trail = setUp({ user: USER });
  out = await call({ storageKey: `${OWNER}/${PHOTO}.jpg` }, { bearer: 'user-session-token', viewAs: OWNER });
  assertEquals(out.status, 400, "the header does not open the other person's folder");
  assertEquals(trail.rpcArgs, []);
});
