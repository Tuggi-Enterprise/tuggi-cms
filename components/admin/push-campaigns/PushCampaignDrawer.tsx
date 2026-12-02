'use client'

/**
 * One push campaign, in a drawer over the list (#1318, BR-COMUNICACAO-019 item 12;
 * spec-cms-reguas-de-push-2026-11 §3, §4 and §10.3 to §10.6). The record drawer of
 * padrao-paginas-cms §2: `RecordShell`, `RecordTabs` and `useDialogShell`, as `AppUserDrawer`.
 *
 * Tabs: Texts (always), then Audience, Trigger and Limit, which only scheduled campaigns have
 * (Tech Lead, #1314: act campaigns edit only on/off, texts and variants in v1; their senders do not
 * read audience, limit nor dates), so an act campaign shows Texts and Trigger. One Save for the
 * whole campaign, validated on click; a tab with a problem carries the count in red. The on/off
 * button in the header saves on its own and asks first before turning off a campaign the person
 * requested (12.j). Esc, the veil and the `X` go through `requestClose`, which asks before losing
 * an edit; both dialogs mount inside the veil, or its `z-[100]` would cover them.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { BellRing, CalendarRange, Clock, FileText, Loader2, Power, PowerOff, RefreshCw, Save, Users } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { DIM } from '@/components/ui/dense-table'
import {
  DRAWER_OVERLAY,
  DRAWER_PANEL,
  ERROR_PANEL,
  FIELD_HINT,
  FIELD_INPUT,
  FIELD_INPUT_INVALID,
  FIELD_LABEL,
  SAVE_ACTION,
  SECONDARY_ACTION,
  SECTION_CARD,
  TAG,
} from '@/components/ui/page-shell'
import { RecordShell } from '@/components/admin/clients/shared/RecordShell'
import { RecordTabs, type RecordTab } from '@/components/admin/clients/shared/RecordTabs'
import { DialogShell } from '@/components/admin/credit/DialogShell'
import { useDialogShell } from '@/lib/hooks/use-dialog-shell'
import {
  AUDIENCE_COUNT_DEBOUNCE_MS,
  CMS_CAMPAIGN_KIND,
  PUSH_CAMPAIGN_NAME_MAX,
  hasScheduleSections,
  todayInSaoPaulo,
  validateDraft,
  type DraftProblem,
  type PushCampaign,
  type PushCampaignRow,
} from '@/lib/notifications/push-campaigns'
import { campaignName, moduleLabel } from './labels'
import {
  NEW_META,
  audienceOf,
  draftOf,
  metaOf,
  newDraft,
  payloadOf,
  textsPayloadOf,
  validationDraft,
  type CampaignMeta,
  type Draft,
} from './draft'
import { PushCampaignTexts } from './PushCampaignTexts'
import { AudienceSection, LimitsSection, TriggerSection } from './PushCampaignSettings'
import { PushCampaignRail } from './PushCampaignRail'
import { FieldError, StatusCell, problemKey, type CountState, type FocusTarget } from './shared'

type Load = { state: 'loading' } | { state: 'error'; code?: string } | { state: 'ready' }
type SaveState =
  | { state: 'idle' }
  | { state: 'saving' }
  | { state: 'saved'; at: Date }
  | { state: 'invalid'; count: number }
  | { state: 'failed'; texts: boolean }
type ActiveState = 'idle' | 'saving' | 'saved' | 'failed'
type Tab = 'texts' | 'audience' | 'trigger' | 'limits'

const SAVED_MS = 2000

/** The tab a problem lives in, from the prefix of its message key (spec 10.3). */
function tabOf(problem: DraftProblem): Tab {
  const prefix = problemKey(problem).split('.')[0]
  return prefix === 'audience' || prefix === 'trigger' || prefix === 'limits' ? prefix : 'texts'
}

async function send(url: string, method: string, body: unknown): Promise<{ ok: boolean; status: number; json: Record<string, unknown> | null }> {
  try {
    const response = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    return { ok: response.ok, status: response.status, json: await response.json().catch(() => null) }
  } catch {
    return { ok: false, status: 0, json: null }
  }
}

