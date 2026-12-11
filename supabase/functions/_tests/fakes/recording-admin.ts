/**
 * A service-role client for module tests that need the ARGUMENTS of each query (`fakes/supabase-js.ts` keeps only the
 * method names). Every query, storage upload and `fetch` lands in one `trail`, in order, so a test can prove that a write
 * happened before the first paid call.
 *
 * `answer` sees the query (schema, table or rpc, and every builder call with its arguments) and returns `{ data, error }`.
 */
export interface RecordedOp {
  method: string;
  args: unknown[];
}

export interface RecordedQuery {
  schema: string;
  target: string;
  kind: 'table' | 'rpc';
  rpcArgs?: Record<string, unknown>;
  ops: RecordedOp[];
}

export type Answer = (q: RecordedQuery) => { data: unknown; error: { code?: string; message?: string } | null };

export interface RecordingAdmin {
  // deno-lint-ignore no-explicit-any
  admin: any;
  queries: RecordedQuery[];
  /** `db:<target>:<methods>`, `storage:upload:<path>`, `fetch:<host>`, in the order they happened. */
  trail: string[];
}

const opsOf = (q: RecordedQuery) => q.ops.map((o) => o.method);

/** The arguments of the first builder call named `method`, or `undefined`. */
export const argsOf = (q: RecordedQuery, method: string): unknown[] | undefined => q.ops.find((o) => o.method === method)?.args;

/** Was this query a write (`insert`, `update`, `upsert`, `delete`)? */
export const writeOf = (q: RecordedQuery): string | undefined =>
  opsOf(q).find((m) => m === 'insert' || m === 'update' || m === 'upsert' || m === 'delete');

export function recordingAdmin(answer: Answer): RecordingAdmin {
  const queries: RecordedQuery[] = [];
  const trail: string[] = [];
  const builder = (q: RecordedQuery): unknown => {
    const proxy: unknown = new Proxy({}, {
      get(_t, prop) {
        if (prop === 'then') {
          return (ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) => {
            queries.push(q);
            trail.push(`db:${q.target}:${opsOf(q).join('.')}`);
            return Promise.resolve(answer(q)).then(ok, fail);
          };
        }
        return (...args: unknown[]) => {
          q.ops.push({ method: String(prop), args });
          return proxy;
        };
      },
    });
    return proxy;
  };
  const scope = (schema: string) => ({
    from: (target: string) => builder({ schema, target, kind: 'table', ops: [] }),
    rpc: (target: string, rpcArgs?: Record<string, unknown>) => builder({ schema, target, kind: 'rpc', rpcArgs, ops: [] }),
  });
  const admin = {
    ...scope('public'),
    schema: (name: string) => scope(name),
    storage: {
      from: (bucket: string) => ({
        upload: (path: string) => {
          trail.push(`storage:upload:${path}`);
          return Promise.resolve({ data: { path }, error: null });
        },
        remove: (paths: string[]) => {
          trail.push(`storage:remove:${paths.join(',')}`);
          return Promise.resolve({ data: null, error: null });
        },
        getPublicUrl: (path: string) => ({ data: { publicUrl: `http://supabase.test/storage/v1/object/public/${bucket}/${path}` } }),
      }),
    },
  };
  return { admin, queries, trail };
}

/** Routes `fetch` into the trail and answers it with `reply`. Returns the function that puts the real one back. */
export function recordFetch(trail: string[], reply: (url: string, body: string) => Response): () => void {
  const real = globalThis.fetch;
  globalThis.fetch = (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    trail.push(`fetch:${new URL(url).host}`);
    return Promise.resolve(reply(url, typeof init?.body === 'string' ? init.body : ''));
  };
  return () => {
    globalThis.fetch = real;
  };
}

/** An MP3 of `seconds` (MPEG 2 Layer III, 24 kHz, 32 kbps), the format Google answers. */
export function fakeMp3Base64(seconds: number): string {
  const frames = Math.round(seconds / 0.024);
  const out = new Uint8Array(frames * 96);
  for (let f = 0; f < frames; f++) out.set([0xff, 0xf3, 0x44, 0xc0], f * 96);
  return btoa(String.fromCharCode(...out));
}

/** Gemini and Google TTS: the composed short (`<master_description>`) and an MP3 of `seconds`. */
export function suppliersReply(opts: { short: string; seconds?: number; ttsStatus?: number }) {
  return (url: string, body: string): Response => {
    if (url.includes('texttospeech.googleapis.com')) {
      return opts.ttsStatus
        ? new Response('{}', { status: opts.ttsStatus })
        : new Response(JSON.stringify({ audioContent: fakeMp3Base64(opts.seconds ?? 11) }), { status: 200 });
    }
    const text = body.includes('SHORT version') ? `<master_description>${opts.short}</master_description>` : opts.short;
    return new Response(
      JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } }),
      { status: 200 },
    );
  };
}
