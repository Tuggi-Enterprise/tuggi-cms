/**
 * GET /api/admin/partnerships/clients/{clientId}/document-history — the document changes of one
 * partner record (#1426, BR-B2B-066 item 6.e.vi). Contract `parceiro-sem-local.md` §9.14.6.
 *
 * The numbers leave masked. `?reveal=<changeId>` returns the two whole numbers of that change and
 * leaves an audit row first, the `revealCpf` pattern: the number is never in the page before the
 * click, and it only leaves with the row that says who saw it. Admin only, `no-store`.
 */

import { NextResponse } from 'next/server'
import { withAuth, withRateLimit } from '@/lib/auth-middleware'
import { logAuditEvent } from '@/lib/services/audit-service'
import { readDocumentHistory } from '@/lib/services/document-change-service'
import { changeIdOf, maskDocument, type PartnerDocument } from '@/lib/partner-requests/document-changes'
import { formatDocument } from '@/lib/partner-requests/queue'

export const dynamic = 'force-dynamic'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const NO_STORE = { 'Cache-Control': 'no-store' }

const masked = (document: PartnerDocument | null) =>
  document ? { type: document.type, country: document.country, number: maskDocument(document) } : null

const whole = (document: PartnerDocument | null) => (document ? formatDocument(document.type, document.number) : null)

export const GET = withRateLimit(120, 60_000)(
  withAuth<{ clientId: string }>({ roles: ['admin'] }, async (req, ctx, auth) => {
    const params = await ctx.params
    const clientId = params?.clientId
    if (!clientId || !UUID_PATTERN.test(clientId)) {
      return NextResponse.json({ error: 'invalid_client_id' }, { status: 400 })
    }

    const reveal = new URL(req.url).searchParams.get('reveal')
    const revealId = reveal === null ? null : changeIdOf(reveal)
    if (reveal !== null && revealId === null) return NextResponse.json({ error: 'invalid_change_id' }, { status: 400 })

    const history = await readDocumentHistory(clientId)
    if (history === null) return NextResponse.json({ error: 'history_unavailable' }, { status: 503, headers: NO_STORE })

    if (revealId !== null) {
      const entry = history.find((e) => e.change.changeId === revealId)
      if (!entry) return NextResponse.json({ error: 'not_found' }, { status: 404 })
      const audited = await logAuditEvent({
        request: req,
        action: 'REVEAL_PARTNER_DOCUMENT',
        entity: 'CLIENT',
        entityId: clientId,
        userId: auth.user.id,
        userEmail: auth.user.email ?? null,
        description: `Troca de documento ${revealId}: documentos mostrados`,
      })
      if (!audited) return NextResponse.json({ error: 'audit_failed' }, { status: 503 })
      return NextResponse.json({ from: whole(entry.from), to: whole(entry.change.next) }, { headers: NO_STORE })
    }

    const entries = history.map(({ change, from }) => ({
      changeId: change.changeId,
      status: change.status,
      requestedAt: change.requestedAt,
      decidedAt: change.decidedAt,
      reason: change.reason,
      termsVersion: change.termsVersion,
      from: masked(from),
      to: masked(change.next),
    }))
    return NextResponse.json({ entries }, { headers: NO_STORE })
  })
)
