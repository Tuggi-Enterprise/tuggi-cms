/**
 * GET /api/admin/document-changes — the document changes of partner people waiting for review
 * (#1426, BR-B2B-066 item 6.e.iii). Contract `parceiro-sem-local.md` §9.14.6.
 *
 * Admin only: the rows carry the whole document, now and new, and the `document_in_use` mark, which
 * never leaves an admin screen (5.b). `no-store`, so no proxy or browser keeps a copy.
 */

import { NextResponse } from 'next/server'
import { withAuth, withRateLimit } from '@/lib/auth-middleware'
import { listDocumentChanges } from '@/lib/services/document-change-service'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

export const GET = withRateLimit(60, 60_000)(
  withAuth({ roles: ['admin'] }, async () => {
    const changes = await listDocumentChanges()
    if (changes === null) {
      return NextResponse.json({ error: 'changes_unavailable' }, { status: 503, headers: NO_STORE })
    }
    return NextResponse.json({ changes }, { headers: NO_STORE })
  })
)
