'use client'

/**
 * /admin/poi-suggestions (#1336, epic #1322 phase 2b): the queue of suggestions for a POI that
 * already exists. Spec `docs/design/spec-sugerir-melhoria-poi-2026-11.md` §3, mockups c01 and c02.
 *
 * BR-ROTA-010 item 3: every suggestion is decided by a person, who sees the before and the after,
 * the @ of the author and the language of the text, and approves, or refuses with the reason the
 * author reads (up to 1,000). Item 4: approved, a text replaces the current one (corrected first
 * when needed, BR-ROTA-009 item 2), a photo enters the POI, the attributes replace the keys they
 * brought. The queue never shows points, level or ranking (BR-ROTA-011, phase 3c).
 *
 * The frame is a full-width queue (padrao-paginas-cms 1.1, line 7): the total of the bar is what
 * waits, one chip filter by kind in the URL (`?kind=`), oldest first, one card per suggestion with
 * its decision. A decided card leaves after the server answered, and the queue is read again so the
 * "live" side of another suggestion for the same POI is the text on the air now.
 *
 * #1495 (BR-ROTA-010 items 2.d, 4.d and 10): a suggestion can come from a route (the creator's
 * content on a POI stop of an approved version), shown with the route's name. Not promoting it closes
 * it without a reason and without a push ("Não promover", item 10.c). A category suggestion shows
 * the POI's category now and the 1 to 3 suggested; the curator approves one, which replaces it.
 *
 * #1496 (BR-ROTA-010 items 2.e and 11): the author who discovered a place edits it from the list of
 * places of the portal. Each changed field is one suggestion, and the suggestions of one edit
 * (`edit_id`) are shown together as one submission. A name suggestion shows the name now against the
 * proposed one, in a field the curator may correct (1 to 60). Refused, it takes a reason like the app's.
 */

