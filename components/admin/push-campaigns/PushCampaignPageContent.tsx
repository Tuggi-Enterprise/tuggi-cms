'use client'

/**
 * The page of one push campaign, `/admin/push-campaigns/[id]` and `/new` (#1318,
 * BR-COMUNICACAO-019 item 12; spec-cms-reguas-de-push-2026-11 §3 and §4).
 *
 * Sections: Texts (always), then Audience, Trigger and Limit, which only scheduled campaigns have
 * (Tech Lead, #1314: act campaigns edit only on/off, texts and variants in v1; their senders do not
 * read audience, limit nor dates). One Save for the page, validated on click; the on/off button in
 * the header saves on its own and asks first before turning off a campaign the person requested
 * (12.j). Header, fields, cards and states follow padrao-paginas-cms (#1319, spec 9).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { AlertCircle, BellRing, Loader2, Power, PowerOff } from 'lucide-react'
import { useRouter } from '@/navigation'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Container } from '@/components/ui/Container'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { DIM } from '@/components/ui/dense-table'
import { PageHeader } from '@/components/ui/PageHeader'
import { DialogShell } from '@/components/admin/credit/DialogShell'
import {
  AUDIENCE_COUNT_DEBOUNCE_MS,
  CMS_CAMPAIGN_KIND,
  PUSH_CAMPAIGN_NAME_MAX,
  hasScheduleSections,
  todayInSaoPaulo,
  validateDraft,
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
import { StatusCell } from './PushCampaignListContent'
import { FieldError, type CountState, type FocusTarget } from './shared'

type Load = { state: 'loading' } | { state: 'error'; code?: string } | { state: 'ready' }
type SaveState =
  | { state: 'idle' }
  | { state: 'saving' }
  | { state: 'saved'; at: Date }
  | { state: 'invalid'; count: number }
  | { state: 'failed'; texts: boolean }
type ActiveState = 'idle' | 'saving' | 'saved' | 'failed'

const SAVED_MS = 2000

async function send(url: string, method: string, body: unknown): Promise<{ ok: boolean; status: number; json: Record<string, unknown> | null }> {
  try {
    const response = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    return { ok: response.ok, status: response.status, json: await response.json().catch(() => null) }
  } catch {
    return { ok: false, status: 0, json: null }
  }
}

export function PushCampaignPageContent({ id }: { id: string | null }) {
  const t = useTranslations('Pages.PushCampaigns')
  const locale = useLocale()
  const router = useRouter()
  const isNew = id === null

  const [load, setLoad] = useState<Load>(isNew ? { state: 'ready' } : { state: 'loading' })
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
  const [variant, setVariant] = useState('default')
  const [focus, setFocus] = useState<FocusTarget | null>(null)
  const pendingFocus = useRef<string | null>(null)
  const [focusTick, setFocusTick] = useState(0)
  const keepOnRef = useRef<HTMLButtonElement | null>(null)
  const keepEditingRef = useRef<HTMLButtonElement | null>(null)

  // The campaign, then the list row (7-day numbers and the base of the audience count).
  useEffect(() => {
    let alive = true
    const list = fetch('/api/admin/push-campaigns', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
    list.then((body) => {
      if (!alive) return
      setBaseCount(body ? (body.base_count ?? null) : null)
      if (id && body?.campaigns) setRow((body.campaigns as PushCampaignRow[]).find((c) => c.id === id) ?? null)
    })
    if (!id) return () => {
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
        const nextMeta = metaOf(campaign)
        const nextDraft = draftOf(campaign)
        setMeta(nextMeta)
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

  // Leaving with unsaved changes: the browser asks (spec §4).
  useEffect(() => {
    if (!dirty) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirty])

  // Focus a field once its variant is the one on screen.
  useEffect(() => {
    if (!pendingFocus.current) return
    const el = document.getElementById(pendingFocus.current)
    if (el) {
      el.focus()
      pendingFocus.current = null
    }
  }, [focusTick, variant])

  const update = useCallback((patch: Partial<Draft> | ((d: Draft) => Partial<Draft>)) => {
    setDraft((d) => ({ ...d, ...(typeof patch === 'function' ? patch(d) : patch) }))
    setSaveState((s) => (s.state === 'saved' ? { state: 'idle' } : s))
  }, [])

  const goToFirstProblem = useCallback(() => {
    const first = problems[0]
    if (!first) return
    if (first.variant && first.variant !== variant) setVariant(first.variant)
    pendingFocus.current = first.field
    setFocusTick((n) => n + 1)
  }, [problems, variant])

  const save = useCallback(async () => {
    setShowErrors(true)
    if (problems.length > 0) {
      setSaveState({ state: 'invalid', count: problems.length })
      goToFirstProblem()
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
    const texts = await send(`/api/admin/push-campaigns/${savedId}/texts`, 'PUT', { texts: textsPayloadOf(meta, draft) })
    if (!meta.id) {
      setMeta((m) => ({ ...m, id: savedId }))
      if (texts.ok) {
        setSaved(draft)
        router.replace(`/admin/push-campaigns/${savedId}`)
        return
      }
    }
    if (!texts.ok) {
      setSaveState({ state: 'failed', texts: true })
      return
    }
    setSaved(draft)
    setShowErrors(false)
    setSaveState({ state: 'saved', at: new Date() })
  }, [problems, goToFirstProblem, meta, draft, router])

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
      setTimeout(() => setActiveState((s) => (s === 'saved' ? 'idle' : s)), SAVED_MS)
    },
    [meta.id, active]
  )

  const onToggle = (next: boolean) => {
    if (!next && meta.is_requested) {
      setConfirmOff(true)
      return
    }
    void setActiveOnServer(next)
  }

  const back = (event: React.MouseEvent) => {
    if (!dirty) return
    event.preventDefault()
    setConfirmLeave(true)
  }

  const displayName = meta.push_kind === CMS_CAMPAIGN_KIND
    ? draft.name.trim() || t('new.title')
    : campaignName(t, { name: draft.name, push_kind: meta.push_kind })
  const offBodyKey = t.has(`off_requested.body_${meta.push_kind}`) ? `off_requested.body_${meta.push_kind}` : 'off_requested.body'
  const isSaving = saveState.state === 'saving'

  const backLink = { href: '/admin/push-campaigns', label: t('page.back'), onClick: back }

  if (load.state !== 'ready') {
    return (
      <div className="cms-width">
        <Container className="py-8">
          <PageHeader back={backLink} icon={BellRing} title={displayName} />
          {load.state === 'loading' ? (
            <p className={`flex items-center text-sm ${DIM}`}>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
              {t('page.loading')}
            </p>
          ) : (
            <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
              <AlertCircle size={16} className="shrink-0" aria-hidden="true" />
              <span>
                {load.code === 'not_found'
                  ? t('page.not_found')
                  : load.code === 'forbidden'
                    ? t('list.forbidden')
                    : load.code === 'unavailable'
                      ? t('page.unavailable')
                      : load.code === 'network'
                        ? t('page.network')
                        : t('page.load_failed')}
              </span>
              {load.code !== 'not_found' ? (
                <Button variant="outline" size="sm" onClick={() => { setLoad({ state: 'loading' }); setAttempt((n) => n + 1) }}>
                  {t('page.retry')}
                </Button>
              ) : null}
            </div>
          )}
        </Container>
      </div>
    )
  }

  const updatedAt = meta.updated_at
    ? new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(meta.updated_at))
    : null
  // What the on/off button cannot do yet, or what turning it on means, said right under it.
  const activeHint = meta.id === null
    ? t('active.save_first')
    : dirty
      ? t('active.pending_hint')
      : meta.is_requested
        ? t('status.requested_hint')
        : null

  return (
    <div className="cms-width">
      <Container className="pt-8">
        <PageHeader
          back={backLink}
          icon={BellRing}
          title={displayName}
          description={
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>{t('module.line', { module: moduleLabel(t, meta.module) })}</span>
              {meta.is_requested ? (
                <Badge variant="outline" className="font-medium" title={t('status.requested_hint')}>
                  {t('status.requested')}
                </Badge>
              ) : null}
              {updatedAt ? <span className={DIM}>· {t('page.updated_at', { date: updatedAt })}</span> : null}
            </div>
          }
          actions={
            <div className="flex flex-col items-start gap-1 lg:items-end">
              <div className="flex flex-wrap items-center gap-3">
                <StatusCell row={{ is_active: active, starts_on: saved.startsOn || null, ends_on: saved.endsOn || null }} t={t} locale={locale} />
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => onToggle(!active)}
                  disabled={isNew || meta.id === null || activeState === 'saving'}
                  aria-describedby={activeHint ? 'campaign-active-hint' : undefined}
                >
                  {active ? <PowerOff className="mr-1.5 h-4 w-4" aria-hidden="true" /> : <Power className="mr-1.5 h-4 w-4" aria-hidden="true" />}
                  {active ? t('active.turn_off') : t('active.turn_on')}
                </Button>
              </div>
              {activeState === 'saved' ? (
                <p role="status" className="text-xs font-semibold text-green-700">
                  {active ? t('active.turned_on') : t('active.turned_off')}
                </p>
              ) : null}
              {activeState === 'failed' ? <p role="alert" className="text-xs font-semibold text-red-700">{t('active.failed')}</p> : null}
              {activeHint ? (
                <p id="campaign-active-hint" className={`max-w-[360px] text-xs lg:text-right ${DIM}`}>
                  {activeHint}
                </p>
              ) : null}
            </div>
          }
        >
          {isNew ? <p className={`mt-1 text-xs ${DIM}`}>{t('module.new_hint')} {t('new.born_off')}</p> : null}
        </PageHeader>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
          <fieldset disabled={isSaving} className="min-w-0 space-y-8">
            {meta.push_kind === CMS_CAMPAIGN_KIND ? (
              <section className="rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-gray-900">
                <Label htmlFor="name">{t('page.name_label')}</Label>
                <Input
                  id="name"
                  value={draft.name}
                  maxLength={PUSH_CAMPAIGN_NAME_MAX}
                  onChange={(event) => update({ name: event.target.value })}
                  aria-invalid={problemOf('name') ? true : undefined}
                  aria-describedby={problemOf('name') ? 'name-error' : 'name-hint'}
                  className="mt-1"
                />
                <p id="name-hint" className={`mt-1 text-xs ${DIM}`}>{t('page.name_hint')}</p>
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
            {scheduled ? (
              <>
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
                <TriggerSection t={t} meta={meta} draft={draft} update={update} problemOf={problemOf} />
                <LimitsSection t={t} draft={draft} update={update} problemOf={problemOf} warningOf={warningOf} />
              </>
            ) : (
              <TriggerSection t={t} meta={meta} draft={draft} update={update} problemOf={problemOf} />
            )}
          </fieldset>
          <PushCampaignRail t={t} locale={locale} meta={meta} draft={draft} focus={focus} variant={variant} row={row} />
        </div>
      </Container>

      <div className="sticky bottom-0 z-30 mt-8 border-t border-gray-200 bg-white/95 py-3 backdrop-blur dark:border-gray-800 dark:bg-gray-900/95">
        <Container className="flex flex-wrap items-center justify-between gap-3">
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
              <span role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-red-200 bg-red-50 px-2 py-1 text-red-800">
                {saveState.texts ? t('page.texts_failed') : t('page.save_failed')}
                <Button variant="ghost" size="sm" onClick={() => void save()}>{t('page.retry')}</Button>
              </span>
            ) : dirty ? (
              <span className="text-gray-900 dark:text-white">{t('page.unsaved')}</span>
            ) : (
              <span className={DIM}>{t('page.no_changes')}</span>
            )}
          </div>
          <div className="flex gap-2">
            <Button
              variant="outline"
              onClick={() => { setDraft(saved); setShowErrors(false); setSaveState({ state: 'idle' }) }}
              disabled={!dirty || isSaving}
            >
              {t('page.discard')}
            </Button>
            <Button onClick={() => void save()} disabled={(!dirty && meta.id !== null) || isSaving}>
              {isSaving ? t('page.saving') : meta.id === null ? t('new.create') : t('page.save')}
            </Button>
          </div>
        </Container>
      </div>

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
            <Button variant="outline" onClick={() => { setConfirmLeave(false); setSaved(draft); router.push('/admin/push-campaigns') }}>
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
