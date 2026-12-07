/**
 * #1479 (security review of #1478, finding 2): the page of a partner's site is fetched only when its host resolves to
 * public addresses, before the first request and before every redirect. Contract portal-roteiros.md §13.4.
 *
 * Run: deno test --allow-all --no-check --import-map=_tests/import_map.json _tests/public-fetch.test.ts
 */
import { assert, assertEquals } from './assert.ts';
import { BlockedHostError, isPublicAddress, publicOnlyFetch, type ResolveDns } from '../_shared/public-fetch.ts';
import { fetchPageText } from '../_shared/route-import-io.ts';

/** A resolver from a table: `name -> { A, AAAA }`; a name not in it has no address. */
function dns(table: Record<string, { A?: string[]; AAAA?: string[] }>): ResolveDns & { asked: string[] } {
  const asked: string[] = [];
  const resolve = ((host: string, type: 'A' | 'AAAA') => {
    asked.push(`${type} ${host}`);
    const records = table[host]?.[type];
    return records ? Promise.resolve(records) : Promise.reject(new Error('NotFound'));
  }) as ResolveDns & { asked: string[] };
  resolve.asked = asked;
  return resolve;
}

/** A fetch that answers from a table by URL and records what it was asked. */
function web(answers: Record<string, () => Response>) {
  const asked: string[] = [];
  const fetchFn = ((input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    asked.push(`${url} ${init?.redirect ?? 'follow'}`);
    const answer = answers[url];
    return Promise.resolve(answer ? answer() : new Response('not found', { status: 404 }));
  }) as typeof fetch;
  return { fetchFn, asked };
}

const PAGE = '<html><body><article>' + 'Vá cedo ao Forte Defensor Perpétuo, antes das excursões. '.repeat(6) + '</article></body></html>';
const html = () => new Response(PAGE, { headers: { 'content-type': 'text/html' } });
const to = (location: string) => () => new Response(null, { status: 302, headers: { location } });

Deno.test('#1479: private, loopback, link-local, metadata, shared and reserved addresses are not public; the rest is', () => {
  const blocked = [
    '10.0.0.1', '10.255.255.255', '127.0.0.1', '127.8.8.8', '169.254.169.254', '172.16.0.1', '172.31.255.254',
    '192.168.1.1', '100.64.0.1', '100.127.255.255', '0.0.0.0', '192.0.0.170', '192.0.2.1', '198.18.0.1',
    '198.51.100.7', '203.0.113.9', '224.0.0.1', '255.255.255.255', '240.0.0.1',
    '::', '::1', 'fe80::1', 'fe80::1%eth0', 'fc00::1', 'fd00:ec2::254', 'ff02::1', 'fec0::1', '2001:db8::1',
    '::ffff:127.0.0.1', '::ffff:169.254.169.254', '::ffff:a9fe:a9fe', '::10.0.0.1', '64:ff9b::10.1.2.3',
    '2002:0a00:0001::1', 'not-an-ip', '1.2.3.999',
  ];
  for (const ip of blocked) assert(!isPublicAddress(ip), `${ip} must be blocked`);
  const open = ['8.8.8.8', '172.32.0.1', '100.128.0.1', '169.255.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8', '64:ff9b::8.8.8.8', '2a03:2880:f12f:83:face:b00c:0:25de'];
  for (const ip of open) assert(isPublicAddress(ip), `${ip} must be public`);
});

Deno.test('#1479 §13.4: a host that resolves to 10.x, 127.x or 169.254.169.254 is refused before any request', async () => {
  const resolve = dns({
    'intranet.blog.test': { A: ['10.0.0.5'] },
    'loop.blog.test': { A: ['127.0.0.1'] },
    'meta.blog.test': { A: ['169.254.169.254'] },
    'v6.blog.test': { A: ['93.184.216.34'], AAAA: ['::1'] },
    'none.blog.test': {},
  });
  for (const host of ['intranet.blog.test', 'loop.blog.test', 'meta.blog.test', 'v6.blog.test', 'none.blog.test']) {
    const { fetchFn, asked } = web({ [`https://${host}/paraty`]: html });
    let error: unknown = null;
    await publicOnlyFetch(fetchFn, resolve)(`https://${host}/paraty`).catch((e) => (error = e));
    assert(error instanceof BlockedHostError, `${host}: ${error}`);
    assertEquals(asked, [], `${host}: nothing fetched`);
  }
  // an IP literal is judged as it is, with no lookup
  const literal = web({});
  let error: unknown = null;
  await publicOnlyFetch(literal.fetchFn, resolve)('http://169.254.169.254/latest/meta-data/').catch((e) => (error = e));
  assert(error instanceof BlockedHostError);
  assertEquals(literal.asked, []);
});

Deno.test('#1479 §13.4: every redirect is resolved again, and one that lands on a private address is never fetched', async () => {
  const resolve = dns({ 'blog.test': { A: ['93.184.216.34'] }, 'www.blog.test': { A: ['10.1.2.3'] }, 'cdn.test': { A: ['93.184.216.35'] } });

  // followed here (the caller did not ask for manual)
  const a = web({ 'https://blog.test/paraty': to('https://www.blog.test/paraty') });
  let error: unknown = null;
  await publicOnlyFetch(a.fetchFn, resolve)('https://blog.test/paraty').catch((e) => (error = e));
  assert(error instanceof BlockedHostError);
  assertEquals(a.asked, ['https://blog.test/paraty manual'], 'the first hop only: the private one is never asked');

  // the page reader follows by hand inside the same site; each hop comes back through the guard
  const b = web({ 'https://blog.test/paraty': to('https://www.blog.test/paraty'), 'https://www.blog.test/paraty': html });
  let detail = '';
  await fetchPageText(publicOnlyFetch(b.fetchFn, resolve), 'https://blog.test/paraty').catch((e) => (detail = e.message));
  assertEquals(detail, 'blocked address not public');
  assertEquals(b.asked, ['https://blog.test/paraty manual']);

  // a public chain is followed and read
  const c = web({ 'https://blog.test/old': to('/paraty'), 'https://blog.test/paraty': html });
  const page = await fetchPageText(publicOnlyFetch(c.fetchFn, resolve), 'https://blog.test/old');
  assert(page.includes('Forte Defensor Perpétuo'));
  assertEquals(c.asked, ['https://blog.test/old manual', 'https://blog.test/paraty manual']);

  // a follow-mode caller gets the last answer of a public chain
  const d = web({ 'https://blog.test/a': to('https://cdn.test/b'), 'https://cdn.test/b': html });
  const res = await publicOnlyFetch(d.fetchFn, resolve)('https://blog.test/a');
  assertEquals(res.status, 200);
  await res.body?.cancel();
  assertEquals(d.asked, ['https://blog.test/a manual', 'https://cdn.test/b manual']);
});

Deno.test('#1479: a resolver that fails or a runtime without DNS closes the door, never opens it', async () => {
  const failing: ResolveDns = () => Promise.reject(new Error('resolveDns unavailable'));
  const { fetchFn, asked } = web({ 'https://blog.test/paraty': html });
  let error: unknown = null;
  await publicOnlyFetch(fetchFn, failing)('https://blog.test/paraty').catch((e) => (error = e));
  assert(error instanceof BlockedHostError);
  assertEquals(asked, []);
});
