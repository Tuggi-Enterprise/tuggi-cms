'use client'

/**
 * The POIs a client created, in the full-width frame (padrao-paginas-cms section 1.1, line 6): a
 * short list with no filter, so no rail. The `h1` and the total sit in the bar beside the page icon,
 * the POIs are cards of the pattern with the state pill, and loading, empty and failure keep the
 * frame (the failure with a retry). The reads and writes are the ones the page had: the list from
 * `/api/clients/my-pois`, rename and delete through `/api/clients/pois/<id>`.
 */

import React, { useCallback, useEffect, useState } from 'react'
import { MapPin, RefreshCw } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { cn } from '@/lib/utils'
import {
  CARD,
  ERROR_PANEL,
  ICON_BOX,
  PAGE,
  PAGE_COLUMN,
  SECONDARY_ACTION,
  SPINNER,
  STATE_PANEL,
  STATUS_PILL,
  TOOLBAR,
  TOOLBAR_COUNT,
  TOOLBAR_LABEL,
  TOOLBAR_ROW,
} from '@/components/ui/page-shell'

export default function MyPoisPage() {
  const t = useTranslations('Common')
  const [pois, setPois] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/clients/my-pois')
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to fetch')
      setPois(data.pois || [])
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unknown error')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const handleDelete = async (id: string) => {
    if (!confirm('Tem certeza que deseja apagar este POI? Esta ação é irreversível.')) return
    try {
      const res = await fetch(`/api/clients/pois/${id}`, { method: 'DELETE' })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to delete')
      setPois(prev => prev.filter(p => p.id !== id))
      alert('POI deletado com sucesso')
    } catch (err) {
      alert('Erro ao deletar: ' + (err instanceof Error ? err.message : 'Unknown'))
    }
  }

  const handleEdit = async (id: string) => {
    const newName = prompt('Novo nome do POI:')
    if (newName === null) return
    try {
      const res = await fetch(`/api/clients/pois/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newName })
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to update')
      setPois(prev => prev.map(p => p.id === id ? data.updated : p))
      alert('POI atualizado com sucesso')
    } catch (err) {
      alert('Erro ao atualizar: ' + (err instanceof Error ? err.message : 'Unknown'))
    }
  }

  let body: React.ReactNode
  if (loading) {
    body = (
      <div role="status" className={cn(STATE_PANEL, 'flex flex-col items-center')}>
        <div className={SPINNER} aria-hidden="true" />
        <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500 dark:text-gray-400">Loading your POIs...</p>
      </div>
    )
  } else if (error) {
    body = (
      <div role="alert" className={ERROR_PANEL}>
        <p className="text-sm text-red-800 dark:text-red-300">Error: {error}</p>
        <button type="button" onClick={load} className={cn(SECONDARY_ACTION, 'mt-3 inline-flex items-center gap-2')}>
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          {t('error.retry')}
        </button>
      </div>
    )
  } else if (pois.length === 0) {
    body = (
      <div className={STATE_PANEL}>
        <div className="mb-4 inline-flex rounded-2xl bg-gray-100 p-4 dark:bg-gray-800">
          <MapPin className="h-8 w-8 text-gray-500 dark:text-gray-400" aria-hidden="true" />
        </div>
        <p className="text-gray-500 dark:text-gray-400">You have not created any POIs yet.</p>
      </div>
    )
  } else {
    body = (
      <ul className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
        {pois.map((p: any) => (
          <li key={p.id} className={cn(CARD, 'flex flex-col p-5')}>
            <span className={cn(STATUS_PILL.base, p.approved ? STATUS_PILL.on : STATUS_PILL.pending, 'self-start')}>
              {p.approved ? 'Aprovado' : 'Pendente'}
            </span>
            <h2 className="mt-3 font-bold text-gray-900 dark:text-white">{p.name}</h2>
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">{p.city}, {p.state}</p>
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">Criado em: {new Date(p.created_at).toLocaleString()}</p>
            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" onClick={() => handleEdit(p.id)} className={SECONDARY_ACTION}>Editar</button>
              <button
                type="button"
                onClick={() => handleDelete(p.id)}
                className={cn(SECONDARY_ACTION, 'text-red-700 dark:text-red-400')}
              >
                Apagar
              </button>
            </div>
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
                  <MapPin className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />
                </div>
                <div className="flex flex-col">
                  <h1 className={TOOLBAR_LABEL}>Meus POIs</h1>
                  <span className={TOOLBAR_COUNT}>{loading || error ? '-' : pois.length}</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        {body}
      </div>
    </div>
  )
}
