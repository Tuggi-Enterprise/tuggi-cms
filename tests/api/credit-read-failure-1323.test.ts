/**
 * #1323: `readFailure` against the gate in front of the credit routes. `withAuth` answers
 * `{ error: string }`, not the typed `{ error: { code } }` of the route, and a CMS grant is not
 * idempotent (`outcome.ts`), so a 5xx must never come back as a refusal the dialog may resend.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFailure } from '@/components/admin/credit/errorText'
import { isRetryable, type GrantOutcome } from '@/components/admin/credit/outcome'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/** The decision `GrantCreditDialog.run` makes with what `readFailure` returns. */
const outcomeOf = (failure: Awaited<ReturnType<typeof readFailure>>): GrantOutcome =>
  failure.unreadable ? { kind: 'no_answer' } : { kind: 'refused', code: failure.code }

test('#1323: the 403 of withAuth, a string, is the forbidden state the panel has a sentence for', async () => {
  for (const message of ['Forbidden - Insufficient privileges', 'Forbidden - CMS access denied', 'forbidden']) {
    assert.deepEqual(await readFailure(json(403, { error: message })), { code: 'forbidden' })
  }
})

test('#1323: the 401 of withAuth is forbidden too, never "Código 401"', async () => {
  assert.deepEqual(await readFailure(json(401, { error: 'Unauthorized - Authentication required' })), { code: 'forbidden' })
})

test('#1323: a 5xx in JSON is an uncertain outcome and is never sent again', async () => {
  for (const body of [{ error: 'Internal server error' }, { error: { code: 'unknown' } }, { error: { code: 'not_multiple' } }, {}]) {
    const failure = await readFailure(json(500, body))
    assert.equal(failure.unreadable, true, JSON.stringify(body))
    assert.equal(isRetryable(outcomeOf(failure)), false, JSON.stringify(body))
  }
  assert.equal((await readFailure(json(502, { error: 'Bad gateway' }))).unreadable, true)
})

test('#1323: the typed 5xx that names its state keeps its code, and it is not retryable either', async () => {
  const failure = await readFailure(json(500, { error: { code: 'period_applied_no_record' } }))
  assert.equal(failure.code, 'period_applied_no_record')
  assert.equal(failure.unreadable, undefined)
  assert.equal(isRetryable(outcomeOf(failure)), false)
})

test('a typed 4xx refusal is still a refusal with its code, and it can be sent again', async () => {
  const failure = await readFailure(json(400, { error: { code: 'until_too_far' } }))
  assert.deepEqual(failure, { code: 'until_too_far' })
  assert.equal(isRetryable(outcomeOf(failure)), true)
  // The RPC's own 42501, typed, keeps working as before.
  assert.deepEqual(await readFailure(json(403, { error: { code: 'forbidden' } })), { code: 'forbidden' })
})

test('an HTML body is still unreadable, whatever the status', async () => {
  const html = new Response('<html>gateway timeout</html>', { status: 504 })
  assert.equal((await readFailure(html)).unreadable, true)
})
