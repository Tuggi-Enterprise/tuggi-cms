'use client'

import { useState, useEffect, useCallback, useRef, Suspense } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { useSupabaseClient } from '@supabase/auth-helpers-react'
import {
  Smartphone, Search, RefreshCw, Filter, RotateCcw,
  User, UserPlus, UserRound, Activity, ShoppingBag, CalendarClock, Headphones,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { StatCard, StatCardRow } from '@/components/ui/StatCard'
import {
  CHECKBOX, CLEAR_FILTERS, ERROR_PANEL, ICON_BOX, MAIN, PAGE, PAGE_ROW, PANEL, PRIMARY_ACTION, SEARCH_INPUT,
  SECONDARY_ACTION, SIDEBAR, SIDEBAR_HEADING, SIDEBAR_PANEL, SIDEBAR_SELECT, SIDEBAR_TITLE, SPINNER, STATE_PANEL,
  TOOLBAR, TOOLBAR_COUNT, TOOLBAR_LABEL, TOOLBAR_ROW,
} from '@/components/ui/page-shell'
import {
  CELL, DIM, DenseTableScroller, HEAD_SOLO, HEAD_SOLO_NUM, NUM, ROW_HEAD, SortHead, type SortState,
} from '@/components/ui/dense-table'
import { UNKNOWN_VALUE } from '@/lib/format/unknown'
import { GrantCreditDialog } from '@/components/admin/credit/GrantCreditDialog'
import type { GrantTarget } from '@/components/admin/credit/types'
import { AppUserDeepLink, AppUserLink } from '@/components/dashboard/AppUserLink'
import { useCmsUser } from '@/lib/hooks/useCmsUser'
import { appUserInitial } from '@/lib/format/user-identity'
import { useLocale, useTranslations } from 'next-intl'
import { APP_USER_PARAM, APP_USER_TAB_PARAM, appUserListHref, appUserTab } from '@/lib/users/app-user-href'
import {
  ACCESS_LEVELS, USER_KINDS, accessBadge, accessLevelOf, guestConversionRate, matchesAccessFilter,
  purchasedShare, storeDetailKey, userKindFilterOf,
  type AppUserStats,
} from '@/lib/users/app-user-access'

// ============================================================================
// TYPES
// ============================================================================

/**
 * One tourist, as the old `dashboard_app_users_detailed` RPC still returns them.
 *
 * `full_name` and `email` stay in the type and stay out of the screen — **BR-USUARIO-042**.
 * `full_name` is now read by exactly one thing and it is not display: the search box, because
 * filtering is not showing (item 3, and the operator finds the account by the name or the
 * address the tourist gave him). `email` is read by the search box too and by ONE screen —
 * the manual grant confirmation, `GrantTarget` — which is the single nominal exception to the
 * rule, opened by the founder on 2026-09-01 (the rule's 4th edge case). When phase 2 drops
 * `full_name` from the payload the search has to move to the server on the same wave, or it
 * goes quiet without breaking a single screen; `email` stays for the exception.
 */
interface AppUser {
  user_id: string
  full_name: string | null
  nickname: string | null
  email: string | null
  country: string | null
  language: string | null
  timezone: string | null
  voice_preference: string | null
  driver_type: string | null
  last_platform: string | null
  last_device_model: string | null
  last_app_version: string | null
  login_count: number
  last_sign_in_at: string | null
  created_at: string
  onboarding_completed: boolean
  trip_count: number
  total_km: number
  poi_visits_count: number
  last_trip_at: string | null
  /** `free` | `purchased` | `until`, decided by the database (#979, contract Part 13). */
  access_level: string | null
  /** `app_store` | `play_store` | null; the newest real purchase, SANDBOX ignored. */
  purchase_store: string | null
  minutes_consumed: number
  /** A guest (anonymous account), not a permanent one (BR-USUARIO-037, #1045). */
  is_anonymous: boolean
}

/**
 * The selection column stays put with the nickname when the table scrolls sideways (390 px): both
 * stick, the box at the edge and the nickname right after its 48 px.
 */
const STICKY_CHECK = 'sticky left-0 z-10 w-12 bg-white dark:bg-gray-900'

/** The columns the list orders by; the header is a `SortHead` button, so a keyboard reaches it. */
type SortKey = 'login_count' | 'trip_count' | 'created_at' | 'last_sign_in_at'


/**
 * The record opened from the address, `?user=<id>&tab=<tab>` (#976): the link an operator shares,
 * and where the old Passaporte page `/admin/users/<id>` redirects. Closing takes the two drawer
 * parameters off and keeps the rest. Its own component because `useSearchParams` needs a
 * Suspense boundary, and the list should not wait on one.
 */
function DrawerFromAddress({ onUpdate }: { onUpdate: () => void }) {
  const searchParams = useSearchParams()
  const router = useRouter()
  const locale = useLocale()
  const userId = searchParams.get(APP_USER_PARAM)?.trim()
  if (!userId) return null

  return (
    <AppUserDeepLink
      userId={userId}
      tab={appUserTab(searchParams.get(APP_USER_TAB_PARAM))}
      onClose={() => router.replace(appUserListHref(new URLSearchParams(searchParams.toString()), locale), { scroll: false })}
      onUpdate={onUpdate}
    />
  )
}

/** The access level badge, and for a purchase the store as a small detail under it (#979). */
function AccessLevelCell({ level: raw, store }: { level: string | null; store: string | null }) {
  const t = useTranslations('Pages.AppUsers.access')
  const level = accessLevelOf(raw)
  if (!level) return <span className="text-xs text-gray-500 dark:text-gray-400">{t('unknown')}</span>

  const badge = accessBadge(level)
  const storeKey = storeDetailKey(level, store)
  return (
    <div className="flex flex-col">
      <span className={cn('w-fit whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-bold', badge.className)}>
        {t(badge.labelKey)}
      </span>
      {storeKey && <span className="mt-1 text-xs text-gray-500 dark:text-gray-400">{t(storeKey)}</span>}
    </div>
  )
}

// ============================================================================
// MAIN PAGE
// ============================================================================

/**
 * The app users list in the list frame of docs/design/padrao-paginas-cms.md section 1 (#1323): four
 * filters and a search over the whole base, so the filters live in the rail (row 4 of "Escolha da
 * moldura pelo contexto"); the title, the count, the refresh and the big numbers sit in the content.
 * The table is the dense table of DS-COMPONENTE-081, with the nickname stuck to the left so it stays
 * in view when the row scrolls sideways at 390 px.
 */
export default function AppUsersPage() {
  const t = useTranslations('Pages.AppUsers')
  const tCredit = useTranslations('Pages.AppUsers.credit')
  const locale = useLocale()
  const supabase = useSupabaseClient()
  const [users, setUsers] = useState<AppUser[]>([])
  const [stats, setStats] = useState<AppUserStats | null>(null)
  const [statsFailed, setStatsFailed] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [searchQuery, setSearchQuery] = useState('')
  const [loadFailed, setLoadFailed] = useState(false)

  // Batch grant (card #310). The batch is born from the SELECTION in this list and only
  // from it: every recipient is an account that already exists and that the operator has
  // seen. Pasted e-mails would introduce a new class of error — an address that matches no
  // account — with a resolution screen of its own, and that is a different card.
  const { isAdmin } = useCmsUser()
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [batchOpen, setBatchOpen] = useState(false)

  // Filters
  const [filterCountry, setFilterCountry] = useState<string>('')
  const [filterPlatform, setFilterPlatform] = useState<string>('')
  const [filterAccess, setFilterAccess] = useState<string>('')
  const [filterKind, setFilterKind] = useState<string>('')
  /**
   * The country options, from the last answer that was NOT filtered by country (#1323). The RPC
   * filters by country, so options read from `users` collapsed to the one picked, and changing
   * country meant going back through "Todos" first.
   */
  const [countries, setCountries] = useState<string[]>([])

  const [sort, setSort] = useState<SortState<SortKey>>({ key: 'last_sign_in_at', dir: -1 })

  // The answer of the newest request wins: two filters changed in a row must not let the older,
  // slower answer overwrite the list.
  const requestId = useRef(0)

  const fetchUsers = useCallback(async () => {
    const id = ++requestId.current
    setIsLoading(true)
    setLoadFailed(false)

    // The whole base, not a page of it: the search filters in the browser, so an account left
    // out of this payload is an account the operator cannot find (#975). The RPC ends in
    // `LIMIT limit_count`, and `LIMIT NULL` in Postgres means no limit. Move paging and search
    // to the server once the base outgrows a single payload (BR-USUARIO-042, item 3).
    const { data, error } = await supabase
      .schema('core')
      .rpc('dashboard_app_users_detailed', {
        limit_count: null,
        filter_country: filterCountry || null,
        filter_platform: filterPlatform || null,
        filter_kind: userKindFilterOf(filterKind),
      })
    if (id !== requestId.current) return

    // No fallback to another RPC: a list without `access_level` would show every tourist with
    // no level at all, and an error the operator sees beats a column that quietly lies.
    if (error) {
      console.error('Error fetching app users:', error.code ?? error.message)
      setLoadFailed(true)
    } else {
      const rows = (data || []) as AppUser[]
      setUsers(rows)
      if (!filterCountry) {
        setCountries([...new Set(rows.map((u) => u.country).filter(Boolean))].sort() as string[])
      }
    }
    setIsLoading(false)
  }, [supabase, filterCountry, filterPlatform, filterKind])

  // The big numbers. They exclude test accounts (`excluded_from_metrics`) and the list does not,
  // so they are never recomputed from `users`. A failed read says so (#1323); it used to leave the
  // eight cards in skeleton for good.
  const fetchStats = useCallback(async () => {
    setStatsFailed(false)
    const { data, error } = await supabase
      .schema('core')
      .rpc('dashboard_app_user_stats')

    if (error) {
      console.error('Error fetching app user stats:', error.code ?? error.message)
      setStatsFailed(true)
      return
    }
    setStats(Array.isArray(data) && data.length > 0 ? data[0] : null)
  }, [supabase])

  const refreshAll = useCallback(() => {
    void fetchUsers()
    void fetchStats()
  }, [fetchUsers, fetchStats])

  useEffect(() => {
    refreshAll()
  }, [refreshAll])

  const toggleSort = (key: SortKey) => {
    setSort((current) => ({ key, dir: current.key === key && current.dir === -1 ? 1 : -1 }))
  }

  // Apply search filter (country/platform filters are applied in RPC)
  const needle = searchQuery.toLowerCase()
  const filteredUsers = users.filter(user => {
    const matchesSearch =
      !searchQuery ||
      (user.full_name && user.full_name.toLowerCase().includes(needle)) ||
      (user.nickname && user.nickname.toLowerCase().includes(needle)) ||
      (user.email && user.email.toLowerCase().includes(needle)) ||
      (user.country && user.country.toLowerCase().includes(needle))

    return matchesSearch && matchesAccessFilter(user.access_level, filterAccess)
  })

  const sortedUsers = [...filteredUsers].sort((a, b) => {
    const aValue = a[sort.key]
    const bValue = b[sort.key]
    if (aValue === bValue) return 0
    // Nulls last, in both directions.
    if (aValue === null) return 1
    if (bValue === null) return -1
    return (aValue > bValue ? 1 : -1) * sort.dir
  })

  // Selection follows the rows the filters left visible; nothing hidden is ever selected.
  const visibleIds = sortedUsers.map((user) => user.user_id)
  const selectedVisibleIds = selectedIds.filter((id) => visibleIds.includes(id))
  const allVisibleSelected = visibleIds.length > 0 && selectedVisibleIds.length === visibleIds.length

  const toggleUser = (userId: string) => {
    setSelectedIds((current) =>
      current.includes(userId) ? current.filter((id) => id !== userId) : [...current, userId]
    )
  }

  const toggleAllVisible = () => {
    setSelectedIds(allVisibleSelected ? [] : visibleIds)
  }

  const batchTargets: GrantTarget[] = selectedVisibleIds.map((id) => {
    const user = users.find((candidate) => candidate.user_id === id)
    return { userId: id, nickname: user?.nickname ?? null, email: user?.email ?? null }
  })

  const hasActiveFilters = Boolean(filterCountry || filterPlatform || filterAccess || filterKind || searchQuery)
  const clearFilters = () => {
    setFilterCountry('')
    setFilterPlatform('')
    setFilterAccess('')
    setFilterKind('')
    setSearchQuery('')
  }

  const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(locale) : null)
  const countryOptions = filterCountry && !countries.includes(filterCountry) ? [filterCountry, ...countries] : countries
  const sortTitle = (label: string) => t('table.sort_by', { column: label })

  const filterSelect = (
    id: string,
    label: string,
    value: string,
    onChange: (value: string) => void,
    options: Array<{ value: string; label: string }>
  ) => (
    <div>
      <h3 className={SIDEBAR_HEADING}>
        <label htmlFor={id}>{label}</label>
      </h3>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={SIDEBAR_SELECT}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    </div>
  )

  return (
    <div className={PAGE}>
      <div className={PAGE_ROW}>

        {/* ── Rail: search and the four filters (padrao-paginas-cms 1, #1323) ───────────────── */}
        <aside className={SIDEBAR}>
          <div className={SIDEBAR_PANEL}>
            <div className="p-6 flex flex-col gap-5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className={ICON_BOX}><Filter className="h-5 w-5 text-tuggi-blue" aria-hidden="true" /></div>
                  <h2 className={SIDEBAR_TITLE}>{t('filters.title')}</h2>
                </div>
                {hasActiveFilters && (
                  <button type="button" onClick={clearFilters} title={t('filters.clear')} aria-label={t('filters.clear')} className={CLEAR_FILTERS}>
                    <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  </button>
                )}
              </div>

              <div className="relative">
                <label htmlFor="app-users-search" className="sr-only">{t('table.search_placeholder')}</label>
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-500" aria-hidden="true" />
                <input
                  id="app-users-search"
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t('table.search_placeholder')}
                  className={SEARCH_INPUT}
                />
              </div>

              {filterSelect('app-users-country', t('filters.country'), filterCountry, setFilterCountry, [
                { value: '', label: t('filters.all') },
                ...countryOptions.map((country) => ({ value: country, label: country })),
              ])}
              {filterSelect('app-users-platform', t('filters.platform'), filterPlatform, setFilterPlatform, [
                { value: '', label: t('filters.all_platforms') },
                { value: 'ios', label: 'iOS' },
                { value: 'android', label: 'Android' },
              ])}
              {filterSelect('app-users-access', t('filters.access'), filterAccess, setFilterAccess, [
                { value: '', label: t('filters.all_access') },
                ...ACCESS_LEVELS.map((level) => ({ value: level, label: t(`access.${accessBadge(level).labelKey}`) })),
              ])}
              {filterSelect('app-users-kind', t('filters.kind'), filterKind, setFilterKind, [
                { value: '', label: t('filters.all_kinds') },
                ...USER_KINDS.map((kind) => ({ value: kind, label: t(`filters.kind_${kind}`) })),
              ])}
            </div>
          </div>
        </aside>

        {/* ── Content ─────────────────────────────────────────────────────────────────────── */}
        <div className={MAIN}>
          <div className={TOOLBAR}>
            <div className={TOOLBAR_ROW}>
              <div className="flex flex-wrap items-center gap-x-8 gap-y-3 pl-2">
                <div className="flex items-center gap-3">
                  <div className={ICON_BOX}><Smartphone className="h-5 w-5 text-tuggi-blue" aria-hidden="true" /></div>
                  <div className="flex flex-col">
                    <h1 className={TOOLBAR_LABEL}>{t('title')}</h1>
                    <span className={TOOLBAR_COUNT} aria-live="polite">{isLoading ? ' ' : filteredUsers.length}</span>
                  </div>
                </div>
                <div className="hidden h-8 w-px bg-gray-200 dark:bg-gray-800 lg:block" />
                <p className="max-w-md text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">{t('subtitle')}</p>
                <p className="text-[11px] text-gray-500 dark:text-gray-400">
                  {t('table.results_info', { filtered: filteredUsers.length, total: users.length })}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3 pr-2">
                {/* The batch grant is the one main action of the page, and it exists only with a selection. */}
                {isAdmin && selectedVisibleIds.length > 0 && (
                  <>
                    <span className="text-sm font-bold text-gray-900 dark:text-white">
                      {tCredit('batch.selected', { count: selectedVisibleIds.length })}
                    </span>
                    <button type="button" onClick={() => setSelectedIds([])} className={SECONDARY_ACTION}>
                      {tCredit('batch.clear')}
                    </button>
                    <button type="button" onClick={() => setBatchOpen(true)} className={PRIMARY_ACTION}>
                      {tCredit('batch.cta', { count: selectedVisibleIds.length })}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={refreshAll}
                  disabled={isLoading}
                  aria-label={t('table.refresh')}
                  title={t('table.refresh')}
                  className={cn(SECONDARY_ACTION, 'disabled:opacity-50')}
                >
                  <RefreshCw className={cn('h-4 w-4', isLoading && 'animate-spin')} aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>

          {/* Big numbers (#979). Read from `dashboard_app_user_stats`; the three levels add up to the total.
              Every card counts accounts, and guests have their own card: the two are never summed
              (BR-USUARIO-037, #1045). */}
          {statsFailed ? (
            <div role="alert" className={cn(ERROR_PANEL, 'mb-6')}>
              <p className="text-sm text-red-800 dark:text-red-300">{t('stats.load_error')}</p>
              <button type="button" onClick={() => void fetchStats()} className={`${SECONDARY_ACTION} mt-4 inline-flex items-center gap-2`}>
                <RefreshCw className="h-4 w-4" aria-hidden="true" /> {t('table.retry')}
              </button>
            </div>
          ) : (
            // Four to a row, compact: eight beside a rail cut every label at 1440 px, and the
            // normal size spent 280 px above the table and cut "CONVIDADOS" at 390 (#1320).
            <StatCardRow columns={4} className="mb-6">
              <StatCard
                size="compact"
                label={t('stats.total')}
                value={stats?.total_users ?? 0}
                subtitle={stats ? t('stats.total_detail', { ios: stats.ios_users, android: stats.android_users }) : undefined}
                icon={Smartphone}
                color="#00A8E8"
                isLoading={!stats}
              />
              <StatCard
                size="compact"
                label={t('stats.guests')}
                value={stats?.total_guests ?? 0}
                subtitle={stats ? t('stats.guests_detail', {
                  active: stats.active_guests_7d,
                  rate: guestConversionRate(stats),
                }) : undefined}
                icon={UserRound}
                color="#64748B"
                isLoading={!stats}
              />
              <StatCard size="compact" label={t('stats.new_7d')} value={stats?.new_users_7d ?? 0} icon={UserPlus} color="#10B981" isLoading={!stats} />
              <StatCard size="compact" label={t('stats.active_7d')} value={stats?.active_users_7d ?? 0} icon={Activity} color="#6366F1" isLoading={!stats} />
              <StatCard size="compact" label={t('stats.free_only')} value={stats?.free_users ?? 0} icon={User} color="#6B7280" isLoading={!stats} />
              <StatCard
                size="compact"
                label={t('stats.purchased')}
                value={stats?.purchased_users ?? 0}
                subtitle={stats ? t('stats.purchased_detail', {
                  share: purchasedShare(stats),
                  appStore: stats.purchased_app_store_users,
                  playStore: stats.purchased_play_store_users,
                }) : undefined}
                icon={ShoppingBag}
                color="#059669"
                isLoading={!stats}
              />
              <StatCard size="compact" label={t('stats.until')} value={stats?.until_users ?? 0} icon={CalendarClock} color="#F59E0B" isLoading={!stats} />
              <StatCard size="compact" label={t('stats.consumed')} value={stats?.consumed_users ?? 0} icon={Headphones} color="#8B5CF6" isLoading={!stats} />
            </StatCardRow>
          )}

          {isLoading && users.length === 0 ? (
            <div role="status" className={`${STATE_PANEL} flex flex-col items-center`}>
              <div className={SPINNER} />
              <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500">{t('table.loading')}</p>
            </div>
          ) : loadFailed ? (
            <div role="alert" className={ERROR_PANEL}>
              <p className="text-sm text-red-800 dark:text-red-300">{t('table.load_error')}</p>
              <button type="button" onClick={() => void fetchUsers()} className={`${SECONDARY_ACTION} mt-4 inline-flex items-center gap-2`}>
                <RefreshCw className="h-4 w-4" aria-hidden="true" /> {t('table.retry')}
              </button>
            </div>
          ) : sortedUsers.length === 0 ? (
            <div className={STATE_PANEL}>
              <div className="inline-flex p-4 bg-gray-100 dark:bg-gray-800 rounded-2xl mb-4">
                <Smartphone className="h-8 w-8 text-gray-500 dark:text-gray-400" aria-hidden="true" />
              </div>
              <h3 className="text-xl font-bold text-gray-900 dark:text-white">{t('table.no_results')}</h3>
              {hasActiveFilters && (
                <button type="button" onClick={clearFilters} className={`${SECONDARY_ACTION} mt-6`}>
                  {t('filters.clear')}
                </button>
              )}
            </div>
          ) : (
            // The dense table (DS-COMPONENTE-081): the rows carry buttons, so the scroller needs no label.
            <section className={`${PANEL} overflow-hidden`}>
              <DenseTableScroller>
                <table className="w-full border-collapse">
                  <thead>
                    <tr>
                      {isAdmin && (
                        <th scope="col" className={cn(HEAD_SOLO, STICKY_CHECK, 'z-20')}>
                          {/* 24 x 24 px target — WCAG 2.2 SC 2.5.8. */}
                          <input
                            type="checkbox"
                            className={cn(CHECKBOX, 'h-6 w-6 cursor-pointer align-middle')}
                            aria-label={tCredit('batch.select_all')}
                            checked={allVisibleSelected}
                            onChange={toggleAllVisible}
                          />
                        </th>
                      )}
                      <th scope="col" className={cn(HEAD_SOLO, isAdmin ? 'left-12' : 'left-0', 'z-20')}>{t('table.user')}</th>
                      <th scope="col" className={HEAD_SOLO}>{t('table.access')}</th>
                      <th scope="col" className={HEAD_SOLO}>{t('table.language')}</th>
                      <th scope="col" className={HEAD_SOLO}>{t('table.timezone')}</th>
                      <th scope="col" className={HEAD_SOLO}>{t('table.device')}</th>
                      <SortHead column="login_count" label={t('table.logins')} className={HEAD_SOLO_NUM} sort={sort} onToggle={toggleSort} title={sortTitle(t('table.logins'))} />
                      <SortHead column="trip_count" label={t('table.trips')} className={HEAD_SOLO_NUM} sort={sort} onToggle={toggleSort} title={sortTitle(t('table.trips'))} />
                      <SortHead column="created_at" label={t('table.created_at')} className={HEAD_SOLO_NUM} sort={sort} onToggle={toggleSort} title={sortTitle(t('table.created_at'))} />
                      <SortHead column="last_sign_in_at" label={t('table.last_login')} className={HEAD_SOLO} sort={sort} onToggle={toggleSort} title={sortTitle(t('table.last_login'))} />
                    </tr>
                  </thead>
                  <tbody>
                    {sortedUsers.map((user) => (
                      <tr key={user.user_id} className="group border-t border-gray-100 hover:bg-gray-50 dark:border-gray-800 dark:hover:bg-gray-800/50">
                        {isAdmin && (
                          <td className={cn(CELL, STICKY_CHECK, 'group-hover:bg-gray-50 dark:group-hover:bg-gray-800/50')}>
                            <input
                              type="checkbox"
                              className={cn(CHECKBOX, 'h-6 w-6 cursor-pointer align-middle')}
                              aria-label={tCredit('batch.select_user')}
                              checked={selectedIds.includes(user.user_id)}
                              onChange={() => toggleUser(user.user_id)}
                            />
                          </td>
                        )}
                        <th scope="row" className={cn(ROW_HEAD, isAdmin && 'left-12', 'max-w-[200px] font-normal sm:max-w-[320px] group-hover:bg-gray-50 dark:group-hover:bg-gray-800/50')}>
                          <div className="flex items-center gap-3">
                            <div className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-full bg-tuggi-blue text-sm font-bold text-white sm:flex" aria-hidden="true">
                              {appUserInitial(user)}
                            </div>
                            <div className="min-w-0">
                              <AppUserLink
                                user={user}
                                className="block max-w-full truncate text-sm font-bold text-gray-900 dark:text-white"
                                onUpdate={refreshAll}
                              />
                              {user.is_anonymous && (
                                <span className="mt-1 inline-block rounded bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                                  {t('table.guest_badge')}
                                </span>
                              )}
                            </div>
                          </div>
                        </th>
                        <td className={CELL}>
                          <AccessLevelCell level={user.access_level} store={user.purchase_store} />
                        </td>
                        <td className={CELL}>
                          {user.language ? (
                            <span className="rounded bg-gray-100 px-2 py-1 text-xs font-bold uppercase text-gray-600 dark:bg-gray-800 dark:text-gray-300">
                              {user.language}
                            </span>
                          ) : (
                            <span className={DIM}>{UNKNOWN_VALUE}</span>
                          )}
                        </td>
                        <td className={cn(CELL, DIM, 'whitespace-nowrap text-xs')}>{user.timezone || UNKNOWN_VALUE}</td>
                        <td className={CELL}>
                          <div className="flex flex-col">
                            <span className={cn(
                              'w-fit rounded px-2 py-0.5 text-xs font-bold',
                              user.last_platform === 'ios' ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300' :
                              user.last_platform === 'android' ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300' :
                              'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300'
                            )}>
                              {user.last_platform || UNKNOWN_VALUE}
                            </span>
                            {user.last_device_model && (
                              <span className={cn(DIM, 'mt-1 max-w-[120px] truncate text-xs')}>{user.last_device_model}</span>
                            )}
                          </div>
                        </td>
                        <td className={NUM}>{user.login_count || 0}</td>
                        <td className={cn(NUM, 'font-bold text-gray-900 dark:text-white')}>{user.trip_count || 0}</td>
                        <td className={cn(NUM, DIM)}>{day(user.created_at) ?? UNKNOWN_VALUE}</td>
                        <td className={cn(CELL, DIM, 'whitespace-nowrap')}>{day(user.last_sign_in_at) ?? t('modal.never')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DenseTableScroller>
            </section>
          )}
        </div>
      </div>

      <Suspense fallback={null}>
        <DrawerFromAddress onUpdate={refreshAll} />
      </Suspense>

      {/* Batch grant, from the selection. Same dialog as the individual grant. */}
      {batchOpen ? (
        <GrantCreditDialog
          targets={batchTargets}
          onClose={() => setBatchOpen(false)}
          onGranted={() => {
            setSelectedIds([])
            refreshAll()
          }}
        />
      ) : null}
    </div>
  )
}
