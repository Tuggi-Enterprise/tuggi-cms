'use client'

/**
 * /admin/route-review (#1106, epic #1102): the approval queue of user route versions.
 *
 * BR-ROTA-006 item 3: every version is approved by a person, and the curator sees everything the
 * reader will get: name, description, the line with the uncovered stretches (BR-ROTA-008 item 7),
 * each annotation with text, photos and "o que tem no local" (BR-ROTA-008 item 4.a, #1327), the "bom
 * para quem" of the route, the Tuggi stories in the sequence and, on an edit, the
 * difference from the version on the air. Approving goes through `core.approve_route_revision`
 * only; refusing needs the reason the author reads. The photo filter only signals.
 *
 * A stop whose description the author accepted from the AI help of the app carries the tag "Texto
 * com ajuda da IA" (#1394, BR-ROTA-009 item 2), for the curator only.
 *
 * A route drawn on the map of the places portal (`origin` `map`, #1417, contract
 * `portal-roteiros.md` §9) says so in the header; its line is the routing engine's, drawn as "pelas
 * ruas", and its own points are annotation stops named "Ponto próprio". Every annotation stop says
 * what the approval does with it (`approvalFate`, BR-ROTA-009 item 1 and 1.e): becomes a POI,
 * becomes a place, plays at a linked place, or nothing. Approving and refusing are the same for
 * every origin.
 *
 * An author who publishes for a partner carries the badge "Parceiro" in the queue and in the header,
 * with the link to the record (#1261, `docs/design/spec-tuggi-do-parceiro-onda-2-2026-11.md` §2.2).
 *
 * Content follows `docs/design/spec-diario-de-bordo-2026-11.md` §9. The frame is a full-width queue
 * (padrao-paginas-cms 1.1, line 7, #1320 lote 6): no filter, the total of the bar is what waits, the
 * dense table in its panel, and a version opens in a record drawer (`RecordShell`) over the queue.
 */

