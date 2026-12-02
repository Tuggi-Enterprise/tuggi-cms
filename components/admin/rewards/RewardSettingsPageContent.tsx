'use client'

/**
 * /admin/reward-settings — the operator edits the numbers of earned hours (#855, values of #854).
 *
 * The editor itself is `RewardSettingsTable`, shared with `/admin/trip-reminder` (#1233). This
 * page owns the read (`GET /api/admin/reward-settings`, every key) and the header.
 *
 * pt-BR only, by card. The page gate is `resolveAccess` (proxy); the API gate is `withAuth`.
 *
 * Frame: the configuration of one thing (docs/design/padrao-paginas-cms.md 5.1, #1320): one
 * editable table, nothing to filter or navigate, so full width with the title in the bar.
 */

import { useCallback, useEffect, useState } from 'react'
import { Hourglass } from 'lucide-react'
import { DIM } from '@/components/ui/dense-table'
import { ERROR_PANEL, ICON_BOX, PAGE, PAGE_COLUMN, PAGE_TITLE, SPINNER, STATE_PANEL, TOOLBAR, TOOLBAR_ROW } from '@/components/ui/page-shell'
import { RewardSettingsTable } from '@/components/admin/rewards/RewardSettingsTable'
import {
  rewardSettingErrorText,
  type RewardSettingError,
  type RewardSettingsEnvelope,
} from '@/lib/rewards/settings'

const dateFormat = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' })

type Load =
  | { state: 'loading' }
  | { state: 'error'; error: RewardSettingError | null }
  | { state: 'ready'; data: RewardSettingsEnvelope }

export function RewardSettingsPageContent() {
  const [load, setLoad] = useState<Load>({ state: 'loading' })

  const fetchSettings = useCallback(async () => {
    try {
      const response = await fetch('/api/admin/reward-settings', { cache: 'no-store' })
      const envelope = await response.json().catch(() => null)
      if (!response.ok) {
        setLoad({ state: 'error', error: envelope?.error ?? null })
        return
      }
      setLoad({ state: 'ready', data: envelope as RewardSettingsEnvelope })
    } catch {
      setLoad({ state: 'error', error: null })
    }
  }, [])

  useEffect(() => {
    void fetchSettings()
  }, [fetchSettings])

  return (
    <div className={PAGE}>
      <div className={PAGE_COLUMN}>
        <div className={TOOLBAR}>
          <div className={TOOLBAR_ROW}>
            <div className="flex flex-wrap items-center gap-x-8 gap-y-3 pl-2">
              <div className="flex items-center gap-3">
                <div className={ICON_BOX}>
                  <Hourglass className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />
                </div>
                <h1 className={PAGE_TITLE}>Horas concedidas</h1>
              </div>
              <div className="hidden h-8 w-px bg-gray-200 dark:bg-gray-800 lg:block" aria-hidden="true" />
              <p className="max-w-md text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">
                Valor novo vale para concessões futuras. Hora já creditada não muda.
              </p>
              {load.state === 'ready' && load.data.updated_at ? (
                <p className={`text-[11px] ${DIM}`}>
                  Última alteração: {dateFormat.format(new Date(load.data.updated_at))}
                </p>
              ) : null}
            </div>
          </div>
        </div>

        {load.state === 'loading' ? (
          <div role="status" className={`${STATE_PANEL} flex flex-col items-center`}>
            <div className={SPINNER} />
            <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500">Carregando…</p>
          </div>
        ) : null}

        {load.state === 'error' ? (
          <div role="alert" className={ERROR_PANEL}>
            <p className="text-sm text-red-800 dark:text-red-300">
              Não foi possível ler os parâmetros. {rewardSettingErrorText(load.error)}
            </p>
          </div>
        ) : null}

        {load.state === 'ready' ? (
          <RewardSettingsTable settings={load.data.settings} onSaved={fetchSettings} />
        ) : null}
      </div>
    </div>
  )
}
