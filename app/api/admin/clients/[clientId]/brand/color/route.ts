/**
 * The color of the partner's brand (#1620; contract `tuggi-do-parceiro.md` §5, DS-MARCA-002).
 *
 * `PATCH` `{ color: '#RRGGBB' | null }` → `{ brand_color, brand_ink, brand_color_refusal }`. `null` clears.
 * The database pairs the ink and writes the audit row (`SET_PARTNER_BRAND_COLOR`, the session user as
 * `p_actor`), so this route does not call `logAuditEvent`. A color the database refuses by contrast comes
 * back `200` with `brand_color_refusal`. `422 invalid_color`, `404 client_not_found`,
 * `503 color_unavailable` while the function is not in the database.
 *
 * Gate: `withAuth({ roles: ['admin'] })`, then the service role.
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth-middleware'
import { getSupabaseService } from '@/lib/core/supabase-client'
import { saveBrandColor } from '@/lib/services/partner-brand-service'
import { isUuid, parseBrandColor, partnerBrandErrorStatus, type PartnerBrandError } from '@/lib/partner-brand/brand'

function refuse(error: PartnerBrandError): NextResponse {
  return NextResponse.json({ error }, { status: partnerBrandErrorStatus(error) })
}

export const PATCH = withAuth<{ clientId: string }>({ roles: ['admin'] }, async (req, ctx, auth) => {
  const params = ctx.params ? await ctx.params : undefined
  if (!isUuid(params?.clientId)) return refuse({ code: 'invalid_client' })
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return refuse({ code: 'invalid_body' })
  }
  const parsed = parseBrandColor(body)
  if (!parsed.ok) return refuse(parsed.error)

  const saved = await saveBrandColor(getSupabaseService(), params.clientId.toLowerCase(), parsed.value.color, auth.user.id)
  if (!saved.ok) return refuse(saved.error)
  return NextResponse.json(saved.value)
})