import { Suspense, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { MessageSquarePlus } from 'lucide-react'
import { useLocale, useTranslations } from 'next-intl'
import { cn } from '@/lib/utils'
import { CharCount } from '@/components/ui/CharCount'
import { FilterChip } from '@/components/ui/dense-table'
import {
  CARD,
  ERROR_PANEL,
  FIELD_HINT,
  FIELD_INPUT,
  FIELD_LABEL,
  ICON_BOX,
  PAGE,
  PAGE_COLUMN,
  SAVE_ACTION,
  SECONDARY_ACTION,
  SPINNER,
  STATE_PANEL,
  STATUS_PILL,
  TAG,
  TOOLBAR,
  TOOLBAR_COUNT,
  TOOLBAR_LABEL,
  TOOLBAR_ROW,
} from '@/components/ui/page-shell'
import { Side } from '@/components/admin/review/Side'
import { RejectForm } from '@/components/admin/route-review/RejectForm'
import { usePlaceDetailLabels } from '@/components/admin/route-review/PlaceDetails'
import { useCmsUser } from '@/lib/hooks/useCmsUser'
import type { PlaceDetailValue } from '@/lib/routes/route-revisions'
import { categoryLabel } from '@/lib/shared/poi-taxonomy'
import {
  KIND_FILTERS,
  SUGGESTION_TEXT_MAX,
  attributeChanges,
  SUGGESTION_NAME_MAX,
  closesWithoutReason,
  correctionMax,
  countByFilter,
  groupByEdit,
  isFromPlacesList,
  kindOfFilter,
  parseCorrectedText,
  parseKindFilter,
  type KindFilter,
  type QueueItem,
} from '@/lib/poi-suggestions/poi-suggestions'

export type Decision =
  | { decision: 'approved'; text: string | null; category: string | null }
  | { decision: 'rejected'; reason: string }
  /** A route suggestion not promoted (#1495, BR-ROTA-010 item 10.c): no reason, no push. */
  | { decision: 'closed' }

/** The state of one card while it decides; an error keeps the card, with the words of the failure. */
export type CardState = { busy: boolean; error: string | null }

export interface PoiSuggestionsViewProps {
  items: QueueItem[]
  loading: boolean
  /** The queue could not be read; `null` when it was. */
  error: string | null
  notice: string | null
  filter: KindFilter
  cards: Record<string, CardState>
  onFilter: (filter: KindFilter) => void
  onDecide: (item: QueueItem, decision: Decision) => void
  onRetry: () => void
}

const KIND_LABEL = { name: 'kinds.name', text: 'kinds.text', photo: 'kinds.photo', attributes: 'kinds.facts', category: 'kinds.category' } as const

/** The name of a language code (`pt-br`) in the curator's language; the code when the browser has none. */
function useLanguageName(): (code: string | null) => string {
  const locale = useLocale()
  return useMemo(() => {
    let names: Intl.DisplayNames | null = null
    try {
      names = new Intl.DisplayNames([locale], { type: 'language' })
    } catch {
      names = null
    }
    return (code) => {
      if (!code) return ''
      const [lang, region] = code.split('-')
      try {
        return names?.of(region ? `${lang}-${region.toUpperCase()}` : lang) ?? code
      } catch {
        return code
      }
    }
  }, [locale])
}

function useSentAt(): (iso: string) => string {
  const locale = useLocale()
  return useMemo(() => {
    const format = new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
    return (iso) => {
      const date = new Date(iso)
      return Number.isNaN(date.getTime()) ? iso : format.format(date)
    }
  }, [locale])
}

/** The queue, without fetching or routing: what the component tests mount. */
export function PoiSuggestionsView({ items, loading, error, notice, filter, cards, onFilter, onDecide, onRetry }: PoiSuggestionsViewProps) {
  const t = useTranslations('Pages.PoiSuggestions')
  const rr = useTranslations('Pages.RouteReview')
  const counts = countByFilter(items)
  const kind = kindOfFilter(filter)
  const shown = kind ? items.filter((i) => i.kind === kind) : items

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {KIND_FILTERS.map((f) => (
          <FilterChip key={f} active={filter === f} count={loading || error ? undefined : counts[f]} onClick={() => onFilter(f)}>
            {f === 'all' ? t('filter_all') : t(`kinds.${f}`)}
          </FilterChip>
        ))}
        <span className="ml-auto text-xs text-gray-500 dark:text-gray-400">{t('oldest_first')}</span>
      </div>

      {notice && (
        <p
          role="status"
          className="mb-4 rounded-xl border border-green-200 bg-green-50 p-3 text-sm text-green-800 dark:border-green-800 dark:bg-green-900/20 dark:text-green-300"
        >
          {notice}
        </p>
      )}

      {error ? (
        <div role="alert" className={ERROR_PANEL}>
          <p className="text-sm text-red-800 dark:text-red-300">{error}</p>
          <button type="button" onClick={onRetry} className={cn(SECONDARY_ACTION, 'mt-4')}>
            {rr('retry')}
          </button>
        </div>
      ) : loading ? (
        <div role="status" className={`${STATE_PANEL} flex flex-col items-center`}>
          <div className={SPINNER} />
          <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500">{rr('loading')}</p>
        </div>
      ) : shown.length === 0 ? (
        <div className={STATE_PANEL}>
          <div className="mb-4 inline-flex rounded-2xl bg-gray-100 p-4 dark:bg-gray-800">
            <MessageSquarePlus className="h-8 w-8 text-gray-500 dark:text-gray-400" aria-hidden="true" />
          </div>
          <p className="text-gray-600 dark:text-gray-300">{t('empty')}</p>
          <Link href="/admin/route-review" className={cn(SECONDARY_ACTION, 'mt-4 inline-block')}>
            {t('to_route_review')}
          </Link>
        </div>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-4 p-0">
          {groupByEdit(shown).map((group) => {
            const card = (item: QueueItem) => (
              <SuggestionCard key={item.suggestion_id} item={item} state={cards[item.suggestion_id] ?? { busy: false, error: null }} onDecide={onDecide} />
            )
            if (!group.editId || group.items.length < 2) return group.items.map(card)
            // BR-ROTA-010 items 4.d and 11.c (#1496): one edit of the portal is one submission.
            return (
              <li key={group.key} data-edit={group.editId} className="border-l-2 border-tuggi-blue/40 pl-3">
                <p className="mb-2 text-xs font-semibold text-gray-600 dark:text-gray-400">
                  {t('edit_group', { handle: group.items[0].author_nickname ?? '—', count: group.items.length })}
                </p>
                <ul className="m-0 flex list-none flex-col gap-4 p-0">{group.items.map(card)}</ul>
              </li>
            )
          })}
        </ul>
      )}
    </>
  )
}

