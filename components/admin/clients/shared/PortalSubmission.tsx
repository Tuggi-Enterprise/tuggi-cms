'use client'

/**
 * The Portal Locais submission inside the client record's Parceria tab (#890, #910). Validation and
 * client registration are one thing, and the base is the client: these are the submission's blocks,
 * and `PartnershipDetail` places them in the tab's one order (state band · differences to the record ·
 * company · place · story · offers · photos · acceptance and plan · ... · history), conference order
 * of `conferenceItems`, BR-B2B-048 item 4.
 *
 * What the record already shows is not repeated: with a client, the `PROMOTION_MAP` columns live
 * in Perfil and Fiscal & Pagamentos, and only where the portal DIFFERS does it appear here
 * (`buildPromotionPlan`, the same engine as the proposal's promotion panel). Without a client
 * (the pre-registration, before approving) there is no other place to read them, so they stay.
 *
 * The acts (`ValidationDecision`) sit in the record header and the conference (`DecisionSummary`)
 * in the sidebar footer; `useValidationRecord` is the one state the three share. Approving still
 * calls `approvePortalSubmission` through the same route.
 *
 * The operator's ticks do NOT persist: they are an attention ruler, not a record.
 */

import { hasPublicContactConsent, partnerKindOf } from '@/lib/partnerships/partner-kind'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { useTranslations } from 'next-intl'
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Building2,
  Check,
  CreditCard,
  Eye,
  EyeOff,
  FileSignature,
  GitCompare,
  Gift,
  Image as ImageIcon,
  MapPin,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { FIELD_GRID, RecordSection } from '@/components/admin/clients/shared/RecordSection'
import { FIELD_LABEL, ReadField } from '@/components/admin/clients/shared/EditField'
import { PortalAcceptances, PortalSubscriptions } from '@/components/admin/clients/shared/PortalRecord'
import { GoogleMapComponent } from '@/components/ui/GoogleMapComponent'
import { CARD } from '@/components/admin/partner-proposals/surface'
import { formatDate, formatDateTime, formatShortDate } from '@/components/admin/partner-proposals/format'
import type { DecisionResult } from '@/components/admin/partner-proposals/ValidationDecision'
import { buildPromotionPlan } from '@/lib/partner-form/promotion'
import { placeToolHref } from '@/lib/partnerships/place-tool'
import { PLACE_STORY_MAX_SECONDS } from '@/lib/partnerships/place-story-length'
import {
  STORY_WORD_LIMIT,
  areasNamedIn,
  conferenceItems,
  countWords,
  formatCpf,
  isPaidPlan,
  offerLooksLikeTuggiOrMoney,
  offersOf,
  storyOfferExcerpt,
  type AdjustmentArea,
  type ConferenceItem,
} from '@/lib/partnerships/portal-review'
import type {
  ClientPortalRecord,
  PortalHistoryEntry,
  PortalSubmissionReview,
} from '@/lib/services/portal-submission-review-service'
import type { Client } from '@/types/clients'
import type { ClientEditorTab } from '@/components/admin/clients/ClientEditorModal'

type Load =
  | { state: 'idle' }
  | { state: 'loading' }
  | { state: 'error' }
  | { state: 'not_found' }
  | { state: 'ready'; review: PortalSubmissionReview }

/** A submission the operator still decides — the header shows its acts, not the client's. */
const SUBMISSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const UNDECIDED = ['in_review', 'changes_requested', 'awaiting_payment']

export interface ValidationRecord {
  submissionId: string | null
  load: Load
  review: PortalSubmissionReview | null
  items: readonly ConferenceItem[]
  ticks: ReadonlySet<ConferenceItem>
  toggle: (item: ConferenceItem, on: boolean) => void
  result: DecisionResult | null
  /** `approved`, `live` or `rejected`. */
  decided: boolean
  /** Only `in_review` takes a decision. */
  readOnly: boolean
  /** The submission still owns the header (`ValidationDecision` in place of `ApprovalHeaderControls`). */
  undecided: boolean
  refetch: () => Promise<void>
  onDecided: (decision: DecisionResult) => void
  /** Focus after a decision: "Ir para Locais" after approving, else "Próximo da fila". */
  primaryRef: React.MutableRefObject<HTMLElement | null>
}

