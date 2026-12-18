import { NextRequest, NextResponse } from 'next/server'
import { RouteService, RouteWriteError } from '@/lib/services/route-service'
import { withAuth } from '@/lib/auth-middleware'
import { getSupabaseService } from '@/lib/core/supabase-client'
import { storedLineToLatLngs } from '@/lib/services/routing/route-geometry'
import { parseRouteOwnership } from '@/lib/routes/route-ownership'
import { classifyPublicationError, completeValidity, isUserRoute, needsCurrentValidity, parseRoutePublication } from '@/lib/routes/route-publication'

/**
 * PORTÃO (#780): `withAuth({ roles: ['admin', 'client'] })` nos três métodos. Quem chama é o editor
 * de `/routes` (`components/routes/RouteEditorModal`), tela que o proxy abre para `admin` e
 * `client` (`lib/navigation/access.ts#resolveAccess`). A escrita segue pelo client do cookie, e a
 * RLS de `core.custom_routes` continua valendo por baixo. Antes: só `getSession()`, que lê o
 * cookie sem revalidar o JWT.
 */
type Params = { id: string }

/** Nickname of the owner and start of the source trip of a user route; empty for a CMS route. */
async function readOwner(route: Record<string, unknown>): Promise<{ owner_nickname?: string | null; source_trip_started_at?: string | null }> {
  if (!isUserRoute(route)) return {}
  const service = getSupabaseService()
  const ownerId = typeof route.owner_user_id === 'string' ? route.owner_user_id : null
  const tripId = typeof route.source_trip_session_id === 'string' ? route.source_trip_session_id : null
  const [profile, trip] = await Promise.all([
    ownerId
      ? service.schema('drive').from('profiles').select('nickname').eq('id', ownerId).maybeSingle()
      : Promise.resolve({ data: null }),
    tripId
      ? service.schema('drive').from('trip_sessions').select('start_time').eq('id', tripId).maybeSingle()
      : Promise.resolve({ data: null }),
  ])
  return {
    owner_nickname: (profile.data as { nickname?: string } | null)?.nickname ?? null,
    source_trip_started_at: (trip.data as { start_time?: string } | null)?.start_time ?? null,
  }
}

/**
 * GET /api/routes/[id]
 * Get a single route by ID
 */
export const GET = withAuth<Params>({ roles: ['admin', 'client'] }, async (_request: NextRequest, ctx, auth) => {
  try {
    const supabaseAuth = auth.supabase
    const { id } = (await ctx.params) as Params

    const route = await RouteService.getRouteById(supabaseAuth, id)

    if (!route) {
      return NextResponse.json(
        { error: 'Route not found' },
        { status: 404 }
      )
    }

    // #945: who published a user route and from which trip (spec 8.2, "Owner"). BR-USUARIO-042:
    // the nickname only. Read with service_role because drive.* is not readable by the CMS JWT;
    // `get_custom_route` already proved this caller may see the route.
    const owner = await readOwner(route as unknown as Record<string, unknown>)

    // #790: the editor draws and keeps the stored line; it must not rebuild it from the stops.
    return NextResponse.json({ route: { ...route, ...owner, geometry_coords: storedLineToLatLngs(route.geometry) } })
  } catch (error) {
    console.error('GET /api/routes/[id] error:', error)
    return NextResponse.json(
      { error: (error as Error).message },
      { status: 500 }
    )
  }
})

/**
 * PUT /api/routes/[id]
 * Update a route
 * 
 * Body: {
 *   name?: string,
 *   description?: string,
 *   waypoints?: [{ lat, lng }],
 *   is_active?: boolean,
 *   snap_to_roads?: boolean,
 *   travel_mode?: 'car' | 'walk' | 'bike',   // #792
 *   partner_id?: uuid | null                 // #792, core.custom_route_partners
 * }
 */
