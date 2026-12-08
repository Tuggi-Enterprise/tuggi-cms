import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { calculatePolygonArea } from '../../lib/utils/geometry'

/** Quadrado de `side` graus com o canto sudoeste em (lat, lng). */
function square(lat: number, lng: number, side: number) {
  return [
    { lat, lng },
    { lat, lng: lng + side },
    { lat: lat + side, lng: lng + side },
    { lat: lat + side, lng },
  ]
}

describe('calculatePolygonArea', () => {
  it('shrinks with the cosine of latitude', () => {
    // Same span in degrees, different latitudes: meridians converge, so the 60° cell must be
    // about half of the equatorial one. The old shoelace-over-radians returned them equal —
    // that is the bug this guards.
    const atEquator = calculatePolygonArea(square(0, 0, 0.1))
    const at60 = calculatePolygonArea(square(60, 0, 0.1))
    assert.ok(Math.abs(at60 / atEquator - 0.5) < 0.01, `esperado ~0.5, veio ${(at60 / atEquator).toFixed(4)}`)
  })

  it('matches the known area of a one-degree cell at the equator', () => {
    // 1° de latitude ≈ 111,19 km; no equador 1° de longitude vale o mesmo.
    // Área de referência ≈ 111.195² m² ≈ 1,2364e10 m², com 0,5% de tolerância.
    const area = calculatePolygonArea(square(0, 0, 1))
    const esperado = 12_308_778_361 // ST_Area(geography) medido no PostGIS
    assert.ok(Math.abs(area / esperado - 1) < 0.005, `esperado ~${esperado}, veio ${area}`)
  })

  it('no longer overestimates a Barcelona boundary by 1/cos(latitude)', () => {
    // Retângulo na latitude da Sagrada Família (41,4° N), que é onde o defeito apareceu:
    // lá a fórmula antiga gravou 21.213 m² para um boundary de 15.933 m² reais — 1,331×,
    // que é exatamente 1/cos(41,4°).
    const sagradaFamilia = [
      { lat: 41.402551, lng: 2.172567 },
      { lat: 41.402551, lng: 2.175877 },
      { lat: 41.404551, lng: 2.175877 },
      { lat: 41.404551, lng: 2.172567 },
    ]
    const area = calculatePolygonArea(sagradaFamilia)
    const postgis = 61_480 // ST_Area(geography) medido no PostGIS para este retângulo
    assert.ok(Math.abs(area / postgis - 1) < 0.01, `esperado ~${postgis}, veio ${area}`)
  })

  it('degenerate input is zero, not NaN', () => {
    assert.equal(calculatePolygonArea([]), 0)
    assert.equal(calculatePolygonArea([{ lat: 1, lng: 1 }, { lat: 2, lng: 2 }]), 0)
  })
})
