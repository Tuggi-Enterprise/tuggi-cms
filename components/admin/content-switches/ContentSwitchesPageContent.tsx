'use client'

/**
 * /admin/content-switches — what the free account hears, by kind of content, and the sample of a creator's route
 * (#1530, BR-MONETIZACAO-092 item 9, BR-CONTEUDO-011 item 10.d, BR-ROTA-009 7.g). Admin only: the proxy bounces any
 * other role from `/admin/*`, and `withAuth` guards the read and both writes.
 *
 * Frame: the configuration of one thing (docs/design/padrao-paginas-cms.md 5.1): title in the bar, sections below.
 * A switch saves when it is ticked, optimistic, and goes back if the server refuses: the box is its own undo and the
 * change applies on the next request of the app, so there is no confirmation (spec of #1530, section 2). The sample
 * is `RewardSettingsTable`, which already confirms.
 */

import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { AlertTriangle, Loader2, RefreshCw, ShieldAlert, ToggleRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DIM } from '@/components/ui/dense-table'
import { cn } from '@/lib/utils'
import {
  CHECKBOX,
  ERROR_PANEL,
  FIELD_WARNING,
  ICON_BOX,
  PAGE,
  PAGE_COLUMN,
  PAGE_TITLE,
  SECONDARY_ACTION,
  SECTION_CARD,
  SECTION_TITLE,
  SPINNER,
  STATE_PANEL,
  STATUS_PILL,
  TOOLBAR,
  TOOLBAR_ROW,
} from '@/components/ui/page-shell'
import { RewardSettingsTable } from '@/components/admin/rewards/RewardSettingsTable'
import { formatInstant } from '@/components/admin/trip-reminder/format'
import { Link } from '@/navigation'
import {
  itemId,
  withoutEffect,
  type ContentSwitch,
  type ContentSwitchesEnvelope,
} from '@/lib/content-switches'

type Load =
  | { state: 'loading' }
  | { state: 'forbidden' }
  | { state: 'error'; sqlstate: string | null }
  | { state: 'ready'; data: ContentSwitchesEnvelope }

/** How long the "saved" line stays (spec of #1530, section 2). */
const SAVED_MS = 5000