export const PUT = withAuth<Params>({ roles: ['admin', 'client'] }, async (request: NextRequest, ctx, auth) => {
  try {
    const supabaseAuth = auth.supabase
    const { id } = (await ctx.params) as Params
    const body = await request.json()

    const ownership = parseRouteOwnership(body)
    if ('error' in ownership) {
      return NextResponse.json({ error: ownership.error }, { status: 400 })
    }

    // #945: visibility, slug, validity (BR-ROTA-003/004/005). Absent keys keep the column.
    const publication = parseRoutePublication(body)
    if ('error' in publication) {
      return NextResponse.json({ error: publication.error, code: publication.error }, { status: 400 })
    }

    // Get the authenticated user ID
    const userId = auth.user.id

    // BR-ROTA-004 item 3.b (#1623): one end in the body keeps the other as the row has it; the end sent back unchanged is not an edit
    if (needsCurrentValidity(publication.params)) {
      const { data: current, error: currentError } = await (supabaseAuth as any)
        .schema('core').from('custom_routes').select('valid_from, valid_until, cms_valid_until').eq('id', id).maybeSingle()
      if (currentError || !current) throw new Error(`Failed to read route validity: ${currentError?.message ?? 'not found'}`)
      publication.params = completeValidity(publication.params, current)
    }

    const route = await RouteService.updateRoute(supabaseAuth, id, {
      name: body.name,
      description: body.description,
      waypoints: body.waypoints,
      is_active: body.is_active,
      snap_to_roads: body.snap_to_roads,
      // Characteristics
      accessibility: body.accessibility,
      drivability: body.drivability,
      scenic_profile: body.scenic_profile,
      best_time: body.best_time,
      road_conditions: body.road_conditions,
      resources: body.resources,
      photogenic_rating: body.photogenic_rating,
      stops_count: body.stops_count,
      publication: Object.keys(publication.params).length > 0 ? publication.params : undefined,
    }, userId)

    // Persist extra fields not handled by RouteService
    const extras: Record<string, any> = { ...ownership.patch }
    if (body.country  !== undefined) extras.country = body.country
    if (body.region   !== undefined) extras.region  = body.region

    if (body.content_language) {
      // Merge content_language into existing metadata (preserve other fields)
      const { data: cur } = await (supabaseAuth as any)
        .schema('core').from('custom_routes').select('metadata').eq('id', id).single()
      extras.metadata = { ...(cur?.metadata ?? {}), content_language: body.content_language }
    }

    if (Object.keys(extras).length > 0) {
      const { error: extrasError } = await (supabaseAuth as any)
        .schema('core').from('custom_routes').update(extras).eq('id', id)
      if (extrasError) throw new Error(`Failed to save route fields: ${extrasError.message}`)
    }

    return NextResponse.json({ route })
  } catch (error) {
    console.error('PUT /api/routes/[id] error:', error)

    const code = error instanceof RouteWriteError ? classifyPublicationError(error.dbError) : null
    if (code) {
      return NextResponse.json({ error: code, code }, { status: code === 'route_removed_by_author' ? 409 : 400 })
    }

    if ((error as Error).message === 'Route not found') {
      return NextResponse.json(
        { error: 'Route not found' },
        { status: 404 }
      )
    }

    return NextResponse.json(
      { error: (error as Error).message },
      { status: 500 }
    )
  }
})

/**
 * DELETE /api/routes/[id]
 * Soft delete a route (marks as inactive)
 */
export const DELETE = withAuth<Params>({ roles: ['admin', 'client'] }, async (_request: NextRequest, ctx, auth) => {
  try {
    const supabaseAuth = auth.supabase
    const { id } = (await ctx.params) as Params

    // Get the authenticated user ID
    const userId = auth.user.id

    await RouteService.deleteRoute(supabaseAuth, id, userId)

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('DELETE /api/routes/[id] error:', error)
    return NextResponse.json(
      { error: (error as Error).message },
      { status: 500 }
    )
  }
})
