/**
 * #1340: the name row of a free tier partner place, once `generate-description` gave it a voice, is still the row
 * the paid story replaces when the partner starts paying (BR-B2B-016 items 1 and 10).
 *
 * The row is the fixture the Deno test of the Edge Function proves the function writes
 * (`supabase/functions/_tests/fixtures/partner-name-row/after-tts.json`), so the two sides of the contract read the
 * same `generation_meta`. The REAL `applyPartnerPlaceDescription` runs; only the database is faked.
 *
 * Run with: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --experimental-test-module-mocks --test
 *   tests/api/partner-name-row-after-tts-1340.test.ts
 */

import { test, before, mock } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { createDescriptionOperator, freshDescWorld, type DescRow } from './setup/fake-description-db'

const POI = '22222222-2222-4222-8222-222222222222'
const STORY = 'Meu avô Aurélio abriu a cantina em 1962, no galpão do antigo mercado de peixe.'
const AFTER_TTS: DescRow = JSON.parse(
  readFileSync(join(process.cwd(), 'supabase/functions/_tests/fixtures/partner-name-row/after-tts.json'), 'utf8')
).row

let svc: typeof import('@/lib/services/place-description-policy-service')

before(async () => {
  mock.module('@/lib/core/supabase-client', {
    namedExports: {
      getSupabaseService: () => ({ auth: { admin: { getUserById: async () => ({ data: null, error: null }) } } }),
    },
  })
  svc = await import('@/lib/services/place-description-policy-service')
})

test('BR-B2B-016 item 10 (#1340) · the voiced name row of a free partner is replaced by the paid story, not blocked', async () => {
  const w = freshDescWorld({ row: structuredClone(AFTER_TTS) })
  const out = await svc.applyPartnerPlaceDescription(
    POI,
    { story: STORY, acceptedPlanChoice: 'map_and_description' },
    createDescriptionOperator(w)
  )
  assert.equal(out, 'written')
  assert.equal(w.row?.description, STORY)
  assert.deepEqual(w.row?.generation_meta, { kind: 'partner_story_script' })
  assert.equal(w.row?.audio_url, null, 'the voice of the name never stays paired with the story')
})

test('#1340 · the trail the TTS pass used to write (tts_only) is what answered blocked', async () => {
  const w = freshDescWorld({ row: { ...structuredClone(AFTER_TTS), generation_meta: { kind: 'tts_only' } } })
  const out = await svc.applyPartnerPlaceDescription(
    POI,
    { story: STORY, acceptedPlanChoice: 'map_and_description' },
    createDescriptionOperator(w)
  )
  assert.equal(out, 'blocked')
  assert.equal(w.row?.description, AFTER_TTS.description)
})
