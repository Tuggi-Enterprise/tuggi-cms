'use client'

/**
 * The drawer that creates and edits a campaign of the app (#1192), in the record frame of
 * padrao-paginas-cms §2: `RecordShell` over the list, `useDialogShell` for Esc, focus and the
 * locked scroll, fields in `FIELD_*` and the footer with Cancel and Save.
 *
 * The payload is checked by `parseCampaignInput` before it leaves, the same function the route runs,
 * so the operator reads the sentence without a round trip; the database CHECKs stay the judge.
 * Limits and hints are the copy guide's (`docs/design/copy/campanhas-no-app.md`, parte 2), and its
 * three examples are the placeholders. Dates go out as ISO with the browser's offset: an operator in
 * Brazil who types 23:59 means 23:59 in Brazil, not in UTC.
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertCircle, AlertTriangle, CheckCircle, ImagePlus, Loader2, Megaphone, Save, Trash2 } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { CharCount } from '@/components/ui/CharCount'
import { RecordShell } from '@/components/admin/clients/shared/RecordShell'
import {
  CHECKBOX,
  DRAWER_OVERLAY,
  DRAWER_PANEL,
  FIELD_HINT,
  FIELD_INPUT,
  FIELD_LABEL,
  SAVE_ACTION,
  SECONDARY_ACTION,
} from '@/components/ui/page-shell'
import { useDialogShell } from '@/lib/hooks/use-dialog-shell'
import { cn } from '@/lib/utils'
import {
  CAMPAIGN_AUDIENCES,
  CAMPAIGN_DESTINATIONS,
  CAMPAIGN_FORMATS,
  CAMPAIGN_IMAGE_SPEC,
  CAMPAIGN_LANGUAGES,
  CAMPAIGN_TEXT_FIELDS,
  CAMPAIGN_TEXT_MAX,
  CAMPAIGN_THEMES,
  PARTNER_GIFT_THEME,
  buildActionPath,
  destinationKey,
  parseActionPath,
  parseCampaignInput,
  type AppCampaign,
  type CampaignActionType,
  type CampaignAudience,
  type CampaignDestination,
  type CampaignError,
  type CampaignFormat,
  type CampaignLanguage,
  type CampaignText,
  type CampaignTextField,
  type CampaignTheme,
} from '@/lib/campaigns/app-campaigns'
import { formatCouponGrant } from '@/lib/coupons/grant'
import { fromLocalInput, toLocalInput } from '@/lib/format/datetime-local'
import type { Coupon } from '@/types/coupons'
import { AppCampaignPreview } from './AppCampaignPreview'
import { useCampaignErrorText } from './useCampaignErrorText'

interface AppCampaignFormDrawerProps {
  campaign: AppCampaign | null
  onClose: () => void
  onSaved: () => void
}

interface FormState {
  internal_name: string
  format: CampaignFormat
  theme: CampaignTheme
  audience: CampaignAudience
  priority: string
  countries: string
  content: Record<CampaignLanguage, CampaignText>
  image_url: string | null
  action_type: CampaignActionType
  destination: CampaignDestination | ''
  destination_id: string
  /** A stored path none of the offered destinations matches: kept as is until the operator picks one. */
  other_path: string | null
  coupon_id: string
  starts_at: string
  ends_at: string
  is_active: boolean
}

const EMPTY_TEXT: CampaignText = { title: '', body: '', cta_label: '' }
const COUPON_LIST_LIMIT = 100
const SAVED_CLOSE_MS = 900
/** How far from the asked proportion an image may be before the warning shows. */
const RATIO_TOLERANCE = 0.02

function emptyContent(): Record<CampaignLanguage, CampaignText> {
  return Object.fromEntries(CAMPAIGN_LANGUAGES.map((l) => [l, { ...EMPTY_TEXT }])) as Record<CampaignLanguage, CampaignText>
}

