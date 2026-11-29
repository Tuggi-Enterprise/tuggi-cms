
'use client'

/**
 * /admin/audit-logs: the audit trail of the CMS, in the list frame of padrao-paginas-cms §1
 * (#1320 lote 5). Five filters over a base that only grows, a page of 20: the filters rail on
 * the left, the summary bar with the `h1` and the total, the dense table of DS-COMPONENTE-081,
 * and one entry opens in a record drawer (`RecordShell`) over the list.
 *
 * The visible words of this page are still written here, not in `messages/` (pending for `copy`);
 * the accessible names of the icon buttons reuse the shared keys.
 */

import { useEffect, useMemo, useState } from 'react'
import { Activity, ChevronLeft, ChevronRight, Filter, Loader2, RefreshCw, RotateCcw, Search } from 'lucide-react'
import { useSupabaseClient, useSessionContext } from '@supabase/auth-helpers-react'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { CELL, DIM, DenseTableScroller, HEAD_SOLO, ROW_HEAD } from '@/components/ui/dense-table'
import { RecordShell } from '@/components/admin/clients/shared/RecordShell'
import { useDialogShell } from '@/lib/hooks/use-dialog-shell'
import {
  CLEAR_FILTERS,
  DRAWER_OVERLAY,
  DRAWER_PANEL,
  ICON_BOX,
  MAIN,
  PAGE,
  PAGE_ROW,
  PAGER_BUTTON,
  PANEL,
  SEARCH_INPUT,
  SECONDARY_ACTION,
  SECTION_CARD,
  SIDEBAR,
  SIDEBAR_HEADING,
  SIDEBAR_PANEL,
  SIDEBAR_SELECT,
  SIDEBAR_TITLE,
  SPINNER,
  STATE_PANEL,
  TOOLBAR,
  TOOLBAR_COUNT,
  TOOLBAR_LABEL,
  TOOLBAR_ROW,
} from '@/components/ui/page-shell'

interface AuditLog {
  id: string
  user_id: string | null
  user_email: string | null
  action: string
  entity: string | null
  entity_id: string | null
  description: string | null
  ip_address: string | null
  user_agent: string | null
  created_at: string
}

interface AuditResponse {
  success: boolean
  logs: AuditLog[]
  pagination: { page: number; limit: number; total: number; pages: number }
}

const ACTIONS = [
  'LOGIN_SUCCESS',
  'LOGIN_FAILURE',
  'PASSWORD_RESET_REQUEST',
  'PASSWORD_CHANGE',
  'UPDATE_PROFILE',
  'CREATE_POI',
  'UPDATE_POI',
  'DELETE_POI'
]

const ENTITIES = ['AUTH', 'USER', 'POI']

const EMPTY_FILTERS = { user_email: '', action: '', entity: '', from: '', to: '' }

const ROW = 'border-t border-gray-100 hover:bg-gray-50 dark:border-gray-800 dark:hover:bg-gray-800/50'

/** One line of the entry record: the label and the value, which wraps instead of overflowing. */
function Fact({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="flex flex-col gap-1 py-2 sm:flex-row sm:justify-between sm:gap-6">
      <dt className={DIM}>{label}</dt>
      <dd className="break-words text-gray-900 dark:text-gray-100 sm:max-w-[60%] sm:text-right">{value || '—'}</dd>
    </div>
  )
}

