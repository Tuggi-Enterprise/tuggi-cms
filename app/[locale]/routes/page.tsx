'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { useSearchParams, useRouter, usePathname } from 'next/navigation'
import {
  Plus, Search, Route as RouteIcon, Edit, Trash2,
  Map as MapIcon, CheckCircle, XCircle, ChevronLeft, ChevronRight, Filter,
  History, RefreshCw, X, RotateCcw, Mountain, Building2,
  Trees, Wheat, Car, Accessibility, Globe, Link2, Check, Inbox,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { CELL, DIM, DenseTableScroller, HEAD_SOLO, HEAD_SOLO_NUM, NUM, ROW_HEAD } from '@/components/ui/dense-table'
import {
  CHECKBOX, CLEAR_FILTERS, ERROR_PANEL, ICON_BOX, MAIN, PAGE, PAGE_ROW, PAGER_BUTTON, PANEL, PRIMARY_ACTION,
  SEARCH_INPUT, SECONDARY_ACTION, SIDEBAR, SIDEBAR_HEADING, SIDEBAR_PANEL, SIDEBAR_SELECT, SIDEBAR_TITLE,
  SPINNER, STATE_PANEL, TAG, TOOLBAR, TOOLBAR_COUNT, TOOLBAR_LABEL, TOOLBAR_ROW,
} from '@/components/ui/page-shell'
import { RouteEditorModal } from '@/components/routes/RouteEditorModal'
import { useCmsUser } from '@/lib/hooks/useCmsUser'
import { useRouter as useLocalizedRouter } from '@/navigation'
import { appUserLabel } from '@/lib/format/user-identity'
import { UNKNOWN_VALUE } from '@/lib/format/unknown'
import {
  isUserRoute, routeAvailability, routeBadgeState, routeLink,
  type ModerationAction, type ReportSummary, type RouteBadgeState,
} from '@/lib/routes/route-publication'

// ─── Types ───────────────────────────────────────────────────────────────────

interface Route {
  id: string
  name: string
  description?: string
  client_id: string
  is_active: boolean
  created_at: string
  metadata?: { distance?: number; duration?: number }
  scenic_profile?: string[]
  drivability?: string
  accessibility?: string
  country?: string
  region?: string
  // #945, present only after migration 20261019110000
  slug?: string
  visibility?: string
  status?: string
  valid_from?: string | null
  valid_until?: string | null
  owner_user_id?: string | null
  moderation_reason?: string | null
  /** #1497: the hour of the removal; on `removed_by_author`, when the author deleted it (BR-ROTA-006 item 5.c.i). */
  removed_at?: string | null
  owner_nickname?: string | null
  in_review_queue?: boolean
  reports?: ReportSummary
}

/** Badge of the state (spec 8.1): text always next to the color. */
const AVAILABILITY_BADGE: Record<RouteBadgeState, { key: string; className: string }> = {
  ok:                    { key: 'state_active',             className: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' },
  not_yet_valid:         { key: 'state_active',             className: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' },
  expired:               { key: 'state_expired',            className: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300' },
  pending_review:        { key: 'state_review',             className: 'bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300' },
  paused:                { key: 'state_paused',             className: 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300' },
  removed_by_author:     { key: 'state_removed_author',     className: 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300' },
  removed_by_moderation: { key: 'state_removed_moderation', className: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300' },
}

/** A clickable row of the dense table (`PushCampaignListContent`). */
const ROW = 'group cursor-pointer border-t border-gray-100 hover:bg-gray-50 dark:border-gray-800 dark:hover:bg-gray-800/50'

// ─── Filter types ─────────────────────────────────────────────────────────────

interface Filters {
  search:        string
  status:        string   // '' | 'active' | 'inactive'
  country:       string
  drivability:   string   // '' | 'easy' | 'moderate' | 'demanding'
  accessibility: string   // '' | 'accessible' | 'partial' | 'not_accessible'
  scenic:        string[] // multi-select
}

const DEFAULT_FILTERS: Filters = {
  search: '', status: '', country: '', drivability: '', accessibility: '', scenic: [],
}

const SCENIC_OPTIONS = [
  { id: 'panoramic', label: 'Panorâmica', icon: Mountain },
  { id: 'historical', label: 'Histórica',  icon: Building2 },
  { id: 'nature',     label: 'Natureza',   icon: Trees },
  { id: 'urban',      label: 'Urbana',     icon: Building2 },
  { id: 'rural',      label: 'Rural',      icon: Wheat },
]

// ─── Page ────────────────────────────────────────────────────────────────────

export default function RoutesPage() {
  const t           = useTranslations('CustomRoutes')
  const tp          = useTranslations('CustomRoutes.publication')
  const locale      = useLocale()
  const searchParams = useSearchParams()
  const router      = useRouter()
  const pathname    = usePathname()
  const localizedRouter = useLocalizedRouter()
  const { isCoordinator, isLoading: cmsUserLoading } = useCmsUser()

  // Coordenador não acessa gestão de pontos (POIs/Rotas) → "Minha rede".
  useEffect(() => {
    if (!cmsUserLoading && isCoordinator) localizedRouter.replace('/clients/coordinator')
  }, [cmsUserLoading, isCoordinator, localizedRouter])

  // ── Routes state ────────────────────────────────────────────────────────
  const [routes,    setRoutes]    = useState<Route[]>([])
  const [total,     setTotal]     = useState(0)
  const [page,      setPage]      = useState(1)
  const [isLoading, setIsLoading] = useState(true)
  const PAGE_SIZE = 50

  // ── Filters state ────────────────────────────────────────────────────────
  const [filters, setFilters] = useState<Filters>(DEFAULT_FILTERS)

  // ── #945: origin, review queue, copy link ────────────────────────────────
  const [origin,      setOrigin]      = useState<'' | 'cms' | 'users'>('')
  const [queueOnly,   setQueueOnly]   = useState(false)
  const [publication, setPublication] = useState(false)          // migration applied
  const [reviewCount, setReviewCount] = useState<number | null>(null) // null = no queue for this user
  const [copiedId,    setCopiedId]    = useState<string | null>(null)
  const [loadError,   setLoadError]   = useState(false)
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // ── Modal state ──────────────────────────────────────────────────────────
  const [modalOpen,  setModalOpen]  = useState(false)
  const [editRouteId, setEditRouteId] = useState<string | undefined>(undefined)

  // ── Audit log state ──────────────────────────────────────────────────────
  const [auditOpen,       setAuditOpen]       = useState(false)
  const [auditRoute,      setAuditRoute]      = useState<Route | null>(null)
  const [auditLogs,       setAuditLogs]       = useState<any[]>([])
  const [auditLoading,    setAuditLoading]    = useState(false)

  // ── Known countries (for filter select) ──────────────────────────────────
  const [countries, setCountries] = useState<string[]>([])

  // ── Read URL params on mount ──────────────────────────────────────────────
  useEffect(() => {
    const editId = searchParams.get('editId')
    const mode   = searchParams.get('mode')
    if (editId) { setEditRouteId(editId); setModalOpen(true) }
    else if (mode === 'new') { setEditRouteId(undefined); setModalOpen(true) }
  }, [searchParams])

  // ── Fetch routes ──────────────────────────────────────────────────────────
  const fetchRoutes = useCallback(async (
    f: Filters = filters, p: number = page,
    o: '' | 'cms' | 'users' = origin, q: boolean = queueOnly,
  ) => {
    setIsLoading(true)
    setLoadError(false)
    try {
      const params = new URLSearchParams()
      if (f.search)        params.set('search',        f.search)
      if (f.status)        params.set('status',        f.status)
      if (f.country)       params.set('country',       f.country)
      if (f.drivability)   params.set('drivability',   f.drivability)
      if (f.accessibility) params.set('accessibility', f.accessibility)
      if (f.scenic.length) params.set('scenic',        f.scenic.join(','))
      if (o)               params.set('origin',        o)
      if (q)               params.set('queue',         '1')
      params.set('page',     String(p))
      params.set('pageSize', String(PAGE_SIZE))

      const res = await fetch(`/api/routes?${params}`)
      if (res.ok) {
        const data = await res.json()
        setRoutes(data.routes || [])
        setTotal(data.total || 0)
        setPublication(data.publication === true)
        setReviewCount(typeof data.reviewCount === 'number' ? data.reviewCount : null)
        // Collect unique countries for filter
        const found = [...new Set((data.routes || []).map((r: Route) => r.country).filter(Boolean))] as string[]
        setCountries(prev => [...new Set([...prev, ...found])])
      } else {
        setLoadError(true)
      }
    } catch (err) {
      console.error('Error fetching routes:', err)
      setLoadError(true)
    } finally {
      setIsLoading(false)
    }
  }, [filters, page, origin, queueOnly])

  useEffect(() => { fetchRoutes() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Filter helpers ────────────────────────────────────────────────────────
  const applyFilter = <K extends keyof Filters>(key: K, value: Filters[K]) => {
    const next = { ...filters, [key]: value }
    setFilters(next)
    setPage(1)
    if (key === 'search') {
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current)
      searchTimerRef.current = setTimeout(() => fetchRoutes(next, 1), 300)
    } else {
      fetchRoutes(next, 1)
    }
  }

  const toggleScenic = (id: string) => {
    const next = { ...filters, scenic: filters.scenic.includes(id) ? filters.scenic.filter(x => x !== id) : [...filters.scenic, id] }
    setFilters(next)
    setPage(1)
    fetchRoutes(next, 1)
  }

  const clearFilters = () => {
    setFilters(DEFAULT_FILTERS)
    setPage(1)
    fetchRoutes(DEFAULT_FILTERS, 1)
  }

  const hasActiveFilters = filters.search || filters.status || filters.country || filters.drivability || filters.accessibility || filters.scenic.length > 0

  // ── Modal helpers ─────────────────────────────────────────────────────────
  const openCreate = () => {
    setEditRouteId(undefined)
    setModalOpen(true)
    router.replace(`${pathname}?mode=new`)
  }

  const openEdit = (id: string) => {
    setEditRouteId(id)
    setModalOpen(true)
    router.replace(`${pathname}?editId=${id}`)
  }

  const closeModal = () => {
    setModalOpen(false)
    setEditRouteId(undefined)
    router.replace(pathname)
  }

  const handleSaved = (savedId: string) => {
    closeModal()
    fetchRoutes()
  }

  const handleDeleted = (deletedId: string) => {
    closeModal()
    fetchRoutes()
  }

  // ── Toggle status ─────────────────────────────────────────────────────────
  const toggleStatus = async (id: string, current: boolean) => {
    await fetch(`/api/routes/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_active: !current }),
    })
    setRoutes(prev => prev.map(r => r.id === id ? { ...r, is_active: !current } : r))
  }

  // ── #945: origin, queue, moderation, copy link ────────────────────────────
  const applyOrigin = (next: '' | 'cms' | 'users') => {
    setOrigin(next)
    setPage(1)
    fetchRoutes(filters, 1, next, queueOnly)
  }

  const toggleQueue = () => {
    const next = !queueOnly
    setQueueOnly(next)
    setPage(1)
    fetchRoutes(filters, 1, origin, next)
  }

  /** BR-ROTA-006. Remove confirms by sentence (DS-COMPONENTE-013); approve does not (reversible). */
  const moderate = async (route: Route, action: ModerationAction) => {
    if (action === 'remove' && !confirm(tp('remove_confirm', { name: route.name, owner: appUserLabel({ nickname: route.owner_nickname, user_id: route.owner_user_id }) }))) return
    const res = await fetch(`/api/routes/${route.id}/moderation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    })
    if (!res.ok) alert(t('editor.save_error'))
    fetchRoutes()
  }

  const copyLink = async (route: Route) => {
    if (!route.slug) return
    try {
      await navigator.clipboard.writeText(routeLink(route.slug))
      setCopiedId(route.id)
      setTimeout(() => setCopiedId(current => (current === route.id ? null : current)), 2000)
    } catch { /* clipboard refused: the icon does not change */ }
  }

  // ── Audit log ─────────────────────────────────────────────────────────────
  const openAudit = async (route: Route) => {
    setAuditRoute(route)
    setAuditOpen(true)
    setAuditLoading(true)
    try {
      const res = await fetch(`/api/routes/${route.id}/audit`)
      if (res.ok) { const d = await res.json(); setAuditLogs(d.logs || []) }
    } finally { setAuditLoading(false) }
  }

  // ── Format helpers ─────────────────────────────────────────────────────────
  const fmtDist = (m?: number) => {
    if (!m) return '--'
    return m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${m.toFixed(0)} m`
  }
  const fmtDur = (s?: number) => {
    if (!s) return '--'
    const m = Math.round(s / 60)
    return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m} min`
  }

  const totalPages = Math.ceil(total / PAGE_SIZE)

  // ─────────────────────────────────────────────────────────────────────────
  const segment = (active: boolean) => cn('py-1.5 px-2 rounded-lg text-xs font-semibold transition-all',
    active ? 'bg-tuggi-blue text-white' : 'bg-gray-50 dark:bg-gray-800 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700')

  return (
    <div className={PAGE}>
      <div className={PAGE_ROW}>

        {/* ── Rail: filters (padrao-paginas-cms 1, #1320) ─────────────────────── */}
        <aside className={SIDEBAR}>
          <div className={SIDEBAR_PANEL}>
            <div className="p-6 flex flex-col gap-5">

              {/* Header */}
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className={ICON_BOX}><Filter className="h-5 w-5 text-tuggi-blue" aria-hidden="true" /></div>
                  <h2 className={SIDEBAR_TITLE}>Filtros</h2>
                </div>
                {hasActiveFilters && (
                  <button type="button" onClick={clearFilters} title="Limpar filtros" aria-label="Limpar filtros" className={CLEAR_FILTERS}>
                    <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  </button>
                )}
              </div>

              {/* Review queue (#945, spec 8.1): admin only, after the migration */}
              {reviewCount !== null && (
                <button
                  type="button"
                  onClick={toggleQueue}
                  disabled={reviewCount === 0 && !queueOnly}
                  aria-pressed={queueOnly}
                  className={cn('w-full flex items-center justify-center gap-2 py-2.5 rounded-xl text-sm font-bold transition-all disabled:opacity-50 disabled:cursor-not-allowed',
                    queueOnly ? 'bg-tuggi-blue text-white' : 'bg-blue-50 text-blue-800 dark:bg-blue-900/30 dark:text-blue-200 hover:bg-blue-100'
                  )}
                >
                  <Inbox className="h-4 w-4" aria-hidden="true" />
                  {reviewCount === 0 && !queueOnly ? tp('review_queue_empty') : tp('review_queue', { count: reviewCount })}
                </button>
              )}

              {/* Search */}
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" aria-hidden="true" />
                <input
                  type="text"
                  value={filters.search}
                  onChange={e => applyFilter('search', e.target.value)}
                  placeholder="Buscar por nome..."
                  className={SEARCH_INPUT}
                />
                {filters.search && (
                  <button type="button" onClick={() => applyFilter('search', '')} aria-label="Limpar" className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-700 dark:hover:text-gray-300">
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>

              {/* Status */}
              <div>
                <h3 className={SIDEBAR_HEADING}>Status</h3>
                <div className="grid grid-cols-3 gap-1.5">
                  {[{ v: '', l: 'Todas' }, { v: 'active', l: 'Ativas' }, { v: 'inactive', l: 'Inativas' }].map(({ v, l }) => (
                    <button key={v} type="button" onClick={() => applyFilter('status', v)} aria-pressed={filters.status === v}
                      className={segment(filters.status === v)}>{l}</button>
                  ))}
                </div>
              </div>

              {/* Origin (#945) */}
              {publication && (
                <div>
                  <h3 className={SIDEBAR_HEADING}>{tp('origin_label')}</h3>
                  <div className="grid grid-cols-3 gap-1.5">
                    {([['', 'origin_all'], ['cms', 'origin_cms'], ['users', 'origin_users']] as const).map(([v, key]) => (
                      <button key={v} type="button" onClick={() => applyOrigin(v)} aria-pressed={origin === v}
                        className={segment(origin === v)}>{tp(key)}</button>
                    ))}
                  </div>
                </div>
              )}

              {/* Country */}
              {countries.length > 0 && (
                <div>
                  <h3 className={cn(SIDEBAR_HEADING, 'flex items-center gap-1')}>
                    <Globe className="h-3 w-3" aria-hidden="true" /> <label htmlFor="routes-country">País</label>
                  </h3>
                  <select
                    id="routes-country"
                    value={filters.country}
                    onChange={e => applyFilter('country', e.target.value)}
                    className={SIDEBAR_SELECT}
                  >
                    <option value="">Todos</option>
                    {countries.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </div>
              )}

              {/* Scenic Profile: native boxes, so the keyboard reaches them */}
              <div>
                <h3 className={SIDEBAR_HEADING}>Perfil Cênico</h3>
                <div className="space-y-1.5 px-1">
                  {SCENIC_OPTIONS.map(({ id, label }) => (
                    <label key={id} className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300 cursor-pointer">
                      <input type="checkbox" checked={filters.scenic.includes(id)} onChange={() => toggleScenic(id)} className={CHECKBOX} />
                      {label}
                    </label>
                  ))}
                </div>
              </div>

              {/* Drivability */}
              <div>
                <h3 className={cn(SIDEBAR_HEADING, 'flex items-center gap-1')}>
                  <Car className="h-3 w-3" aria-hidden="true" /> Dificuldade
                </h3>
                <div className="grid grid-cols-2 gap-1.5">
                  {[{ v: '', l: 'Todas' }, { v: 'easy', l: 'Fácil' }, { v: 'moderate', l: 'Moderada' }, { v: 'demanding', l: 'Exigente' }].map(({ v, l }) => (
                    <button key={v} type="button" onClick={() => applyFilter('drivability', v)} aria-pressed={filters.drivability === v}
                      className={segment(filters.drivability === v)}>{l}</button>
                  ))}
                </div>
              </div>

              {/* Accessibility */}
              <div>
                <h3 className={cn(SIDEBAR_HEADING, 'flex items-center gap-1')}>
                  <Accessibility className="h-3 w-3" aria-hidden="true" /> Acessibilidade
                </h3>
                <div className="space-y-1.5">
                  {[{ v: '', l: 'Todas' }, { v: 'accessible', l: 'Acessível' }, { v: 'partial', l: 'Parcial' }, { v: 'not_accessible', l: 'Não acessível' }].map(({ v, l }) => (
                    <button key={v} type="button" onClick={() => applyFilter('accessibility', v)} aria-pressed={filters.accessibility === v}
                      className={cn('w-full text-left py-1.5 px-3 rounded-lg text-xs transition-all',
                        filters.accessibility === v ? 'bg-tuggi-blue/10 text-primary-800 dark:text-tuggi-blue font-semibold' : 'text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-800'
                      )}>{l}</button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </aside>

        {/* ── Content ───────────────────────────────────────────────────────── */}
        <div className={MAIN}>

          {/* Summary bar: the h1, the total and the main action */}
          <div className={TOOLBAR}>
            <div className={TOOLBAR_ROW}>
              <div className="flex items-center gap-3 pl-2">
                <div className={ICON_BOX}><RouteIcon className="h-5 w-5 text-tuggi-blue" aria-hidden="true" /></div>
                <div className="flex flex-col">
                  <h1 className={TOOLBAR_LABEL}>{t('title')}</h1>
                  <span className={TOOLBAR_COUNT} aria-live="polite">{isLoading ? ' ' : total}</span>
                </div>
              </div>
              <div className="pr-2">
                <button type="button" onClick={openCreate} className={PRIMARY_ACTION}>
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  {t('create_new')}
                </button>
              </div>
            </div>
          </div>

          {isLoading ? (
            <div role="status" className={`${STATE_PANEL} flex flex-col items-center`}>
              <div className={SPINNER} />
              <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500">Carregando rotas...</p>
            </div>
          ) : loadError ? (
            <div role="alert" className={ERROR_PANEL}>
              <p className="text-sm text-red-800 dark:text-red-300">Não deu para carregar as rotas.</p>
              <button type="button" onClick={() => fetchRoutes()} className={`${SECONDARY_ACTION} mt-4 inline-flex items-center gap-2`}>
                <RefreshCw className="h-4 w-4" aria-hidden="true" /> Tentar de novo
              </button>
            </div>
          ) : routes.length === 0 && queueOnly ? (
            <div className={STATE_PANEL}>
              <div className="inline-flex p-4 bg-gray-100 dark:bg-gray-800 rounded-2xl mb-4">
                <Inbox className="h-8 w-8 text-gray-500 dark:text-gray-400" aria-hidden="true" />
              </div>
              <h3 className="text-xl font-bold text-gray-900 dark:text-white">{tp('review_empty_title')}</h3>
            </div>
          ) : routes.length === 0 ? (
            <div className={STATE_PANEL}>
              <div className="inline-flex p-4 bg-gray-100 dark:bg-gray-800 rounded-2xl mb-4">
                <MapIcon className="h-8 w-8 text-gray-500 dark:text-gray-400" aria-hidden="true" />
              </div>
              <h3 className="text-xl font-bold text-gray-900 dark:text-white mb-2">Nenhuma rota encontrada</h3>
              <p className="text-gray-500 dark:text-gray-400">
                {hasActiveFilters ? 'Os filtros aplicados não retornaram resultados.' : 'Você ainda não criou nenhuma rota customizada.'}
              </p>
              {hasActiveFilters ? (
                <button type="button" onClick={clearFilters} className={`${SECONDARY_ACTION} mt-6`}>
                  Limpar filtros
                </button>
              ) : (
                <button type="button" onClick={openCreate} className={`${PRIMARY_ACTION} mt-6 inline-flex`}>
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  {t('create_new')}
                </button>
              )}
            </div>
          ) : (
            <>
              {/* The dense table (DS-COMPONENTE-081): rows carry buttons, so the scroller needs no label */}
              <section className={`${PANEL} overflow-hidden`}>
              <DenseTableScroller>
              <table className="w-full border-collapse">
                <thead>
                  <tr>
                    <th scope="col" className={cn(HEAD_SOLO, 'left-0 z-20')}>Nome</th>
                    <th scope="col" className={HEAD_SOLO_NUM}>Distância</th>
                    <th scope="col" className={HEAD_SOLO_NUM}>Duração</th>
                    <th scope="col" className={HEAD_SOLO}>País / Região</th>
                    <th scope="col" className={HEAD_SOLO}>Status</th>
                    <th scope="col" className={cn(HEAD_SOLO, 'text-right')}>Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {routes.map(route => (
                    <tr
                      key={route.id}
                      className={ROW}
                      onClick={() => openEdit(route.id)}
                    >
                      <th scope="row" className={cn(ROW_HEAD, 'max-w-[220px] font-normal sm:max-w-[480px] group-hover:bg-gray-50 dark:group-hover:bg-gray-800/50')}>
                        <div className="flex items-center gap-3">
                          <div className="hidden w-9 h-9 bg-tuggi-blue/5 rounded-xl items-center justify-center group-hover:bg-tuggi-blue/10 transition-colors shrink-0 sm:flex">
                            <MapIcon className="h-4 w-4 text-tuggi-blue" aria-hidden="true" />
                          </div>
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-gray-900 dark:text-white leading-tight truncate">
                              {route.name}
                            </p>
                            {isUserRoute(route) && (
                              <p className="text-xs text-gray-500 mt-0.5">{tp('owner_user', { nickname: appUserLabel({ nickname: route.owner_nickname, user_id: route.owner_user_id }) })}</p>
                            )}
                            {route.in_review_queue && route.status === 'pending_review' && (
                              <p className="text-xs font-semibold text-blue-800 dark:text-blue-300 mt-0.5">
                                {tp('reason_filter', { category: route.moderation_reason || UNKNOWN_VALUE })}
                              </p>
                            )}
                            {route.in_review_queue && (route.reports?.count ?? 0) > 0 && (
                              <p className="text-xs font-semibold text-red-700 dark:text-red-300 mt-0.5">
                                {tp('reason_reports', { count: route.reports!.count, reasons: route.reports!.reasons.join(', ') || UNKNOWN_VALUE })}
                              </p>
                            )}
                            {route.description && (
                              <p className="text-xs text-gray-500 line-clamp-1 mt-0.5">{route.description}</p>
                            )}
                            {route.scenic_profile && route.scenic_profile.length > 0 && (
                              <div className="flex gap-1 mt-1">
                                {route.scenic_profile.slice(0, 3).map(p => (
                                  <span key={p} className={cn(TAG, 'px-1.5 py-0.5 text-[9px]')}>
                                    {p}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      </th>
                      <td className={NUM}>{fmtDist(route.metadata?.distance)}</td>
                      <td className={NUM}>{fmtDur(route.metadata?.duration)}</td>
                      <td className={CELL}>
                        {(route.country || route.region) ? (
                          <>
                            <span className="font-medium">{route.country}</span>
                            {route.region && <span className={cn(DIM, 'text-xs')}> · {route.region}</span>}
                          </>
                        ) : (
                          <span className={DIM}>—</span>
                        )}
                      </td>
                      <td className={cn(CELL, 'whitespace-nowrap')}>
                        {publication && route.status && (isUserRoute(route) || route.status !== 'active' || routeAvailability(route) === 'expired') ? (
                          <span className={cn('inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold',
                            AVAILABILITY_BADGE[routeBadgeState(route)].className)}>
                            {tp(AVAILABILITY_BADGE[routeBadgeState(route)].key)}
                          </span>
                        ) : (
                        <button
                          onClick={e => { e.stopPropagation(); toggleStatus(route.id, route.is_active) }}
                          className={cn(
                            'inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold transition-all',
                            route.is_active
                              ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400 hover:bg-green-200'
                              : 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-400 hover:bg-gray-200'
                          )}
                        >
                          {route.is_active ? <CheckCircle className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
                          {route.is_active ? 'Ativa' : 'Inativa'}
                        </button>
                        )}
                        {route.status === 'removed_by_author' && route.removed_at && (
                          <span className="mt-1 block text-[11px] text-gray-500">
                            {tp('removed_author_at', { when: new Date(route.removed_at).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' }) })}
                          </span>
                        )}
                        {route.visibility === 'link_only' && (
                          <span className="ml-1.5 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300">
                            <Link2 className="h-3 w-3" /> {tp('visibility_link_badge')}
                          </span>
                        )}
                      </td>
                      <td className={cn(CELL, 'text-right')}>
                        <div className="flex items-center justify-end gap-1">
                          {route.in_review_queue && (
                            <>
                              {/* BR-ROTA-006 item 3 (#1106): a version waiting for approval is decided in the
                                  approval queue, never by writing the route status. */}
                              {route.status === 'pending_review' ? (
                                <button
                                  onClick={e => { e.stopPropagation(); localizedRouter.push('/admin/route-review') }}
                                  className="px-3 py-1.5 rounded-lg text-xs font-bold bg-tuggi-blue text-white hover:opacity-90 transition-all"
                                >
                                  {tp('open_review')}
                                </button>
                              ) : (
                                <button
                                  onClick={e => { e.stopPropagation(); moderate(route, 'approve') }}
                                  className="px-3 py-1.5 rounded-lg text-xs font-bold bg-green-700 text-white hover:bg-green-800 transition-all"
                                >
                                  {tp('keep')}
                                </button>
                              )}
                              <button
                                onClick={e => { e.stopPropagation(); moderate(route, 'remove') }}
                                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-red-700 text-white hover:bg-red-800 transition-all"
                              >
                                {tp('remove')}
                              </button>
                            </>
                          )}
                          {route.slug && (
                            <button
                              onClick={e => { e.stopPropagation(); copyLink(route) }}
                              className="p-2 text-gray-500 hover:text-tuggi-blue hover:bg-tuggi-blue/10 rounded-lg transition-all"
                              title={copiedId === route.id ? tp('copied') : tp('copy_link')}
                              aria-label={copiedId === route.id ? tp('copied') : tp('copy_link')}
                            >
                              {copiedId === route.id ? <Check className="h-4 w-4 text-green-700" /> : <Link2 className="h-4 w-4" />}
                            </button>
                          )}
                          <button
                            onClick={e => { e.stopPropagation(); openAudit(route) }}
                            className="p-2 text-gray-500 hover:text-tuggi-blue hover:bg-tuggi-blue/10 rounded-lg transition-all"
                            title="Histórico"
                            aria-label="Histórico"
                          >
                            <History className="h-4 w-4" />
                          </button>
                          <button
                            onClick={e => { e.stopPropagation(); openEdit(route.id) }}
                            className="p-2 text-gray-500 hover:text-tuggi-blue hover:bg-tuggi-blue/10 rounded-lg transition-all"
                            title="Editar"
                            aria-label="Editar"
                          >
                            <Edit className="h-4 w-4" />
                          </button>
                          {/* A user route is removed by moderation, never switched off: is_active false
                              would read as "removed by the author" (core.custom_route_availability). */}
                          {!isUserRoute(route) && (
                          <button
                            className="p-2 text-gray-500 hover:text-red-700 hover:bg-red-50 rounded-lg transition-all"
                            title="Desativar"
                            aria-label="Desativar"
                            onClick={e => {
                              e.stopPropagation()
                              if (confirm('Desativar esta rota?')) toggleStatus(route.id, true)
                            }}
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </DenseTableScroller>
              </section>

              {/* Pagination */}
              {totalPages > 1 && (
                <div className="flex items-center justify-center gap-3 mt-8">
                  <button
                    type="button"
                    onClick={() => { const p = page - 1; setPage(p); fetchRoutes(filters, p) }}
                    disabled={page === 1}
                    aria-label="Anterior"
                    className={PAGER_BUTTON}
                  >
                    <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <span className="text-sm font-medium text-gray-500 dark:text-gray-400">
                    Página <strong>{page}</strong> de <strong>{totalPages}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => { const p = page + 1; setPage(p); fetchRoutes(filters, p) }}
                    disabled={page === totalPages}
                    aria-label="Próxima"
                    className={PAGER_BUTTON}
                  >
                    <ChevronRight className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* ── Route Editor Modal ─────────────────────────────────────────────── */}
      <RouteEditorModal
        routeId={editRouteId}
        isOpen={modalOpen}
        onClose={closeModal}
        onSaved={handleSaved}
        onDeleted={handleDeleted}
      />

      {/* ── Audit Log Modal ────────────────────────────────────────────────── */}
      {auditOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm" onClick={() => setAuditOpen(false)}>
          <div className="bg-white dark:bg-gray-900 w-full max-w-2xl rounded-3xl shadow-2xl overflow-hidden" onClick={e => e.stopPropagation()}>
            <div className="p-6 border-b border-gray-100 dark:border-gray-800 flex items-center justify-between">
              <div>
                <h2 className="text-xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
                  <History className="h-5 w-5 text-tuggi-blue" /> Histórico de Alterações
                </h2>
                <p className="text-sm text-gray-500">{auditRoute?.name}</p>
              </div>
              <button onClick={() => setAuditOpen(false)} className="p-2 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-xl transition-all">
                <X className="h-5 w-5 text-gray-400" />
              </button>
            </div>
            <div className="p-6 max-h-[60vh] overflow-y-auto">
              {auditLoading ? (
                <div className="py-10 flex justify-center"><RefreshCw className="h-8 w-8 text-tuggi-blue animate-spin" /></div>
              ) : auditLogs.length === 0 ? (
                <div className="py-10 text-center text-gray-500">Nenhum log de alteração encontrado.</div>
              ) : (
                <div className="space-y-6">
                  {auditLogs.map(log => (
                    <div key={log.id} className="relative pl-8 border-l-2 border-gray-100 dark:border-gray-800 last:border-transparent">
                      <div className="absolute left-[-9px] top-0 w-4 h-4 rounded-full bg-white dark:bg-gray-900 border-2 border-tuggi-blue" />
                      <div className="mb-1 flex items-center gap-2">
                        <span className={cn('px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider',
                          log.action === 'CREATE' ? 'bg-green-100 text-green-700' : log.action === 'UPDATE' ? 'bg-blue-100 text-blue-700' : 'bg-red-100 text-red-700'
                        )}>{log.action}</span>
                        <span className="text-xs text-gray-400">{new Date(log.created_at).toLocaleString()}</span>
                      </div>
                      <p className="text-sm font-medium text-gray-900 dark:text-white">
                        Alterado por <strong>{log.performer?.full_name || log.performer?.email || 'Sistema'}</strong>
                      </p>
                      {log.changes && Object.keys(log.changes).length > 0 && (
                        <div className="mt-2 p-3 bg-gray-50 dark:bg-gray-800 rounded-xl text-[10px] font-mono whitespace-pre-wrap">
                          {JSON.stringify(log.changes, null, 2)}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="p-6 bg-gray-50 dark:bg-gray-800 text-right">
              <button onClick={() => setAuditOpen(false)} className="px-6 py-2 bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-xl font-bold text-sm hover:bg-gray-50 transition-all">
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
