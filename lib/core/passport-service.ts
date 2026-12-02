/**
 * Passport Service - Gamification & Trip Exploration
 */


export interface PassportStats {
  total_trips: number
  total_passed_lifetime: number
  total_distance_km: number
  top_categories: Array<{
    category: string
    count: number
  }>
  /**
   * Municipalities of `drive.user_city_footprint`, the one count of cities (#1129, BR-MONETIZACAO-088
   * item 3): the cities mission and the app's Passaporte read the same number.
   */
  total_cities_count?: number
}

export interface POIExp {
  id: string
  name: string
  city: string
  osm_category?: string
  category: string
  latitude: number
  longitude: number
  visit_timestamp?: string
}

export interface TripExploration {
  trip_session_id: string
  user_id: string
  heard_count: number
  missed_count: number
  heard_pois: POIExp[]
  missed_pois: POIExp[]
  trail?: any
  buffer_meters: number
}

export class PassportService {
  /**
   * Fetch lifetime passport stats for a user. A failed read THROWS (#1323): it used to come back
   * as `null`, and the record printed "no trips yet" for a tourist whose read had failed.
   */
  static async getUserStats(supabase: any, userId: string): Promise<PassportStats | null> {
    const { data, error } = await supabase.schema('drive').rpc('get_user_passport_stats', { p_user_id: userId })
    if (error) {
      console.error('Error in PassportService.getUserStats:', error.code ?? error.message)
      throw error
    }
    return (data ?? null) as PassportStats | null
  }

  /**
   * Fetch exploration details for a specific trip
   */
  static async getTripExploration(supabase: any, tripSessionId: string, bufferMeters: number = 1000): Promise<TripExploration | null> {
    try {
      const { data, error } = await supabase.schema('drive').rpc('get_trip_exploration_stats', {
        p_trip_session_id: tripSessionId,
        p_buffer_meters: bufferMeters,
        p_include_missed: true
      })
      
      if (error) throw error
      return data as TripExploration
    } catch (err) {
      console.error('Error in PassportService.getTripExploration:', err)
      return null
    }
  }

  /**
   * List unique trips for a user (with POI counts). Throws on a failed read, like `getUserStats`:
   * an empty list is "no trips", and a failure is not that.
   */
  static async getUserTrips(supabase: any, userId: string) {
    const { data, error } = await supabase
      .schema('drive')
      .rpc('get_user_trips_with_stats', { p_user_id: userId })
    if (error) {
      console.error('Error in PassportService.getUserTrips:', error.code ?? error.message)
      throw error
    }
    return data ?? []
  }
}