/** The record of one entry, a drawer over the list (padrao-paginas-cms §2). */
function AuditLogDrawer({ log, onClose }: { log: AuditLog; onClose: () => void }) {
  const tActions = useTranslations('Common.actions')
  const closeRef = useDialogShell(true, onClose) as React.RefObject<HTMLButtonElement | null>
  return (
    <div
      className={DRAWER_OVERLAY}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <RecordShell
        role="dialog"
        aria-modal="true"
        aria-labelledby="audit-log-title"
        className={DRAWER_PANEL}
        icon={<Activity className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />}
        title="Detalhes do Log"
        titleId="audit-log-title"
        subtitle={`${log.action} · ${new Date(log.created_at).toLocaleString()}`}
        closeLabel={tActions('back')}
        onClose={onClose}
        closeRef={closeRef}
      >
        <main className="flex-1 overflow-y-auto p-4 lg:p-8">
          <div className="space-y-6">
            <section className={SECTION_CARD}>
              <dl className="divide-y divide-gray-100 text-sm dark:divide-gray-800">
                <Fact label="Data" value={new Date(log.created_at).toLocaleString()} />
                <Fact label="Usuário" value={log.user_email} />
                <Fact label="Ação" value={log.action} />
                <Fact label="Entidade" value={log.entity} />
                <Fact label="ID Entidade" value={log.entity_id} />
                <Fact label="IP" value={log.ip_address} />
                <Fact label="User Agent" value={log.user_agent} />
              </dl>
            </section>
            <section className={SECTION_CARD}>
              <h3 className="mb-3 text-xs font-black uppercase tracking-widest text-gray-500 dark:text-gray-400">Descrição</h3>
              <p className="whitespace-pre-line break-words text-sm text-gray-900 dark:text-gray-100">{log.description || '—'}</p>
            </section>
          </div>
        </main>
      </RecordShell>
    </div>
  )
}

