/**
 * The admin sends the partner's logo (#1620; contract `docs/contracts/tuggi-do-parceiro.md` §5).
 *
 * `POST` multipart, field `file` → `{ logo_path, logo_url }`. For the partner with no account owner in
 * the portal: the file is born approved in the admin's name (BR-B2B-062 item 4.c, operator's decision
 * of 2026-12-18; BR-B2B-070 item 2: the brand only exists with the approved logo). PNG or JPEG by the magic
 * bytes, up to 2 MB, always stored as PNG (re-encoded without metadata), new file every time. `404 client_not_found` when the client does not exist.
 *
 * Gate: `withAuth({ roles: ['admin'] })`, then the service role.
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth-middleware'
import { getSupabaseService } from '@/lib/core/supabase-client'
import { logAuditEvent } from '@/lib/services/audit-service'
import { loadClientBrand, uploadAdminLogo } from '@/lib/services/partner-brand-service'
import { logoToPng } from '@/lib/partner-brand/logo-png'
import { LOGO_MAX_BYTES, isJpegBytes, isPngBytes, isUuid, partnerBrandErrorStatus, type PartnerBrandError } from '@/lib/partner-brand/brand'

function refuse(error: PartnerBrandError): NextResponse {
  return NextResponse.json({ error }, { status: partnerBrandErrorStatus(error) })
}

export const POST = withAuth<{ clientId: string }>({ roles: ['admin'] }, async (req, ctx, auth) => {
  const params = ctx.params ? await ctx.params : undefined
  if (!isUuid(params?.clientId)) return refuse({ code: 'invalid_client' })
  const clientId = params.clientId.toLowerCase()

  let form: FormData
  try {
    form = await req.formData()
  } catch {
    return refuse({ code: 'invalid_body' })
  }
  const file = form.get('file')
  if (!(file instanceof Blob) || file.size === 0) return refuse({ code: 'logo_missing' })
  if (file.size > LOGO_MAX_BYTES) return refuse({ code: 'logo_too_large' })
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (!isPngBytes(bytes) && !isJpegBytes(bytes)) return refuse({ code: 'logo_invalid_type' })
  // The database and the bucket only take PNG: JPEG is converted, and a PNG is re-encoded to drop trailing bytes.
  const png = await logoToPng(bytes)
  if (!png) return refuse({ code: 'logo_invalid_type' })
  if (png.length > LOGO_MAX_BYTES) return refuse({ code: 'logo_too_large' })

  const db = getSupabaseService()
  const saved = await uploadAdminLogo(db, clientId, png, auth.user.id)
  if (!saved.ok) return refuse(saved.error)

  await logAuditEvent({
    request: req,
    action: 'UPLOAD_PARTNER_LOGO',
    entity: 'CLIENT',
    entityId: clientId,
    userId: auth.user.id,
    userEmail: auth.user.email ?? null,
    description: `Partner ${clientId}: logo sent and approved by the admin (${saved.value.logo_path})`,
  })
  const read = await loadClientBrand(db, clientId)
  return NextResponse.json({ logo_path: saved.value.logo_path, logo_url: read.ok ? read.value.approved_logo_url : null })
})
