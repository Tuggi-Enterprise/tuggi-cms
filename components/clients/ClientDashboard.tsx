'use client'

/**
 * The clients of one coordinator, in the full-width frame (padrao-paginas-cms section 1.1, line 6):
 * a short list with no filter, the `h1` and the total in the bar, and each client opening in a
 * record drawer (section 2) with the CMS users linked to it. The reads are the ones the page had:
 * the list from `/api/clients/my-clients`, the linked users from `/api/clients/<id>/users`.
 */

import React, { useCallback, useEffect, useState } from 'react'
import { Building2, Users } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { Client } from '@/types/clients'
import { cn } from '@/lib/utils'
import { RecordShell } from '@/components/admin/clients/shared/RecordShell'
import { useDialogShell } from '@/lib/hooks/use-dialog-shell'
import {
  CARD,
  DRAWER_OVERLAY,
  DRAWER_PANEL,
  ICON_BOX,
  PAGE,
  PAGE_COLUMN,
  SECTION_CARD,
  SECTION_TITLE,
  SPINNER,
  STATE_PANEL,
  TAG,
  TOOLBAR,
  TOOLBAR_COUNT,
  TOOLBAR_LABEL,
  TOOLBAR_ROW,
} from '@/components/ui/page-shell'

interface ClientDashboardProps {
  clientId?: string
}

export function ClientDashboard({ clientId: initialClientId }: ClientDashboardProps) {
  const t = useTranslations('Common')
  const [clients, setClients] = useState<Client[]>([])
  const [selectedClient, setSelectedClient] = useState<Client | null>(null)
  const [linkedUsers, setLinkedUsers] = useState<any[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    fetchClients()
  }, [])

  useEffect(() => {
    if (selectedClient) {
      fetchLinkedData(selectedClient.id)
    }
  }, [selectedClient])

  const fetchClients = async () => {
    try {
      const response = await fetch('/api/clients/my-clients')
      const data = await response.json()

      if (data.success) {
        setClients(data.clients)
        // A client named in the URL opens in its record; otherwise the list is what shows.
        if (initialClientId) {
          const client = data.clients.find((c: Client) => c.id === initialClientId)
          if (client) {
            setSelectedClient(client)
          }
        }
      }
    } catch (error) {
      console.error('Error fetching clients:', error)
    } finally {
      setLoading(false)
    }
  }

  const fetchLinkedData = async (clientId: string) => {
    try {
      // Fetch linked CMS users
      const usersResponse = await fetch(`/api/clients/${clientId}/users`)
      if (usersResponse.ok) {
        const usersData = await usersResponse.json()
        setLinkedUsers(usersData.users || [])
      }
    } catch (error) {
      console.error('Error fetching linked data:', error)
    }
  }

  const openClient = (client: Client) => {
    // The users of the client opened before do not show under the next one while it loads.
    setLinkedUsers([])
    setSelectedClient(client)
  }
  const requestClose = useCallback(() => setSelectedClient(null), [])
  const closeRef = useDialogShell(selectedClient !== null, requestClose) as React.RefObject<HTMLButtonElement | null>

  let body: React.ReactNode
  if (loading) {
    body = (
      <div role="status" className={cn(STATE_PANEL, 'flex flex-col items-center')}>
        <div className={SPINNER} aria-hidden="true" />
        <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500 dark:text-gray-400">Loading...</p>
      </div>
    )
  } else if (clients.length === 0) {
    body = (
      <div className={STATE_PANEL}>
        <div className="mb-4 inline-flex rounded-2xl bg-gray-100 p-4 dark:bg-gray-800">
          <Building2 className="h-8 w-8 text-gray-500 dark:text-gray-400" aria-hidden="true" />
        </div>
        <p className="text-gray-500 dark:text-gray-400">No approved clients found. Contact admin to get approval.</p>
      </div>
    )
  } else {
    body = (
      <ul className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
        {clients.map(client => (
          <li key={client.id}>
            <button
              type="button"
              onClick={() => openClient(client)}
              className={cn(CARD, 'w-full p-5 text-left transition-all hover:border-tuggi-blue/40 hover:shadow-lg')}
            >
              <h2 className="font-bold text-gray-900 dark:text-white">{client.name}</h2>
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">{client.email}</p>
            </button>
          </li>
        ))}
      </ul>
    )
  }

  return (
    <div className={PAGE}>
      <div className={PAGE_COLUMN}>
        <div className={TOOLBAR}>
          <div className={TOOLBAR_ROW}>
            <div className="flex flex-wrap items-center gap-x-8 gap-y-3 pl-2">
              <div className="flex items-center gap-3">
                <div className={ICON_BOX}>
                  <Building2 className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />
                </div>
                <div className="flex flex-col">
                  <h1 className={TOOLBAR_LABEL}>My Clients</h1>
                  <span className={TOOLBAR_COUNT}>{loading ? '-' : clients.length}</span>
                </div>
              </div>
              <div className="hidden h-8 w-px bg-gray-200 dark:bg-gray-800 lg:block" />
              <p className="max-w-md text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">Manage your clients and linked users</p>
            </div>
          </div>
        </div>

        {body}
      </div>

      {selectedClient && (
        <div
          className={DRAWER_OVERLAY}
          onClick={(event) => {
            if (event.target === event.currentTarget) requestClose()
          }}
        >
          <RecordShell
            role="dialog"
            aria-modal="true"
            aria-labelledby="my-client-title"
            className={DRAWER_PANEL}
            icon={<Building2 className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />}
            title={selectedClient.name}
            titleId="my-client-title"
            subtitle={selectedClient.email}
            closeLabel={t('actions.back')}
            onClose={requestClose}
            closeRef={closeRef}
          >
            <div className="flex-1 overflow-y-auto p-4 lg:p-8">
              <div className="space-y-6">
                <section className={SECTION_CARD}>
                  <h3 className={SECTION_TITLE}>
                    <Users className="h-4 w-4 text-tuggi-blue" aria-hidden="true" />
                    CMS Users Linked to This Client
                  </h3>
                  {linkedUsers.length === 0 ? (
                    <p className="text-sm text-gray-500 dark:text-gray-400">No users linked yet</p>
                  ) : (
                    <ul className="divide-y divide-gray-100 dark:divide-gray-800">
                      {linkedUsers.map((link: any) => (
                        <li key={link.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                          <div className="min-w-0">
                            <p className="font-medium text-gray-900 dark:text-white">{link.cms_users?.full_name ?? link.cms_users?.name}</p>
                            <p className="text-sm text-gray-600 dark:text-gray-400">{link.cms_users?.email}</p>
                            <span className={cn(TAG, 'mt-2 inline-block')}>{link.client_role}</span>
                          </div>
                          <button
                            type="button"
                            className="text-sm font-medium text-red-700 hover:text-red-800 dark:text-red-400"
                            onClick={() => console.log('Remove user:', link.id)}
                          >
                            Remove
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>
            </div>
          </RecordShell>
        </div>
      )}
    </div>
  )
}
