'use client'

/**
 * "Linked Client" — sets `drive.profiles.client_id` for an app user so the app surfaces that
 * client's partner QR in the Passaporte (the app builds it from the slug).
 *
 * The current link comes from `core.dashboard_user_detail`; writes go through
 * `PATCH /api/admin/users/[userId]/client` (admin only), which calls
 * `core.admin_set_app_user_client`. After a write, `onChanged` re-runs the detail read.
 *
 * This is **not** the CMS user link (`partner.client_cms_users` / the Team tab). The client
 * is a business counterparty and is named by its trade name — BR-USUARIO-042 item 4 covers
 * only the tourist, and the tourist is not on this line.
 *
 * It lived inside `app/[locale]/users/app/page.tsx` until #659, where it was reachable only
 * from that one page's copy of the detail modal. It moved out with the modal.
 */

import { useEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { AlertCircle, Building2, Link2, Loader2, QrCode, Search, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SECONDARY_ACTION, SECTION_CARD, SECTION_TITLE } from '@/components/ui/page-shell'
import type { UserDetailLinkedClient } from '@/lib/services/dashboard-service'

/**
 * The route's refusal codes, each with its sentence (#1323). Anything else, including a database
 * message that used to be printed raw, becomes the generic `link_error`.
 */
const LINK_ERRORS: Record<string, string> = {
  client_not_found: 'link_error_client_not_found',
  app_user_not_found: 'link_error_user_not_found',
}

/**
 * The gate answers by status, not by code: `withAuth` sends `Unauthorized - Authentication required`
 * (401) and `Forbidden - ...` (403), sentences that no code table matches. So 401 and 403 are read
 * from the status, before the body (#1323, security review of item 8).
 */
export function linkErrorKey(status: number, code: string): string {
  if (status === 401 || status === 403) return 'link_error_forbidden'
  return LINK_ERRORS[code] ?? 'link_error'
}

interface ClientOption {
  id: string
  name: string
  company_name?: string | null
  client_type?: string | null
  slug?: string | null
}

export const LinkedClientSection = ({
  userId,
  linked,
  onChanged,
}: {
  userId: string
  linked: UserDetailLinkedClient | null
  onChanged?: () => void
}) => {
  const t = useTranslations('Pages.AppUsers.modal')
  const [isEditing, setIsEditing] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Removing the link takes the partner QR off the tourist's Passaporte: it asks first (#1323).
  const [confirmingRemove, setConfirmingRemove] = useState(false)
  const keepRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    if (confirmingRemove) keepRef.current?.focus()
  }, [confirmingRemove])

  // Client picker state
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<ClientOption[]>([])
  const [searching, setSearching] = useState(false)

  // Debounced client search while the picker is open
  useEffect(() => {
    if (!isEditing) return
    let active = true
    setSearching(true)
    const handle = setTimeout(async () => {
      try {
        const res = await fetch(`/api/admin/clients?status=all&limit=20&search=${encodeURIComponent(query)}`)
        const data = await res.json()
        if (active) setResults(res.ok ? (data.clients ?? []) : [])
      } catch {
        if (active) setResults([])
      } finally {
        if (active) setSearching(false)
      }
    }, 300)
    return () => { active = false; clearTimeout(handle) }
  }, [query, isEditing])

  const save = async (clientId: string | null) => {
    setIsSaving(true)
    setError(null)
    try {
      const res = await fetch(`/api/admin/users/${userId}/client`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id: clientId }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        const code = typeof data?.error === 'string' ? data.error : ''
        setError(t(linkErrorKey(res.status, code)))
        return
      }
      setConfirmingRemove(false)
      setIsEditing(false)
      setQuery('')
      if (onChanged) onChanged()
    } catch {
      setError(t('link_error'))
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <section className={SECTION_CARD}>
      <div className="flex justify-between items-center mb-5">
        <h3 className={`${SECTION_TITLE} mb-0`}>
          <Link2 className="h-4 w-4 text-tuggi-blue" aria-hidden="true" />
          {t('linked_client')}
        </h3>
        {!isEditing && (
          <button
            type="button"
            onClick={() => { setIsEditing(true); setQuery('') }}
            className="text-xs font-semibold text-primary-800 hover:underline dark:text-tuggi-blue"
          >
            {linked ? t('change_client') : t('link_client')}
          </button>
        )}
      </div>

      {error && (
        <div role="alert" className="mb-3 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-400">
          <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" /> {error}
        </div>
      )}

      {confirmingRemove && linked && !isEditing && (
        <div className="mb-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
          <p>{t('remove_confirm', { name: linked.name })}</p>
          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <button ref={keepRef} type="button" onClick={() => setConfirmingRemove(false)} className={SECONDARY_ACTION}>
              {t('cancel')}
            </button>
            <Button variant="destructive" size="sm" disabled={isSaving} onClick={() => void save(null)}>
              {isSaving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : null}
              {t('remove_link')}
            </Button>
          </div>
        </div>
      )}

      {!isEditing ? (
        linked ? (
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="font-bold text-gray-900 dark:text-white flex items-center gap-2">
                <Building2 className="h-4 w-4 text-tuggi-blue flex-shrink-0" />
                <span className="truncate">{linked.name}</span>
                {linked.client_type && (
                  <span className="px-2 py-0.5 rounded-lg text-[10px] font-bold uppercase tracking-widest bg-tuggi-blue/5 text-tuggi-blue border border-tuggi-blue/10">
                    {linked.client_type}
                  </span>
                )}
              </p>
              {linked.qr_url && (
                <p className="text-xs text-gray-500 flex items-center gap-1 mt-1 truncate">
                  <QrCode className="h-3 w-3 flex-shrink-0" /> {linked.qr_url}
                </p>
              )}
            </div>
            {!confirmingRemove && (
              <button
                type="button"
                onClick={() => { setError(null); setConfirmingRemove(true) }}
                disabled={isSaving}
                title={t('remove_link')}
                aria-label={t('remove_link')}
                className="p-2 text-gray-500 hover:text-red-700 hover:bg-red-50 dark:text-gray-400 dark:hover:bg-red-900/20 rounded-lg transition-all disabled:opacity-50 flex-shrink-0"
              >
                <Trash2 className="w-4 h-4" aria-hidden="true" />
              </button>
            )}
          </div>
        ) : (
          <p className="text-sm text-gray-500 dark:text-gray-400">{t('no_linked_client')}</p>
        )
      ) : (
        <div className="bg-white dark:bg-gray-900 p-3 rounded-lg border border-gray-200 dark:border-gray-700">
          {linked && (
            <p className="mb-2 text-[11px] text-amber-600 dark:text-amber-400 font-medium">
              {t('replace_hint', { name: linked.name })}
            </p>
          )}
          <div className="relative mb-2">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
            <input
              autoFocus
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('search_clients')}
              className="w-full pl-9 pr-3 py-2 text-sm border border-gray-200 dark:border-gray-700 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-tuggi-blue/30 outline-none"
            />
          </div>
          <div className="max-h-56 overflow-y-auto rounded-lg border border-gray-100 dark:border-gray-800 divide-y divide-gray-100 dark:divide-gray-800">
            {searching ? (
              <div className="py-6 flex justify-center"><Loader2 className="w-4 h-4 animate-spin text-tuggi-blue" /></div>
            ) : results.length === 0 ? (
              <p className="py-6 text-center text-xs text-gray-400">{t('no_clients')}</p>
            ) : results.map((c) => (
              <button
                type="button"
                key={c.id}
                onClick={() => save(c.id)}
                disabled={isSaving}
                className="w-full text-left px-3 py-2.5 hover:bg-gray-50 dark:hover:bg-gray-800/50 transition-colors disabled:opacity-50 flex items-center justify-between gap-2"
              >
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-gray-900 dark:text-white truncate">{c.name}</span>
                  {c.slug && <span className="block text-[11px] text-gray-400 truncate">/@{c.slug}</span>}
                </span>
                {c.client_type && (
                  <span className="px-2 py-0.5 rounded-lg text-[10px] font-bold uppercase tracking-widest bg-gray-100 dark:bg-gray-800 text-gray-500 flex-shrink-0">
                    {c.client_type}
                  </span>
                )}
              </button>
            ))}
          </div>
          <div className="flex justify-end mt-3">
            <button
              type="button"
              onClick={() => { setIsEditing(false); setError(null) }}
              className="inline-flex items-center gap-1 text-xs text-gray-500 hover:text-gray-700 dark:hover:text-gray-300 font-medium"
            >
              <X className="w-3.5 h-3.5" /> {t('cancel')}
            </button>
          </div>
        </div>
      )}
    </section>
  )
}

export default LinkedClientSection
