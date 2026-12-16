// BR-EVENTO-009: the curated load by region. Santiago keeps its behaviour; Lagos reuses the same module
// with its own zone, country, file, source prefix and state spelling.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CURATED_FILE, EVENTS_REGIONS, LAGOS_REGION, SANTIAGO_REGION, cityCredit, curatedSourceConfig, isCuratedSource, localDayOf,
  parseCuratedEvents, toRecord,
} from '../../lib/osm-chile/events'
import { normalizeState } from '../../lib/shared/location-normalize'

const ev = (over: Record<string, unknown> = {}) => parseCuratedEvents([{
  title: 'Festa', description: null, start: '2026-12-20T00:00:00-03:00', end: '2026-12-21T00:00:00-03:00', occurrences: [], all_day: true,
  venue_name: null, venue_address: null, city: 'Maricá', lat: null, lon: null, image_url: null,
  source_name: 'Prefeitura de Maricá', source_url: 'https://www.marica.rj.gov.br/x', ...over,
}]).events[0]

test('BR-EVENTO-009: Santiago region keeps the legacy constants and source config', () => {
  assert.equal(SANTIAGO_REGION.file, CURATED_FILE)
  assert.deepEqual(curatedSourceConfig('Santiago'), curatedSourceConfig('Santiago', SANTIAGO_REGION))
  assert.equal(isCuratedSource({ adapter: 'file', config: curatedSourceConfig('Santiago') }), true)
})

test('BR-EVENTO-009 item 7: a Lagos source row is not a Santiago one, and owns its own file', () => {
  const cfg = curatedSourceConfig('Maricá', LAGOS_REGION)
  assert.equal(cfg.fetch.url, 'output/lagos/lagos-eventos.json')
  assert.equal(cfg.language, 'pt-br')
  assert.equal(isCuratedSource({ adapter: 'file', config: cfg }, LAGOS_REGION), true)
  assert.equal(isCuratedSource({ adapter: 'file', config: cfg }), false)
})

test('BR-EVENTO-009: all-day dates use the region zone (São Paulo, not Santiago)', () => {
  const e = ev()
  assert.equal(toRecord(e, 0, LAGOS_REGION).starts_at, localDayOf(e.start, 'America/Sao_Paulo'))
  assert.equal(localDayOf('2026-12-21T02:00:00Z', 'America/Sao_Paulo'), '2026-12-20')
})

test('BR-EVENTO-009 item 3: credit of Maricá lists both official domains', () => {
  const a = ev()
  const b = ev({ source_name: 'Natal Brasilidade', source_url: 'https://natalbrasilidade.com.br/y' })
  assert.equal(cityCredit([a, b]), 'Informações: Prefeitura de Maricá (marica.rj.gov.br); Natal Brasilidade (natalbrasilidade.com.br)')
})

test('Lagos: every city maps to the state the app already stores, and the registry has both regions', () => {
  assert.deepEqual(Object.keys(EVENTS_REGIONS).sort(), ['lagos', 'santiago'])
  for (const [city, raw] of Object.entries(LAGOS_REGION.cityStates)) {
    assert.equal(normalizeState(LAGOS_REGION.country, raw), 'Rio de Janeiro', city)
  }
  assert.equal(Object.keys(LAGOS_REGION.cityStates).length, 13)
})

test('BR-EVENTO-009 item 3: one agenda on two official domains lists both domains, once each', () => {
  const a = ev()
  const b = ev({ source_url: 'https://www.natalbrasilidade.com.br/y' })
  const c = ev({ source_url: 'https://www.natalbrasilidade.com.br/z' })
  assert.equal(cityCredit([a, b, c]), 'Informações: Prefeitura de Maricá (marica.rj.gov.br, natalbrasilidade.com.br)')
})
