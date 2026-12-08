/**
 * #1496: the CMS switches a POI on or off only through `core.cms_set_poi_active`, never by writing
 * `core.attractions.is_active`. BR-ROTA-009 item 8.e: the curation does not put back on the map what
 * the author who discovered the POI took off (`TGQ12` DETAIL `author_inactivated`). Contract
 * `docs/contracts/banco-para-cms.md`, "Ligar e desligar um POI".
 *
 * Run: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --experimental-test-module-mocks \
 *   --test tests/api/poi-active-1496.test.ts
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  PoiAuthorInactivatedError,
  readAuthorInactivated,
  setPoiActive,
} from '@/lib/core/poi-mutations-service'

const POI = '22222222-3333-4444-8555-666666666666'

type Answer = { data: unknown; error: { code?: string; details?: string } | null }

function fakeClient(rpcAnswer: Answer, rowAnswer: Answer = { data: null, error: null }) {
  const calls: Array<{ schema: string; op: string; target: string; args: unknown }> = []
  const client = {
    schema: (schema: string) => ({
      rpc: async (fn: string, args: unknown) => {
        calls.push({ schema, op: 'rpc', target: fn, args })
        return rpcAnswer
      },
      from: (table: string) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const q: any = {
          select: (cols: string) => (calls.push({ schema, op: 'select', target: table, args: cols }), q),
          update: (values: unknown) => (calls.push({ schema, op: 'update', target: table, args: values }), q),
          eq: () => q,
          maybeSingle: async () => rowAnswer,
          then: (ok: (v: unknown) => unknown) => Promise.resolve(rowAnswer).then(ok),
        }
        return q
      },
    }),
  }
  return { client, calls }
}

test('BR-ROTA-009 item 8.e (#1496): setPoiActive calls core.cms_set_poi_active by name and never updates is_active', async () => {
  for (const [active, state] of [[true, 'on_air'], [false, 'removed_by_team']] as const) {
    const { client, calls } = fakeClient({ data: state, error: null })
    assert.equal(await setPoiActive(client, POI, active), state)
    assert.deepEqual(calls, [{ schema: 'core', op: 'rpc', target: 'cms_set_poi_active', args: { p_attraction_id: POI, p_active: active } }])
  }
})

test('BR-ROTA-009 item 8.e (#1496): TGQ12 author_inactivated becomes the typed error the sheet shows as "Inativado pelo autor"', async () => {
  const { client } = fakeClient({ data: null, error: { code: 'TGQ12', details: 'author_inactivated' } })
  await assert.rejects(setPoiActive(client, POI, true), (e: unknown) => e instanceof PoiAuthorInactivatedError && e.code === 'TGQ12')
})

test('#1496: any other refusal reaches the caller as it came, and an answer outside the three states is an error', async () => {
  for (const error of [{ code: '42501' }, { code: 'P0002' }, { code: 'TGQ12', details: 'removed_by_team' }]) {
    const { client } = fakeClient({ data: null, error })
    await assert.rejects(setPoiActive(client, POI, true), (e: unknown) => !(e instanceof PoiAuthorInactivatedError) && (e as { code?: string }).code === error.code)
  }
  const { client } = fakeClient({ data: 'live', error: null })
  await assert.rejects(setPoiActive(client, POI, false), /unexpected answer/)
})

test('BR-ROTA-009 item 8.e (#1496): the sheet reads the author mark from inactivated_by_author_at; a failed read is unknown', async () => {
  const marked = fakeClient({ data: null, error: null }, { data: { inactivated_by_author_at: '2026-12-08T10:00:00Z' }, error: null })
  assert.equal(await readAuthorInactivated(marked.client, POI), true)
  assert.deepEqual(marked.calls, [{ schema: 'core', op: 'select', target: 'attractions', args: 'inactivated_by_author_at' }])
  assert.equal(await readAuthorInactivated(fakeClient({ data: null, error: null }, { data: { inactivated_by_author_at: null }, error: null }).client, POI), false)
  assert.equal(await readAuthorInactivated(fakeClient({ data: null, error: null }, { data: null, error: { code: '42501' } }).client, POI), null)
})