export function PushCampaignDrawer({ id, onClose, onSaved }: { id: string | null; onClose: () => void; onSaved: (id: string) => void }) {
  const t = useTranslations('Pages.PushCampaigns')
  const locale = useLocale()
  const titleId = useId()

  const [load, setLoad] = useState<Load>(id === null ? { state: 'ready' } : { state: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [meta, setMeta] = useState<CampaignMeta>(NEW_META)
  const [saved, setSaved] = useState<Draft>(newDraft)
  const [draft, setDraft] = useState<Draft>(newDraft)
  const [row, setRow] = useState<PushCampaignRow | null>(null)
  const [baseCount, setBaseCount] = useState<number | null | undefined>(undefined)
  const [count, setCount] = useState<CountState>({ state: 'idle' })
  const [countAttempt, setCountAttempt] = useState(0)
  const [saveState, setSaveState] = useState<SaveState>({ state: 'idle' })
  const [showErrors, setShowErrors] = useState(false)
  const [active, setActive] = useState(false)
  const [activeState, setActiveState] = useState<ActiveState>('idle')
  const [confirmOff, setConfirmOff] = useState(false)
  const [confirmLeave, setConfirmLeave] = useState(false)
  const [tab, setTab] = useState<Tab>('texts')
  const [variant, setVariant] = useState('default')
  const [focus, setFocus] = useState<FocusTarget | null>(null)
  const pendingFocus = useRef<string | null>(null)
  const [focusTick, setFocusTick] = useState(0)
  const keepOnRef = useRef<HTMLButtonElement | null>(null)
  const keepEditingRef = useRef<HTMLButtonElement | null>(null)
  /** The campaign already on screen: a new one that just got its id is not read again. */
  const loadedId = useRef<string | null>(null)

  // The list row (7-day numbers and the base of the audience count), then the campaign.
  useEffect(() => {
    let alive = true
    fetch('/api/admin/push-campaigns', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
      .then((body) => {
        if (!alive) return
        setBaseCount(body ? (body.base_count ?? null) : null)
        if (id && body?.campaigns) setRow((body.campaigns as PushCampaignRow[]).find((c) => c.id === id) ?? null)
      })
    if (!id || loadedId.current === id) return () => {
      alive = false
    }
    fetch(`/api/admin/push-campaigns/${id}`, { cache: 'no-store' })
      .then(async (response) => {
        const body = await response.json().catch(() => null)
        if (!alive) return
        if (!response.ok) {
          setLoad({ state: 'error', code: response.status === 404 ? 'not_found' : body?.error?.code })
          return
        }
        const campaign = body as PushCampaign
        const nextDraft = draftOf(campaign)
        loadedId.current = campaign.id
        setMeta(metaOf(campaign))
        setSaved(nextDraft)
        setDraft(nextDraft)
        setActive(campaign.is_active)
        setVariant(nextDraft.variantOrder[0])
        setLoad({ state: 'ready' })
      })
      .catch(() => alive && setLoad({ state: 'error', code: 'network' }))
    return () => {
      alive = false
    }
  }, [id, attempt])

  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(saved), [draft, saved])
  const today = todayInSaoPaulo()
  const { problems, warnings } = useMemo(() => validateDraft(validationDraft(meta, draft), today), [meta, draft, today])
  const problemOf = useCallback((field: string) => (showErrors ? problems.find((p) => p.field === field) : undefined), [showErrors, problems])
  const warningOf = useCallback((field: string) => warnings.find((w) => w.field === field), [warnings])
  const scheduled = hasScheduleSections(meta.trigger)

  // Live audience count, 500 ms after the last change; never 0 for a failure (spec 3.4).
  const audienceKey = JSON.stringify(audienceOf(meta, draft))
  const audienceValid = !problems.some((p) => p.field === 'opened_days' || p.field === 'inactive_days' || p.field === 'region')
  useEffect(() => {
    if (load.state !== 'ready' || !scheduled || !audienceValid) return
    let alive = true
    const timer = setTimeout(() => {
      setCount((current) => ({ state: 'counting', last: current.state === 'ready' ? current.count : current.state === 'counting' ? current.last : null }))
      send('/api/admin/push-campaigns/audience-count', 'POST', { audience: JSON.parse(audienceKey) }).then((answer) => {
        if (!alive) return
        const value = answer.json?.count
        setCount(answer.ok && typeof value === 'number' ? { state: 'ready', count: value } : { state: 'failed' })
      })
    }, AUDIENCE_COUNT_DEBOUNCE_MS)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [audienceKey, audienceValid, load.state, scheduled, countAttempt])

  // Leaving the page with unsaved changes: the browser asks (spec §4).
  useEffect(() => {
    if (!dirty) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirty])

  // Focus a field once its tab and its variant are the ones on screen.
  useEffect(() => {
    if (!pendingFocus.current) return
    const el = document.getElementById(pendingFocus.current)
    if (el) {
      el.focus()
      pendingFocus.current = null
    }
  }, [focusTick, variant, tab])

  const requestClose = useCallback(() => {
    if (dirty) setConfirmLeave(true)
    else onClose()
  }, [dirty, onClose])

  // Esc closes the drawer, but not while a dialog is open: there Esc closes only the dialog.
  const closeRef = useDialogShell(!confirmLeave && !confirmOff, requestClose) as React.RefObject<HTMLButtonElement | null>

  const update = useCallback((patch: Partial<Draft> | ((d: Draft) => Partial<Draft>)) => {
    setDraft((d) => ({ ...d, ...(typeof patch === 'function' ? patch(d) : patch) }))
    setSaveState((s) => (s.state === 'saved' ? { state: 'idle' } : s))
  }, [])

  const goToFirstProblem = useCallback(() => {
    const first = problems[0]
    if (!first) return
    setTab(tabOf(first))
    if (first.variant && first.variant !== variant) setVariant(first.variant)
    pendingFocus.current = first.field
    setFocusTick((n) => n + 1)
  }, [problems, variant])

  const save = useCallback(async () => {
    setShowErrors(true)
    if (problems.length > 0) {
      setSaveState({ state: 'invalid', count: problems.length })
      // The field takes the focus when it is on screen; in another tab, its count and "go to the first" say where.
      if (tabOf(problems[0]) === tab) goToFirstProblem()
      return
    }
    setSaveState({ state: 'saving' })
    const payload = payloadOf(meta, draft)
    const campaign = meta.id
      ? await send(`/api/admin/push-campaigns/${meta.id}`, 'PUT', payload)
      : await send('/api/admin/push-campaigns', 'POST', payload)
    const savedId = (campaign.json?.id as string | undefined) ?? meta.id
    if (!campaign.ok || !savedId) {
      setSaveState({ state: 'failed', texts: false })
      return
    }
    if (!meta.id) {
      loadedId.current = savedId
      setMeta((m) => ({ ...m, id: savedId }))
    }
    const texts = await send(`/api/admin/push-campaigns/${savedId}/texts`, 'PUT', { texts: textsPayloadOf(meta, draft) })
    onSaved(savedId)
    if (!texts.ok) {
      setSaveState({ state: 'failed', texts: true })
      return
    }
    setSaved(draft)
    setShowErrors(false)
    setSaveState({ state: 'saved', at: new Date() })
  }, [problems, tab, goToFirstProblem, meta, draft, onSaved])

  const setActiveOnServer = useCallback(
    async (next: boolean) => {
      if (!meta.id) return
      const previous = active
      setActive(next)
      setActiveState('saving')
      const answer = await send(`/api/admin/push-campaigns/${meta.id}/active`, 'PATCH', { is_active: next })
      if (!answer.ok) {
        setActive(previous)
        setActiveState('failed')
        return
      }
      setActiveState('saved')
      onSaved(meta.id)
      setTimeout(() => setActiveState((s) => (s === 'saved' ? 'idle' : s)), SAVED_MS)
    },
    [meta.id, active, onSaved]
  )

  const onToggle = (next: boolean) => {
    if (!next && meta.is_requested) {
      setConfirmOff(true)
      return
    }
    void setActiveOnServer(next)
  }

  const isNew = meta.id === null
  const ready = load.state === 'ready'
  const displayName = !ready
    ? row
      ? campaignName(t, row)
      : t('list.title')
    : meta.push_kind === CMS_CAMPAIGN_KIND
      ? draft.name.trim() || t('new.title')
      : campaignName(t, { name: draft.name, push_kind: meta.push_kind })
  const offBodyKey = t.has(`off_requested.body_${meta.push_kind}`) ? `off_requested.body_${meta.push_kind}` : 'off_requested.body'
  const isSaving = saveState.state === 'saving'

  const updatedAt = ready && meta.updated_at
    ? new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(meta.updated_at))
    : null
  const subtitle = ready
    ? `${t('module.line', { module: moduleLabel(t, meta.module) })}${updatedAt ? ` · ${t('page.updated_at', { date: updatedAt })}` : ''}`
    : undefined
  // What the on/off button cannot do yet, or what turning it on means, said at the top of the body.
  const activeHint = isNew
    ? t('active.save_first')
    : dirty
      ? t('active.pending_hint')
      : meta.is_requested
        ? t('status.requested_hint')
        : null

  const problemsIn = (id: Tab) => (showErrors ? problems.filter((p) => tabOf(p) === id).length : 0)
  const badge = (n: number) =>
    n > 0 ? (
      <span className="ml-auto rounded-full bg-red-600 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white">
        {n}
        <span className="sr-only"> {t('page.tab_problems', { count: n })}</span>
      </span>
    ) : undefined
  const tabs: RecordTab<Tab>[] = [
    { id: 'texts', label: t('texts.title'), icon: FileText, badge: badge(problemsIn('texts')) },
    ...(scheduled ? [{ id: 'audience' as const, label: t('audience.title'), icon: Users, badge: badge(problemsIn('audience')) }] : []),
    { id: 'trigger', label: t('trigger.title'), icon: Clock, badge: badge(problemsIn('trigger')) },
    ...(scheduled ? [{ id: 'limits' as const, label: t('limits.title'), icon: CalendarRange, badge: badge(problemsIn('limits')) }] : []),
  ]

  const retryLoad = () => {
    setLoad({ state: 'loading' })
    setAttempt((n) => n + 1)
  }

  const controls = ready ? (
    <div className="flex flex-wrap items-center gap-2">
      {meta.is_requested ? (
        <span className={cn(TAG, 'whitespace-nowrap')} title={t('status.requested_hint')}>
          {t('status.requested')}
        </span>
      ) : null}
      <StatusCell row={{ is_active: active, starts_on: saved.startsOn || null, ends_on: saved.endsOn || null }} t={t} locale={locale} />
      <Button
        variant="outline"
        size="sm"
        className="dark:text-gray-100"
        onClick={() => onToggle(!active)}
        disabled={isNew || activeState === 'saving'}
        aria-describedby={activeHint ? 'campaign-active-hint' : undefined}
      >
        {active ? <PowerOff className="mr-1.5 h-4 w-4" aria-hidden="true" /> : <Power className="mr-1.5 h-4 w-4" aria-hidden="true" />}
        {active ? t('active.turn_off') : t('active.turn_on')}
      </Button>
    </div>
  ) : null

  const body =
    load.state === 'loading' ? (
      <div className="flex flex-1 items-center justify-center py-24">
        <Loader2 className="h-8 w-8 animate-spin text-tuggi-blue" aria-hidden="true" />
        <span className="sr-only" role="status">{t('page.loading')}</span>
      </div>
    ) : load.state === 'error' && load.code === 'not_found' ? (
      <div className="flex flex-1 flex-col items-center justify-center gap-4 p-12 text-center text-gray-500">
        <p>{t('page.not_found')}</p>
        <button type="button" onClick={onClose} className={SECONDARY_ACTION}>{t('page.back')}</button>
      </div>
    ) : load.state === 'error' ? (
      <main className="flex-1 overflow-y-auto p-4 lg:p-8">
        <div role="alert" className={ERROR_PANEL}>
          <p className="text-sm text-red-800 dark:text-red-300">
            {load.code === 'forbidden'
              ? t('list.forbidden')
              : load.code === 'unavailable'
                ? t('page.unavailable')
                : load.code === 'network'
                  ? t('page.network')
                  : t('page.load_failed')}
          </p>
          <button type="button" onClick={retryLoad} className={`${SECONDARY_ACTION} mt-4 inline-flex items-center gap-2`}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            {t('page.retry')}
          </button>
        </div>
      </main>
    ) : (
      <>
        <RecordTabs tabs={tabs} active={tab} onSelect={setTab} heading={t('page.sections')} />
        {/* No bottom padding: a sticky child stops short of the scroll box by its padding, and the
            save bar would float 32 px above the edge with the fields showing under it. */}
        <main className="flex-1 overflow-y-auto p-4 pb-0 lg:p-8 lg:pb-0">
          {activeState === 'saved' ? (
            <p role="status" className="mb-4 text-xs font-semibold text-green-700">
              {active ? t('active.turned_on') : t('active.turned_off')}
            </p>
          ) : null}
          {activeState === 'failed' ? <p role="alert" className="mb-4 text-xs font-semibold text-red-700">{t('active.failed')}</p> : null}
          {activeHint ? (
            <p id="campaign-active-hint" className={`mb-4 text-xs ${DIM}`}>
              {activeHint}
            </p>
          ) : null}
          {isNew ? <p className="mb-6 text-sm text-gray-600 dark:text-gray-400">{t('module.new_hint')} {t('new.born_off')}</p> : null}

          <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
            <fieldset disabled={isSaving} className="min-w-0 space-y-6">
              {tab === 'texts' ? (
                <>
                  {meta.push_kind === CMS_CAMPAIGN_KIND ? (
                    <section className={SECTION_CARD}>
                      <label htmlFor="name" className={FIELD_LABEL}>{t('page.name_label')}</label>
                      <input
                        id="name"
                        value={draft.name}
                        maxLength={PUSH_CAMPAIGN_NAME_MAX}
                        onChange={(event) => update({ name: event.target.value })}
                        aria-invalid={problemOf('name') ? true : undefined}
                        aria-describedby={problemOf('name') ? 'name-error' : 'name-hint'}
                        className={cn(FIELD_INPUT, problemOf('name') && FIELD_INPUT_INVALID)}
                      />
                      <p id="name-hint" className={FIELD_HINT}>{t('page.name_hint')}</p>
                      <FieldError id="name" t={t} problem={problemOf('name')} />
                    </section>
                  ) : null}
                  <PushCampaignTexts
                    t={t}
                    meta={meta}
                    draft={draft}
                    update={update}
                    variant={variant}
                    setVariant={setVariant}
                    setFocus={setFocus}
                    problemOf={problemOf}
                    warningOf={warningOf}
                    problems={showErrors ? problems : []}
                  />
                </>
              ) : null}
              {tab === 'audience' && scheduled ? (
                <AudienceSection
                  t={t}
                  locale={locale}
                  draft={draft}
                  update={update}
                  count={count}
                  baseCount={baseCount}
                  onRetryCount={() => setCountAttempt((n) => n + 1)}
                  problemOf={problemOf}
                />
              ) : null}
              {tab === 'trigger' ? <TriggerSection t={t} meta={meta} draft={draft} update={update} problemOf={problemOf} /> : null}
              {tab === 'limits' && scheduled ? <LimitsSection t={t} draft={draft} update={update} problemOf={problemOf} warningOf={warningOf} /> : null}
            </fieldset>
            <PushCampaignRail t={t} locale={locale} meta={meta} draft={draft} focus={focus} variant={variant} row={row} />
          </div>

          <div className="sticky bottom-0 z-30 -mx-4 mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-gray-100 bg-white/95 px-4 py-4 backdrop-blur dark:border-gray-800 dark:bg-gray-900/95 lg:-mx-8 lg:px-8 lg:py-5">
            <div aria-live="polite" className="min-w-0 text-sm">
              {saveState.state === 'saving' ? (
                <span className="text-gray-900 dark:text-white">{t('page.saving')}</span>
              ) : saveState.state === 'saved' ? (
                <span className="text-green-700">{t('page.saved')}</span>
              ) : saveState.state === 'invalid' && problems.length > 0 ? (
                <span className="flex flex-wrap items-center gap-2 text-red-700">
                  {t('page.fix_count', { count: problems.length })}
                  <Button variant="ghost" size="sm" onClick={goToFirstProblem}>{t('page.go_first')}</Button>
                </span>
              ) : saveState.state === 'failed' ? (
                <span role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-red-200 bg-red-50 px-2 py-1 text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
                  {saveState.texts ? t('page.texts_failed') : t('page.save_failed')}
                  <Button variant="ghost" size="sm" onClick={() => void save()}>{t('page.retry')}</Button>
                </span>
              ) : dirty ? (
                <span className="text-gray-900 dark:text-white">{t('page.unsaved')}</span>
              ) : (
                <span className={DIM}>{t('page.no_changes')}</span>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => { setDraft(saved); setShowErrors(false); setSaveState({ state: 'idle' }) }}
                disabled={!dirty || isSaving}
                className={cn(SECONDARY_ACTION, 'disabled:cursor-not-allowed disabled:opacity-50')}
              >
                {t('page.discard')}
              </button>
              <button type="button" onClick={() => void save()} disabled={(!dirty && !isNew) || isSaving} className={SAVE_ACTION}>
                {isSaving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
                {isSaving ? t('page.saving') : isNew ? t('new.create') : t('page.save')}
              </button>
            </div>
          </div>
        </main>
      </>
    )

  return (
    <div
      className={DRAWER_OVERLAY}
      onClick={(event) => {
        // Only the veil itself: a click that bubbles from a dialog mounted in here is not a close.
        if (event.target === event.currentTarget) requestClose()
      }}
    >
      <RecordShell
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={DRAWER_PANEL}
        onClick={(event) => event.stopPropagation()}
        icon={<BellRing className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />}
        title={displayName}
        titleId={titleId}
        subtitle={subtitle}
        controls={controls}
        closeLabel={t('page.close')}
        onClose={requestClose}
        closeRef={closeRef}
      >
        {body}
      </RecordShell>

      <DialogShell
        open={confirmOff}
        title={t('off_requested.title')}
        onClose={() => setConfirmOff(false)}
        initialFocusRef={keepOnRef}
        footer={
          <>
            <Button variant="destructive" onClick={() => { setConfirmOff(false); void setActiveOnServer(false) }}>
              {t('off_requested.confirm')}
            </Button>
            <Button ref={keepOnRef} onClick={() => setConfirmOff(false)}>
              {t('off_requested.cancel')}
            </Button>
          </>
        }
      >
        <p className="text-sm text-gray-700 dark:text-gray-300">{t(offBodyKey)}</p>
      </DialogShell>

      <DialogShell
        open={confirmLeave}
        title={t('page.leave_title')}
        onClose={() => setConfirmLeave(false)}
        initialFocusRef={keepEditingRef}
        footer={
          <>
            <Button variant="outline" onClick={() => { setConfirmLeave(false); onClose() }}>
              {t('page.leave_confirm')}
            </Button>
            <Button ref={keepEditingRef} onClick={() => setConfirmLeave(false)}>
              {t('page.leave_cancel')}
            </Button>
          </>
        }
      >
        <p className="text-sm text-gray-700 dark:text-gray-300">{t('page.leave_body')}</p>
      </DialogShell>
    </div>
  )
}
