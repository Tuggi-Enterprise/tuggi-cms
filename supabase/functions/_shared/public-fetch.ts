/**
 * #1479: a `fetch` that only reaches public addresses, for a link someone else chose (the page of a partner's site in
 * `import-route-draft`). Before every request, and before every redirect it follows, the host is resolved
 * (`Deno.resolveDns`, A and AAAA) and refused when any of its addresses is private, loopback, link-local (the cloud
 * metadata at 169.254.169.254 included), shared, multicast or reserved, or when it resolves to nothing. An IP literal
 * is judged as it is. Security review of #1478, finding 2; contract `portal-roteiros.md` §13.4.
 *
 * What it does not close: the runtime resolves the name again when it connects, so a DNS answer that changes between
 * the two lookups (rebinding) is not caught. Deno has no way to pin the address of a `fetch`; the window is one
 * lookup, and the answer is a page of text that only the model reads.
 */

type Fetch = typeof fetch;

/** The A or AAAA records of a name; throws or answers empty when there are none. */
export type ResolveDns = (host: string, type: 'A' | 'AAAA') => Promise<string[]>;

export class BlockedHostError extends Error {
  constructor(readonly host: string, detail: string) {
    super(detail);
    this.name = 'BlockedHostError';
  }
}

/** The redirects followed for a caller that did not ask `redirect: 'manual'`. */
const REDIRECTS_MAX = 5;

const V4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function v4Public(ip: string): boolean {
  const m = V4.exec(ip);
  if (!m) return false;
  const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if ([a, b, c, Number(m[4])].some((n) => n > 255)) return false;
  if (a === 0 || a === 10 || a === 127) return false; // this network, private, loopback
  if (a === 100 && b >= 64 && b <= 127) return false; // shared (carrier NAT)
  if (a === 169 && b === 254) return false; // link-local, cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false; // private
  if (a === 192 && b === 168) return false; // private
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // protocol assignments, documentation
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // documentation
  if (a === 203 && b === 0 && c === 113) return false; // documentation
  if (a >= 224) return false; // multicast, reserved, broadcast
  return true;
}

/** The eight 16-bit groups of an IPv6 address, or `null`. Accepts `::` and a trailing dotted IPv4. */
function v6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  const tail: number[] = [];
  const dotted = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (dotted) {
    const parts = dotted[1].split('.').map(Number);
    if (parts.some((n) => n > 255)) return null;
    tail.push((parts[0] << 8) | parts[1], (parts[2] << 8) | parts[3]);
    s = s.slice(0, -dotted[1].length);
    if (s.endsWith(':') && !s.endsWith('::')) s = s.slice(0, -1);
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const parse = (h: string) => (h === '' ? [] : h.split(':').map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN)));
  const head = parse(halves[0]);
  const rest = halves.length === 2 ? parse(halves[1]) : [];
  const known = head.length + rest.length + tail.length;
  if ([...head, ...rest].some(Number.isNaN)) return null;
  if (halves.length === 1 && known !== 8) return null;
  if (halves.length === 2 && known > 7) return null;
  return [...head, ...Array(8 - known).fill(0), ...rest, ...tail];
}

function v6Public(ip: string): boolean {
  const g = v6Groups(ip);
  if (!g) return false;
  const v4Of = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  if (g.slice(0, 7).every((x) => x === 0)) return false; // :: and ::1
  // IPv4-mapped (::ffff:a.b.c.d), IPv4-compatible (::a.b.c.d) and NAT64 (64:ff9b::a.b.c.d) are judged as the IPv4
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) return v4Public(v4Of(g[6], g[7]));
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return v4Public(v4Of(g[6], g[7]));
  if ((g[0] & 0xfe00) === 0xfc00) return false; // unique local (fd00:ec2::254, the AWS metadata, included)
  if ((g[0] & 0xffc0) === 0xfe80) return false; // link-local
  if ((g[0] & 0xffc0) === 0xfec0) return false; // site-local (deprecated)
  if ((g[0] & 0xff00) === 0xff00) return false; // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false; // documentation
  if (g[0] === 0x2002) return v4Public(v4Of(g[1], g[2])); // 6to4 carries an IPv4
  return true;
}

/** Whether an address (IPv4 dotted or IPv6) is one the public internet routes to a third party. */
export function isPublicAddress(ip: string): boolean {
  return ip.includes(':') ? v6Public(ip) : v4Public(ip);
}

/** `Deno.resolveDns`, or a refusal when the runtime does not offer it (the guard never opens by itself). */
export const denoResolveDns: ResolveDns = (host, type) => {
  const resolve = (Deno as { resolveDns?: (h: string, t: 'A' | 'AAAA') => Promise<string[]> }).resolveDns;
  if (typeof resolve !== 'function') return Promise.reject(new Error('resolveDns unavailable'));
  return resolve(host, type);
};

/** Resolves the host of a URL and throws `BlockedHostError` unless every address it has is public. */
export async function assertPublicHost(url: URL, resolve: ResolveDns): Promise<void> {
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (V4.test(host) || host.includes(':')) {
    if (!isPublicAddress(host)) throw new BlockedHostError(host, 'address not public');
    return;
  }
  const answers = await Promise.all(
    (['A', 'AAAA'] as const).map((t) => resolve(host, t).then((r) => r, () => [] as string[])),
  );
  const addresses = answers.flat();
  if (addresses.length === 0) throw new BlockedHostError(host, 'no address');
  if (!addresses.every(isPublicAddress)) throw new BlockedHostError(host, 'address not public');
}

/**
 * `fetchFn` restricted to public hosts. With `redirect: 'manual'` the caller follows the redirects and each one comes
 * back here; otherwise this follows up to 5 by hand, checking the host of each hop.
 */
export function publicOnlyFetch(fetchFn: Fetch, resolve: ResolveDns = denoResolveDns): Fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    let url = new URL(input instanceof Request ? input.url : String(input));
    const manual = init?.redirect === 'manual';
    for (let hop = 0; hop <= REDIRECTS_MAX; hop++) {
      if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new BlockedHostError(url.hostname, 'scheme');
      await assertPublicHost(url, resolve);
      const res = await fetchFn(url.href, { ...init, redirect: 'manual' });
      const next = res.headers.get('location');
      if (manual || res.status < 300 || res.status >= 400 || !next) return res;
      await res.body?.cancel().catch(() => {});
      url = new URL(next, url);
    }
    throw new BlockedHostError(url.hostname, 'too many redirects');
  }) as Fetch;
}
