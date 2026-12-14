/**
 * THE STORY AUDIO THE FREE PARTNER GENERATED REACHES ITS ROW. BR-B2B-044 item 8, BR-B2B-051, #1567
 * (first as #1000, when the badge was a saved photo or story; both left the saved set on 2026-12-13).
 *
 * `loadClientDirectory` runs whole here with the service client stood in, because the fact has
 * two hops: the generations read keys it by submission, and the legacy mirror that carries it folds
 * into its client's row (#991). Proving either hop alone would let the other drop the badge.
 *
 * Mutations that turn this suite red:
 *  · reading any kind other than `story_audio`, or not requiring `audio_path` (a pending generation counts);
 *  · a read per submission instead of one pass by page;
 *  · `fold` not carrying the flag (the badge never reaches the client's row);
 *  · a page that is not followed (the 1001st row is lost);
 *  · a failed read failing the board instead of only the badge.
 *
 * Run with: npm run test:api
 */

import { test, before, beforeEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { NextIntlClientProvider } from 'next-intl'

import ptMessages from '@/messages/pt.json'
import type { ClientDirectoryRow } from '@/lib/services/partnership-service'

const CLIENT = '11111111-1111-4111-8111-111111111111'
const MIRROR = '22222222-2222-4222-8222-222222222222'

interface Read {
  table: string
  filters: [string, unknown][]
  range?: [number, number]
}

const w = {
  reads: [] as Read[],
  held: [] as { submission_id: string }[],
  heldError: null as { code: string } | null,
}

function reset(overrides: Partial<typeof w> = {}) {
  w.reads = []
  w.held = []
  w.heldError = null
  Object.assign(w, overrides)
}

const TABLES: Record<string, () => { data: unknown; error: unknown }> = {
  place_submissions: () => ({
    data: [
      {
        id: MIRROR,
        status: 'live',
        answers: { trade_name: 'Bar do Zé', city: 'Cabo Frio', state: 'RJ' },
        attraction_id: null,
        client_id: null,
        legacy_client_id: CLIENT,
        submitted_at: '2026-10-01T12:00:00.000Z',
        status_changed_at: '2026-10-01T12:00:00.000Z',
      },
    ],
    error: null,
  }),
  place_generations: () => ({ data: w.heldError ? null : w.held, error: w.heldError }),
}

function table(name: string) {
  const read: Read = { table: name, filters: [] }
  w.reads.push(read)
  const q = {
    select: () => q,
    eq: (column: string, value: unknown) => (read.filters.push([column, value]), q),
    not: (column: string, op: string, value: unknown) => (read.filters.push([column, `not ${op}`, value] as never), q),
    range: (from: number, to: number) => ((read.range = [from, to]), q),
    in: (column: string, value: unknown) => (read.filters.push([column, value]), q),
    order: () => q,
    limit: () => q,
    then: (resolve: (value: unknown) => unknown) => {
      const out = (TABLES[name] ?? (() => ({ data: [], error: null })))()
      if (name === 'place_generations' && read.range && Array.isArray(out.data)) {
        return resolve({ ...out, data: out.data.slice(read.range[0], read.range[1] + 1) })
      }
      return resolve(out)
    },
  }
  return q
}

const service = {
  schema: () => ({
    rpc: async (name: string) => {
      if (name === 'cms_client_directory') {
        return {
          data: {
            submissions: [],
            clients: [
              { id: CLIENT, name: 'Bar do Zé', city: 'Cabo Frio', state: 'Rio de Janeiro', country: 'Brazil', status: 'approved' },
            ],
            contracts: [],
            conferences: [],
            refusals: [],
            truncated: false,
          },
          error: null,
        }
      }
      return { data: [], error: null }
    },
    from: (name: string) => table(name),
  }),
}

// The operator's client only answers the places read, and a place read that throws is the
// documented degradation to "no places": this suite is about the held changes.
const operator = {} as never

let directory: typeof import('@/lib/services/partnership-service')

before(async () => {
  mock.module('@/lib/core/supabase-client', { namedExports: { getSupabaseService: () => service } })
  directory = await import('@/lib/services/partnership-service')
})

beforeEach(() => reset())

async function clientRow(): Promise<ClientDirectoryRow> {
  const { rows } = await directory.loadClientDirectory(operator)
  // The mirror folds into its client's record (#991): one row, the client's.
  assert.equal(rows.length, 1)
  assert.equal(rows[0].clientId, CLIENT)
  return rows[0]
}

function heldReads(): Read[] {
  return w.reads.filter((read) => read.table === 'place_generations')
}

test('BR-B2B-044 item 8: no generated audio, no badge and no error', async () => {
  const row = await clientRow()
  assert.equal(row.hasStoryAudio, false)
  // One pass, by kind and audio_path, never by a list of ids (the URL ceiling of `.in`).
  assert.deepEqual(heldReads().map((read) => read.filters), [[['kind', 'story_audio'], ['audio_path', 'not is', null]]])
})

test('BR-B2B-044 item 8: a generated audio marks the client row (through the mirror fold)', async () => {
  reset({ held: [{ submission_id: MIRROR }, { submission_id: MIRROR }] })
  const row = await clientRow()
  assert.equal(row.hasStoryAudio, true)
  assert.equal(heldReads().length, 1)
})

test('BR-B2B-044 item 8: an audio of another submission marks nothing here', async () => {
  reset({ held: [{ submission_id: '33333333-3333-4333-8333-333333333333' }] })
  assert.equal((await clientRow()).hasStoryAudio, false)
})

test('BR-B2B-044 item 8: the audio past the first page of 1000 rows still marks its row', async () => {
  const others = Array.from({ length: 1000 }, () => ({ submission_id: '33333333-3333-4333-8333-333333333333' }))
  reset({ held: [...others, { submission_id: MIRROR }] })
  assert.equal((await clientRow()).hasStoryAudio, true)
  assert.equal(heldReads().length, 2)
})

test('BR-B2B-044 item 8: a failed read loses the badge, never the board', async () => {
  reset({ held: [{ submission_id: MIRROR }], heldError: { code: '42P01' } })
  assert.equal((await clientRow()).hasStoryAudio, false)
})

test('BR-B2B-044 item 8: the badge reads `Áudio da história gerado`, and nothing without the audio', async () => {
  const { HeldBadges } = await import('@/components/admin/clients/shared/HeldBadges')
  const render = (hasStoryAudio: boolean) =>
    renderToStaticMarkup(
      // eslint-disable-next-line react/no-children-prop
      createElement(NextIntlClientProvider, {
        locale: 'pt',
        messages: { Clients: ptMessages.Clients },
        timeZone: 'America/Sao_Paulo',
        children: createElement(HeldBadges, { row: { hasStoryAudio } }),
      })
    )
  assert.equal(render(false), '')
  assert.match(render(true), />Áudio da história gerado</)
})
