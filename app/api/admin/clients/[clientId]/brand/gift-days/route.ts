/**
 * The days of gift of the partner's @ (#1620; BR-B2B-071 item 1, contract `tuggi-do-parceiro.md` §5).
 *
 * `PATCH` `{ gift_days: number | null }` → `{ gift_days }`: one of the days of `partner.gift_day_packages`
 * (the list is the database's, read here, never typed) or `null` for none. Only the `gift_days` column.
 * `400 invalid_package` for a number outside the list, `404 client_not_found` for a client that does not exist.
 *
 * Gate: `withAuth({ roles: ['admin'] })`, then the service role.
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth-middleware'
import { getSupabaseService } from '@/lib/core/supabase-client'
import { logAuditEvent } from '@/lib/services/audit-service'
import { listGiftPackages, saveGiftDays } from '@/lib/services/partner-brand-service'
import { isUuid, parseGiftDays, partnerBrandErrorStatus, type PartnerBrandError } from '@/lib/partner-brand/brand'

function refuse(error: PartnerBrandError): NextResponse {
  return NextResponse.json({ error }, { status: partnerBrandErrorStatus(error) })
}

export const PATCH = withAuth<{ clientId: string }>({ roles: ['admin'] }, async (req, ctx, auth) => {
  const params = ctx.params ? await ctx.params : undefined
  if (!isUuid(params?.clientId)) return refuse({ code: 'invalid_client' })
  const clientId = params.clientId.toLowerCase()
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return refuse({ code: 'invalid_body' })
  }
  const parsed = parseGiftDays(body)
  if (!parsed.ok) return refuse(parsed.error)

  const db = getSupabaseService()
  const days = parsed.value.gift_days
  if (days !== null) {
    const packages = await listGiftPackages(db)
    if (!packages.ok) return refuse(packages.error)
    if (!packages.value.some((p) => p.days === days)) return refuse({ code: 'invalid_package' })
  }
  const saved = await saveGiftDays(db, clientId, days)
  if (!saved.ok) return refuse(saved.error)

  await logAuditEvent({
    request: req,
    action: 'SET_PARTNER_GIFT_DAYS',
    entity: 'CLIENT',
    entityId: clientId,
    userId: auth.user.id,
    userEmail: auth.user.email ?? null,
    description: days === null ? `Partner ${clientId}: gift days cleared` : `Partner ${clientId}: gift days ${days}`,
  })
  return NextResponse.json({ gift_days: saved.value.gift_days })
})
