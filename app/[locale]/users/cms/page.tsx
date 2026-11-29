'use client'

/**
 * The CMS team, the page reached by URL (`/users/cms`; the menu offers `/admin/users`). Full width
 * with a row of filters (padrao-paginas-cms 1.1, line 5): one search over a team that fits in one
 * screen, so no rail; the numbers are facts of the bar, not cards of their own. The invite opens
 * in a record drawer (section 2) over the list.
 */

import { useState, useEffect, useCallback } from 'react'
import { useSupabaseClient } from '@supabase/auth-helpers-react'
import { useTranslations } from 'next-intl'
import {
  UserCog, Plus, Search, CheckCircle, XCircle, Mail, RefreshCw,
  AlertCircle, Loader2, Users
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { RecordShell } from '@/components/admin/clients/shared/RecordShell'
import { useDialogShell } from '@/lib/hooks/use-dialog-shell'
import { CELL, DIM, DenseTableScroller, HEAD_SOLO, ROW_HEAD } from '@/components/ui/dense-table'
import {
  DRAWER_OVERLAY,
  DRAWER_PANEL,
  ERROR_PANEL,
  FIELD_INPUT,
  FIELD_LABEL,
  ICON_BOX,
  PAGE,
  PAGE_COLUMN,
  PANEL,
  PRIMARY_ACTION,
  SAVE_ACTION,
  SEARCH_INPUT,
  SECONDARY_ACTION,
  SECTION_CARD,
  SPINNER,
  STATE_PANEL,
  STATUS_PILL,
  TABLE_ROW,
  TAG,
  TOOLBAR,
  TOOLBAR_COUNT,
  TOOLBAR_LABEL,
  TOOLBAR_ROW,
} from '@/components/ui/page-shell'

// ============================================================================
// TYPES
// ============================================================================

interface CMSUser {
  id: string
  email: string
  full_name: string | null
  role: 'admin' | 'editor' | 'viewer' | 'client'
  is_active: boolean
  created_at: string
  updated_at: string
  last_login_at: string | null
  company_name: string | null
  city: string | null
  country: string | null
}

interface InviteFormData {
  email: string
  full_name: string
  role: 'admin' | 'editor' | 'viewer' | 'client'
}

/** The role is read only here (#969): immutable after creation, the PATCH refuses it. */
const ROLE_LABELS: Record<CMSUser['role'], string> = {
  admin: 'Admin',
  editor: 'Editor',
  viewer: 'Viewer',
  client: 'Client',
}

// ============================================================================
// INVITE DRAWER
// ============================================================================

const InviteDrawer = ({
  isOpen,
  onClose,
  onInvite,
  isLoading
}: {
  isOpen: boolean
  onClose: () => void
  onInvite: (data: InviteFormData) => Promise<void>
  isLoading: boolean
}) => {
  const [formData, setFormData] = useState<InviteFormData>({
    email: '',
    full_name: '',
    role: 'viewer'
  })
  const [error, setError] = useState<string | null>(null)
  // Esc, the veil and the X close as Cancel did, and not while the invite is on its way.
  const requestClose = useCallback(() => {
    if (!isLoading) onClose()
  }, [isLoading, onClose])
  const closeRef = useDialogShell(isOpen, requestClose) as React.RefObject<HTMLButtonElement | null>

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)

    if (!formData.email) {
      setError('Email é obrigatório')
      return
    }

    try {
      await onInvite(formData)
      setFormData({ email: '', full_name: '', role: 'viewer' })
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao convidar usuário')
    }
  }

  if (!isOpen) return null

  return (
    <div
      className={DRAWER_OVERLAY}
      onClick={(event) => {
        if (event.target === event.currentTarget) requestClose()
      }}
    >
      <RecordShell
        role="dialog"
        aria-modal="true"
        aria-labelledby="cms-invite-title"
        className={DRAWER_PANEL}
        icon={<Plus className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />}
        title="Convidar Novo Usuário"
        titleId="cms-invite-title"
        subtitle="Um email de convite será enviado para o usuário"
        closeLabel="Cancelar"
        onClose={requestClose}
        closeRef={closeRef}
      >
        <form onSubmit={handleSubmit} className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex-1 overflow-y-auto p-4 lg:p-8">
            <div className="space-y-6">
              {error && (
                <div role="alert" className="flex items-center gap-2 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-xl text-red-700 dark:text-red-400 text-sm">
                  <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  {error}
                </div>
              )}

              <section className={SECTION_CARD}>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div>
                    <label htmlFor="cms-invite-email" className={FIELD_LABEL}>Email *</label>
                    <input
                      id="cms-invite-email"
                      type="email"
                      value={formData.email}
                      onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                      className={FIELD_INPUT}
                      placeholder="usuario@email.com"
                      required
                    />
                  </div>

                  <div>
                    <label htmlFor="cms-invite-name" className={FIELD_LABEL}>Nome Completo</label>
                    <input
                      id="cms-invite-name"
                      type="text"
                      value={formData.full_name}
                      onChange={(e) => setFormData({ ...formData, full_name: e.target.value })}
                      className={FIELD_INPUT}
                      placeholder="João Silva"
                    />
                  </div>

                  <div>
                    <label htmlFor="cms-invite-role" className={FIELD_LABEL}>Papel</label>
                    <select
                      id="cms-invite-role"
                      value={formData.role}
                      onChange={(e) => setFormData({ ...formData, role: e.target.value as any })}
                      className={FIELD_INPUT}
                    >
                      <option value="viewer">Viewer - Apenas visualização</option>
                      <option value="editor">Editor - Pode editar POIs</option>
                      <option value="admin">Admin - Acesso total</option>
                      <option value="client">Client - Cliente parceiro</option>
                    </select>
                  </div>
                </div>
              </section>
            </div>
          </div>

          <footer className="flex flex-wrap items-center justify-end gap-3 border-t border-gray-100 dark:border-gray-800 px-4 py-4 lg:px-8 lg:py-5">
            <button type="button" onClick={onClose} disabled={isLoading} className={cn(SECONDARY_ACTION, 'disabled:opacity-50')}>
              Cancelar
            </button>
            <button type="submit" disabled={isLoading} className={SAVE_ACTION}>
              {isLoading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Enviando...
                </>
              ) : (
                <>
                  <Mail className="h-4 w-4" aria-hidden="true" />
                  Enviar Convite
                </>
              )}
            </button>
          </footer>
        </form>
      </RecordShell>
    </div>
  )
}