export function ContentSwitchesPageContent() {
  const t = useTranslations('ContentSwitches')
  const [load, setLoad] = useState<Load>({ state: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [reloading, setReloading] = useState(false)

  useEffect(() => {
    let alive = true
    fetch('/api/admin/content-switches', { cache: 'no-store' })
      .then(async (response) => {
        const envelope = await response.json().catch(() => null)
        if (!alive) return
        if (response.status === 401 || response.status === 403) setLoad({ state: 'forbidden' })
        else if (!response.ok) setLoad({ state: 'error', sqlstate: envelope?.error?.sqlstate ?? null })
        else setLoad({ state: 'ready', data: envelope as ContentSwitchesEnvelope })
      })
      .catch(() => {
        if (alive) setLoad({ state: 'error', sqlstate: null })
      })
      .finally(() => {
        if (alive) setReloading(false)
      })
    return () => {
      alive = false
    }
  }, [attempt])

  const reload = () => {
    setReloading(true)
    setAttempt((n) => n + 1)
  }

  const replaceSwitch = (next: ContentSwitch) =>
    setLoad((current) =>
      current.state === 'ready'
        ? { state: 'ready', data: { ...current.data, switches: current.data.switches.map((s) => (s.key === next.key ? next : s)) } }
        : current
    )

  const noEffect = load.state === 'ready' ? withoutEffect(load.data.switches) : { creator: false, sample: false }

  return (
    <div className={PAGE}>
      <div className={PAGE_COLUMN}>
        <div className={TOOLBAR}>
          <div className={TOOLBAR_ROW}>
            <div className="flex flex-wrap items-center gap-x-8 gap-y-3 pl-2">
              <div className="flex items-center gap-3">
                <div className={ICON_BOX}>
                  <ToggleRight className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />
                </div>
                <h1 className={PAGE_TITLE}>{t('title')}</h1>
                {reloading && load.state === 'ready' ? (
                  <Loader2 className="h-4 w-4 animate-spin text-tuggi-blue" aria-hidden="true" />
                ) : null}
              </div>
              <div className="hidden h-8 w-px bg-gray-200 dark:bg-gray-800 lg:block" aria-hidden="true" />
              <p className="max-w-md text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">{t('subtitle')}</p>
            </div>
            <Button variant="outline" onClick={reload} disabled={reloading} className="dark:text-gray-100">
              <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" />
              {t('reload')}
            </Button>
          </div>
        </div>

        <div className="mt-6 space-y-6">
          {load.state === 'loading' ? (
            <div role="status" className={`${STATE_PANEL} flex flex-col items-center`}>
              <div className={SPINNER} />
              <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500 dark:text-gray-400">{t('loading')}</p>
            </div>
          ) : null}

          {load.state === 'forbidden' ? (
            <div className={`${STATE_PANEL} flex flex-col items-center gap-4`}>
              <ShieldAlert className="h-8 w-8 text-gray-500 dark:text-gray-400" aria-hidden="true" />
              <p className="text-sm text-gray-700 dark:text-gray-200">{t('no_permission')}</p>
              <Link href="/dashboard" className={SECONDARY_ACTION}>
                {t('back')}
              </Link>
            </div>
          ) : null}

          {load.state === 'error' ? (
            <div role="alert" className={`${ERROR_PANEL} flex flex-wrap items-center justify-between gap-3`}>
              <p className="text-sm text-red-800 dark:text-red-300">
                {load.sqlstate ? t('read_error_code', { code: load.sqlstate }) : t('read_error')}
              </p>
              <button type="button" onClick={reload} className={`${SECONDARY_ACTION} inline-flex items-center gap-2`}>
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                {t('retry')}
              </button>
            </div>
          ) : null}

          {load.state === 'ready' ? (
            <>
              <section className={SECTION_CARD} aria-labelledby="content-switches-audience">
                <h2 id="content-switches-audience" className={SECTION_TITLE}>
                  {t('sections.audience.title')}
                </h2>
                <ul className="divide-y divide-gray-100 dark:divide-gray-700/50">
                  {load.data.switches.map((row) => (
                    <SwitchLine
                      key={row.key}
                      row={row}
                      warn={row.key === 'content.free_short_creator' && noEffect.creator}
                      onSaved={(next) => {
                        // The new state shows now; the read brings who changed it (the session's account).
                        replaceSwitch(next)
                        reload()
                      }}
                      onForbidden={() => setLoad({ state: 'forbidden' })}
                    />
                  ))}
                </ul>
              </section>

              <section className={SECTION_CARD} aria-labelledby="content-switches-sample">
                <h2 id="content-switches-sample" className={SECTION_TITLE}>
                  {t('sections.sample.title')}
                </h2>
                <p className={`mb-4 text-xs ${DIM}`}>{t('items.creator_route_full_stops.effect')}</p>
                {noEffect.sample ? (
                  <p className={`${FIELD_WARNING} mb-4`}>
                    <AlertTriangle className="h-4 w-4 flex-shrink-0" aria-hidden="true" />
                    {t('needs_audio')}
                  </p>
                ) : null}
                {load.data.sample ? (
                  <RewardSettingsTable settings={[load.data.sample]} onSaved={reload} />
                ) : (
                  <p className={cn(STATUS_PILL.base, STATUS_PILL.pending, 'inline-block')}>{t('state.missing')}</p>
                )}
              </section>

              <p className="mt-4 text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">{t('footer_note')}</p>
            </>
          ) : null}
        </div>
      </div>
    </div>
  )
}

function SwitchLine({
  row,
  warn,
  onSaved,
  onForbidden,
}: {
  row: ContentSwitch
  warn: boolean
  onSaved: (row: ContentSwitch) => void
  onForbidden: () => void
}) {
  const t = useTranslations('ContentSwitches')
  const [isOn, setIsOn] = useState(row.is_on === true)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState<string | null>(null)
  const [failed, setFailed] = useState<{ next: boolean; sqlstate: string | null } | null>(null)
  const id = itemId(row.key)
  const inputId = `content-switch-${id}`
  const label = t(`items.${id}.label`)
  const missing = row.is_on === null

  useEffect(() => {
    if (!saved) return
    const timer = setTimeout(() => setSaved(null), SAVED_MS)
    return () => clearTimeout(timer)
  }, [saved])

  const save = async (next: boolean) => {
    setIsOn(next)
    setSaving(true)
    setSaved(null)
    setFailed(null)
    try {
      const response = await fetch('/api/admin/trip-reminder/switches', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: row.key, is_on: next }),
      })
      const envelope = await response.json().catch(() => null)
      if (response.status === 401 || response.status === 403) {
        setIsOn(!next)
        onForbidden()
        return
      }
      if (!response.ok) {
        setIsOn(!next)
        setFailed({ next, sqlstate: envelope?.error?.sqlstate ?? null })
        return
      }
      const isOnNow = envelope?.is_on === true
      setIsOn(isOnNow)
      setSaved(t(isOnNow ? 'saved_on' : 'saved_off'))
      onSaved({ ...row, is_on: isOnNow, updated_at: envelope?.updated_at ?? row.updated_at })
    } catch {
      setIsOn(!next)
      setFailed({ next, sqlstate: null })
    } finally {
      setSaving(false)
    }
  }

  return (
    <li className="flex flex-col gap-2 py-4 lg:flex-row lg:items-start lg:gap-6">
      <div className="flex min-w-0 items-start gap-3 lg:flex-1">
        <input
          id={inputId}
          type="checkbox"
          checked={isOn}
          disabled={saving || missing}
          onChange={(event) => void save(event.target.checked)}
          aria-describedby={`${inputId}-effect`}
          className={cn(CHECKBOX, 'mt-0.5 disabled:opacity-50')}
        />
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <label htmlFor={inputId} className="text-sm font-semibold text-gray-900 dark:text-white">
              {label}
            </label>
            {saving ? <Loader2 className="h-4 w-4 animate-spin text-tuggi-blue" aria-hidden="true" /> : null}
          </div>
          <p className={`font-mono text-xs ${DIM}`}>
            {row.key}
            {row.rule_id ? <span className="ml-2 whitespace-nowrap">{row.rule_id}</span> : null}
          </p>
        </div>
      </div>
      <div className="lg:w-28 lg:flex-shrink-0">
        <span
          className={cn(
            STATUS_PILL.base,
            missing ? STATUS_PILL.pending : isOn ? STATUS_PILL.on : STATUS_PILL.off,
            'inline-block'
          )}
        >
          {missing ? t('state.missing') : isOn ? t('state.on') : t('state.off')}
        </span>
      </div>
      <div className="min-w-0 lg:flex-1">
        <p id={`${inputId}-effect`} className="text-xs text-gray-700 dark:text-gray-200">
          {t(`items.${id}.effect`)}
        </p>
        {warn ? (
          <p className="mt-1 flex items-start gap-1.5 text-xs text-amber-800 dark:text-amber-300">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
            {t('needs_audio')}
          </p>
        ) : null}
        {saved ? (
          <p role="status" className="mt-1 text-xs font-semibold text-green-700 dark:text-green-400">
            {saved}
          </p>
        ) : null}
        {failed ? (
          <p role="alert" className="mt-1 flex flex-wrap items-center gap-2 text-xs text-red-700 dark:text-red-400">
            {failed.sqlstate ? t('write_error_code', { code: failed.sqlstate }) : t('write_error')}
            <button type="button" onClick={() => void save(failed.next)} className="font-semibold underline">
              {t('retry')}
            </button>
          </p>
        ) : null}
      </div>
      <p className={`text-[11px] lg:w-56 lg:flex-shrink-0 lg:text-xs ${DIM}`}>
        {row.updated_at
          ? t('last_change', { name: row.updated_by_name ?? t('unknown_person'), date: formatInstant(row.updated_at) })
          : t('never_changed')}
      </p>
    </li>
  )
}
