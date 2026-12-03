/**
 * POST /api/admin/document-changes/[changeId] `{ decision, reason? }` — approves, refuses or cancels
 * the document change of a partner person (#1426, BR-B2B-066 items 6.e.iii to 6.e.v). Contract
 * `parceiro-sem-local.md` §9.14.6.
 *
 * The database writes the document, the party and the rate only when it is null, never the
 * commission mark; this route declares nothing and writes only the audit row. `document_in_use` and
 * `not_in_review` are answers, not failures: 200 with the outcome. The refusal reason (1 to 500) stays
 * in the CMS, the panel never reads it (contract §9.14); the cancellation's is optional. Neither is logged: free text about a person.
 */

import { NextResponse } from 'next/server'
import { withAuth, withRateLimit } from '@/lib/auth-middleware'
import { logAuditEvent } from '@/lib/services/audit-service'
import { decideDocumentChange } from '@/lib/services/document-change-service'
import { changeIdOf, documentChangeReasonOf, type DocumentChangeDecision } from '@/lib/partner-requests/document-changes'

export const dynamic = 'force-dynamic'

const DECISIONS: readonly DocumentChangeDecision[] = ['approve', 'refuse', 'cancel']

const AUDIT = {
  approved: 'APPROVE_DOCUMENT_CHANGE',
  refused: 'REFUSE_DOCUMENT_CHANGE',
  canceled: 'CANCEL_DOCUMENT_CHANGE',
} as const

export const POST = withRateLimit(30, 60_000)(
  withAuth<{ changeId: string }>({ roles: ['admin'] }, async (req, ctx, auth) => {
    const params = await ctx.params
    const changeId = changeIdOf(params?.changeId)
    if (changeId === null) return NextResponse.json({ error: 'invalid_change_id' }, { status: 400 })

    let body: Record<string, unknown>
    try {
      body = (await req.json()) as Record<string, unknown>
    } catch {
      return NextResponse.json({ error: 'invalid_body' }, { status: 400 })
    }
    const decision = DECISIONS.find((d) => d === body?.decision)
    if (!decision) return NextResponse.json({ error: 'invalid_decision' }, { status: 400 })
    const reason = decision === 'approve' ? { reason: null } : documentChangeReasonOf(body.reason, decision === 'refuse')
    if (reason === null) return NextResponse.json({ error: 'invalid_reason' }, { status: 400 })

    const result = await decideDocumentChange(changeId, decision, reason.reason, auth.user.id)
    if (!result.ok) {
      const status = result.error === 'not_found' ? 404 : result.error === 'invalid_reason' ? 400 : 503
      return NextResponse.json({ error: result.error }, { status })
    }

    const kind = result.outcome.kind
    if (kind === 'approved' || kind === 'refused' || kind === 'canceled') {
      // No name, document or reason in the trail: the change id is enough.
      await logAuditEvent({
        userId: auth.user.id,
        userEmail: auth.user.email,
        action: AUDIT[kind],
        entity: 'CLIENT',
        entityId: String(changeId),
        description: `Troca de documento ${changeId}: ${kind}`,
        request: req,
      })
    }

    return NextResponse.json({ outcome: result.outcome })
  })
)