function stateFromCampaign(c: AppCampaign | null): FormState {
  if (!c) {
    return {
      internal_name: '',
      format: 'map_carousel',
      theme: 'default',
      audience: 'everyone',
      priority: '0',
      countries: '',
      content: emptyContent(),
      image_url: null,
      action_type: 'open_path',
      destination: '/plans',
      destination_id: '',
      other_path: null,
      coupon_id: '',
      starts_at: '',
      ends_at: '',
      is_active: false,
    }
  }
  const content = emptyContent()
  for (const lang of CAMPAIGN_LANGUAGES) {
    const text = c.content?.[lang]
    if (text) content[lang] = { ...EMPTY_TEXT, ...text }
  }
  const parsed = parseActionPath(c.action_path)
  return {
    internal_name: c.internal_name,
    format: c.format,
    // A value this screen does not know reads as the app reads it: `default`.
    theme: CAMPAIGN_THEMES.includes(c.theme) ? c.theme : 'default',
    audience: c.audience === 'partner_referred' ? 'partner_referred' : 'everyone',
    priority: String(c.priority),
    countries: c.countries.join(', '),
    content,
    image_url: c.image_url,
    action_type: c.action_type,
    destination: parsed?.destination ?? '',
    destination_id: parsed?.id ?? '',
    other_path: c.action_type === 'open_path' && !parsed ? c.action_path : null,
    coupon_id: c.coupon_id ?? '',
    starts_at: toLocalInput(c.starts_at),
    ends_at: toLocalInput(c.ends_at),
    is_active: c.is_active,
  }
}

function payloadFromState(f: FormState): Record<string, unknown> {
  let actionPath: string | null = null
  if (f.action_type === 'open_path') {
    actionPath = f.destination ? buildActionPath(f.destination, f.destination_id) : f.other_path
  }
  return {
    internal_name: f.internal_name,
    format: f.format,
    theme: f.theme,
    audience: f.audience,
    priority: f.priority.trim() === '' ? 0 : Number(f.priority),
    countries: f.countries
      .split(/[\s,;]+/)
      .map((c) => c.trim())
      .filter(Boolean),
    content: f.content,
    image_url: f.image_url,
    action_type: f.action_type,
    action_path: actionPath,
    coupon_id: f.action_type === 'redeem_coupon' ? f.coupon_id || null : null,
    starts_at: fromLocalInput(f.starts_at),
    ends_at: fromLocalInput(f.ends_at),
    is_active: f.is_active,
  }
}

/** Which of the guide's three examples fits what is being written. */
function exampleKey(f: FormState): 'plans' | 'gift' | 'caravan' {
  if (f.action_type === 'redeem_coupon' || f.action_type === 'partner_gift') return 'gift'
  if (f.destination === '/stamps') return 'caravan'
  return 'plans'
}

/** The required mark of a label (padrao-paginas-cms §2, Campos). */
const REQUIRED = 'text-red-700 dark:text-red-400'
/** A note on the light ground of the record, with its dark pair. */
const NOTE = 'text-xs text-gray-500 dark:text-gray-400'
const WARNING =
  'flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300'
const OUTLINE_ACTION =
  'inline-flex items-center gap-1.5 rounded-xl border border-gray-200 px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-800'

