/**
 * #1404, BR-CONTEUDO-010: the anti-abuse limit of generation is a server-only key. `drive.get_reward_settings` does
 * not serve it (the app never learns the limit), so the CMS page reads its value from the map and its unit from here.
 *
 * Run: npx tsx --import ./tests/api/setup/console-to-stderr.mjs --experimental-test-module-mocks --test \
 *   tests/api/reward-settings-server-only-units.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hintOf, labelOf, mergeRewardReads, ruleOf } from '@/lib/rewards/settings'

test('BR-CONTEUDO-010: the generation limit shows with its unit, count, though get_reward_settings leaves it out', () => {
  const merged = mergeRewardReads(
    { updated_at: '2026-12-10T00:00:00Z', settings: {} },
    { 'content.generation_daily_abuse_limit': 1000 }
  )
  const limit = merged.settings.find((s) => s.key === 'content.generation_daily_abuse_limit')
  assert.ok(limit, 'the key is on the page')
  assert.equal(limit.value, 1000)
  assert.equal(limit.unit, 'count')
})

test('BR-ROTA-009 item 7.g.iii (#1522): N of the creator route sample shows with its unit and its rule, though the app no longer gets it', () => {
  const merged = mergeRewardReads(
    { updated_at: '2026-12-10T00:00:00Z', settings: {} },
    { 'content.creator_route_full_stops': 2 }
  )
  const sample = merged.settings.find((s) => s.key === 'content.creator_route_full_stops')
  assert.ok(sample, 'the key is on the page')
  assert.equal(sample.value, 2)
  assert.equal(sample.unit, 'count')
  assert.equal(ruleOf('content.creator_route_full_stops'), 'BR-ROTA-009')
})

test('BR-B2B-045 item 11 (#1618): the free days of the Experiência have a label, their rule and a hint the operator reads before changing the number', () => {
  assert.equal(labelOf('place_trial.days'), 'Prazo grátis do Experiência (dias)')
  assert.equal(ruleOf('place_trial.days'), 'BR-B2B-045')
  assert.ok(hintOf('place_trial.days')?.includes('landing'))
})
