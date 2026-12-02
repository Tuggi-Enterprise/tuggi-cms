'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { RefreshCw, Activity, Globe } from 'lucide-react'
import { useTranslations, useLocale } from 'next-intl'
import { dashboardService, type RealtimeActiveUser } from '@/lib/services/dashboard-service'
import { LIVE_PIN_STATES, livePinColor, livePinState, livePinTitle } from '@/lib/dashboard/live-pin'
import { MapLegend } from '@/components/dashboard/MapLegend'
import { getSupabaseClient } from '@/lib/core/supabase-client'
import { RecentVisitCard, RecentVisit } from '@/components/dashboard/RecentVisitCard'
import { GoogleMapComponent } from '@/components/ui/GoogleMapComponent'
import { SectionHeader, WidgetCard } from '@/components/dashboard/WidgetCard'
import { CHART_COLORS } from '@/lib/constants/chart-colors'
import { DASHBOARD_PAGE, ERROR_PANEL, REPORT_ICON, REPORT_SUBTITLE, REPORT_TITLE, SECONDARY_ACTION } from '@/components/ui/page-shell'

/**
 * /dashboard/realtime: the radar of the last ten minutes, the map of who is on the road and the
 * feed of what was heard. Dashboard frame (docs/design/padrao-paginas-cms.md 4, #1320): the map
 * and the feed are `WidgetCard`s in the 8 + 4 row of `DashboardPage`; the `h1` stays because this
 * page, unlike the dashboard, opens with no numbers to stand for its name.
 */