function SuggestionCard({ item, state, onDecide }: { item: QueueItem; state: CardState; onDecide: (item: QueueItem, d: Decision) => void }) {
  const t = useTranslations('Pages.PoiSuggestions')
  const rr = useTranslations('Pages.RouteReview')
  const languageName = useLanguageName()
  const sentAt = useSentAt()
  const [refusing, setRefusing] = useState(false)
  const [correcting, setCorrecting] = useState(false)
  const [corrected, setCorrected] = useState(item.proposed_text ?? '')
  const suggestedCategories = item.categories ?? []
  // One suggested category is the choice already; two or three wait for the curator (item 4.d).
  const [category, setCategory] = useState<string | null>(suggestedCategories.length === 1 ? suggestedCategories[0] : null)
  const fromRoute = closesWithoutReason(item)
  // A name is always shown in its field: the curator approves it as sent or corrected (#1496, item 2.e).
  const isName = item.kind === 'name'
  const others = item.other_text_suggestion_ids ?? []
  const blocked = item.poi_block === 'partner' || item.poi_block === 'event'
  const place = [item.city, item.state].filter(Boolean).join(', ')
  const correction = parseCorrectedText(correcting || isName ? corrected : null, item.proposed_text, correctionMax(item.kind))

  return (
    <li id={`suggestion-${item.suggestion_id}`} data-suggestion={item.suggestion_id} className={cn(CARD, 'scroll-mt-6 p-5')}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <span className={TAG}>{t(KIND_LABEL[item.kind])}</span>
          <h2 className="min-w-0 text-base font-bold text-gray-900 dark:text-white">
            <Link href={`/pois/${item.attraction_id}`} target="_blank" rel="noopener" className="hover:underline">
              {item.poi_name ?? '—'}
            </Link>
          </h2>
          {place && <span className="text-sm text-gray-500 dark:text-gray-400">{place}</span>}
          {item.poi_block && <span className={cn(STATUS_PILL.base, STATUS_PILL.off)}>{t('offline_pill')}</span>}
          {fromRoute && <span className="text-sm font-semibold text-primary-800 dark:text-tuggi-blue">{item.route_name ? t('origin_route', { name: item.route_name }) : t('origin_route_gone')}</span>}
          {isFromPlacesList(item) && <span className="text-sm font-semibold text-primary-800 dark:text-tuggi-blue">{t('origin_places')}</span>}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span className="font-semibold text-gray-900 dark:text-white">@{item.author_nickname ?? '—'}</span>
          {item.author_partner && <span className="rounded bg-blue-100 px-1 text-[10px] font-bold text-blue-900">{rr('partner.badge')}</span>}
          <span className="text-gray-600 dark:text-gray-400">
            {t('headers.submitted')} {sentAt(item.created_at)}
          </span>
          {item.kind === 'text' && item.language && <span className={TAG}>{languageName(item.language)}</span>}
        </div>
      </div>

      {(others.length > 0 || item.poi_block) && (
        <div className="mb-3 space-y-1 text-sm">
          {others.length > 0 && (
            <p className="text-amber-900 dark:text-amber-300">
              {t('other_pending', { count: others.length })}{' '}
              <a href={`#suggestion-${others[0]}`} className="font-semibold underline">
                {t('see_other')}
              </a>
            </p>
          )}
          {item.poi_block === 'not_live' && <p className="text-gray-700 dark:text-gray-300">{t('poi_offline')}</p>}
          {blocked && <p className="text-red-800 dark:text-red-300">{t('poi_blocked')}</p>}
        </div>
      )}

      {item.kind === 'text' && (
        <TextSides item={item} correcting={correcting} corrected={corrected} onCorrected={setCorrected} busy={state.busy} />
      )}
      {isName && <NameSides item={item} value={corrected} onChange={setCorrected} busy={state.busy} />}
      {item.kind === 'photo' && <PhotoSides item={item} />}
      {item.kind === 'attributes' && <AttributeTable item={item} />}
      {item.kind === 'category' && <CategorySides item={item} chosen={category} onChoose={setCategory} busy={state.busy} />}

      {refusing ? (
        <div
          className="mt-4 max-w-2xl"
          onKeyDown={(e) => {
            if (e.key === 'Escape') setRefusing(false)
          }}
        >
          <RejectForm
            busy={state.busy}
            fieldId={`reason-${item.suggestion_id}`}
            labels={{ label: t('reject_label'), placeholder: t('reject_placeholder'), submit: t('reject_confirm'), reason_required: t('reason_required') }}
            onReject={(reason) => onDecide(item, { decision: 'rejected', reason })}
          />
          <p className={FIELD_HINT}>{t('reject_hint')}</p>
          <button
            type="button"
            disabled={state.busy}
            onClick={() => setRefusing(false)}
            className="mt-2 rounded-xl px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-800"
          >
            {t('cancel')}
          </button>
          {state.error && (
            <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-400">
              {state.error}
            </p>
          )}
        </div>
      ) : (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={state.busy || blocked || !correction.ok || (item.kind === 'category' && !category)}
            aria-busy={state.busy || undefined}
            onClick={() => correction.ok && onDecide(item, { decision: 'approved', text: correction.text, category: item.kind === 'category' ? category : null })}
            className={SAVE_ACTION}
          >
            {state.busy ? t('approving') : correcting ? t('approve_corrected') : t('approve')}
          </button>
          {fromRoute ? (
            <button
              type="button"
              disabled={state.busy}
              title={t('close_hint')}
              onClick={() => onDecide(item, { decision: 'closed' })}
              className={cn(SECONDARY_ACTION, 'disabled:opacity-50')}
            >
              {t('close')}
            </button>
          ) : (
            <button type="button" disabled={state.busy} onClick={() => setRefusing(true)} className={cn(SECONDARY_ACTION, 'disabled:opacity-50')}>
              {t('reject')}
            </button>
          )}
          {item.kind === 'text' && (
            <button
              type="button"
              disabled={state.busy}
              aria-pressed={correcting}
              onClick={() => {
                setCorrecting((c) => !c)
                setCorrected(item.proposed_text ?? '')
              }}
              className="rounded-xl px-3 py-2 text-sm font-semibold text-primary-800 hover:bg-tuggi-blue/5 disabled:opacity-50 dark:text-tuggi-blue"
            >
              {correcting ? t('cancel_correction') : t('correct')}
            </button>
          )}
          <EffectLine item={item} />
          {fromRoute && <p className="min-w-0 max-w-xl text-[11px] leading-snug text-gray-600 dark:text-gray-400">{t('close_hint')}</p>}
          {state.error && (
            <span role="alert" className="text-sm text-red-700 dark:text-red-400">
              {state.error}
            </span>
          )}
        </div>
      )}
    </li>
  )
}

