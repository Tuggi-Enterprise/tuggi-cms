/**
 * The date of a period grant, read and written in the operator's own day (#1323).
 *
 * `<input type="date">` hands back `YYYY-MM-DD`, and `new Date('YYYY-MM-DD')` reads that string as
 * midnight in UTC. In Brazil that is 21:00 of the day before, so a grant picked for 15/12 was
 * confirmed as 14/12 on the screen and in the button. Every step here builds the date from its
 * three numbers instead (`new Date(y, m - 1, d)`), which is the operator's local midnight.
 *
 * The other half: an empty or half-typed field is not a date, and `new Date('T23:59:59')` throws
 * `RangeError` on `toISOString()`. Computed during render, that took the whole CMS down the moment
 * "Prazo de acesso" was picked. Nothing here throws; an unreadable value is `null`.
 */

const DATE_INPUT = /^(\d{4})-(\d{2})-(\d{2})$/

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** A `Date` as the value of `<input type="date">`, in the browser's zone. */
export function toDateInput(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/**
 * The value of `<input type="date">` as local midnight, or `null` when it is empty, malformed or a
 * day that does not exist (`2026-02-30` would roll into March).
 */
export function parseDateInput(value: string): Date | null {
  const match = DATE_INPUT.exec(value)
  if (!match) return null
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const date = new Date(year, month - 1, day)
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null
  return date
}

/** The instant the route receives: the last second of the picked day, in the operator's zone. */
export function periodEndIso(value: string): string | null {
  const date = parseDateInput(value)
  if (!date) return null
  date.setHours(23, 59, 59, 0)
  return date.toISOString()
}

/**
 * The last day the field offers, BR-MONETIZACAO-017: one year from the grant, refused above that by
 * `maxPeriodEnd(now)` in the credit route. The route receives the END of the picked day, so the
 * same calendar day one year ahead lands after `now + 1 year` (unless it is picked at 23:59:59) and
 * comes back `until_too_far`. The last day the server accepts is the day before it.
 */
export function maxPeriodDate(now: Date = new Date()): string {
  const max = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  max.setFullYear(max.getFullYear() + 1)
  max.setDate(max.getDate() - 1)
  return toDateInput(max)
}

/**
 * The first day the field offers: tomorrow. The credit route asks the writer for whole days that
 * fit before the end of the picked day, and today fits none, so it is refused as `until_past`.
 */
export function minPeriodDate(now: Date = new Date()): string {
  return toDateInput(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1))
}

/** The picked day as the operator reads it; empty while the field holds no date. */
export function formatDateInput(value: string, locale: string): string {
  const date = parseDateInput(value)
  return date ? date.toLocaleDateString(locale) : ''
}
