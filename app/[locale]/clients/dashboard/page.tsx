'use client'

/**
 * The client's panel of POIs, in the dashboard frame (padrao-paginas-cms section 4): the numbers
 * in a row of `StatCard`, the distribution in a `WidgetCard`. The `h1` stays, in the report
 * drawing: this is the page a client lands on, and it says whose panel it is (as the radar does).
 */

import { useCallback, useEffect, useState } from 'react'
import { CheckCircle, LayoutDashboard, Loader2, MapPin, RefreshCw, Users } from 'lucide-react'
import Link from 'next/link'
import { useTranslations } from 'next-intl'
import { useRouter } from '@/navigation'
import { useCmsUser } from '@/lib/hooks/useCmsUser'
import { StatCard } from '@/components/ui/StatCard'
import { SectionHeader, WidgetCard } from '@/components/dashboard/WidgetCard'
import { CHART_COLORS } from '@/lib/constants/chart-colors'
import {
  DASHBOARD_PAGE,
  ERROR_PANEL,
  REPORT_ICON,
  REPORT_SUBTITLE,
  REPORT_TITLE,
  SECONDARY_ACTION,
} from '@/components/ui/page-shell'

export default function ClientDashboardPage() {
  const t = useTranslations('Common')
  const [data, setData] = useState<any | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const router = useRouter()
  const { isCoordinator, isLoading: userLoading } = useCmsUser()

  // Coordenador não gerencia POIs (decisão de produto) → mandar para "Minha rede".
  // Evita cair neste painel de POIs, que além de irrelevante para ele mostra o
  // catálogo da plataforma enquanto o escopo de POI não é corrigido.
  useEffect(() => {
    if (!userLoading && isCoordinator) router.replace('/clients/coordinator')
  }, [userLoading, isCoordinator, router])

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/clients/dashboard')
      if (!res.ok) {
        const j = await res.json().catch(() => ({}))
        throw new Error(j?.error || 'Failed to load')
      }
      const json = await res.json()
      setData(json.data)
    } catch (err: any) {
      console.error('Client dashboard load error:', err)
      setError(err.message || 'Failed to load dashboard')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (userLoading || isCoordinator) return
    load()
  }, [userLoading, isCoordinator, load])

  const header = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className={REPORT_TITLE}>
          <LayoutDashboard className={REPORT_ICON} aria-hidden="true" />
          Meu Painel
        </h1>
        <p className={REPORT_SUBTITLE}>Visão resumida dos seus POIs</p>
      </div>
      <Link href="/clients/my-pois" className="text-sm font-semibold text-primary-800 hover:underline dark:text-tuggi-blue">
        Meus POIs
      </Link>
    </div>
  )

  if (userLoading || isCoordinator) {
    return (
      <div className={DASHBOARD_PAGE}>
        <p role="status" className="text-sm text-gray-500 dark:text-gray-400">Redirecionando…</p>
      </div>
    )
  }

  // Nothing read: the frame stays and the failure takes the place of the cards, with a way to retry.
  if (error) {
    return (
      <div className={DASHBOARD_PAGE}>
        {header}
        <div role="alert" className={ERROR_PANEL}>
          <p className="text-sm text-red-800 dark:text-red-300">Error: {error}</p>
          <button type="button" onClick={load} className={`${SECONDARY_ACTION} mt-3 inline-flex items-center gap-2`}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            {t('error.retry')}
          </button>
        </div>
      </div>
    )
  }

  if (!loading && !data) {
    return (
      <div className={DASHBOARD_PAGE}>
        {header}
        <p className="text-sm text-gray-500 dark:text-gray-400">No data</p>
      </div>
    )
  }

  const poiStats = data?.poiStats ?? {}
  const cityDistribution: { city: string; poi_count: number }[] = data?.cityDistribution ?? []
  const cmsUser = data?.cmsUser

  return (
    <div className={DASHBOARD_PAGE}>
      {header}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <StatCard size="compact" icon={MapPin} label="Total POIs" value={poiStats.total?.toLocaleString() ?? 0} color={CHART_COLORS.blue} isLoading={loading} />
        <StatCard size="compact" icon={CheckCircle} label="Aprovados" value={poiStats.approved ?? '-'} color={CHART_COLORS.green} isLoading={loading} />
        <StatCard size="compact" icon={Users} label="Usuario" value={cmsUser?.full_name || cmsUser?.email || ''} color={CHART_COLORS.orange} isLoading={loading} />
      </div>

      <WidgetCard>
        <SectionHeader as="h2" icon={MapPin} iconColor={CHART_COLORS.blue} title="Distribuição por cidade" />
        {loading ? (
          <div role="status" className="flex items-center justify-center py-8">
            <Loader2 className="h-6 w-6 animate-spin text-tuggi-blue" aria-hidden="true" />
            <span className="sr-only">{t('status.loading')}</span>
          </div>
        ) : cityDistribution.length === 0 ? (
          <p className="py-4 text-sm text-gray-500 dark:text-gray-400">Nenhuma cidade encontrada</p>
        ) : (
          <ul className="grid grid-cols-1 gap-x-6 md:grid-cols-2">
            {cityDistribution.map(c => (
              <li key={c.city} className="flex justify-between border-b border-gray-100 py-2 text-sm text-gray-800 dark:border-gray-800 dark:text-gray-200">
                <span>{c.city}</span>
                <span className="font-medium tabular-nums">{c.poi_count}</span>
              </li>
            ))}
          </ul>
        )}
      </WidgetCard>
    </div>
  )
}
