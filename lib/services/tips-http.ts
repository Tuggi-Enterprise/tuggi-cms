/**
 * #1612: the answer of every route of `app/api/tips/`: the data on success, `{ error, field? }` and the status of the
 * service on failure. One place, so the client gateway reads one shape.
 */
import { NextResponse } from 'next/server'
import type { Result } from '@/lib/services/revision-review-service'

export function answer<T>(result: Result<T>, shape: (data: T) => Record<string, unknown> = (d) => ({ data: d })) {
  if (!result.ok) return NextResponse.json({ error: result.error, ...(result.field ? { field: result.field } : {}) }, { status: result.status })
  return NextResponse.json(shape(result.data))
}