/** The validation state the header, the sidebar and the tab share. `null` = no submission. */
export function useValidationRecord(submissionId: string | null): ValidationRecord {
  const [load, setLoad] = useState<Load>({ state: 'idle' })
  const [ticks, setTicks] = useState<Set<ConferenceItem>>(new Set())
  const [result, setResult] = useState<DecisionResult | null>(null)
  const primaryRef = useRef<HTMLElement | null>(null)

  const refetch = useCallback(async () => {
    if (!submissionId) return setLoad({ state: 'idle' })
    // The id comes raw from `?validation=`: anything but a UUID must not reach another admin route (security review #890).
    if (!SUBMISSION_ID.test(submissionId)) return setLoad({ state: 'not_found' })
    setLoad((current) => (current.state === 'ready' && current.review.id === submissionId ? current : { state: 'loading' }))
    try {
      const response = await fetch(`/api/admin/partnerships/validation/${submissionId}`, { cache: 'no-store' })
      if (response.status === 404 || response.status === 400) return setLoad({ state: 'not_found' })
      if (!response.ok) return setLoad({ state: 'error' })
      setLoad({ state: 'ready', review: (await response.json()) as PortalSubmissionReview })
    } catch {
      setLoad({ state: 'error' })
    }
  }, [submissionId])

  // "Próximo da fila" swaps the id: a fresh conference, not the last one's ticks.
  useEffect(() => {
    setTicks(new Set())
    setResult(null)
    setLoad({ state: submissionId ? 'loading' : 'idle' })
    void refetch()
  }, [submissionId, refetch])

  const review = load.state === 'ready' ? load.review : null
  const answers = review?.answers ?? {}
  const plan = review?.acceptance?.planChoice ?? answers.plan_choice
  const offerCount = offersOf(answers).length
  const photoCount = review?.photos.length ?? 0
  const kind = partnerKindOf(answers)
  const items = useMemo(
    () => conferenceItems({ planChoice: plan, hasOffers: offerCount > 0, photoCount, kind }),
    [plan, offerCount, photoCount, kind]
  )

  const toggle = useCallback(
    (item: ConferenceItem, on: boolean) =>
      setTicks((current) => {
        const next = new Set(current)
        if (on) next.add(item)
        else next.delete(item)
        return next
      }),
    []
  )

  const onDecided = useCallback(
    (decision: DecisionResult) => {
      setResult(decision)
      setTicks(new Set())
      void refetch().then(() => requestAnimationFrame(() => primaryRef.current?.focus()))
    },
    [refetch]
  )

  const status = review?.status ?? ''
  return {
    submissionId,
    load,
    review,
    items,
    ticks,
    toggle,
    result,
    decided: ['approved', 'live', 'rejected'].includes(status),
    readOnly: status !== 'in_review',
    undecided: UNDECIDED.includes(status),
    refetch,
    onDecided,
    primaryRef,
  }
}

const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const

function parseJson<T>(value: string | undefined, fallback: T): T {
  if (!value) return fallback
  try {
    return JSON.parse(value) as T
  } catch {
    return fallback
  }
}