/** What approving does, in one line beside the buttons (spec §3.3). */
function EffectLine({ item }: { item: QueueItem }) {
  const t = useTranslations('Pages.PoiSuggestions')
  const handle = item.author_nickname ?? ''
  let line: string | null = null
  if (item.kind === 'text') {
    const discovered = item.credits.find((c) => c.role === 'discovered')
    const own = !!discovered && discovered.handle === handle
    const credit = own
      ? item.author_partner?.handle
        ? t('credit_partner', { handle: item.author_partner.handle })
        : t('credit_own', { handle })
      : t('credit_told', { handle })
    line = `${t('text_effect')} ${credit}`
  } else if (item.kind === 'photo') {
    line = t('credit_photo', { handle })
  } else if (item.kind === 'category') {
    line = t('category_effect')
  } else if (item.kind === 'name') {
    line = t('name_effect')
  }
  if (!line) return null
  return <p className="min-w-0 max-w-xl text-[11px] leading-snug text-gray-600 dark:text-gray-400">{line}</p>
}

function Meta({ children }: { children: ReactNode }) {
  return <p className="mt-auto text-xs text-gray-600 dark:text-gray-400">{children}</p>
}

function TextSides({
  item,
  correcting,
  corrected,
  onCorrected,
  busy,
}: {
  item: QueueItem
  correcting: boolean
  corrected: string
  onCorrected: (value: string) => void
  busy: boolean
}) {
  const t = useTranslations('Pages.PoiSuggestions')
  const languageName = useLanguageName()
  const told = item.credits.find((c) => c.role === 'told') ?? item.credits.find((c) => c.role === 'discovered')
  const liveLanguage = item.current_text_language ?? item.language
  const fieldId = `correction-${item.suggestion_id}`
  const liveMeta = [
    told ? (told.role === 'told' ? t('live_told_by', { handle: told.handle }) : t('live_discovered_by', { handle: told.handle })) : null,
    item.current_text ? t('chars', { count: [...item.current_text].length }) : null,
    languageName(liveLanguage),
  ].filter(Boolean)

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Side title={t('before')}>
        {item.current_text_language && item.language && item.current_text_language !== item.language && (
          <p className="text-xs text-amber-900 dark:text-amber-300">
            {t('text_in_base', { language: languageName(item.language), base: languageName(item.current_text_language) })}
          </p>
        )}
        {item.current_text ? (
          <p className="whitespace-pre-line text-sm leading-relaxed text-gray-800 dark:text-gray-200">{item.current_text}</p>
        ) : (
          <p className="text-sm text-gray-500 dark:text-gray-400">{t('no_live_text')}</p>
        )}
        <Meta>{liveMeta.join(' · ')}</Meta>
      </Side>
      <Side title={t('after')} accent>
        {correcting ? (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={fieldId} className={FIELD_LABEL}>
              {t('correction_label')}
            </label>
            <textarea
              id={fieldId}
              autoFocus
              rows={6}
              disabled={busy}
              maxLength={SUGGESTION_TEXT_MAX}
              value={corrected}
              aria-describedby={`${fieldId}-hint`}
              onChange={(e) => onCorrected(e.target.value)}
              className={cn(FIELD_INPUT, 'resize-y text-sm')}
            />
            <div className="flex items-start justify-between gap-2">
              <span id={`${fieldId}-hint`} className={FIELD_HINT}>
                {t('edit_hint')}
              </span>
              <CharCount value={corrected} max={SUGGESTION_TEXT_MAX} />
            </div>
          </div>
        ) : (
          <>
            <p className="whitespace-pre-line text-sm leading-relaxed text-gray-800 dark:text-gray-200">{item.proposed_text}</p>
            <Meta>
              {t('chars_of_max', { count: [...(item.proposed_text ?? '')].length, max: SUGGESTION_TEXT_MAX })} ·{' '}
              {t('text_language', { language: languageName(item.language) })}
            </Meta>
          </>
        )}
      </Side>
    </div>
  )
}

