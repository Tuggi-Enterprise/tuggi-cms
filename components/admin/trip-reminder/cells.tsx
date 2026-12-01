/**
 * Cells shared by the tables of the Painel tab (#1375, operator orders of 2026-12-01): who, by the
 * nickname only, and where, flag, country and city. The trips and wishes of `TripPanel` and the
 * hours of "now" of `TripNowCredits` read a person and a place the same way (BR-USUARIO-055 item 6.b
 * and 6.c), so the empty cell and the line with no destination look alike in all three.
 */

import { CountryFlag } from '@/components/ui/CountryFlag'
import { CELL, DIM } from '@/components/ui/dense-table'
import { UNKNOWN_VALUE } from '@/lib/format/unknown'

export function Who({ who }: { who: string | null }) {
  return <td className={CELL}>{who ?? <span className={DIM}>{UNKNOWN_VALUE}</span>}</td>
}

export function Where({ country, city, none }: { country: string | null; city: string | null; none: string }) {
  return (
    <td className={CELL}>
      {country ? (
        <span className="inline-flex flex-wrap items-center gap-x-2">
          <CountryFlag code={country} withName />
          {city ? <span>· {city}</span> : null}
        </span>
      ) : (
        <span className={DIM}>{none}</span>
      )}
    </td>
  )
}