export default function RealtimeDashboard() {
  const [activeUsers, setActiveUsers] = useState<RealtimeActiveUser[]>([])
  const [activePois, setActivePois] = useState<RecentVisit[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [lastSync, setLastSync] = useState<Date | null>(null)
  
  const t = useTranslations('Pages.Dashboard')
  const locale = useLocale()
  
  // Ref to hold the current polling interval so we can reset it reliably
  const pollingIntervalRef = useRef<NodeJS.Timeout | null>(null)

  // Fetch dashboard data
  const fetchRealtimeData = useCallback(async (isBackground = false) => {
    try {
      if (!isBackground) setIsLoading(true)
      
      const result = await dashboardService.getRealtimeActivity(600) // janela em segundos = 10 min (radar operacional)
      
      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to load realtime dashboard')
      }
      
      setActiveUsers(result.data.active_users || [])
      setActivePois(result.data.active_pois || [])
      setLastSync(new Date())
      setError(null)
      
      if (!isBackground) {
        console.log('✅ Realtime Dashboard active loaded:', result.data.active_users.length, 'users,', result.data.active_pois.length, 'POIs')
      }
    } catch (err) {
      console.error('Realtime Dashboard error:', err)
      setError(err instanceof Error ? err.message : 'Unknown error')
    } finally {
      setIsLoading(false)
    }
  }, [])

  // Initial load and setup realtime + polling (Hybrid approach)
  useEffect(() => {
    // 1. Initial Data Fetch
    fetchRealtimeData(false)
    
    // 2. Fallback Polling (Every 30 seconds)
    pollingIntervalRef.current = setInterval(() => {
      fetchRealtimeData(true)
    }, 30 * 1000)
    
    // 3. Setup Supabase Realtime Listener
    const supabase = getSupabaseClient()
    const channel = supabase.channel('realtime_interactions')
      // ⚠️ Só poi_visits no Realtime (evento raro). NÃO assinar route_trail/user_location_history:
      // são pings de GPS de alta frequência e estourariam a cota do Supabase Realtime.
      // A presença dos usuários no mapa vem do polling de 30s (getRealtimeActivity).
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'drive', table: 'poi_visits' },
        (payload: any) => {
          console.log('🔔 Realtime New Visit Detected!', payload)
          // Trigger immediate background refresh to grab full data (joined names, etc)
          fetchRealtimeData(true)
        }
      )
      .subscribe((status: string) => {
        console.log('📡 Realtime connection status:', status)
      })

    // Cleanup functions
    return () => {
      if (pollingIntervalRef.current) clearInterval(pollingIntervalRef.current)
      supabase.removeChannel(channel)
    }
  }, [fetchRealtimeData])

  // One pin per person, coloured and titled by the guide state (#1266, lib/dashboard/live-pin.ts).
  const mapMarkers = activeUsers.map(u => ({
    id: u.user_id,
    position: { lat: u.lat, lng: u.lng },
    title: livePinTitle(u, t),
    color: livePinColor(livePinState(u)),
  }))

  const mapCenter = activeUsers.length > 0 
    ? { lat: activeUsers[0].lat, lng: activeUsers[0].lng } 
    // Fallback to coordinates somewhat central if no users (Santiago, Chile as example)
    : { lat: -33.4489, lng: -70.6693 }

  const header = (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 className={REPORT_TITLE}>
          <Activity className={REPORT_ICON} aria-hidden="true" />
          {t('realtime.title')}
          <span className="ml-3 rounded-full bg-green-100 px-2 py-1 text-xs text-green-700 dark:bg-green-900/40 dark:text-green-400">{t('live')}</span>
        </h1>
        <p className={REPORT_SUBTITLE}>{t('realtime.subtitle')}</p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs text-gray-500 shadow-sm dark:border-gray-800 dark:bg-gray-900 dark:text-gray-400">
          <div className={`mr-2 h-2 w-2 rounded-full ${isLoading ? 'bg-yellow-400' : 'bg-green-500 animate-pulse'}`} />
          {lastSync ? `Sync: ${lastSync.toLocaleTimeString(locale)}` : t('realtime.syncing')}
        </div>

        <button
          type="button"
          onClick={() => fetchRealtimeData(false)}
          disabled={isLoading}
          className={`${SECONDARY_ACTION} inline-flex items-center gap-2 disabled:opacity-50`}
        >
          <RefreshCw className={`h-4 w-4 ${isLoading ? 'animate-spin text-tuggi-blue' : ''}`} aria-hidden="true" />
          {t('realtime.refresh_btn')}
        </button>
      </div>
    </div>
  )

  // Nothing read at all: the frame stays and the failure takes the place of the two cards.
  if (error && activeUsers.length === 0 && activePois.length === 0) {
    return (
      <div className={DASHBOARD_PAGE}>
        {header}
        <div role="alert" className={ERROR_PANEL}>
          <p className="text-sm font-semibold text-red-800 dark:text-red-300">{t('error')}</p>
          <p className="mt-1 text-sm text-red-800 dark:text-red-300">{error}</p>
          <button type="button" onClick={() => fetchRealtimeData(false)} className={`${SECONDARY_ACTION} mt-4 inline-flex items-center gap-2`}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            {t('retry')}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className={DASHBOARD_PAGE}>
      {header}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* The map: the main piece of the row, as on the dashboard. */}
        <WidgetCard padded={false} className="h-[460px] overflow-hidden lg:col-span-8 lg:h-[620px]">
          <div className="border-b border-gray-100 px-5 py-3 dark:border-gray-800">
            <SectionHeader
              as="h2"
              title={t('realtime.active_users_radar')}
              icon={Globe}
              iconColor={CHART_COLORS.blue}
              className="mb-0"
              right={
                <span className="shrink-0 rounded-md bg-tuggi-blue/10 px-2 py-1 text-xs font-bold text-primary-800 dark:text-tuggi-blue">
                  {activeUsers.length} {t('realtime.users_detected')}
                </span>
              }
            />
          </div>

          <div className="relative flex-1 bg-gray-100 dark:bg-gray-950">
            {isLoading && activeUsers.length === 0 ? (
              <div role="status" className="absolute inset-0 z-20 flex items-center justify-center bg-white/50 backdrop-blur-sm dark:bg-gray-900/50">
                <RefreshCw className="h-8 w-8 animate-spin text-tuggi-blue" aria-hidden="true" />
              </div>
            ) : (
              <div className="absolute inset-0">
                <GoogleMapComponent
                  center={mapCenter}
                  zoom={activeUsers.length > 0 ? 5 : 3} // Zoom out to show wider area
                  markers={mapMarkers}
                  className="w-full h-full"
                  height="100%"
                  enableDrawing={false}
                  showDrawingButton={false}
                />
                <MapLegend items={LIVE_PIN_STATES.map(s => ({ color: s.color, label: t(`live_pin.${s.state}`) }))} />
              </div>
            )}
          </div>
        </WidgetCard>

        {/* The feed: fixed height only from lg, where it sits beside the map (section 3, 390 px). */}
        <WidgetCard className="lg:col-span-4 lg:h-[620px]">
          <SectionHeader
            as="h2"
            title={t('realtime.recent_interactions')}
            icon={Activity}
            iconColor={CHART_COLORS.orange}
            right={<div className={`h-2 w-2 shrink-0 rounded-full ${isLoading ? 'bg-yellow-400' : 'bg-tuggi-orange animate-pulse'}`} />}
          />

          <div className="flex-1 space-y-2 overflow-y-auto pr-1 custom-scrollbar">
            {activePois.length > 0 ? (
              activePois.map((visit) => (
                <RecentVisitCard key={visit.visit_id} visit={visit} locale={locale} />
              ))
            ) : (
              <div className="flex h-full flex-col items-center justify-center py-12 text-center text-gray-500 dark:text-gray-400">
                <Activity className="mb-2 h-10 w-10" aria-hidden="true" />
                <p className="text-xs">{t('realtime.no_interactions_10m')}</p>
              </div>
            )}
          </div>
        </WidgetCard>
      </div>
    </div>
  )
}