import { useCallback, useEffect, useState, type ReactNode, type RefObject } from 'react'
import Link from 'next/link'
import { CheckCircle, Inbox, Info, MessageCircle, RefreshCw } from 'lucide-react'
import { useFormatter, useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { CELL, DIM, DenseTableScroller, HEAD_SOLO, HEAD_SOLO_NUM, ROW_HEAD } from '@/components/ui/dense-table'
import {
  CARD,
  DRAWER_OVERLAY,
  DRAWER_PANEL,
  ERROR_PANEL,
  ICON_BOX,
  PAGE,
  PAGE_COLUMN,
  PANEL,
  SAVE_ACTION,
  SECONDARY_ACTION,
  SECTION_CARD,
  SECTION_TITLE,
  SPINNER,
  STATE_PANEL,
  TABLE_ROW,
  TOOLBAR,
  TOOLBAR_COUNT,
  TOOLBAR_LABEL,
  TOOLBAR_ROW,
} from '@/components/ui/page-shell'
import { RecordShell } from '@/components/admin/clients/shared/RecordShell'
import { useDialogShell } from '@/lib/hooks/use-dialog-shell'
import { formatDate } from '@/lib/contract/snapshot'
import { appUserLabel } from '@/lib/format/user-identity'
import { partnerBrandHref } from '@/lib/partner-brand/brand'
import { approvalFate, canPromote, MAP_ORIGIN, type ApprovalFate, type QueueItem, type RevisionContent, type RevisionStop } from '@/lib/routes/route-revisions'
import type { RevisionDetail } from '@/lib/services/route-revision-service'
import { RejectForm } from './RejectForm'
import { PromoteForm, type PromoteValues } from './PromoteForm'
import { RevisionMap } from './RevisionMap'
import { PlaceDetailsList, RouteGoodFor } from './PlaceDetails'
import { categoryLabel } from '@/lib/shared/poi-taxonomy'
import { EventBox } from '@/components/admin/review/EventBox'
import type { EventChoice } from '@/lib/tips/tips-gateway'
import { canApprovePackage, DEFAULT_EVENT_DECISION, type EventDecision } from '@/lib/tips/tips'

export interface PhotoVerdict {
  key: string
  status: 'clean' | 'flagged' | 'unchecked'
  categories: string[]
}

export type PhotoCheck = { state: 'loading' } | { state: 'failed' } | { state: 'done'; byKey: Record<string, PhotoVerdict> }

export interface RevisionReviewProps {
  item: QueueItem
  detail: RevisionDetail
  photoCheck: PhotoCheck
  busy: boolean
  notice: string | null
  onApprove: (choices: EventChoice[]) => void
  onReject: (reason: string) => void
  onPromote: (annotationId: string, values: PromoteValues) => void
}

const CHANGE_CLASS: Record<string, string> = {
  added: 'bg-green-100 text-green-800',
  removed: 'bg-red-100 text-red-800',
  edited: 'bg-amber-100 text-amber-900',
  moved: 'bg-blue-100 text-blue-800',
  same: 'bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300',
}

/**
 * The author publishes for a partner (#1261, BR-B2B-073 item 7.b): a badge in the drawing of the
 * signal badge, in blue. No filter and no priority: the review is the same (BR-ROTA-006 item 3).
 */
function PartnerBadge() {
  const t = useTranslations('Pages.RouteReview')
  return <span className="rounded bg-blue-100 px-1 text-[10px] font-bold text-blue-900">{t('partner.badge')}</span>
}

/** Before "Virar POI" of a partner author: the POI goes out with "Contado por @parceiro" (BR-B2B-073 item 8). */
function ToldByNotice({ handle }: { handle: string }) {
  const t = useTranslations('Pages.RouteReview')
  return (
    <p className="flex items-center gap-2 rounded-md bg-blue-50 px-2 py-1.5 text-xs text-blue-900">
      <MessageCircle size={14} aria-hidden /> {t('partner.told_by', { handle })}
    </p>
  )
}

function PhotoBadge({ verdict, check }: { verdict?: PhotoVerdict; check: PhotoCheck }) {
  const t = useTranslations('Pages.RouteReview')
  if (check.state === 'loading') return <span className="text-[10px] text-gray-500 dark:text-gray-400">{t('photo_checking')}</span>
  if (check.state === 'failed' || !verdict || verdict.status === 'unchecked') {
    return <span className="text-[10px] text-gray-600 dark:text-gray-400">{t('photo_unchecked')}</span>
  }
  if (verdict.status === 'flagged') {
    return (
      <span className="rounded bg-red-100 px-1 text-[10px] font-bold text-red-800">
        {t('photo_flagged', { categories: verdict.categories.join(', ') || '?' })}
      </span>
    )
  }
  return <span className="text-[10px] text-green-800 dark:text-green-400">{t('photo_clean')}</span>
}

const FATE_CLASS: Record<Exclude<ApprovalFate, 'tuggi_poi'>, string> = {
  creates_poi: CHANGE_CLASS.added,
  creates_place: CHANGE_CLASS.added,
  links: CHANGE_CLASS.moved,
  keeps: CHANGE_CLASS.same,
  none: CHANGE_CLASS.same,
}

/** What the approval does with an annotation stop, in one tag (#1417, BR-ROTA-009 item 1 and 1.e). */
function FateTag({ fate, stop }: { fate: ApprovalFate; stop: RevisionStop }) {
  const t = useTranslations('Pages.RouteReview.on_approval')
  if (fate === 'tuggi_poi') return null
  const key = fate === 'none' ? (stop.point_type === 'establishment' ? 'none_place' : 'none_poi') : fate
  return <span className={`rounded px-1.5 text-[10px] font-bold ${FATE_CLASS[fate]}`}>{t(key)}</span>
}

/** "Atração" or "Estabelecimento · Café" of an annotation stop; an unknown value shows as stored. */
function PointTypeTag({ stop }: { stop: RevisionStop }) {
  const t = useTranslations('Pages.RouteReview')
  if (!stop.point_type) return null
  const type = t(`point_types.${stop.point_type}`)
  const est = stop.establishment_type
  const estLabel = est && t.has(`establishment_types.${est}`) ? t(`establishment_types.${est}`) : est
  return <span className="text-[10px] font-semibold text-gray-600 dark:text-gray-400">{estLabel ? `${type} · ${estLabel}` : type}</span>
}

/** "A pé · 1,8 km · 25 min" of a version that carries the measures of its line. */
function RouteMeasure({ revision }: { revision: RevisionContent }) {
  const t = useTranslations('Pages.RouteReview')
  const editor = useTranslations('CustomRoutes.editor')
  const format = useFormatter()
  const mode = revision.travel_mode
  const parts: string[] = []
  if (mode) parts.push(editor.has(`travel_mode_${mode}`) ? editor(`travel_mode_${mode}`) : mode)
  if (typeof revision.distance_m === 'number') parts.push(t('measure_km', { km: format.number(revision.distance_m / 1000, { maximumFractionDigits: 1 }) }))
  if (typeof revision.duration_s === 'number') parts.push(t('measure_min', { minutes: Math.max(1, Math.round(revision.duration_s / 60)) }))
  if (parts.length === 0) return null
  return <p className="mb-2 text-xs text-gray-600 dark:text-gray-400">{parts.join(' · ')}</p>
}

/** One version under review, without fetching: what the curator reads and the two decisions. */
export function RevisionReview({ item, detail, photoCheck, busy, notice, onApprove, onReject, onPromote }: RevisionReviewProps) {
  const t = useTranslations('Pages.RouteReview')
  const [promoting, setPromoting] = useState<string | null>(null)
  // BR-ROTA-006 item 2.i: the curator checks an event stop as an event tip (BR-EVENTO-010 items 2.d and 4.a)
  const events = detail.events ?? []
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set())
  const [decisions, setDecisions] = useState<Record<string, EventDecision>>(() =>
    Object.fromEntries(events.flatMap((e) => (e.event ? [[e.id, e.event.decision]] : []))),
  )
  const toggleChecked = (id: string) =>
    setChecked((prev) => {
      const next = new Set(prev)
      if (!next.delete(id)) next.add(id)
      return next
    })
  const choices: EventChoice[] = events.filter((e) => e.event).map((e) => ({ itemRef: e.id, ...(decisions[e.id] ?? DEFAULT_EVENT_DECISION) }))
  const ready = canApprovePackage(events, checked)
  const tEvents = useTranslations('Pages.RouteReview.events')
  const format = useFormatter()
  const { revision, diff } = detail
  const partner = item.author_partner ?? null
  const changeOf = new Map(diff.stops.map((s) => [`${s.kind}:${s.ref}`, s.change]))
  const removed = diff.stops.filter((s) => s.change === 'removed')
  const isMap = revision.origin === MAP_ORIGIN
  const fates = revision.stops.map((s) => approvalFate(s, detail.promoted[s.ref]))
  const bornPois = fates.filter((f) => f === 'creates_poi').length
  const bornPlaces = fates.filter((f) => f === 'creates_place').length
  const hasAnnotations = revision.stops.some((s) => s.kind === 'annotation')
  const cover = revision.cover_photo_key

  return (
    <div className="space-y-6">
      {/* The name is the title of the drawer (RecordShell); the header keeps who, which version, when. */}
      <header className={SECTION_CARD}>
        <p className="text-xs text-gray-600 dark:text-gray-400">
          {appUserLabel({ nickname: item.author_nickname, user_id: item.author_user_id })}
          {partner && (
            <>
              {' '}
              <PartnerBadge /> ·{' '}
              <Link href={partnerBrandHref(partner.client_id)} className="text-tuggi-blue underline underline-offset-2">
                {partner.name ?? t('partner.no_name')}
              </Link>
            </>
          )}{' '}
          ·{' '}
          {item.live_revision_no ? t('edit_of', { no: item.live_revision_no }) : t('first_submission')} ·{' '}
          {t('version', { no: revision.revision_no })} · {formatDate(revision.submitted_at)}
          {isMap && (
            <>
              {' '}· <span className="rounded bg-blue-100 px-1 text-[10px] font-bold text-blue-900">{t('origin.map')}</span>
            </>
          )}
        </p>
        {isMap && (
          <p className="mt-2 flex items-start gap-2 rounded-md bg-gray-50 px-3 py-2 text-xs text-gray-700 dark:bg-gray-800 dark:text-gray-300">
            <Info size={14} className="mt-0.5 shrink-0" aria-hidden /> {t('origin.map_note')}
          </p>
        )}
        {partner && (
          <p className="mt-2 flex items-start gap-2 rounded-md bg-blue-50 px-3 py-2 text-xs text-blue-900">
            <Info size={14} className="mt-0.5 shrink-0" aria-hidden /> {t('partner.what_changes')}
          </p>
        )}
        {revision.description ? (
          <p className="mt-2 whitespace-pre-line text-sm text-gray-800 dark:text-gray-200">{revision.description}</p>
        ) : (
          <p className="mt-2 text-sm italic text-gray-500 dark:text-gray-400">{t('no_description')}</p>
        )}
        <p className="mt-2 text-xs text-gray-600 dark:text-gray-400">
          <span className="font-semibold">{t('where')}</span>{' '}
          {[revision.city, revision.region, revision.country].filter(Boolean).join(', ') || t('where_none')}
        </p>
        <RouteGoodFor values={revision.good_for} />
        {cover && (
          <figure className="mt-3 w-40">
            {detail.photoUrls[cover] ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={detail.photoUrls[cover]} alt={t('cover_alt')} className="h-28 w-40 rounded object-cover" />
            ) : (
              <div className="flex h-28 w-40 items-center justify-center rounded bg-gray-100 text-[10px] text-gray-500 dark:bg-gray-800 dark:text-gray-400">{t('photo_unavailable')}</div>
            )}
            <figcaption className="text-[10px] text-gray-600 dark:text-gray-400">
              {t('cover_title')} · <PhotoBadge verdict={photoCheck.state === 'done' ? photoCheck.byKey[cover] : undefined} check={photoCheck} />
            </figcaption>
          </figure>
        )}
        {(revision.filter_flag_reason || item.report_count > 0) && (
          <p className="mt-2 flex flex-wrap gap-2 text-xs">
            {revision.filter_flag_reason && (
              <span className="rounded bg-red-100 px-2 py-0.5 font-bold text-red-800">{t('signal_text', { category: revision.filter_flag_reason })}</span>
            )}
            {item.report_count > 0 && <span className="rounded bg-amber-100 px-2 py-0.5 font-bold text-amber-900">{t('reports', { count: item.report_count })}</span>}
          </p>
        )}
        <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">{t('filter_note')}</p>
      </header>

      <section aria-labelledby="rr-map" className={SECTION_CARD}>
        <h3 id="rr-map" className={SECTION_TITLE}>{t('map_title')}</h3>
        <RouteMeasure revision={revision} />
        <RevisionMap line={detail.line} segments={revision.uncovered_segments} stops={revision.stops} routed={isMap} />
      </section>

      <section aria-labelledby="rr-diff" className={SECTION_CARD}>
        <h3 id="rr-diff" className={SECTION_TITLE}>{t('diff_title')}</h3>
        {diff.first ? (
          <p className="text-sm text-gray-600 dark:text-gray-400">{t('diff_first')}</p>
        ) : (
          <div className="space-y-2">
            {diff.fields.length === 0 && <p className="text-sm text-gray-600 dark:text-gray-400">{t('diff_none')}</p>}
            {diff.fields.length > 0 && (
              <table className="w-full table-fixed text-sm">
                <thead className="text-left text-xs text-gray-500 dark:text-gray-400">
                  <tr><th className="w-28 py-1">{t('field')}</th><th className="py-1">{t('before')}</th><th className="py-1">{t('after')}</th></tr>
                </thead>
                <tbody className="divide-y divide-gray-100 dark:divide-gray-800 align-top">
                  {diff.fields.map((f) => (
                    <tr key={f.field}>
                      <td className="py-1 font-semibold text-gray-700 dark:text-gray-300">{t(`fields.${f.field}`)}</td>
                      <td className="whitespace-pre-line py-1 text-red-800 dark:text-red-300 line-through decoration-red-300">{f.before ?? t('empty_value')}</td>
                      <td className="whitespace-pre-line py-1 text-green-900 dark:text-green-300">{f.after ?? t('empty_value')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {diff.lineChanged && <p className="text-sm font-semibold text-amber-900 dark:text-amber-300">{t('line_changed')}</p>}
          </div>
        )}
      </section>

      <section aria-labelledby="rr-stops" className={SECTION_CARD}>
        <h3 id="rr-stops" className={SECTION_TITLE}>{t('stops_title')}</h3>
        {hasAnnotations && (
          <p className="mb-2 text-xs font-semibold text-gray-700 dark:text-gray-300">{t('on_approval.summary', { pois: bornPois, places: bornPlaces })}</p>
        )}
        <ol className="divide-y divide-gray-100 dark:divide-gray-800">
          {revision.stops.map((s, i) => {
            const change = changeOf.get(`${s.kind}:${s.ref}`) ?? 'same'
            const promotedId = detail.promoted[s.ref]
            const fate = fates[i]
            const establishment = s.point_type === 'establishment'
            return (
              <li key={`${s.kind}:${s.ref}`} className="p-3">
                <div className="flex items-start gap-2">
                  <span className="w-6 shrink-0 text-right text-xs font-bold tabular-nums text-gray-500 dark:text-gray-400">{i + 1}</span>
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400">{s.kind === 'annotation' ? (isMap ? t('own_point') : t('annotation')) : t('story')}</span>
                      <span className="font-semibold text-gray-900 dark:text-white">{s.title ?? t('no_text')}</span>
                      <PointTypeTag stop={s} />
                      {/* An attraction already promoted says so where "Virar POI" would be. */}
                      {!(fate === 'keeps' && !establishment) && <FateTag fate={fate} stop={s} />}
                      {!diff.first && change !== 'same' && <span className={`rounded px-1.5 text-[10px] font-bold ${CHANGE_CLASS[change]}`}>{t(`changes.${change}`)}</span>}
                      {s.description_ai_assisted && <span className={`rounded px-1.5 text-[10px] font-bold ${CHANGE_CLASS.same}`}>{t('ai_assisted')}</span>}
                    </p>
                    {/* #1495, BR-ROTA-009 item 7: on a POI stop the text, categories and photos are the creator's */}
                    {s.kind === 'poi' && (s.description || s.categories.length > 0 || s.photo_keys.length > 0) && (
                      <p className="mt-1 text-[10px] font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400">{t('creator_content')}</p>
                    )}
                    {s.description && <p className="mt-1 whitespace-pre-line text-sm text-gray-700 dark:text-gray-300">{s.description}</p>}
                    {s.categories.length > 0 && (
                      <p className="mt-1 flex flex-wrap items-center gap-1 text-xs text-gray-700 dark:text-gray-300">
                        {t('creator_categories')}
                        {s.categories.map((c) => (
                          <span key={c} title={c} className="rounded bg-gray-100 px-1.5 text-[11px] text-gray-800 dark:bg-gray-800 dark:text-gray-200">{categoryLabel(c)}</span>
                        ))}
                      </p>
                    )}
                    <PlaceDetailsList details={s.place_details} stop={i + 1} />
                    {s.photo_keys.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-2">
                        {s.photo_keys.map((key, n) => (
                          <figure key={key} className="w-28">
                            {detail.photoUrls[key] ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img src={detail.photoUrls[key]} alt={t('photo_alt', { stop: i + 1, n: n + 1 })} className="h-28 w-28 rounded object-cover" />
                            ) : (
                              <div className="flex h-28 w-28 items-center justify-center rounded bg-gray-100 dark:bg-gray-800 text-[10px] text-gray-500 dark:text-gray-400">{t('photo_unavailable')}</div>
                            )}
                            <figcaption><PhotoBadge verdict={photoCheck.state === 'done' ? photoCheck.byKey[key] : undefined} check={photoCheck} /></figcaption>
                          </figure>
                        ))}
                      </div>
                    )}
                    {s.kind === 'poi' && (s.description || s.categories.length > 0 || s.photo_keys.length > 0) && (
                      <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">{t('creator_to_queue')}</p>
                    )}
                    {/* An establishment becomes a place at the approval, never a POI by hand (BR-ROTA-009 item 1.e). */}
                    {s.kind === 'annotation' && !establishment && (
                      <div className="mt-2">
                        {promotedId ? (
                          <span className="text-xs font-semibold text-green-800 dark:text-green-400">{t('promote.already')}</span>
                        ) : !canPromote(s) ? (
                          <span className="text-xs text-gray-500 dark:text-gray-400">{t('promote.cannot')}</span>
                        ) : promoting === s.ref ? (
                          <PromoteForm
                            formId={s.ref}
                            initial={{ name: s.title ?? '', description: s.description ?? s.title ?? '' }}
                            nearby={detail.nearby[s.ref] ?? []}
                            photoKeys={s.photo_keys}
                            photoUrls={detail.photoUrls}
                            notice={partner?.handle ? <ToldByNotice handle={partner.handle} /> : null}
                            busy={busy}
                            onCancel={() => setPromoting(null)}
                            onSubmit={(values) => onPromote(s.ref, values)}
                          />
                        ) : (
                          <Button type="button" variant="outline" size="sm" onClick={() => setPromoting(s.ref)} disabled={busy}>
                            {t('promote.open')}
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </li>
            )
          })}
          {removed.map((s) => (
            <li key={`removed:${s.kind}:${s.ref}`} className="flex gap-2 p-3 text-sm text-gray-500 dark:text-gray-400">
              <span className="w-6" />
              <span className={`rounded px-1.5 text-[10px] font-bold ${CHANGE_CLASS.removed}`}>{t('changes.removed')}</span>
              <span className="line-through">{s.title ?? t('no_text')}</span>
            </li>
          ))}
        </ol>
      </section>

      {/* BR-ROTA-004 item 3.b: the end the author asked for, with or without event stops */}
      {detail.authorValidUntil && (
        <p className={cn(SECTION_CARD, 'text-xs font-semibold text-gray-700 dark:text-gray-300')}>
          {tEvents('author_end', { when: format.dateTime(new Date(detail.authorValidUntil), { dateStyle: 'medium', timeStyle: 'short' }) })}
        </p>
      )}

      {events.length > 0 && (
        <section aria-labelledby="rr-events" className={SECTION_CARD}>
          <h3 id="rr-events" className={SECTION_TITLE}>{tEvents('title')}</h3>
          <p className="mb-2 text-xs text-gray-600 dark:text-gray-400">{tEvents('hint')}</p>
          <ul className="divide-y divide-gray-100 dark:divide-gray-800">
            {events.map((tip) => (
              <li key={tip.id} className="p-3">
                <p className="text-sm font-semibold text-gray-900 dark:text-white">{tip.name ?? t('no_text')}</p>
                {tip.text && <p className="mt-1 whitespace-pre-line text-sm text-gray-700 dark:text-gray-300">{tip.text}</p>}
                {tip.event && (
                  <EventBox
                    tip={tip}
                    event={tip.event}
                    checked={checked.has(tip.id)}
                    onCheck={() => toggleChecked(tip.id)}
                    decision={decisions[tip.id] ?? DEFAULT_EVENT_DECISION}
                    onDecide={(d) => setDecisions((prev) => ({ ...prev, [tip.id]: d }))}
                  />
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {notice && (
        <p role="status" className={cn(CARD, 'px-4 py-3 text-sm text-gray-800 dark:text-gray-200')}>{notice}</p>
      )}

      <section aria-labelledby="rr-decision" className={cn(SECTION_CARD, 'grid gap-4 lg:grid-cols-2')}>
        <h3 id="rr-decision" className="sr-only">{t('decision')}</h3>
        <div>
          <button type="button" onClick={() => onApprove(choices)} disabled={busy || !ready} className={SAVE_ACTION}>
            <CheckCircle className="h-4 w-4" aria-hidden="true" /> {busy ? t('approving') : t('approve')}
          </button>
          {!ready && <p className="mt-2 text-xs text-amber-900 dark:text-amber-300">{tEvents('check_first')}</p>}
        </div>
        <RejectForm busy={busy} onReject={onReject} />
      </section>
    </div>
  )
}

type ErrorKey = 'already_decided' | 'route_removed' | 'revision_not_found' | 'not_available' | 'events_unavailable' | 'reason_required' | 'reason_too_long' | 'generic'
const KNOWN_ERRORS: ErrorKey[] = ['already_decided', 'route_removed', 'revision_not_found', 'not_available', 'events_unavailable', 'reason_required', 'reason_too_long']
const errorKey = (code: unknown): ErrorKey => (KNOWN_ERRORS as unknown[]).includes(code) ? (code as ErrorKey) : 'generic'

export function RouteReviewPageContent() {
  const t = useTranslations('Pages.RouteReview')
  const activation = useTranslations('Pages.CreatorActivation')
  const [items, setItems] = useState<QueueItem[]>([])
  const [loading, setLoading] = useState(true)
  const [listError, setListError] = useState<ErrorKey | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [detail, setDetail] = useState<RevisionDetail | null>(null)
  const [detailError, setDetailError] = useState<ErrorKey | null>(null)
  const [photoCheck, setPhotoCheck] = useState<PhotoCheck>({ state: 'loading' })
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const loadQueue = useCallback(async () => {
    setLoading(true)
    setListError(null)
    try {
      const res = await fetch('/api/route-revisions')
      const body = await res.json().catch(() => ({}))
      if (!res.ok) setListError(errorKey(body.error))
      else setItems(body.items ?? [])
    } catch {
      setListError('generic')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void loadQueue() }, [loadQueue])

  const open = useCallback(async (revisionId: string) => {
    setSelected(revisionId)
    setDetail(null)
    setDetailError(null)
    setNotice(null)
    setPhotoCheck({ state: 'loading' })
    const res = await fetch(`/api/route-revisions/${revisionId}`).catch(() => null)
    const body = res ? await res.json().catch(() => ({})) : {}
    if (!res?.ok) {
      setDetailError(errorKey(body.error))
      return
    }
    setDetail(body as RevisionDetail)
    const check = await fetch(`/api/route-revisions/${revisionId}/photo-check`, { method: 'POST' }).catch(() => null)
    const verdicts = check?.ok ? await check.json().catch(() => null) : null
    if (!verdicts?.photos) setPhotoCheck({ state: 'failed' })
    else setPhotoCheck({ state: 'done', byKey: Object.fromEntries((verdicts.photos as PhotoVerdict[]).map((p) => [p.key, p])) })
  }, [])

  const decide = async (path: 'approve' | 'reject', body?: unknown) => {
    if (!selected) return
    setBusy(true)
    setNotice(null)
    try {
      const res = await fetch(`/api/route-revisions/${selected}/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      })
      const out = await res.json().catch(() => ({}))
      if (!res.ok) {
        // BR-ROTA-013: the database refused the approval (TGA09); the text lives with the activation screen
        setNotice(out.error === 'not_link_only' ? activation('error.not_link_only') : t(`errors.${errorKey(out.error)}`))
        return
      }
      if (path === 'reject') setNotice(t('rejected'))
      else if (out.translation === 'failed') setNotice(t('approved_translation_failed', { status: out.translation_status ?? 0 }))
      else setNotice(t('approved'))
      setItems((prev) => prev.filter((i) => i.revision_id !== selected))
      setSelected(null)
      setDetail(null)
    } finally {
      setBusy(false)
    }
  }

  const promote = async (annotationId: string, values: PromoteValues) => {
    if (!selected) return
    setBusy(true)
    setNotice(null)
    try {
      const res = await fetch(`/api/route-revisions/${selected}/promote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ annotationId, ...values, state: values.state || null }),
      })
      const out = await res.json().catch(() => ({}))
      if (!res.ok) {
        setNotice(t(`errors.${errorKey(out.error)}`))
        return
      }
      setNotice(out.photo === 'failed' ? t('promote.done_photo_failed') : t('promote.done'))
      setDetail((d) => (d ? { ...d, promoted: { ...d.promoted, [annotationId]: out.attraction_id } } : d))
    } finally {
      setBusy(false)
    }
  }

  const item = items.find((i) => i.revision_id === selected) ?? null
  const close = () => {
    setSelected(null)
    setDetail(null)
    setDetailError(null)
  }

  return (
    <div className={PAGE}>
      {/* A div, not a main: the layout of the admin group already has the page's main. */}
      <div className={PAGE_COLUMN}>
        <div className={TOOLBAR}>
          <div className={TOOLBAR_ROW}>
            <div className="flex flex-wrap items-center gap-x-8 gap-y-3 pl-2">
              <div className="flex items-center gap-3">
                <div className={ICON_BOX}>
                  <Inbox className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />
                </div>
                <div className="flex flex-col">
                  <h1 className={TOOLBAR_LABEL}>{t('title')}</h1>
                  {/* A queue: the total is what waits for a decision (padrao-paginas-cms 1.1, line 7). */}
                  <span className={TOOLBAR_COUNT}>{loading || listError ? ' ' : items.length}</span>
                </div>
              </div>
              <div className="hidden h-8 w-px bg-gray-200 dark:bg-gray-800 lg:block" aria-hidden="true" />
              <p className="max-w-md text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">{t('subtitle')}</p>
            </div>
          </div>
        </div>

        {notice && !selected && (
          <p role="status" className={cn(CARD, 'mb-6 px-4 py-3 text-sm text-gray-800 dark:text-gray-200')}>{notice}</p>
        )}

        {loading ? (
          <div role="status" className={`${STATE_PANEL} flex flex-col items-center`}>
            <div className={SPINNER} />
            <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500 dark:text-gray-400">{t('loading')}</p>
          </div>
        ) : listError ? (
          <div role="alert" className={ERROR_PANEL}>
            <p className="text-sm text-red-800 dark:text-red-300">{t(`errors.${listError}`)}</p>
            <button type="button" onClick={() => void loadQueue()} className={cn(SECONDARY_ACTION, 'mt-4 inline-flex items-center gap-2')}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              {t('retry')}
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className={STATE_PANEL}>
            <div className="mb-4 inline-flex rounded-2xl bg-gray-100 dark:bg-gray-800 p-4 dark:bg-gray-800">
              <Inbox className="h-8 w-8 text-gray-500 dark:text-gray-400" aria-hidden="true" />
            </div>
            <p className="text-gray-500 dark:text-gray-400">{t('empty')}</p>
          </div>
        ) : (
          <section className={`${PANEL} overflow-hidden`}>
            <DenseTableScroller>
              <table className="w-full border-collapse">
                <caption className="sr-only">{t('title')}</caption>
                <thead>
                  <tr>
                    <th scope="col" className={cn(HEAD_SOLO, 'left-0 z-20')}>{t('headers.route')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('headers.author')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('headers.version')}</th>
                    <th scope="col" className={HEAD_SOLO_NUM}>{t('headers.submitted')}</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((i) => (
                    <tr
                      key={i.revision_id}
                      onClick={() => void open(i.revision_id)}
                      aria-selected={selected === i.revision_id}
                      className={cn(TABLE_ROW, 'cursor-pointer', selected === i.revision_id && 'bg-tuggi-blue/5')}
                    >
                      <th scope="row" className={cn(ROW_HEAD, 'max-w-[240px] whitespace-normal sm:max-w-none')}>
                        <button
                          type="button"
                          className="text-left text-sm font-bold text-gray-900 dark:text-white hover:text-tuggi-blue dark:text-white"
                          onClick={(e) => {
                            e.stopPropagation()
                            void open(i.revision_id)
                          }}
                        >
                          {i.name}
                        </button>
                        {(i.filter_flag_reason || i.report_count > 0) && (
                          <span className="ml-2 rounded bg-red-100 px-1 text-[10px] font-bold text-red-800">{t('has_signal')}</span>
                        )}
                      </th>
                      <td className={CELL}>
                        {appUserLabel({ nickname: i.author_nickname, user_id: i.author_user_id })}
                        {i.author_partner && <> <PartnerBadge /></>}
                      </td>
                      <td className={CELL}>{i.live_revision_no ? t('edit_of', { no: i.live_revision_no }) : t('first_submission')}</td>
                      <td className={cn(CELL, 'whitespace-nowrap text-right text-xs', DIM)}>{formatDate(i.submitted_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DenseTableScroller>
          </section>
        )}
      </div>

      {selected && (
        <ReviewDrawer title={detail?.revision.name ?? item?.name ?? t('title')} onClose={close}>
          {detailError ? (
            <div role="alert" className={ERROR_PANEL}>
              <p className="text-sm text-red-800 dark:text-red-300">{t(`errors.${detailError}`)}</p>
              <button type="button" onClick={() => void open(selected)} className={cn(SECONDARY_ACTION, 'mt-4 inline-flex items-center gap-2')}>
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                {t('retry')}
              </button>
            </div>
          ) : !detail || !item ? (
            <div role="status" className="flex items-center justify-center py-24">
              <div className={SPINNER} />
              <span className="sr-only">{t('loading')}</span>
            </div>
          ) : (
            <RevisionReview
              item={item}
              detail={detail}
              photoCheck={photoCheck}
              busy={busy}
              notice={notice}
              onApprove={(choices) => void decide('approve', choices.length > 0 ? { decisions: choices } : undefined)}
              onReject={(reason) => void decide('reject', { reason })}
              onPromote={(id, values) => void promote(id, values)}
            />
          )}
        </ReviewDrawer>
      )}
    </div>
  )
}

/** The record of one version, a drawer over the queue (padrao-paginas-cms §2): Esc, focus, no scroll behind. */
export function ReviewDrawer({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const tActions = useTranslations('Common.actions')
  const closeRef = useDialogShell(true, onClose) as RefObject<HTMLButtonElement | null>
  return (
    <div
      className={DRAWER_OVERLAY}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <RecordShell
        role="dialog"
        aria-modal="true"
        aria-labelledby="rr-title"
        className={DRAWER_PANEL}
        icon={<Inbox className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />}
        title={title}
        titleId="rr-title"
        closeLabel={tActions('back')}
        onClose={onClose}
        closeRef={closeRef}
      >
        <main className="flex-1 overflow-y-auto p-4 lg:p-8">{children}</main>
      </RecordShell>
    </div>
  )
}