export function AppCampaignFormDrawer({ campaign, onClose, onSaved }: AppCampaignFormDrawerProps) {
  const t = useTranslations('AppCampaigns')
  const errorText = useCampaignErrorText()
  const isEditing = Boolean(campaign)
  const [form, setForm] = useState<FormState>(() => stateFromCampaign(campaign))
  const [language, setLanguage] = useState<CampaignLanguage>('pt')
  const [coupons, setCoupons] = useState<Coupon[] | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [imageSize, setImageSize] = useState<{ width: number; height: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)

  // The coupons of the gift select, refetched on every open: a coupon created a minute ago must show.
  useEffect(() => {
    const controller = new AbortController()
    ;(async () => {
      try {
        const res = await fetch(`/api/admin/coupons?limit=${COUPON_LIST_LIMIT}`, { signal: controller.signal })
        const data = await res.json()
        if (!controller.signal.aborted) setCoupons(res.ok && Array.isArray(data.coupons) ? data.coupons : [])
      } catch (err) {
        if ((err as Error)?.name !== 'AbortError') setCoupons([])
      }
    })()
    return () => controller.abort()
  }, [])

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((prev) => ({ ...prev, [key]: value }))
  // #1257: the partner audience carries its action and its theme; leaving it gives the form back.
  const setAudience = (audience: CampaignAudience) =>
    setForm((prev) =>
      audience === 'partner_referred'
        ? { ...prev, audience, action_type: 'partner_gift', theme: PARTNER_GIFT_THEME }
        : { ...prev, audience, action_type: prev.action_type === 'partner_gift' ? 'open_path' : prev.action_type }
    )
  const partnerAudience = form.audience === 'partner_referred'
  const setText = (lang: CampaignLanguage, field: CampaignTextField, value: string) =>
    setForm((prev) => ({ ...prev, content: { ...prev.content, [lang]: { ...prev.content[lang], [field]: value } } }))

  const spec = CAMPAIGN_IMAGE_SPEC[form.format]
  const ratioOff =
    imageSize !== null && Math.abs(imageSize.width / imageSize.height - spec.width / spec.height) > RATIO_TOLERANCE
  const example = t.raw(`examples.${exampleKey(form)}`) as Record<'pt' | 'en', CampaignText>
  const placeholderFor = (lang: CampaignLanguage) => (lang === 'pt' ? example.pt : example.en)
  const selectedCoupon = coupons?.find((c) => c.id === form.coupon_id) ?? null

  const previewText = useMemo(() => {
    const own = form.content[language]
    if (own.title.trim() && own.cta_label.trim()) return own
    const en = form.content.en
    return en.title.trim() && en.cta_label.trim() ? en : null
  }, [form.content, language])

  const upload = async (file: File) => {
    setError(null)
    setUploading(true)
    try {
      const body = new FormData()
      body.append('file', file)
      const res = await fetch('/api/admin/app-campaigns/image', { method: 'POST', body })
      const data = await res.json()
      if (!res.ok) {
        setError(errorText(data.error as CampaignError | undefined))
        return
      }
      setImageSize(null)
      set('image_url', data.url as string)
    } catch {
      setError(t('errors.network'))
    } finally {
      setUploading(false)
    }
  }

  const submit = async () => {
    setError(null)
    setSuccess(null)
    const payload = payloadFromState(form)
    const parsed = parseCampaignInput(payload)
    if (!parsed.ok) {
      setError(errorText(parsed.error))
      return
    }
    setSubmitting(true)
    try {
      const res = await fetch(isEditing && campaign ? `/api/admin/app-campaigns/${campaign.id}` : '/api/admin/app-campaigns', {
        method: isEditing ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(errorText(data.error as CampaignError | undefined))
        // A coupon_sync_failed still wrote the campaign: the list must show it.
        if (data.campaign) onSaved()
        return
      }
      setSuccess(isEditing ? t('form.saved') : t('form.created'))
      onSaved()
      setTimeout(onClose, SAVED_CLOSE_MS)
    } catch {
      setError(t('errors.network'))
    } finally {
      setSubmitting(false)
    }
  }

  const busy = submitting || uploading

  const requestClose = useCallback(() => {
    if (!busy) onClose()
  }, [busy, onClose])
  const closeRef = useDialogShell(true, requestClose) as React.RefObject<HTMLButtonElement | null>

  return (
    <div
      className={DRAWER_OVERLAY}
      onClick={(event) => {
        if (event.target === event.currentTarget) requestClose()
      }}
    >
      <RecordShell
        role="dialog"
        aria-modal="true"
        aria-labelledby="app-campaign-drawer-title"
        className={DRAWER_PANEL}
        icon={<Megaphone className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />}
        title={isEditing ? t('form.editTitle', { name: campaign?.internal_name ?? '' }) : t('form.createTitle')}
        titleId="app-campaign-drawer-title"
        closeLabel={t('form.cancel')}
        onClose={requestClose}
        closeRef={closeRef}
      >
        <div className="flex min-w-0 flex-1 flex-col">
        <main className="flex-1 overflow-y-auto p-4 lg:p-8">
        <div className="space-y-5">
          {error && (
            <div role="alert" className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-400">
              <AlertCircle size={16} className="shrink-0" /> {error}
            </div>
          )}
          {success && (
            <div role="status" className="flex items-center gap-2 rounded-xl border border-green-200 bg-green-50 p-3 text-sm text-green-700 dark:border-green-800 dark:bg-green-900/20 dark:text-green-400">
              <CheckCircle size={16} /> {success}
            </div>
          )}

          {/* Name, format, priority */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="md:col-span-2">
              <label htmlFor="campaign-name" className={FIELD_LABEL}>
                {t('form.internalName')} <span className={REQUIRED}>*</span>
              </label>
              <input id="campaign-name" type="text" value={form.internal_name} onChange={(e) => set('internal_name', e.target.value)} className={FIELD_INPUT} />
              <p className={FIELD_HINT}>{t('form.internalNameHelp')}</p>
            </div>
            <div>
              <label htmlFor="campaign-priority" className={FIELD_LABEL}>
                {t('form.priority')}
              </label>
              <input id="campaign-priority" type="number" step={1} value={form.priority} onChange={(e) => set('priority', e.target.value)} className={FIELD_INPUT} />
              <p className={FIELD_HINT}>{t('form.priorityHelp')}</p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div>
              <label htmlFor="campaign-format" className={FIELD_LABEL}>
                {t('form.format')}
              </label>
              <select id="campaign-format" value={form.format} onChange={(e) => set('format', e.target.value as CampaignFormat)} className={FIELD_INPUT}>
                {CAMPAIGN_FORMATS.map((f) => (
                  <option key={f} value={f}>
                    {t(`formats.${f}`)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="campaign-theme" className={FIELD_LABEL}>
                {t('form.theme')}
              </label>
              <select
                id="campaign-theme"
                value={form.theme}
                disabled={partnerAudience}
                onChange={(e) => set('theme', e.target.value as CampaignTheme)}
                className={cn(FIELD_INPUT, 'disabled:opacity-60')}>
                {CAMPAIGN_THEMES.map((theme) => (
                  <option key={theme} value={theme}>
                    {t(`themes.${theme}`)}
                  </option>
                ))}
              </select>
              <p className={FIELD_HINT}>{partnerAudience ? t('form.themePartnerHelp') : t('form.themeHelp')}</p>
            </div>
            <div>
              <label htmlFor="campaign-countries" className={FIELD_LABEL}>
                {t('form.countries')}
              </label>
              <input
                id="campaign-countries"
                type="text"
                value={form.countries}
                onChange={(e) => set('countries', e.target.value.toUpperCase())}
                placeholder={t('form.countriesPlaceholder')}
                className={cn(FIELD_INPUT, 'uppercase tracking-wider')}
              />
              <p className={FIELD_HINT}>{t('form.countriesHelp')}</p>
            </div>
          </div>

          {/* Audience (#1257) */}
          <div>
            <label htmlFor="campaign-audience" className={FIELD_LABEL}>
              {t('form.audience')}
            </label>
            <select
              id="campaign-audience"
              value={form.audience}
              onChange={(e) => setAudience(e.target.value as CampaignAudience)}
              className={cn(FIELD_INPUT, 'md:max-w-md')}>
              {CAMPAIGN_AUDIENCES.map((audience) => (
                <option key={audience} value={audience}>
                  {t(`audiences.${audience}`)}
                </option>
              ))}
            </select>
            <p className={FIELD_HINT}>{partnerAudience ? t('form.audiencePartnerHelp') : t('form.audienceHelp')}</p>
          </div>

          {/* Texts per language, with the preview beside them */}
          <div className="grid grid-cols-1 gap-5 md:grid-cols-[1fr_260px]">
            <div>
              <p className={FIELD_LABEL}>{t('form.texts')}</p>
              <p className={cn('mb-2', NOTE)}>{t('form.textsHelp')}</p>
              <div role="tablist" className="mb-3 flex flex-wrap gap-1">
                {CAMPAIGN_LANGUAGES.map((lang) => {
                  const filled = Boolean(form.content[lang].title.trim())
                  return (
                    <button
                      key={lang}
                      role="tab"
                      aria-selected={language === lang}
                      onClick={() => setLanguage(lang)}
                      className={`rounded-lg border px-3 py-1 text-xs font-semibold uppercase ${
                        language === lang ? 'border-tuggi-blue bg-tuggi-blue text-white' : 'border-gray-200 text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-800'
                      }`}
                      title={t(`languages.${lang}`)}>
                      {lang}
                      {filled && language !== lang ? ' ●' : ''}
                    </button>
                  )
                })}
              </div>
              <div className="space-y-3">
                {CAMPAIGN_TEXT_FIELDS.map((field) => {
                  const id = `campaign-${language}-${field}`
                  const value = form.content[language][field]
                  const hint = field === 'title' ? t('form.titleHint') : field === 'body' ? t('form.bodyHint') : t('form.ctaHint')
                  const common = {
                    id,
                    value,
                    placeholder: placeholderFor(language)[field],
                    className: cn(FIELD_INPUT, 'text-sm'),
                  }
                  return (
                    <div key={field}>
                      <div className="mb-1 flex items-baseline justify-between">
                        <label htmlFor={id} className="text-sm font-semibold text-gray-700 dark:text-gray-200">
                          {t(`fields.${field}`)}
                        </label>
                        <CharCount value={value} max={CAMPAIGN_TEXT_MAX[field]} />
                      </div>
                      {field === 'body' ? (
                        <textarea rows={2} {...common} onChange={(e) => setText(language, field, e.target.value)} />
                      ) : (
                        <input type="text" {...common} onChange={(e) => setText(language, field, e.target.value)} />
                      )}
                      <p className={FIELD_HINT}>{hint}</p>
                    </div>
                  )
                })}
              </div>
              <p className={cn('mt-3', WARNING)}>
                <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                {t('form.never')}
              </p>
            </div>
            <div>
              <p className={FIELD_LABEL}>
                {t('form.preview')} · <span className="uppercase">{language}</span>
              </p>
              {previewText ? (
                <AppCampaignPreview format={form.format} theme={form.theme} text={previewText} imageUrl={form.image_url} />
              ) : (
                <p className="rounded-xl border border-dashed border-gray-300 p-4 text-xs text-gray-500 dark:border-gray-700 dark:text-gray-400">{t('form.previewEmpty')}</p>
              )}
            </div>
          </div>

          {/* Image */}
          <div>
            <p className={FIELD_LABEL}>{t('form.image')}</p>
            <p className={cn('mb-2', NOTE)}>{t('form.imageHelp', { ratio: spec.ratio, width: spec.width, height: spec.height })}</p>
            <div className="flex flex-wrap items-center gap-3">
              {form.image_url && (
                // The real size, read on load, feeds the proportion warning. It never blocks the save.
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={form.image_url}
                  alt=""
                  onLoad={(e) => setImageSize({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
                  className="h-16 w-auto rounded-lg border border-gray-200 object-cover dark:border-gray-700"
                />
              )}
              <label className={cn(OUTLINE_ACTION, 'cursor-pointer')}>
                {uploading ? <Loader2 size={14} className="animate-spin" /> : <ImagePlus size={14} />}
                {uploading ? t('form.imageUploading') : form.image_url ? t('form.imageReplace') : t('form.imageUpload')}
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="sr-only"
                  disabled={uploading}
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    e.target.value = ''
                    if (file) upload(file)
                  }}
                />
              </label>
              {form.image_url && (
                <button
                  type="button"
                  onClick={() => {
                    setImageSize(null)
                    set('image_url', null)
                  }}
                  className={OUTLINE_ACTION}>
                  <Trash2 size={14} /> {t('form.imageRemove')}
                </button>
              )}
            </div>
            {ratioOff && imageSize && (
              <p className="mt-2 text-xs text-amber-800 dark:text-amber-300">
                {t('form.imageRatioWarning', { width: imageSize.width, height: imageSize.height, ratio: spec.ratio })}
              </p>
            )}
          </div>

          {/* Action */}
          <div>
            <p className={FIELD_LABEL}>{t('form.action')}</p>
            {partnerAudience ? (
              <p className="rounded-xl border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-700 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-200">{t('form.actionPartnerGift')}</p>
            ) : (
            <>
            <div className="mb-3 flex flex-wrap gap-4 text-sm text-gray-700 dark:text-gray-200">
              {(['open_path', 'redeem_coupon'] as const).map((type) => (
                <label key={type} className="inline-flex items-center gap-2">
                  <input
                    type="radio"
                    name="campaign-action"
                    checked={form.action_type === type}
                    onChange={() => set('action_type', type)}
                    className={CHECKBOX}
                  />
                  {type === 'open_path' ? t('form.actionOpenPath') : t('form.actionRedeem')}
                </label>
              ))}
            </div>

            {form.action_type === 'open_path' ? (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <label htmlFor="campaign-destination" className={FIELD_LABEL}>
                    {t('form.destination')}
                  </label>
                  <select
                    id="campaign-destination"
                    value={form.destination}
                    onChange={(e) => set('destination', e.target.value as CampaignDestination | '')}
                    className={FIELD_INPUT}>
                    {form.other_path && <option value="">{t('destinations.other', { path: form.other_path })}</option>}
                    {CAMPAIGN_DESTINATIONS.map((d) => (
                      <option key={d.path} value={d.path}>
                        {t(`destinations.${destinationKey(d.path)}`)}
                      </option>
                    ))}
                  </select>
                </div>
                {CAMPAIGN_DESTINATIONS.find((d) => d.path === form.destination)?.id && (
                  <div>
                    <label htmlFor="campaign-destination-id" className={FIELD_LABEL}>
                      {t('form.destinationId')} <span className={REQUIRED}>*</span>
                    </label>
                    <input
                      id="campaign-destination-id"
                      type="text"
                      value={form.destination_id}
                      onChange={(e) => set('destination_id', e.target.value.trim())}
                      className={cn(FIELD_INPUT, 'font-mono')}
                    />
                    <p className={FIELD_HINT}>{t('form.destinationIdHelp')}</p>
                  </div>
                )}
              </div>
            ) : (
              <div>
                <label htmlFor="campaign-coupon" className={FIELD_LABEL}>
                  {t('form.coupon')} <span className={REQUIRED}>*</span>
                </label>
                {coupons !== null && coupons.length === 0 ? (
                  <p className="text-sm text-gray-500 dark:text-gray-400">{t('form.couponsEmpty')}</p>
                ) : (
                  <select id="campaign-coupon" value={form.coupon_id} onChange={(e) => set('coupon_id', e.target.value)} className={FIELD_INPUT}>
                    <option value="">{t('form.couponPlaceholder')}</option>
                    {(coupons ?? []).map((c) => (
                      <option key={c.id} value={c.id}>
                        {t('form.couponOption', {
                          code: c.code,
                          grant: formatCouponGrant(c, t('form.days')),
                          redeemed: c.redeemed_count,
                          max: c.max_redemptions ?? '∞',
                        })}
                        {c.is_active ? '' : ` · ${t('form.couponOff')}`}
                      </option>
                    ))}
                  </select>
                )}
                <p className={cn('mt-2', WARNING)}>
                  <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                  {t('form.couponHelp')}
                </p>
                {selectedCoupon && <p className={FIELD_HINT}>{t('form.couponNumberHelp')}</p>}
              </div>
            )}
            </>
            )}
          </div>

          {/* Window and switch */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div>
              <label htmlFor="campaign-starts" className={FIELD_LABEL}>
                {t('form.startsAt')}
              </label>
              <input id="campaign-starts" type="datetime-local" value={form.starts_at} onChange={(e) => set('starts_at', e.target.value)} className={FIELD_INPUT} />
            </div>
            <div>
              <label htmlFor="campaign-ends" className={FIELD_LABEL}>
                {t('form.endsAt')}
              </label>
              <input id="campaign-ends" type="datetime-local" value={form.ends_at} onChange={(e) => set('ends_at', e.target.value)} className={FIELD_INPUT} />
            </div>
            <div>
              <p className={FIELD_LABEL}>{t('form.isActive')}</p>
              <label className="inline-flex items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
                <input
                  type="checkbox"
                  checked={form.is_active}
                  onChange={(e) => set('is_active', e.target.checked)}
                  className={CHECKBOX}
                />
                {t('form.isActiveHelp')}
              </label>
            </div>
          </div>
          <p className={cn('-mt-3', NOTE)}>{t('form.windowHelp')}</p>
        </div>

        </main>

        <footer className="flex flex-wrap items-center justify-end gap-3 border-t border-gray-100 px-4 py-4 dark:border-gray-800 lg:px-8 lg:py-5">
          <button type="button" onClick={requestClose} disabled={busy} className={cn(SECONDARY_ACTION, 'disabled:opacity-50')}>
            {t('form.cancel')}
          </button>
          <button type="button" onClick={submit} disabled={busy} className={SAVE_ACTION}>
            {submitting ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Save size={14} aria-hidden="true" />}
            {isEditing ? t('form.save') : t('form.create')}
          </button>
        </footer>
        </div>
      </RecordShell>
    </div>
  )
}