// ============================================================================
// THE PAGE
// ============================================================================

export default function CMSUsersPage() {
  const t = useTranslations('Common')
  const supabase = useSupabaseClient()
  const [users, setUsers] = useState<CMSUser[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [isInviting, setIsInviting] = useState(false)
  const [showInviteModal, setShowInviteModal] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // Fetch CMS users
  const fetchUsers = useCallback(async () => {
    try {
      setIsLoading(true)
      setError(null)
      
      const { data, error } = await supabase
        .schema('core')
        .from('cms_users')
        .select('*')
        .order('created_at', { ascending: false })

      if (error) throw error
      setUsers(data || [])
    } catch (err) {
      console.error('Error fetching CMS users:', err)
      setError(err instanceof Error ? err.message : 'Erro ao carregar usuários')
    } finally {
      setIsLoading(false)
    }
  }, [supabase])

  useEffect(() => {
    fetchUsers()
  }, [fetchUsers])

  // Invite new user. The invite needs the service role, so it runs on the server (#941):
  // `POST /api/admin/cms-users` sends the e-mail and writes `core.cms_users`. An error thrown
  // here is shown inside the modal, which stays open.
  const handleInvite = async (data: InviteFormData) => {
    setIsInviting(true)
    setNotice(null)

    try {
      const response = await fetch('/api/admin/cms-users', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(data),
      })
      const body = await response.json().catch(() => null)

      if (!response.ok) {
        throw new Error(body?.error || 'Erro ao convidar usuário')
      }

      const notices: Record<string, string> = {
        invite: `Convite enviado para ${data.email}.`,
        password_link: `${data.email} já tinha conta no Tuggi. Foi adicionado ao CMS e recebeu um link para definir a senha.`,
        none: `${data.email} já tinha conta no Tuggi e foi adicionado ao CMS, mas o e-mail para definir a senha não saiu. Ele entra com a senha que já usa.`,
      }
      setNotice(notices[body?.mail] ?? notices.invite)
      await fetchUsers()
    } finally {
      setIsInviting(false)
    }
  }

  // Toggle user active status. Goes through the PATCH (#969): RLS lets the browser read
  // core.cms_users and not write it, so the old direct update changed nothing while the
  // screen said "desativado".
  const toggleUserStatus = async (user: CMSUser) => {
    try {
      const response = await fetch(`/api/admin/users/${user.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_active: !user.is_active }),
      })
      const body = await response.json().catch(() => null)
      if (!response.ok) {
        throw new Error(body?.error || `HTTP ${response.status}`)
      }

      const saved = body?.user?.is_active
      setUsers(prev => prev.map(u =>
        u.id === user.id ? { ...u, is_active: typeof saved === 'boolean' ? saved : !u.is_active } : u
      ))
    } catch (err) {
      alert(`Erro ao atualizar status do usuário: ${err instanceof Error ? err.message : 'erro desconhecido'}`)
    }
  }

  // Filtered users
  const filteredUsers = users.filter(user => 
    user.email.toLowerCase().includes(searchQuery.toLowerCase()) ||
    (user.full_name && user.full_name.toLowerCase().includes(searchQuery.toLowerCase()))
  )

  // Stats
  const stats = {
    total: users.length,
    active: users.filter(u => u.is_active).length,
    admins: users.filter(u => u.role === 'admin').length,
    editors: users.filter(u => u.role === 'editor').length
  }

  /** A fact of the bar (padrao-paginas-cms 1.1 (d)): the label, then the number in strong ink. */
  const fact = (label: string, value: number) => (
    <span className="text-[11px] text-gray-500 dark:text-gray-400">
      {label} <strong className="text-gray-900 dark:text-white">{value}</strong>
    </span>
  )

  const firstLoad = isLoading && users.length === 0

  return (
    <div className={PAGE}>
      <div className={PAGE_COLUMN}>
        <div className={cn(TOOLBAR, 'mb-6')}>
          <div className={TOOLBAR_ROW}>
            <div className="flex flex-wrap items-center gap-x-8 gap-y-3 pl-2">
              <div className="flex items-center gap-3">
                <div className={ICON_BOX}>
                  <UserCog className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />
                </div>
                <div className="flex flex-col">
                  <h1 className={TOOLBAR_LABEL}>CMS Team</h1>
                  <div className="flex items-center gap-2">
                    <span className={TOOLBAR_COUNT}>{firstLoad ? ' ' : stats.total}</span>
                    {isLoading && !firstLoad && <Loader2 className="h-4 w-4 animate-spin text-gray-500" aria-hidden="true" />}
                  </div>
                </div>
              </div>
              <div className="hidden h-8 w-px bg-gray-200 dark:bg-gray-800 lg:block" aria-hidden="true" />
              <p className="max-w-md text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">
                Gerencie usuários com acesso ao CMS
              </p>
              {!firstLoad && !error && (
                <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                  {fact('Ativos', stats.active)}
                  {fact('Admins', stats.admins)}
                  {fact('Editors', stats.editors)}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-4 pr-2">
              <button
                type="button"
                onClick={fetchUsers}
                disabled={isLoading}
                aria-label={t('actions.update')}
                title={t('actions.update')}
                className={cn(SECONDARY_ACTION, 'disabled:opacity-50')}
              >
                <RefreshCw className={cn('h-4 w-4', isLoading && 'animate-spin')} aria-hidden="true" />
              </button>
              <button type="button" onClick={() => setShowInviteModal(true)} className={PRIMARY_ACTION}>
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Convidar Usuário
              </button>
            </div>
          </div>
        </div>

        {/* The row of filters under the bar: one search, filtering the team in the browser. */}
        <div className="mb-6 flex flex-wrap items-center gap-3">
          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500" aria-hidden="true" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar por email ou nome..."
              aria-label="Buscar por email ou nome..."
              className={SEARCH_INPUT}
            />
          </div>
        </div>

        {notice && (
          <div role="status" className="mb-6 flex items-center gap-2 rounded-xl border border-green-200 bg-green-50 p-3 text-sm text-green-700 dark:border-green-800 dark:bg-green-900/20 dark:text-green-400">
            <CheckCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            {notice}
          </div>
        )}

        {error && (
          <div role="alert" className={cn(ERROR_PANEL, 'mb-6')}>
            <p className="text-sm text-red-800 dark:text-red-300">{error}</p>
            <button type="button" onClick={fetchUsers} className={`${SECONDARY_ACTION} mt-3 inline-flex items-center gap-2`}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              {t('error.retry')}
            </button>
          </div>
        )}

        {firstLoad ? (
          <div role="status" className={`${STATE_PANEL} flex flex-col items-center`}>
            <div className={SPINNER} />
            <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500">{t('status.loading')}</p>
          </div>
        ) : filteredUsers.length === 0 ? (
          !error && (
            <div className={STATE_PANEL}>
              <div className="mb-4 inline-flex rounded-2xl bg-gray-100 p-4 dark:bg-gray-800">
                <Users className="h-8 w-8 text-gray-500 dark:text-gray-400" aria-hidden="true" />
              </div>
              <p className="text-gray-500 dark:text-gray-400">
                {searchQuery ? 'Nenhum usuário encontrado' : 'Nenhum usuário cadastrado'}
              </p>
            </div>
          )
        ) : (
          <section className={`${PANEL} overflow-hidden`}>
            <DenseTableScroller>
              <table className="w-full border-collapse">
                <caption className="sr-only">CMS Team</caption>
                <thead>
                  <tr>
                    <th scope="col" className={cn(HEAD_SOLO, 'left-0 z-20')}>Usuário</th>
                    <th scope="col" className={HEAD_SOLO}>Role</th>
                    <th scope="col" className={HEAD_SOLO}>Status</th>
                    <th scope="col" className={HEAD_SOLO}>Último Login</th>
                    <th scope="col" className={HEAD_SOLO}>Criado em</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredUsers.map((user) => (
                    <tr key={user.id} className={TABLE_ROW}>
                      <th scope="row" className={cn(ROW_HEAD, 'font-normal')}>
                        <div className="flex items-center gap-2">
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-tuggi-blue/10 text-xs font-bold text-primary-800 dark:text-tuggi-blue" aria-hidden="true">
                            {(user.full_name || user.email).charAt(0).toUpperCase()}
                          </span>
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-gray-900 dark:text-white">{user.full_name || 'Sem nome'}</p>
                            <p className={cn('text-xs', DIM)}>{user.email}</p>
                          </div>
                        </div>
                      </th>
                      <td className={CELL}>
                        <span className={TAG}>{ROLE_LABELS[user.role] ?? user.role}</span>
                      </td>
                      <td className={CELL}>
                        <button
                          type="button"
                          onClick={() => toggleUserStatus(user)}
                          className={cn(STATUS_PILL.base, user.is_active ? STATUS_PILL.on : STATUS_PILL.off, 'inline-flex items-center gap-1 transition-colors hover:opacity-80')}
                        >
                          {user.is_active ? (
                            <>
                              <CheckCircle className="h-3 w-3" aria-hidden="true" />
                              Ativo
                            </>
                          ) : (
                            <>
                              <XCircle className="h-3 w-3" aria-hidden="true" />
                              Inativo
                            </>
                          )}
                        </button>
                      </td>
                      <td className={cn(CELL, 'whitespace-nowrap', DIM)}>
                        {user.last_login_at
                          ? new Date(user.last_login_at).toLocaleDateString('pt-BR')
                          : 'Nunca'
                        }
                      </td>
                      <td className={cn(CELL, 'whitespace-nowrap', DIM)}>
                        {new Date(user.created_at).toLocaleDateString('pt-BR')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DenseTableScroller>
          </section>
        )}
      </div>

      <InviteDrawer
        isOpen={showInviteModal}
        onClose={() => setShowInviteModal(false)}
        onInvite={handleInvite}
        isLoading={isInviting}
      />
    </div>
  )
}
