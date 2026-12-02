'use client'

/**
 * The record of one CMS team member, as a page (padrao-paginas-cms section 2): `RecordShell` with
 * the `h1`, closing by going back to the team list. Creating (`/admin/users/new`) and editing
 * (`/admin/users/[userId]/edit`) are the same frame; only the title and the row differ.
 *
 * The session and role check is the one both pages had before (#1320 lote 7a moved it here as is):
 * only an `admin` row of `core.cms_users` reaches the form, and the edit reads the row it edits.
 * The writes stay in `UserFormAdmin`, through `/api/admin/users`.
 */

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { Loader2, UserCog } from 'lucide-react'
import { useSessionContext, useSupabaseClient } from '@supabase/auth-helpers-react'
import { CmsUser } from '@/lib/supabase'
import { RecordShell } from '@/components/admin/clients/shared/RecordShell'
import { UserFormAdmin } from '@/components/admin/UserFormAdmin'

export function CmsUserRecordPage({ userId }: { userId?: string }) {
  const t = useTranslations('Common')
  const router = useRouter()
  const { session, isLoading: sessionLoading } = useSessionContext()
  const supabase = useSupabaseClient()
  const [isAuthorized, setIsAuthorized] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [user, setUser] = useState<CmsUser | null>(null)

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

        if (userId) {
          const { data: userData } = await supabase
            .schema('core')
            .from('cms_users')
            .select('*')
            .eq('id', userId)
            .single()

          if (!userData) {
            router.push('/admin/users')
            return
          }

          setUser(userData as CmsUser)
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
  }, [session, sessionLoading, router, supabase, userId])

  const frame = {
    titleAs: 'h1',
    icon: <UserCog className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />,
    title: userId ? 'Edit User' : 'Create New User',
    subtitle: userId ? user?.email : 'Add a new CMS user to the system',
    closeLabel: t('actions.back'),
    closeHref: '/admin/users',
  } as const

  // The header and the way out show from the first paint; the body waits (section 2, Carregando).
  if (isLoading) {
    return (
      <RecordShell {...frame}>
        <div role="status" className="flex flex-1 items-center justify-center py-24">
          <Loader2 className="h-8 w-8 animate-spin text-tuggi-blue" aria-hidden="true" />
          <span className="sr-only">{t('status.loading')}</span>
        </div>
      </RecordShell>
    )
  }

  if (!isAuthorized || (userId && !user)) {
    return null
  }

  return (
    <RecordShell {...frame}>
      {user ? (
        <UserFormAdmin
          user={user}
          onSubmit={() => {
            router.push('/admin/users')
          }}
          onCancel={() => {
            router.back()
          }}
        />
      ) : (
        <UserFormAdmin
          // Back to the team list, as the edit does. `/admin/users/<id>` is the app user record:
          // with the id of a CMS user it redirected to an empty drawer (#1320).
          onSubmit={() => {
            router.push('/admin/users')
          }}
          onCancel={() => {
            window.history.back()
          }}
        />
      )}
    </RecordShell>
  )
}