/** The name of the POI now and the proposed one, in a field of 1 to 60 (BR-ROTA-010 item 2.e, #1496). */
function NameSides({ item, value, onChange, busy }: { item: QueueItem; value: string; onChange: (v: string) => void; busy: boolean }) {
  const t = useTranslations('Pages.PoiSuggestions')
  const fieldId = `name-${item.suggestion_id}`
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Side title={t('before')}>
        <p className="text-sm text-gray-900 dark:text-white">{item.current_text ?? item.poi_name ?? '—'}</p>
      </Side>
      <Side title={t('after')} accent>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={fieldId} className={FIELD_LABEL}>
            {t('name_label')}
          </label>
          <input
            id={fieldId}
            type="text"
            disabled={busy}
            maxLength={SUGGESTION_NAME_MAX}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            className={cn(FIELD_INPUT, 'text-sm')}
          />
          <div className="flex justify-end">
            <CharCount value={value} max={SUGGESTION_NAME_MAX} />
          </div>
        </div>
      </Side>
    </div>
  )
}

function PhotoSides({ item }: { item: QueueItem }) {
  const t = useTranslations('Pages.PoiSuggestions')
  const rr = useTranslations('Pages.RouteReview')
  const photos = item.current_photos ?? []
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Side title={t('before')}>
        {photos.length === 0 ? (
          <p className="text-sm text-gray-500 dark:text-gray-400">{t('no_photos')}</p>
        ) : (
          <ul className="m-0 flex list-none flex-wrap gap-3 p-0">
            {photos.map((photo, n) => (
              <li key={photo.full_url} className="w-[160px] max-w-full">
                {/* Public POI image (Storage thumbnail): the Next optimizer does not serve it. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={photo.thumb_url ?? photo.full_url}
                  alt={t('photo_alt_live', { n: n + 1 })}
                  className="aspect-[4/3] w-full rounded-xl object-cover"
                />
                <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">
                  {photo.credit_handle ? t('photo_credit_live', { handle: photo.credit_handle }) : t('photo_curation')}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Side>
      <Side title={t('after')} accent>
        {item.photo_url ? (
          // A signed URL of the private bucket, for the curator only: the optimizer does not serve it.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={item.photo_url}
            alt={t('photo_alt_suggested', { name: item.poi_name ?? '' })}
            className="aspect-[4/3] w-full max-w-[320px] rounded-xl object-cover"
          />
        ) : (
          <span className="flex aspect-[4/3] w-full max-w-[320px] items-center justify-center rounded-xl bg-gray-100 text-sm text-gray-500 dark:bg-gray-800 dark:text-gray-400">
            {rr('photo_unavailable')}
          </span>
        )}
        <Meta>
          {item.filter_verdict === 'clean' && <span className="text-green-800 dark:text-green-300">{t('photo_checked')} </span>}
          {item.photo_url && (
            <a href={item.photo_url} target="_blank" rel="noopener noreferrer" className="font-semibold text-primary-800 underline dark:text-tuggi-blue">
              {t('open_full')}
            </a>
          )}
        </Meta>
      </Side>
    </div>
  )
}

/** "O que tem no local": one line per key the suggestion brought, with the labels of the route queue. */
/** The POI's category now and the suggested ones, of which the curator picks one (BR-ROTA-010 item 4.d, #1495). */
function CategorySides({ item, chosen, onChoose, busy }: { item: QueueItem; chosen: string | null; onChoose: (c: string) => void; busy: boolean }) {
  const t = useTranslations('Pages.PoiSuggestions')
  const suggested = item.categories ?? []
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Side title={t('before')}>
        {item.current_category ? (
          <p title={item.current_category} className="text-sm text-gray-900 dark:text-white">{categoryLabel(item.current_category)}</p>
        ) : (
          <p className="text-sm text-gray-500 dark:text-gray-400">{t('category_none')}</p>
        )}
      </Side>
      <Side title={t('after')} accent>
        <fieldset disabled={busy}>
          <legend className="mb-2 text-xs text-gray-600 dark:text-gray-400">{t('category_pick')}</legend>
          <div className="flex flex-col gap-1">
            {suggested.map((c) => (
              <label key={c} title={c} className="flex items-center gap-2 text-sm text-gray-900 dark:text-white">
                <input type="radio" name={`category-${item.suggestion_id}`} value={c} checked={chosen === c} onChange={() => onChoose(c)} />
                {categoryLabel(c)}
              </label>
            ))}
          </div>
        </fieldset>
      </Side>
    </div>
  )
}

function AttributeTable({ item }: { item: QueueItem }) {
  const t = useTranslations('Pages.PoiSuggestions')
  const { keyLabel, render } = usePlaceDetailLabels()
  const rows = attributeChanges(item.proposed_attributes, item.current_attributes)
  const show = (key: string, value: unknown) =>
    value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0)
      ? null
      : render(key, value as PlaceDetailValue)
  return (
    <div className="rounded-2xl bg-gray-50 p-3 dark:bg-gray-800/50">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[420px] text-left text-sm">
          <thead>
            <tr className="text-[10px] font-bold uppercase tracking-widest text-gray-600 dark:text-gray-400">
              <th scope="col" className="py-2 pr-4">{t('field')}</th>
              <th scope="col" className="py-2 pr-4">{t('before')}</th>
              <th scope="col" className="py-2">{t('after')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const before = show(r.key, r.before)
              const after = show(r.key, r.after)
              return (
                <tr key={r.key} className="border-t border-gray-200 dark:border-gray-700">
                  <th scope="row" className="py-2 pr-4 font-semibold text-gray-800 dark:text-gray-200">{keyLabel(r.key)}</th>
                  <td className={cn('py-2 pr-4', r.changed && before ? 'text-red-800 line-through dark:text-red-300' : 'text-gray-600 dark:text-gray-400')}>
                    {before ?? t('empty_value')}
                  </td>
                  <td className={cn('py-2 font-semibold', r.changed ? 'text-green-800 dark:text-green-300' : 'text-gray-800 dark:text-gray-200')}>
                    {after ?? t('empty_value')}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-gray-600 dark:text-gray-400">{t('facts_effect')}</p>
    </div>
  )
}

type Fetched = { kind: 'ok'; items: QueueItem[] } | { kind: 'failed'; code: string }

async function fetchQueue(): Promise<Fetched> {
  try {
    const res = await fetch('/api/poi-suggestions', { cache: 'no-store' })
    const data = await res.json().catch(() => ({}))
    if (res.ok) return { kind: 'ok', items: (data.items ?? []) as QueueItem[] }
    return { kind: 'failed', code: String(data.error ?? 'failed') }
  } catch {
    return { kind: 'failed', code: 'failed' }
  }
}

const APPROVED_NOTICE = { name: 'approved_name', text: 'approved_text', photo: 'approved_photo', attributes: 'approved_facts', category: 'approved_category' } as const

/** The words of a failed decision, by the code of the route. */
function decisionError(t: ReturnType<typeof useTranslations>, code: string): string {
  switch (code) {
    case 'already_decided': return t('errors.already_decided')
    case 'cancelled': return t('errors.cancelled')
    case 'not_found': return t('errors.not_found')
    case 'poi_blocked': return t('errors.poi_blocked')
    case 'photo_missing': case 'photo_publish_failed': return t('errors.photo_failed')
    case 'text_invalid': return t('errors.text_invalid', { max: SUGGESTION_TEXT_MAX })
    case 'name_invalid': return t('errors.name_invalid', { max: SUGGESTION_NAME_MAX })
    case 'category_invalid': return t('errors.category_invalid')
    default: return t('errors.generic')
  }
}

function PoiSuggestionsContent() {
  const t = useTranslations('Pages.PoiSuggestions')
  const router = useRouter()
  const pathname = usePathname()
  const search = useSearchParams()
  const filter = parseKindFilter(search.get('kind'))
  const { isAdmin, isLoading: authChecking } = useCmsUser()
  const isAuthorized = !authChecking && isAdmin

  const [items, setItems] = useState<QueueItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [cards, setCards] = useState<Record<string, CardState>>({})

  useEffect(() => {
    if (!authChecking && !isAdmin) router.push('/unauthorized')
  }, [authChecking, isAdmin, router])

  const apply = useCallback(
    (r: Fetched, quiet: boolean) => {
      setLoading(false)
      if (r.kind === 'ok') {
        setItems(r.items)
        setError(null)
      } else if (!quiet) {
        setItems([])
        setError(r.code === 'not_available' ? t('errors.not_available') : t('errors.generic'))
      }
    },
    [t]
  )

  /** `quiet`: after a decision, the cards stay on screen and a failed read keeps them. */
  const load = useCallback(
    async (quiet: boolean) => {
      if (!quiet) setLoading(true)
      apply(await fetchQueue(), quiet)
    },
    [apply]
  )

  useEffect(() => {
    if (!isAuthorized) return
    let gone = false
    void fetchQueue().then((r) => {
      if (!gone) apply(r, false)
    })
    return () => {
      gone = true
    }
  }, [isAuthorized, apply])

  const setFilter = (next: KindFilter) => {
    const params = new URLSearchParams(search.toString())
    if (next === 'all') params.delete('kind')
    else params.set('kind', next)
    const qs = params.toString()
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false })
  }

  const decide = async (item: QueueItem, d: Decision) => {
    const id = item.suggestion_id
    setNotice(null)
    setCards((c) => ({ ...c, [id]: { busy: true, error: null } }))
    let msg: string | null = null
    try {
      const path = d.decision === 'approved' ? 'approve' : 'reject'
      const body =
        d.decision === 'approved' ? { text: d.text, category: d.category } : d.decision === 'closed' ? { close: true } : { reason: d.reason }
      const res = await fetch(`/api/poi-suggestions/${id}/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await res.json().catch(() => ({}))
      const gone = res.ok || data.error === 'already_decided' || data.error === 'cancelled' || data.error === 'not_found'
      if (gone) {
        setItems((rows) => rows.filter((r) => r.suggestion_id !== id))
        setNotice(
          res.ok
            ? d.decision === 'closed'
              ? t('closed')
              : d.decision === 'rejected'
                ? t('rejected')
                : t(APPROVED_NOTICE[item.kind])
            : decisionError(t, String(data.error))
        )
        // The live side of the other suggestions for the same POI is read again (spec §3.3).
        void load(true)
        return
      }
      msg = decisionError(t, String(data.error ?? 'failed'))
    } catch {
      msg = t('errors.generic')
    } finally {
      setCards((c) => ({ ...c, [id]: { busy: false, error: msg } }))
    }
  }

  if (authChecking) return <PageWait />
  if (!isAuthorized) return null

  const counts = countByFilter(items)

  return (
    <div className={PAGE}>
      {/* A div, not a main: the layout of the admin group already has the page's main. */}
      <div className={PAGE_COLUMN}>
        <div className={cn(TOOLBAR, 'mb-4')}>
          <div className={TOOLBAR_ROW}>
            <div className="flex flex-wrap items-center gap-x-8 gap-y-3 pl-2">
              <div className="flex items-center gap-3">
                <div className={ICON_BOX}>
                  <MessageSquarePlus className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />
                </div>
                <div className="flex flex-col">
                  <h1 className={TOOLBAR_LABEL}>{t('title')}</h1>
                  {/* A queue: the total is what still waits for a decision. */}
                  <span className={TOOLBAR_COUNT}>{loading || error ? ' ' : items.length}</span>
                </div>
              </div>
              <div className="hidden h-8 w-px bg-gray-200 dark:bg-gray-800 lg:block" aria-hidden="true" />
              <p className="max-w-md text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">{t('subtitle')}</p>
              {!loading && !error && (
                <p className="text-[11px] text-gray-600 dark:text-gray-400">
                  {(['text', 'photo', 'facts'] as const).map((f, n) => (
                    <span key={f}>
                      {n > 0 && ' · '}
                      {t(`kinds.${f}`)} <strong className="text-gray-900 dark:text-white">{counts[f]}</strong>
                    </span>
                  ))}
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-4 pr-2">
              <Link href="/admin/route-review" className="text-sm font-semibold text-primary-800 hover:underline dark:text-tuggi-blue">
                {t('to_route_review')}
              </Link>
            </div>
          </div>
        </div>
        <PoiSuggestionsView
          items={items}
          loading={loading}
          error={error}
          notice={notice}
          filter={filter}
          cards={cards}
          onFilter={setFilter}
          onDecide={(i, d) => void decide(i, d)}
          onRetry={() => void load(false)}
        />
      </div>
    </div>
  )
}

/** The wait of the session check and of the Suspense, in the page frame. */
function PageWait() {
  const rr = useTranslations('Pages.RouteReview')
  return (
    <div className={PAGE}>
      <div role="status" className={`${STATE_PANEL} mt-6 flex flex-col items-center`}>
        <div className={SPINNER} />
        <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500">{rr('loading')}</p>
      </div>
    </div>
  )
}

export function PoiSuggestionsPageContent() {
  return (
    <Suspense fallback={<PageWait />}>
      <PoiSuggestionsContent />
    </Suspense>
  )
}

