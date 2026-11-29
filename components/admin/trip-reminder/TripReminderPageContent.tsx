'use client'

/**
 * /admin/trip-reminder (#1233): four tabs over the contract `docs/contracts/viagem-marcada-e-lembrete.md`.
 *
 * - Painel: `GET .../panel`, counts only (BR-USUARIO-055 item 6.c).
 * - Configuração: switches, numbers and WhatsApp templates (BR-COMUNICACAO-023 item 5,
 *   BR-COMUNICACAO-024 items 8 and 9, BR-MONETIZACAO-086 2.d, BR-MONETIZACAO-091).
 * - Segredos: write-only provider secrets and their change log (BR-COMUNICACAO-024 item 10).
 * - Envios: "send a test to me" and the send log (BR-COMUNICACAO-024 item 9).
 *
 * One read (`GET .../settings`) feeds Configuração, Segredos and the test grid; the panel and the
 * log load when their tab opens. Every block fails alone, with the refusal named.
 *
 * Frame: the page of several sections (docs/design/padrao-paginas-cms.md 5, #1320). The rail holds
 * the title and the four tabs, drawn like `RecordTabs`; they stay a vertical tablist, so arrows up
 * and down move between them as left and right did when they sat in a row.
 */

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'
import { CalendarClock } from 'lucide-react'
import { cn } from '@/lib/utils'
import { DIM } from '@/components/ui/dense-table'
import {
  ICON_BOX,
  MAIN,
  NAV_ITEM,
  NAV_ITEM_ACTIVE,
  NAV_ITEM_IDLE,
  PAGE,
  PAGE_ROW,
  PAGE_SUBTITLE,
  PAGE_TITLE,
  SIDEBAR,
  SIDEBAR_PANEL,
  TOOLBAR_LABEL,
} from '@/components/ui/page-shell'
import type { TripAdminError, TripSettings } from '@/lib/trip-reminder/settings'
import { ReadFailure } from './ReadFailure'
import { TripPanel } from './TripPanel'
import { TripSettingsTab } from './TripSettingsTab'
import { ProviderSecrets } from './ProviderSecrets'
import { MessageSends } from './MessageSends'

const TABS = ['panel', 'settings', 'secrets', 'sends'] as const
type Tab = (typeof TABS)[number]

export type SettingsLoad =
  | { state: 'loading' }
  | { state: 'error'; error: TripAdminError | null }
  | { state: 'ready'; data: TripSettings }

export function TripReminderPageContent() {
  const t = useTranslations('TripReminder')
  const [tab, setTab] = useState<Tab>('panel')
  const [settings, setSettings] = useState<SettingsLoad>({ state: 'loading' })
  const tabRefs = useRef<Record<Tab, HTMLButtonElement | null>>({ panel: null, settings: null, secrets: null, sends: null })

  const loadSettings = useCallback(async () => {
    try {
      const response = await fetch('/api/admin/trip-reminder/settings', { cache: 'no-store' })
      const envelope = await response.json().catch(() => null)
      if (!response.ok) {
        setSettings({ state: 'error', error: envelope?.error ?? null })
        return
      }
      setSettings({ state: 'ready', data: envelope as TripSettings })
    } catch {
      setSettings({ state: 'error', error: null })
    }
  }, [])

  useEffect(() => {
    void loadSettings()
  }, [loadSettings])

  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
    if (!step) return
    event.preventDefault()
    const next = TABS[(TABS.indexOf(tab) + step + TABS.length) % TABS.length]
    setTab(next)
    tabRefs.current[next]?.focus()
  }

  const settingsBlock = (render: (data: TripSettings) => ReactNode) => {
    if (settings.state === 'loading') return <p className={`text-sm ${DIM}`}>{t('loading')}</p>
    if (settings.state === 'error') return <ReadFailure error={settings.error} onRetry={() => void loadSettings()} />
    return render(settings.data)
  }

  return (
    <div className={PAGE}>
      <div className={PAGE_ROW}>
        <aside className={SIDEBAR}>
          <div className={SIDEBAR_PANEL}>
            <div className="p-6">
              <div className="flex items-center gap-3">
                <div className={ICON_BOX}>
                  <CalendarClock className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />
                </div>
                <h1 className={PAGE_TITLE}>{t('title')}</h1>
              </div>
              <p className={PAGE_SUBTITLE}>{t('subtitle')}</p>

              <div role="tablist" aria-label={t('title')} aria-orientation="vertical" className="mt-5 flex flex-col gap-1">
                {TABS.map((id) => (
                  <button
                    key={id}
                    ref={(el) => {
                      tabRefs.current[id] = el
                    }}
                    id={`trip-tab-${id}`}
                    role="tab"
                    type="button"
                    aria-selected={tab === id}
                    aria-controls={`trip-panel-${id}`}
                    tabIndex={tab === id ? 0 : -1}
                    onClick={() => setTab(id)}
                    onKeyDown={onTabKey}
                    className={cn(NAV_ITEM, tab === id ? NAV_ITEM_ACTIVE : NAV_ITEM_IDLE)}>
                    {t(`tabs.${id}`)}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </aside>

        <div className={MAIN}>
          {/* The bar of section 5, without sticky: the title over the open tab. A div, not a
              main: the layout of the admin group already has the page's main. */}
          <div className="mb-6 rounded-3xl border border-gray-200 bg-white/80 shadow-2xl shadow-black/5 backdrop-blur-xl dark:border-gray-800 dark:bg-gray-900/80">
            <div className="p-4 pl-6">
              <span className={TOOLBAR_LABEL}>{t('title')}</span>
              <h2 className="truncate text-lg font-bold leading-none text-gray-900 dark:text-white">{t(`tabs.${tab}`)}</h2>
            </div>
          </div>

          <div role="tabpanel" id={`trip-panel-${tab}`} aria-labelledby={`trip-tab-${tab}`}>
            {tab === 'panel' ? <TripPanel /> : null}
            {tab === 'settings'
              ? settingsBlock((data) => <TripSettingsTab data={data} reload={loadSettings} onChange={(d) => setSettings({ state: 'ready', data: d })} />)
              : null}
            {tab === 'secrets' ? settingsBlock((data) => <ProviderSecrets data={data} reload={loadSettings} />) : null}
            {tab === 'sends' ? settingsBlock((data) => <MessageSends switches={data.switches} />) : null}
          </div>
        </div>
      </div>
    </div>
  )
}