export default function AdminAuditLogsPage() {
  const router = useRouter()
  const { session, isLoading: sessionLoading } = useSessionContext()
  const supabase = useSupabaseClient()

  const [isAuthorized, setIsAuthorized] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [logs, setLogs] = useState<AuditLog[]>([])
  const [selectedLog, setSelectedLog] = useState<AuditLog | null>(null)
  const [pagination, setPagination] = useState({ page: 1, limit: 20, total: 0, pages: 1 })

  const tShared = useTranslations('Shared')
  const tNav = useTranslations('Navigation')
  const [filters, setFilters] = useState(EMPTY_FILTERS)
  const filtered = Object.values(filters).some(Boolean)

  const queryString = useMemo(() => {
    const params = new URLSearchParams()
    if (filters.user_email) params.set('user_email', filters.user_email)
    if (filters.action) params.set('action', filters.action)
    if (filters.entity) params.set('entity', filters.entity)
    if (filters.from) params.set('from', filters.from)
    if (filters.to) params.set('to', filters.to)
    params.set('page', String(pagination.page))
    params.set('limit', String(pagination.limit))
    return params.toString()
  }, [filters, pagination.page, pagination.limit])

  useEffect(() => {
    const checkAuth = async () => {
      if (sessionLoading) return
      if (!session) {
        router.push('/login')
        return
      }

      try {
        const { data: cmsUser } = await supabase
          .schema('core')
          .from('cms_users')
          .select('role')
          .eq('email', session.user.email)
          .single()

        if (cmsUser?.role !== 'admin') {
          router.push('/unauthorized')
          return
        }

        setIsAuthorized(true)
      } catch (error) {
        console.error('Auth error:', error)
        router.push('/unauthorized')
      } finally {
        setIsLoading(false)
      }
    }

    checkAuth()
  }, [session, sessionLoading, router, supabase])

  const fetchLogs = async () => {
    setIsLoading(true)
    try {
      const response = await fetch(`/api/admin/audit-logs?${queryString}`)
      const data = (await response.json()) as AuditResponse
      if (!response.ok) throw new Error(data as any)
      setLogs(data.logs || [])
      setPagination((prev) => ({
        ...prev,
        total: data.pagination.total,
        pages: data.pagination.pages
      }))
    } catch (error) {
      console.error('Error fetching audit logs:', error)
    } finally {
      setIsLoading(false)
    }
  }

  useEffect(() => {
    if (!isAuthorized) return
    fetchLogs()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthorized, queryString])

  if (isLoading && !isAuthorized) {
    return (
      <div className={PAGE}>
        <div role="status" className={`${STATE_PANEL} mt-6 flex flex-col items-center`}>
          <div className={SPINNER} />
          <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500">Loading...</p>
        </div>
      </div>
    )
  }

  if (!isAuthorized) return null

  const setFilter = (key: keyof typeof EMPTY_FILTERS, value: string) => setFilters((prev) => ({ ...prev, [key]: value }))
  const clearFilters = () => setFilters(EMPTY_FILTERS)

  return (
    <div className={PAGE}>
      <div className={PAGE_ROW}>
        <aside className={SIDEBAR}>
          <div className={SIDEBAR_PANEL}>
            <div className="space-y-6 p-6">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className={ICON_BOX}>
                    <Filter className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />
                  </div>
                  <h2 className={SIDEBAR_TITLE}>Filtros</h2>
                </div>
                {filtered && (
                  <button
                    type="button"
                    onClick={clearFilters}
                    title={tShared('FiltersSidebar.clear')}
                    aria-label={tShared('FiltersSidebar.clear')}
                    className={CLEAR_FILTERS}
                  >
                    <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  </button>
                )}
              </div>

              <div>
                <label htmlFor="audit-user-email" className={cn(SIDEBAR_HEADING, 'block')}>Usuário (email)</label>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500" aria-hidden="true" />
                  <input
                    id="audit-user-email"
                    value={filters.user_email}
                    onChange={(e) => setFilter('user_email', e.target.value)}
                    placeholder="buscar por email"
                    className={SEARCH_INPUT}
                  />
                </div>
              </div>

              <div>
                <label htmlFor="audit-action" className={cn(SIDEBAR_HEADING, 'block')}>Ação</label>
                <select id="audit-action" value={filters.action} onChange={(e) => setFilter('action', e.target.value)} className={SIDEBAR_SELECT}>
                  <option value="">Todas</option>
                  {ACTIONS.map((action) => (
                    <option key={action} value={action}>{action}</option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="audit-entity" className={cn(SIDEBAR_HEADING, 'block')}>Entidade</label>
                <select id="audit-entity" value={filters.entity} onChange={(e) => setFilter('entity', e.target.value)} className={SIDEBAR_SELECT}>
                  <option value="">Todas</option>
                  {ENTITIES.map((entity) => (
                    <option key={entity} value={entity}>{entity}</option>
                  ))}
                </select>
              </div>

              <fieldset>
                <legend className={SIDEBAR_HEADING}>Intervalo</legend>
                <div className="grid grid-cols-2 gap-2 lg:grid-cols-1 xl:grid-cols-2">
                  <input
                    type="date"
                    aria-label="Intervalo"
                    value={filters.from}
                    onChange={(e) => setFilter('from', e.target.value)}
                    className={cn(SIDEBAR_SELECT, 'px-2')}
                  />
                  <input
                    type="date"
                    aria-label="Intervalo"
                    value={filters.to}
                    onChange={(e) => setFilter('to', e.target.value)}
                    className={cn(SIDEBAR_SELECT, 'px-2')}
                  />
                </div>
              </fieldset>
            </div>
          </div>
        </aside>

        <div className={MAIN}>
          <div className={TOOLBAR}>
            <div className={TOOLBAR_ROW}>
              <div className="flex items-center gap-3 pl-2">
                <div className="flex flex-col">
                  <h1 className={TOOLBAR_LABEL}>{tNav('audit_logs')}</h1>
                  <span className="flex items-center gap-2">
                    <span className={TOOLBAR_COUNT}>{pagination.total}</span>
                    {isLoading && logs.length > 0 ? <Loader2 className="h-4 w-4 animate-spin text-gray-500" aria-hidden="true" /> : null}
                  </span>
                </div>
              </div>
              <div className="pr-2">
                <button type="button" onClick={fetchLogs} className={cn(SECONDARY_ACTION, 'inline-flex items-center gap-2')}>
                  <RefreshCw className={cn('h-4 w-4', isLoading && 'animate-spin')} aria-hidden="true" />
                  Atualizar
                </button>
              </div>
            </div>
          </div>

          {isLoading && logs.length === 0 ? (
            <div role="status" className={`${STATE_PANEL} flex flex-col items-center`}>
              <div className={SPINNER} />
              <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500">Loading...</p>
            </div>
          ) : logs.length === 0 ? (
            <div className={STATE_PANEL}>
              <div className="mb-4 inline-flex rounded-2xl bg-gray-100 p-4 dark:bg-gray-800">
                <Activity className="h-8 w-8 text-gray-500 dark:text-gray-400" aria-hidden="true" />
              </div>
              <p className="text-gray-500 dark:text-gray-400">Nenhum log encontrado</p>
              {filtered ? (
                <button type="button" onClick={clearFilters} className={cn(SECONDARY_ACTION, 'mt-6 inline-flex items-center gap-2')}>
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  {tShared('FiltersSidebar.clear')}
                </button>
              ) : null}
            </div>
          ) : (
            <>
              <section className={`${PANEL} overflow-hidden`}>
                <DenseTableScroller>
                  <table className="w-full border-collapse">
                    <caption className="sr-only">{tNav('audit_logs')}</caption>
                    <thead>
                      <tr>
                        <th scope="col" className={cn(HEAD_SOLO, 'left-0 z-20')}>Data</th>
                        <th scope="col" className={HEAD_SOLO}>Usuário</th>
                        <th scope="col" className={HEAD_SOLO}>Ação</th>
                        <th scope="col" className={HEAD_SOLO}>Entidade</th>
                        <th scope="col" className={HEAD_SOLO}>Descrição</th>
                        <th scope="col" className={cn(HEAD_SOLO, 'text-right')}>Detalhes</th>
                      </tr>
                    </thead>
                    <tbody>
                      {logs.map((log) => (
                        <tr key={log.id} className={ROW}>
                          <th scope="row" className={cn(ROW_HEAD, 'whitespace-nowrap text-sm font-normal text-gray-800 dark:text-gray-200')}>
                            {new Date(log.created_at).toLocaleString()}
                          </th>
                          <td className={CELL}>{log.user_email || '—'}</td>
                          <td className={cn(CELL, 'font-medium text-gray-900 dark:text-white')}>{log.action}</td>
                          <td className={CELL}>{log.entity || '—'}</td>
                          <td className={cn(CELL, 'max-w-[360px]')}>
                            <p className="line-clamp-2" title={log.description ?? undefined}>{log.description || '—'}</p>
                          </td>
                          <td className={cn(CELL, 'text-right')}>
                            <Button type="button" variant="outline" size="sm" onClick={() => setSelectedLog(log)}>
                              Ver
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DenseTableScroller>
              </section>

              {pagination.pages > 1 ? (
                <div className="mt-8 flex items-center justify-center gap-3">
                  <button
                    type="button"
                    disabled={pagination.page <= 1}
                    onClick={() => setPagination((prev) => ({ ...prev, page: prev.page - 1 }))}
                    aria-label={tShared('Pagination.prev')}
                    className={PAGER_BUTTON}
                  >
                    <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <span className="text-sm font-medium text-gray-500 dark:text-gray-400">
                    Página {pagination.page} de {pagination.pages}
                  </span>
                  <button
                    type="button"
                    disabled={pagination.page >= pagination.pages}
                    onClick={() => setPagination((prev) => ({ ...prev, page: prev.page + 1 }))}
                    aria-label={tShared('Pagination.next')}
                    className={PAGER_BUTTON}
                  >
                    <ChevronRight className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>

      {selectedLog && <AuditLogDrawer log={selectedLog} onClose={() => setSelectedLog(null)} />}
    </div>
  )
}
