'use client'

/**
 * THE SHORT NARRATION OF THE FREE TIER, per language and voice — the band under the description
 * studio (#1385; BR-CONTEUDO-011, BR-MONETIZACAO-092).
 *
 * The long description is what the studio edits. The short is a second text the SERVER writes, from
 * the long or from the grounding facts, the first time a free account listens to the place
 * (`core.attraction_free_descriptions`). Nobody curates it by hand; what the curator needs is to see
 * what is on air and, when it is wrong, to throw it away and have it written again. Hence read and
 * regenerate, and no editor.
 *
 * READ: straight from the table through the operator's client, because the policy gives the CMS
 * editor SELECT and DELETE and nothing else. A failed read prints the failure: an empty list and an
 * unloaded one are different facts, and "this place has no short" must never be what a broken
 * request looks like.
 *
 * REGENERATE: `regenerateFreeShort` (delete, then ask for `variant: 'short'`). The server accepts
 * `variant` only from an editor or admin, so the button is hidden from a viewer.
 */

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2, RefreshCw, Zap } from 'lucide-react'
import { getSupabaseClient } from '@/lib/core/supabase-client'
import { useAuthenticatedFunctionCall } from '@/lib/hooks/useAuthenticatedFunctionCall'
import { regenerateFreeShort, type FreeShortRow } from '@/lib/poi/free-short-regenerate'
import { formatDate } from '@/lib/utils'

interface FreeShortListed extends FreeShortRow {
  name: string | null
  description_text: string
  audio_url: string | null
  generating_since: string | null
  updated_at: string
}

interface Props {
  attractionId: string
  canEdit: boolean
  onFeedback?: (message: string, type: 'success' | 'error') => void
}

export function freeShortKey(attractionId: string) {
  return ['free-short-descriptions', attractionId] as const
}

export function FreeShortDescriptions({ attractionId, canEdit, onFeedback }: Props) {
  const t = useTranslations('Modals.FreeShortDescriptions')
  const queryClient = useQueryClient()
  const { callFunction } = useAuthenticatedFunctionCall()
  const [busyId, setBusyId] = useState<string | null>(null)

  const { data: rows, error, isLoading, refetch } = useQuery({
    queryKey: freeShortKey(attractionId),
    queryFn: async (): Promise<FreeShortListed[]> => {
      const { data, error: readError } = await getSupabaseClient()
        .schema('core')
        .from('attraction_free_descriptions')
        .select('id, attraction_id, language, gender, name, description_text, audio_url, generating_since, updated_at')
        .eq('attraction_id', attractionId)
        .order('language')
        .order('gender')
      if (readError) throw new Error(readError.message)
      return (data ?? []) as FreeShortListed[]
    },
    staleTime: 0,
    // The band has its own retry button; three silent retries would hold the failure back for seconds.
    retry: false,
    // RLS lets only an editor read the table; a viewer's read would come back empty and say "no short yet".
    enabled: canEdit,
  })

  const regenerate = async (row: FreeShortListed) => {
    setBusyId(row.id)
    try {
      const outcome = await regenerateFreeShort(row, {
        deleteRow: async (id) => {
          const { data, error: deleteError } = await getSupabaseClient()
            .schema('core')
            .from('attraction_free_descriptions')
            .delete()
            .eq('id', id)
            .select('id')
          return { removed: data?.length ?? 0, error: deleteError }
        },
        callFunction: (name, body) => callFunction(name, body),
      })
      if (outcome.ok) {
        onFeedback?.(t('regenerate_done'), 'success')
      } else {
        onFeedback?.(
          outcome.stage === 'delete' ? t('regenerate_delete_failed') : t('regenerate_generate_failed'),
          'error'
        )
      }
    } finally {
      setBusyId(null)
      // The row is gone or replaced either way; read again instead of guessing which.
      await queryClient.invalidateQueries({ queryKey: freeShortKey(attractionId) })
    }
  }

  // #1385 security review: the band exists only for whoever may read it (RLS of core.attraction_free_descriptions).
  if (!canEdit) return null

  return (
    <section
      aria-labelledby="free-short-title"
      className="mt-6 pt-6 border-t border-gray-100 dark:border-gray-800"
    >
      <div className="flex items-center gap-2 mb-1">
        <Zap className="h-4 w-4 text-tuggi-blue" aria-hidden="true" />
        <h4 id="free-short-title" className="text-[10px] font-black text-gray-500 dark:text-gray-400 uppercase tracking-widest">
          {t('title')}
        </h4>
        {rows ? (
          <span className="px-1.5 py-0.5 bg-gray-100 dark:bg-gray-700 rounded text-[9px] font-bold text-gray-600 dark:text-gray-300">
            {rows.length}
          </span>
        ) : null}
      </div>
      <p className="mb-4 text-xs text-gray-600 dark:text-gray-400">{t('hint')}</p>

      {isLoading ? (
        <div className="h-16 animate-pulse rounded-2xl bg-gray-200 dark:bg-gray-700" />
      ) : error ? (
        <div role="alert" className="space-y-2 text-sm text-gray-900 dark:text-white">
          <p>{t('error')}</p>
          <button
            type="button"
            onClick={() => void refetch()}
            className="rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-semibold dark:border-gray-600"
          >
            {t('retry')}
          </button>
        </div>
      ) : rows && rows.length === 0 ? (
        <p className="text-sm text-gray-700 dark:text-gray-300">{t('empty')}</p>
      ) : (
        <ul className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {(rows ?? []).map((row) => (
            <li
              key={row.id}
              className="rounded-2xl border border-gray-100 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800"
            >
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="rounded-md bg-tuggi-blue/5 px-2 py-0.5 text-[10px] font-black uppercase tracking-tighter text-tuggi-blue">
                  {row.language} · {t(`voice.${row.gender === 'female' ? 'female' : 'male'}`)}
                </span>
                <span className="text-[10px] font-bold text-gray-600 dark:text-gray-400">
                  {row.generating_since ? t('generating') : formatDate(row.updated_at)}
                </span>
              </div>
              {row.name ? (
                <p className="text-xs font-bold text-gray-900 dark:text-white">{row.name}</p>
              ) : null}
              <p className="mt-1 text-xs leading-relaxed text-gray-700 dark:text-gray-300">{row.description_text}</p>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                {row.audio_url ? (
                  <audio controls preload="none" src={row.audio_url} className="h-8 max-w-full" />
                ) : (
                  <span className="text-xs text-gray-600 dark:text-gray-400">{t('no_audio')}</span>
                )}
                <button
                  type="button"
                  disabled={busyId !== null}
                  onClick={() => void regenerate(row)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-semibold text-gray-900 hover:bg-gray-50 disabled:opacity-60 dark:border-gray-600 dark:text-white dark:hover:bg-gray-700"
                >
                  {busyId === row.id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {busyId === row.id ? t('regenerating') : t('regenerate_cta')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
