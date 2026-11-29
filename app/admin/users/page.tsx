'use client'

import { useState, useEffect, Suspense } from 'react'
import { useRouter } from 'next/navigation'
import { UsersListAdmin } from '@/components/admin/UsersListAdmin'
import { useSupabaseClient, useSessionContext } from '@supabase/auth-helpers-react'
import { PAGE } from '@/components/ui/page-shell'

function AdminUsersContent() {
  const router = useRouter()
  const { session, isLoading: sessionLoading } = useSessionContext()
  const supabase = useSupabaseClient()
  const [isAuthorized, setIsAuthorized] = useState(false)
  const [isLoading, setIsLoading] = useState(true)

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

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-tuggi-blue mx-auto mb-4"></div>
          <p className="text-gray-600">Loading...</p>
        </div>
      </div>
    )
  }

  if (!isAuthorized) {
    return null
  }

  // The full-width list of the CMS (docs/design/padrao-paginas-cms.md section 1.1): no Container frame,
  // no breadcrumb bar and no rail; the `Header` is the way around and the `h1` is the label of the
  // summary bar. `UsersListAdmin` brings `PAGE_COLUMN`, the one child of `PAGE`.
  return (
    <div className={PAGE}>
      <UsersListAdmin
        onCreateNew={() => {
          // This would navigate to /admin/users/new
        }}
      />
    </div>
  )
}

export default function AdminUsersPage() {
  return (
    <Suspense fallback={
      <div className="flex items-center justify-center min-h-screen">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-tuggi-blue mx-auto" />
      </div>
    }>
      <AdminUsersContent />
    </Suspense>
  )
}
