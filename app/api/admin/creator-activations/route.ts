/**
 * #1594 (epic #1592): the creator activations. `GET` lists them; `POST { link }` creates the shadow profile of the
 * owner of a public Instagram or TikTok post (`lib/services/creator-activation-service.ts`).
 *
 * Two gates, as in `app/api/finance`: `withAuth` proves who calls (admin or editor), `requireModule` proves the
 * module `creator_activation` (admin always; an editor only with it granted). The create runs two paid Apify runs
 * at most, so it also has a rate limit, and up to 300 s.
 */
import { NextResponse, type NextRequest } from 'next/server'
import { cookies } from 'next/headers'
import { withAuth, withRateLimit } from '@/lib/auth-middleware'
import { MODULES } from '@/lib/modules'
import { requireModule } from '@/lib/modules/requireModule'
import { parseActivationLink } from '@/lib/creator-activation/creator-activation'
import { createActivation, listActivations } from '@/lib/services/creator-activation-service'

export const maxDuration = 300

const NO_STORE = { 'Cache-Control': 'no-store' }

export const GET = withAuth({ roles: ['admin', 'editor'] }, async () => {
  const gate = await requireModule(MODULES.CREATOR_ACTIVATION, await cookies())
  if (!gate.ok) return gate.response
  const listed = await listActivations()
  if (!listed.ok) return NextResponse.json({ error: listed.error }, { status: listed.status, headers: NO_STORE })
  return NextResponse.json({ activations: listed.data }, { headers: NO_STORE })
})

export const POST = withRateLimit(20, 60 * 60_000)(
  withAuth({ roles: ['admin', 'editor'] }, async (req: NextRequest, _ctx, auth) => {
    const gate = await requireModule(MODULES.CREATOR_ACTIVATION, await cookies())
    if (!gate.ok) return gate.response
    const body = (await req.json().catch(() => null)) as { link?: unknown } | null
    const link = parseActivationLink(body?.link)
    if (!link) return NextResponse.json({ error: 'invalid_link' }, { status: 400, headers: NO_STORE })
    const created = await createActivation(req, link, { id: auth.user.id, email: auth.user.email ?? null })
    if (!created.ok) return NextResponse.json({ error: created.error }, { status: created.status, headers: NO_STORE })
    return NextResponse.json({ activation: created.data }, { status: 201, headers: NO_STORE })
  })
)