function Line({ tone, children }: { tone: 'ok' | 'warn' | 'bad'; children: React.ReactNode }) {
  const Icon = tone === 'ok' ? Check : tone === 'warn' ? AlertTriangle : X
  const color = tone === 'ok' ? 'text-green-800' : tone === 'warn' ? 'text-secondary-700' : 'text-destructive'
  return (
    <p className="flex items-start gap-2 text-sm text-gray-800 dark:text-gray-200">
      <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${color}`} aria-hidden="true" />
      <span className="break-words">{children}</span>
    </p>
  )
}

const ACT =
  'inline-flex min-h-[44px] items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold transition-all lg:min-h-0'
const NEUTRAL = 'border border-gray-200 bg-white text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200'
const PRIMARY = 'bg-primary-800 text-white hover:brightness-90'


export interface SubmissionProps {
  record: ValidationRecord
  locale: string
  /** The record's client as saved — `null` in the pre-registration. */
  client: Client | null
  /** `/admin/clients?…&validation=<id>`, filters kept (`recordHref`). */
  validationHref: (submissionId: string) => string
  /** The board behind the drawer — "Voltar" of a submission that does not exist. */
  boardHref: string
  /** The client's other portal submissions (`getClientPortalRecords`), current one excluded. */
  otherSubmissions: ClientPortalRecord[]
  onOpenTab: (tab: ClientEditorTab) => void
}

/** One line of the Parceria tab's history: the submission's and the pipeline's, merged by date (#910 §6). */
export interface HistoryEntry {
  at: string | null
  key: string
  node: ReactNode
}

function lastTransitionTo(review: PortalSubmissionReview, to: string) {
  return [...review.history].reverse().find((h) => h.kind === 'transition' && h.to === to) as
    | Extract<PortalHistoryEntry, { kind: 'transition' }>
    | undefined
}

function lastMessage(review: PortalSubmissionReview, authorKind: string) {
  return [...review.history].reverse().find((h) => h.kind === 'message' && h.authorKind === authorKind) as
    | Extract<PortalHistoryEntry, { kind: 'message' }>
    | undefined
}

function isResubmitted(review: PortalSubmissionReview): boolean {
  return (
    review.status === 'in_review' &&
    review.history.some((h) => h.kind === 'transition' && h.from === 'changes_requested' && h.to === 'in_review')
  )
}

/** The approval is in the submission's own history: the pipeline's "Cliente criado" and "Parceria aprovada" repeat it (#910 §6). */
export function submissionWasApproved(review: PortalSubmissionReview | null): boolean {
  return Boolean(review && lastTransitionTo(review, 'approved'))
}

/**
 * The submission's read while it is not ready, in the place of its blocks (#910 §8): the pipeline
 * half of the tab stays usable meanwhile.
 */
export function SubmissionReadState({ record, boardHref }: Pick<SubmissionProps, 'record' | 'boardHref'>) {
  const t = useTranslations('PartnerValidation')
  const { load } = record

  if (load.state === 'ready') return null
  if (load.state === 'loading' || load.state === 'idle') {
    return (
      <div className="space-y-8" aria-busy="true">
        <span className="sr-only">{t('loading')}</span>
        <div className={`${CARD} h-40 animate-pulse`} />
        <div className={`${CARD} h-80 animate-pulse`} />
      </div>
    )
  }
  if (load.state === 'error') {
    return (
      <div role="alert" className={`${CARD} space-y-3 p-6`}>
        <p className="font-semibold">{t('readError')}</p>
        <Button variant="outline" onClick={() => void record.refetch()}>
          {t('retry')}
        </Button>
      </div>
    )
  }
  return (
    <div className={`${CARD} space-y-3 p-6`}>
      <p className="font-semibold">{t('notFound')}</p>
      <Link href={boardHref} className="text-sm font-medium text-primary-800 underline dark:text-tuggi-blue">
        {t('back')}
      </Link>
    </div>
  )
}

/**
 * The submission's line in the state band (#910 §3): the decision just taken, and the state of a
 * submission that is NOT approved. An approved one does not repeat it: the fact is in the history.
 */
export function SubmissionBand({
  record,
  validationHref,
  onOpenTab,
}: Pick<SubmissionProps, 'record' | 'validationHref' | 'onOpenTab'>) {
  const t = useTranslations('PartnerValidation')
  const { review, result, primaryRef } = record
  if (!review) return null

  const status = review.status
  const operatorName = (name: string | null) => name ?? t('bands.someone')
  const operatorMessage = lastMessage(review, 'operator')
  const partnerMessage = lastMessage(review, 'partner')

  const band = (() => {
    if (status === 'approved' || status === 'live') return null
    if (status === 'rejected') {
      const tr = lastTransitionTo(review, 'rejected')
      if (tr && tr.actorKind !== 'operator') return t('bands.withdrawn', { date: formatShortDate(tr.at) })
      return t('bands.rejected', { name: operatorName(tr?.actorName ?? null), date: formatShortDate(tr?.at) })
    }
    if (status === 'awaiting_payment') return t('bands.awaitingPayment')
    if (status === 'changes_requested') {
      const tr = lastTransitionTo(review, 'changes_requested')
      return t('bands.changesRequested', { date: formatShortDate(tr?.at), name: operatorName(tr?.actorName ?? null) })
    }
    return null
  })()

  const kind = partnerKindOf(review.answers)
  const doneText = result
    ? result.kind === 'approved'
      ? kind === 'guide'
        ? result.guidePublishFailed
          ? t('done.guidePublishFailed')
          : t('done.approvedGuide')
        : kind === 'referral_only'
          ? t('done.approvedReferral')
          : result.paid
        ? t('done.approvedPaid')
        : t('done.approvedFree')
      : result.kind === 'changes'
        ? t('done.changes')
        : result.refundTotal
          ? t('done.rejectedRefund', { total: result.refundTotal })
          : t('done.rejected')
    : null
  // `review.clientId`, not the record's client: after approving a pre-registration the client loads later, and the focus must still land on "Ir para Locais" (design review #890).
  const approvedNow = result?.kind === 'approved' && Boolean(review.clientId) && kind !== 'referral_only'
  const nextHref = review.nextInReviewId ? validationHref(review.nextInReviewId) : null

  return (
    <>
      {doneText ? (
        <div role="status" className="space-y-3 rounded-2xl border border-green-200 bg-green-50 p-4 text-sm font-semibold text-green-800 dark:border-green-800/30 dark:bg-green-900/20 dark:text-green-400">
          <p className="flex items-start gap-2">
            <Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            {doneText}
          </p>
          {/* #1184: the guide is approved and partner.apply_default_commission did not write its rate. */}
          {result?.kind === 'approved' && result.commissionFailed ? (
            <p className="flex items-start gap-2 text-amber-900 dark:text-amber-300">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              {t('done.commissionFailed')}
            </p>
          ) : null}
          {approvedNow || nextHref ? (
            <div className="flex flex-wrap gap-2">
              {approvedNow ? (
                <button
                  type="button"
                  ref={(node) => {
                    primaryRef.current = node
                  }}
                  className={cn(ACT, PRIMARY)}
                  onClick={() => onOpenTab(kind === 'guide' ? 'guide' : 'places')}
                >
                  <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                  {kind === 'guide' ? t('done.openGuide') : t('done.openPlaces')}
                </button>
              ) : null}
              {nextHref ? (
                <Link
                  ref={
                    approvedNow
                      ? undefined
                      : (node) => {
                          primaryRef.current = node
                        }
                  }
                  className={cn(ACT, approvedNow ? NEUTRAL : PRIMARY)}
                  href={nextHref}
                >
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  {t('decision.next')}
                </Link>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {band ? (
        <div
          className={cn(
            'rounded-2xl border p-4 text-sm font-semibold',
            status === 'rejected'
              ? 'border-red-200 bg-red-50 text-red-700 dark:border-red-800/30 dark:bg-red-900/20 dark:text-red-400'
              : 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-800/30 dark:bg-amber-900/20 dark:text-amber-300'
          )}
        >
          <p>{band}</p>
          {status === 'changes_requested' && operatorMessage ? (
            <p className="mt-2 whitespace-pre-wrap font-normal">{operatorMessage.body}</p>
          ) : null}
        </div>
      ) : isResubmitted(review) ? (
        <div className="space-y-2 rounded-2xl border border-primary-100 bg-primary-50 p-4 text-sm text-gray-900 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-100">
          <p className="font-semibold">{t('bands.resubmitted', { date: formatShortDate(lastTransitionTo(review, 'in_review')?.at) })}</p>
          {operatorMessage ? (
            <p className="whitespace-pre-wrap">
              <span className="font-semibold">
                {t('bands.operatorRequest', {
                  author: operatorName(operatorMessage.actorName ?? null),
                  date: formatDateTime(operatorMessage.at),
                })}
                :{' '}
              </span>
              {operatorMessage.body}
            </p>
          ) : null}
          {partnerMessage ? (
            <p className="whitespace-pre-wrap">
              <span className="font-semibold">{t('bands.placeAnswer', { date: formatDateTime(partnerMessage.at) })}: </span>
              {partnerMessage.body}
            </p>
          ) : null}
        </div>
      ) : null}
    </>
  )
}

/**
 * Blocks 2 to 8 of the Parceria tab (#910 §2), in the conference order of BR-B2B-048 item 4.
 *
 * `collapsed` is the submission after the decision (§5): a record, not work. Blocks 3 to 8 go into
 * a closed `<details>`, the differences (block 2) do not, and the acceptance shows itself whole,
 * because the "linked" variant that pointed at Contrato and Fiscal is gone.
 *
 * The CPF arrives masked and is fetched whole only on "Mostrar CPF"; it lives in this component's
 * state only, so leaving the tab puts it back behind the mask.
 */
export function SubmissionBlocks({
  record,
  locale,
  client,
  validationHref,
  otherSubmissions,
  collapsed,
}: Omit<SubmissionProps, 'boardHref' | 'onOpenTab'> & { collapsed: boolean }) {
  const t = useTranslations('PartnerValidation')
  const tForm = useTranslations('PartnerForm')
  const tPortal = useTranslations('Clients.portal')
  const tPromotion = useTranslations('PartnerProposals.promotion')
  const [cpf, setCpf] = useState<string | null>(null)
  const [cpfError, setCpfError] = useState(false)
  const { review } = record
  if (!review) return null

  const answers = review.answers
  const tradeName = answers.trade_name || t('noTradeName')
  const hasClient = client !== null
  const plan = review.acceptance?.planChoice ?? answers.plan_choice
  const paid = isPaidPlan(plan)
  const offers = offersOf(answers)
  const photos = review.photos
  const facadePhoto = photos.find((p) => p.role === 'facade') ?? null

  const areaLabels = Object.fromEntries(
    (['company', 'place', 'facade', 'story', 'offers', 'photos'] as AdjustmentArea[]).map((area) => [
      area,
      t(`dialogs.areas.${area}`),
    ])
  ) as Record<AdjustmentArea, string>
  const changedAreas = isResubmitted(review) ? areasNamedIn(lastMessage(review, 'operator')?.body, areaLabels) : []
  const changed = (...areas: AdjustmentArea[]) =>
    areas.some((area) => changedAreas.includes(area)) ? (
      <span className="inline-flex items-center rounded-full border border-primary-100 bg-primary-50 px-3 py-1 text-[10px] font-bold uppercase tracking-widest text-primary-800">
        {t('changedBadge')}
      </span>
    ) : null

  async function revealCpf() {
    if (cpf) return setCpf(null)
    setCpfError(false)
    try {
      const response = await fetch(`/api/admin/partnerships/validation/${review!.id}?reveal=cpf`, { cache: 'no-store' })
      if (!response.ok) throw new Error(String(response.status))
      setCpf(((await response.json()) as { cpf: string }).cpf)
    } catch {
      setCpfError(true)
    }
  }

  const acceptance = review.acceptance
  const lat = Number(answers.lat)
  const lng = Number(answers.lng)
  const hasPin = answers.lat !== undefined && answers.lng !== undefined && Number.isFinite(lat) && Number.isFinite(lng)
  const mapsUrl = hasPin ? `https://www.google.com/maps/search/?api=1&query=${lat},${lng}` : null
  const hours = parseJson<Record<string, { open: string; close: string }[]>>(answers.opening_hours, {})
  const amenities = parseJson<string[]>(answers.amenities, [])
  const languages = parseJson<string[]>(answers.languages, [])
  const script = answers.story_script ?? ''
  const words = countWords(script)
  const storyOffer = storyOfferExcerpt(script, offers)
  const categoryLabel = answers.category && tForm.has(`categories.${answers.category}`) ? tForm(`categories.${answers.category}`) : null
  const category = categoryLabel ?? answers.category ?? '—'
  const taxDigits = (answers.tax_id ?? '').replace(/[^0-9A-Za-z]/g, '')

  /*
   * THE DIFFERENCES ARE THE ONLY COPY of a `PROMOTION_MAP` field when there is a client. The
   * portal keeps its e-mail on the acceptance, not in `representative_email`; without it here a
   * different e-mail would vanish from the record instead of showing as a difference.
   */
  const promotion = client
    ? buildPromotionPlan(
        {
          ...answers,
          // display only: `joinAddress` drops the number, and the curator checks the address against the pin (design review #890)
          address: [answers.address, answers.address_number].filter(Boolean).join(', ') || undefined,
          representative_email: answers.representative_email || acceptance?.email || undefined,
        },
        client as unknown as Record<string, unknown>,
        { categoryLabel }
      )
    : null

  /** The client record's `ContractTab` reads the same pair through `ClientPortalRecord`. */
  const portalRecord: ClientPortalRecord = {
    submissionId: review.id,
    status: review.status,
    attractionId: review.attractionId ?? '',
    submittedAt: review.submittedAt,
    acceptance,
    payment: review.payment,
  }

  const others =
    otherSubmissions.length > 0 ? (
      <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs font-semibold text-gray-600 dark:text-gray-300">
        <span>{t('otherSubmissions')}</span>
        {otherSubmissions.map((other) => (
          <Link key={other.submissionId} className="text-primary-800 underline dark:text-tuggi-blue" href={validationHref(other.submissionId)}>
            {t(`status.${other.status}` as 'status.in_review')} · {formatShortDate(other.submittedAt)}
          </Link>
        ))}
      </p>
    ) : null

  /*
   * #936 · THE PARTNER WITHOUT A PLACE: two blocks and nothing of the place (spec §4). Quem é, then
   * Perfil no app for the guide or Atendimento for the transfer without a base. No document and no
   * POI gates: BR-B2B-011 does not apply (BR-B2B-064 item 9, BR-B2B-065 item 5).
   */
  const kind = partnerKindOf(answers)
  const serviceCities = parseJson<{ city?: string; state?: string }[]>(answers.service_cities, [])
    .map((c) => [c.city, c.state].filter(Boolean).join('/'))
    .filter(Boolean)
    .join(', ')
  // #1179 (BR-B2B-064 item 1): the guide's one meeting point replaces the cities, so the curator
  // sees it before approving. `answers.meeting_point` is a JSON-serialised {address, city, lat, lng}.
  const meetingPoint = parseJson<{ address?: string; city?: string }>(answers.meeting_point, {})
  const meetingPointText = [meetingPoint.address, meetingPoint.city].filter(Boolean).join(', ')
  const subtypes = parseJson<string[]>(answers.subtypes, [])
  const whatsappDigits = (answers.whatsapp ?? '').replace(/\D/g, '')
  // #1424: the portal saves E.164 with the `+` (any country). Only an older answer without it, of
  // up to 11 digits, is a Brazilian number missing the 55; a foreign one is never re-read as BR.
  const whatsappIntl =
    (answers.whatsapp ?? '').trim().startsWith('+') || whatsappDigits.length > 11
      ? whatsappDigits
      : `55${whatsappDigits}`
  const whatsappLink = whatsappDigits ? (
    <span className="flex flex-wrap items-center gap-3">
      <span className="font-mono">{answers.whatsapp}</span>
      <a
        className="text-xs font-bold text-primary-800 underline dark:text-tuggi-blue"
        href={`https://wa.me/${whatsappIntl}`}
        target="_blank"
        rel="noreferrer"
      >
        {t('guide.testWhatsapp')}
      </a>
    </span>
  ) : null
  const bio = answers.bio ?? ''
  const noPlaceBlocks = (
    <>
      <RecordSection icon={<Building2 className="h-4 w-4 text-tuggi-blue" />} title={t('person.title')} aside={changed('company')}>
        <div className={FIELD_GRID}>
          <ReadField label={t('person.name')}>{answers.representative_name || answers.legal_name}</ReadField>
          <ReadField label={t('company.email')}>{acceptance?.email}</ReadField>
          <ReadField label={t('person.phone')}>{answers.representative_phone}</ReadField>
          <ReadField label={t('company.category')}>{category}</ReadField>
          {answers.tax_id ? <ReadField label={t('company.taxId')}>{answers.tax_id}</ReadField> : null}
          <ReadField label={t('company.cpf')} fullWidth>
            <span className="flex flex-wrap items-center gap-3">
              <span className="font-mono">
                {cpf ? formatCpf(cpf) : (acceptance?.signerCpfMasked ?? answers.representative_cpf ?? '—')}
              </span>
              {acceptance ? (
                <button
                  type="button"
                  aria-pressed={cpf !== null}
                  onClick={() => void revealCpf()}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-bold text-primary-800 hover:bg-tuggi-blue/5 dark:text-tuggi-blue"
                >
                  {cpf ? <EyeOff className="h-3.5 w-3.5" aria-hidden="true" /> : <Eye className="h-3.5 w-3.5" aria-hidden="true" />}
                  {cpf ? t('company.hideCpf') : t('company.showCpf')}
                </button>
              ) : null}
              {cpfError ? <span role="alert" className="text-xs text-destructive">{t('company.cpfError')}</span> : null}
            </span>
          </ReadField>
          <ReadField label={t('person.declaration')} fullWidth>
            {answers.legal_status_declaration === 'true'
              ? acceptance?.acceptedAt
                ? t('person.declaredOn', { date: formatDate(acceptance.acceptedAt) })
                : t('person.declared')
              : t('person.notDeclared')}
          </ReadField>
        </div>
      </RecordSection>

      {kind === 'guide' ? (
        <RecordSection icon={<ImageIcon className="h-4 w-4 text-tuggi-blue" />} title={t('guide.title')} aside={changed('facade')}>
          <p className="mb-4 text-xs text-gray-600 dark:text-gray-300">{t('guide.hint')}</p>
          <div className="flex flex-col gap-6 sm:flex-row">
            {facadePhoto ? (
              <div className="shrink-0 space-y-2">
                {/* eslint-disable-next-line @next/next/no-img-element -- short-lived signed URL of a private bucket */}
                <img src={facadePhoto.url} alt={t('guide.photoAlt')} width={160} height={160} className="h-40 w-40 rounded-full object-cover" />
                <a className="block text-xs font-bold text-primary-800 underline dark:text-tuggi-blue" href={facadePhoto.url} target="_blank" rel="noreferrer">
                  {t('guide.openOriginal')}
                </a>
              </div>
            ) : (
              <Line tone="bad">{t('guide.noPhoto')}</Line>
            )}
            <div className={FIELD_GRID}>
              <ReadField label={t('guide.displayName')}>{answers.trade_name}</ReadField>
              <ReadField label={t('guide.meetingPoint')}>{meetingPointText}</ReadField>
              <ReadField label={t('guide.bio')} fullWidth>
                <span className="block whitespace-pre-wrap">{bio}</span>
                <span className="mt-1 block text-xs text-gray-500">{t('guide.bioCount', { count: bio.length })}</span>
              </ReadField>
              <ReadField label={t('guide.languages')}>{languages.join(', ').toUpperCase()}</ReadField>
              <ReadField label={t('guide.specialties')}>
                {subtypes.map((id) => (t.has(`guide.specialtyLabels.${id}`) ? t(`guide.specialtyLabels.${id}` as 'guide.title') : id)).join(', ')}
              </ReadField>
              <ReadField label={t('guide.whatsapp')}>{whatsappLink}</ReadField>
              <ReadField label={t('guide.consent')}>
                {hasPublicContactConsent(answers) ? (
                  acceptance?.acceptedAt ? t('guide.consentOn', { date: formatDate(acceptance.acceptedAt) }) : t('guide.consentYes')
                ) : (
                  <span className="font-semibold text-amber-800 dark:text-amber-400">{t('guide.consentNo')}</span>
                )}
              </ReadField>
            </div>
          </div>
        </RecordSection>
      ) : (
        <RecordSection icon={<MapPin className="h-4 w-4 text-indigo-500" />} title={t('service.title')} color="indigo-500">
          <div className={FIELD_GRID}>
            <ReadField label={t('guide.cities')}>{serviceCities}</ReadField>
            <ReadField label={t('guide.whatsapp')}>{whatsappLink}</ReadField>
            <ReadField label={t('guide.languages')}>{languages.join(', ').toUpperCase()}</ReadField>
          </div>
        </RecordSection>
      )}
    </>
  )

  const blocks = (
    <>
      {kind !== 'place' ? noPlaceBlocks : (
      <>
      {/* 3 · company */}
      <RecordSection icon={<Building2 className="h-4 w-4 text-tuggi-blue" />} title={t('company.title')} aside={changed('company')}>
        <div className="mb-6 space-y-2">
          {review.sameTaxId.length === 0 ? (
            <Line tone="ok">{t('company.noDuplicate')}</Line>
          ) : (
            review.sameTaxId.map((other) => (
              <Line key={other.id} tone="warn">
                {t('company.duplicate', {
                  name: other.tradeName ?? t('noTradeName'),
                  state: t(`status.${other.status}` as 'status.in_review'),
                })}{' '}
                <Link className="underline" href={validationHref(other.id)}>
                  {t('company.open')}
                </Link>
              </Line>
            ))
          )}
          <Line tone="warn">
            {t('company.receitaManual')}{' '}
            <a
              className="underline"
              href={`https://solucoes.receita.fazenda.gov.br/servicos/cnpjreva/cnpjreva_solicitacao.asp?cnpj=${taxDigits}`}
              target="_blank"
              rel="noreferrer"
            >
              {t('company.openReceita')}
            </a>
          </Line>
        </div>
        <div className={FIELD_GRID}>
          {hasClient ? null : (
            <>
              <ReadField label={t('company.tradeName')}>{answers.trade_name}</ReadField>
              <ReadField label={t('company.legalName')}>{answers.legal_name}</ReadField>
              <ReadField label={t('company.taxId')}>{answers.tax_id}</ReadField>
              <ReadField label={t('company.category')}>{category}</ReadField>
            </>
          )}
          <ReadField label={t('company.priceRange')}>
            {answers.price_range ? '$'.repeat(Number(answers.price_range) || 0) : null}
          </ReadField>
          {hasClient ? null : (
            <>
              <ReadField label={t('company.representative')}>
                {[answers.representative_name, answers.representative_role].filter(Boolean).join(' · ')}
              </ReadField>
              <ReadField label={t('company.phone')}>
                {answers.representative_phone ? (
                  <a className="text-tuggi-blue hover:underline" href={`tel:+${answers.representative_phone.replace(/\D/g, '')}`}>
                    {answers.representative_phone}
                  </a>
                ) : null}
              </ReadField>
              <ReadField label={t('company.email')}>{acceptance?.email}</ReadField>
            </>
          )}
          <ReadField label={t('company.cpf')} fullWidth>
            <span className="flex flex-wrap items-center gap-3">
              <span className="font-mono">
                {cpf ? formatCpf(cpf) : (acceptance?.signerCpfMasked ?? answers.representative_cpf ?? '—')}
              </span>
              {acceptance ? (
                <button
                  type="button"
                  aria-pressed={cpf !== null}
                  onClick={() => void revealCpf()}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-bold text-primary-800 hover:bg-tuggi-blue/5 dark:text-tuggi-blue"
                >
                  {cpf ? <EyeOff className="h-3.5 w-3.5" aria-hidden="true" /> : <Eye className="h-3.5 w-3.5" aria-hidden="true" />}
                  {cpf ? t('company.hideCpf') : t('company.showCpf')}
                </button>
              ) : null}
              {cpfError ? <span role="alert" className="text-xs text-destructive">{t('company.cpfError')}</span> : null}
            </span>
          </ReadField>
        </div>
        {acceptance?.cpfDiffers ? (
          <div className="mt-4">
            <Line tone="warn">{t('company.cpfDiffers')}</Line>
          </div>
        ) : null}
      </RecordSection>

      {/* 4 · place — the one way out to the place editor */}
      <RecordSection
        icon={<MapPin className="h-4 w-4 text-indigo-500" />}
        title={t('place.title')}
        color="indigo-500"
        aside={
          <span className="flex items-center gap-2">
            {review.attractionId ? (
              <Link
                className="text-xs font-bold text-primary-800 underline dark:text-tuggi-blue"
                href={placeToolHref({ locale, attractionId: review.attractionId, entityKind: 'place' })}
              >
                {t('decision.openPlace')}
              </Link>
            ) : null}
            {changed('place', 'facade')}
          </span>
        }
      >
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="space-y-1">
            <p className={FIELD_LABEL}>{t('place.map')}</p>
            <div className="h-60 overflow-hidden rounded-2xl bg-gray-50 dark:bg-gray-800">
              {hasPin ? (
                <GoogleMapComponent
                  center={{ lat, lng }}
                  zoom={18}
                  // Conference, not edition: the component draws a polygon by default.
                  enableDrawing={false}
                  showDrawingButton={false}
                  height="240px"
                  markers={[{ id: 'pin', position: { lat, lng }, title: tradeName }]}
                />
              ) : (
                <p className="p-4 text-sm">{t('place.noPin')}</p>
              )}
            </div>
          </div>
          <div className="space-y-1">
            <p className={FIELD_LABEL}>{t('place.facade')}</p>
            {facadePhoto ? (
              <a href={facadePhoto.url} target="_blank" rel="noreferrer" className="block h-60 overflow-hidden rounded-2xl bg-gray-50 dark:bg-gray-800">
                {/* eslint-disable-next-line @next/next/no-img-element -- short-lived signed URL of a private bucket */}
                <img src={facadePhoto.url} alt={t('place.facadeAlt', { name: tradeName })} className="h-full w-full object-cover" />
              </a>
            ) : (
              <div className="flex h-60 items-center justify-center rounded-2xl bg-gray-50 p-4 text-center text-sm dark:bg-gray-800">
                {t('place.noFacade')}
              </div>
            )}
          </div>
        </div>

        <div className={`mt-6 ${FIELD_GRID}`}>
          <ReadField label={t('place.address')} fullWidth>
            {hasClient
              ? null
              : [
                  [answers.address, answers.address_number].filter(Boolean).join(', '),
                  answers.district,
                  [answers.city, answers.state].filter(Boolean).join('/'),
                  answers.postal_code ? t('place.postalCode', { value: answers.postal_code }) : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
            {mapsUrl ? (
              <>
                {hasClient ? null : ' · '}
                <a className="text-tuggi-blue hover:underline" href={mapsUrl} target="_blank" rel="noreferrer">
                  {t('place.openMaps')}
                </a>
              </>
            ) : null}
            <span className="mt-1 block text-xs font-medium text-gray-500">{t('place.hint')}</span>
          </ReadField>
          <ReadField label={t('place.hours')}>
            {Object.keys(hours).length === 0
              ? t('place.notInformed')
              : DAYS.map((day) => (
                  <span key={day} className="block">
                    {t(`days.${day}`)}:{' '}
                    {hours[day]?.length ? hours[day].map((range) => `${range.open}–${range.close}`).join(', ') : t('place.closed')}
                  </span>
                ))}
          </ReadField>
          <div className="space-y-6">
            <ReadField label={t('place.whatsapp')}>{answers.whatsapp}</ReadField>
            {hasClient ? null : (
              <>
                <ReadField label={t('place.instagram')}>{answers.instagram}</ReadField>
                <ReadField label={t('place.website')}>{answers.website}</ReadField>
              </>
            )}
          </div>
          <ReadField label={t('place.amenities')}>
            {amenities.map((id) => (t.has(`amenityLabels.${id}`) ? t(`amenityLabels.${id}`) : id)).join(', ')}
          </ReadField>
          <ReadField label={t('place.languages')}>
            {languages.map((id) => (t.has(`languageLabels.${id}`) ? t(`languageLabels.${id}`) : id)).join(', ')}
          </ReadField>
        </div>
      </RecordSection>

      {/* 5 · story */}
      {paid ? (
        <RecordSection icon={<BookOpen className="h-4 w-4 text-purple-500" />} title={t('story.title')} color="purple-500" aside={changed('story')}>
          <p className="mb-6 text-xs leading-relaxed text-gray-500">{t('story.told')}</p>
          <div className={FIELD_GRID}>
            <ReadField label={t('story.founder')}>{answers.story_founder}</ReadField>
            <ReadField label={t('story.unique')}>{answers.story_unique}</ReadField>
            <ReadField label={t('story.event')}>{answers.story_event}</ReadField>
            <ReadField label={t('story.signature')}>{answers.signature_item}</ReadField>
            <ReadField label={t('story.script')} fullWidth>
              {script ? (
                <span className="block whitespace-pre-wrap rounded-xl bg-gray-50 p-4 text-base font-medium leading-relaxed dark:bg-gray-800">
                  {script}
                </span>
              ) : (
                t('story.noScript')
              )}
            </ReadField>
          </div>
          <div className="mt-3 space-y-1">
            <p className={`text-xs font-semibold ${words > STORY_WORD_LIMIT ? 'text-destructive' : 'text-gray-600 dark:text-gray-300'}`}>
              {t('story.words', { count: words, limit: STORY_WORD_LIMIT })}
              {words > STORY_WORD_LIMIT ? ` ${t('story.tooLong', { limit: STORY_WORD_LIMIT, seconds: PLACE_STORY_MAX_SECONDS })}` : null}
            </p>
            {storyOffer ? <Line tone="warn">{t('story.offer', { excerpt: storyOffer })}</Line> : null}
          </div>
        </RecordSection>
      ) : (
        <RecordSection icon={<BookOpen className="h-4 w-4 text-purple-500" />} title={t('story.title')} color="purple-500">
          <p className="text-sm text-gray-600 dark:text-gray-300">{t('story.freePlan')}</p>
        </RecordSection>
      )}

      {/* 6 · offers */}
      {offers.length > 0 ? (
        <RecordSection icon={<Gift className="h-4 w-4 text-pink-500" />} title={t('offers.title')} color="pink-500" aside={changed('offers')}>
          <p className="mb-6 text-xs leading-relaxed text-gray-500">{t('offers.rule')}</p>
          <div className={FIELD_GRID}>
            {(
              [
                ['free', answers.offer_free],
                ['subscriber', answers.offer_subscriber],
              ] as const
            ).map(([kind, text]) =>
              text ? (
                <ReadField key={kind} label={t(`offers.${kind}`)}>
                  {text}
                  {offerLooksLikeTuggiOrMoney(text) ? (
                    <span className="mt-1 block font-normal">
                      <Line tone="warn">{t('offers.warning')}</Line>
                    </span>
                  ) : null}
                </ReadField>
              ) : null
            )}
          </div>
        </RecordSection>
      ) : null}

      {/* 7 · photos — capped by plan and cutoff on the server (#809, contract §8.5) */}
      <RecordSection
        icon={<ImageIcon className="h-4 w-4 text-amber-500" />}
        title={t('photos.title', { count: photos.length })}
        color="amber-500"
        aside={
          <span className="flex items-center gap-2 text-xs font-semibold text-gray-500">
            {t(paid ? 'photos.limitPaid' : 'photos.limitFree')}
            {changed('photos')}
          </span>
        }
      >
        {photos.length > 0 ? (
          <ul className="grid grid-cols-2 gap-4 md:grid-cols-4">
            {photos.map((photo, index) => (
              <li key={photo.path} className="relative aspect-[4/3] overflow-hidden rounded-2xl bg-gray-50 dark:bg-gray-800">
                <a href={photo.url} target="_blank" rel="noreferrer" className="block h-full w-full">
                  {/* eslint-disable-next-line @next/next/no-img-element -- short-lived signed URL of a private bucket */}
                  <img
                    src={photo.url}
                    alt={t('photos.alt', { index: index + 1, count: photos.length, name: tradeName })}
                    className="h-full w-full object-cover"
                  />
                </a>
                {photo.role === 'facade' ? (
                  <span className="absolute left-2 top-2 rounded-full bg-white/90 px-2 py-0.5 text-[10px] font-bold uppercase tracking-widest text-gray-900">
                    {t('place.facade')}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-gray-600 dark:text-gray-300">{t('photos.none')}</p>
        )}
      </RecordSection>

      </>
      )}

      {/* 8 · acceptance and plan — while the submission is not linked, or inside the record of it */}
      {collapsed || !review.clientId ? (
        <>
          <RecordSection icon={<FileSignature className="h-4 w-4 text-indigo-500" />} title={t('acceptance.title')} color="indigo-500">
            {acceptance ? <PortalAcceptances records={[portalRecord]} /> : <Line tone="warn">{t('acceptance.missing')}</Line>}
          </RecordSection>
          {acceptance ? (
            <RecordSection icon={<CreditCard className="h-4 w-4 text-green-500" />} title={tPortal('subscription.title')} color="green-500">
              <PortalSubscriptions records={[portalRecord]} />
            </RecordSection>
          ) : null}
        </>
      ) : null}
    </>
  )

  if (collapsed) {
    return (
      <details className="rounded-3xl border border-gray-200 bg-white p-5 shadow-sm dark:border-gray-800 dark:bg-gray-900 lg:p-8">
        <summary className="cursor-pointer text-sm font-semibold text-gray-900 dark:text-white">
          {t('submissionSummary', { date: formatDate(review.submittedAt) })}
        </summary>
        <div className="mt-8 space-y-8">
          {blocks}
          {others}
        </div>
      </details>
    )
  }

  return (
    <>
      {others}

      {/* 2 · differences to the record — only when the record is a client's */}
      {promotion ? (
        <RecordSection icon={<GitCompare className="h-4 w-4 text-tuggi-blue" />} title={t('diff.title')}>
          {promotion.entries.length === 0 ? (
            <Line tone="ok">{t('diff.none')}</Line>
          ) : (
            <div className="space-y-3">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="text-[10px] font-bold uppercase tracking-widest text-gray-500">
                    <tr>
                      <th scope="col" className="px-2 py-2">{t('diff.field')}</th>
                      <th scope="col" className="px-2 py-2">{t('diff.current')}</th>
                      <th scope="col" className="px-2 py-2">{t('diff.portal')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                    {promotion.entries.map((entry) => (
                      <tr key={entry.column}>
                        <th scope="row" className="px-2 py-2 font-semibold text-gray-700 dark:text-gray-300">
                          {tPromotion(`fields.${entry.column}`)}
                        </th>
                        <td className="break-words px-2 py-2 text-gray-600 dark:text-gray-400">{entry.current || '—'}</td>
                        <td className="break-words px-2 py-2 font-semibold text-gray-900 dark:text-white">{entry.proposed}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {promotion.unchanged.length > 0 ? (
                <p className="text-xs font-semibold text-gray-600 dark:text-gray-300">
                  {t('diff.unchanged', { count: promotion.unchanged.length })}
                </p>
              ) : null}
              <p className="text-xs text-gray-500">{t('diff.hint')}</p>
            </div>
          )}
        </RecordSection>
      ) : null}

      {blocks}
    </>
  )
}

/** The submission's history, one entry per transition or message, in the shape it always had (#910 §6). */
export function useSubmissionHistory(review: PortalSubmissionReview | null): HistoryEntry[] {
  const t = useTranslations('PartnerValidation')
  if (!review) return []
  return review.history.map((entry, index) => {
    const kind = entry.kind === 'transition' ? entry.actorKind : entry.authorKind
    const actor =
      kind === 'operator'
        ? entry.actorName
          ? t('history.operator', { name: entry.actorName })
          : t('history.operatorUnnamed')
        : kind === 'partner'
          ? t('history.place')
          : t('history.system')
    const head =
      entry.kind === 'transition'
        ? t('history.transition', {
            date: formatDateTime(entry.at),
            from: t(`status.${entry.from}` as 'status.in_review'),
            to: t(`status.${entry.to}` as 'status.in_review'),
            actor,
          })
        : t('history.message', { date: formatDateTime(entry.at), actor })
    const body = entry.kind === 'transition' ? entry.note : entry.body
    return {
      at: entry.at,
      key: `submission-${index}`,
      node: body ? (
        <details>
          <summary className="cursor-pointer">{head}</summary>
          <p className="mt-1 whitespace-pre-wrap pl-4 font-normal text-gray-700 dark:text-gray-300">{body}</p>
        </details>
      ) : (
        head
      ),
    }
  })
}
