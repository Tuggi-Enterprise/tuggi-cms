'use client'

/**
 * Marca tab of the client record (#1257, BR-B2B-070 items 2 and 9): the logo on the air, the one
 * waiting for a decision (the same card as the queue of /admin/partner-brand), the last refusal, the
 * route partner whose routes are this partner's (#1261, item 6), and the pilot. Without a pilot the
 * partner does not have the product; extending it is changing the end date here. The place
 * suggestions of this partner (#1261) are hidden since #1412, as on /admin/partner-brand.
 *
 * #1620: the tab opens on the preview (badge and guide button as the app draws them, copied from the portal's
 * `BrandSection`), then logo, color, gift days; pilot and routes below. The ink of the color is the database's
 * (DS-MARCA-002): the preview reads `brand_ink`, nothing here computes it.
 *
 * Dates go out as ISO with the browser's offset, as in the campaign form: a curator in Brazil who
 * types 23:59 means 23:59 in Brazil.
 */

import { useCallback, useEffect, useState } from 'react'
import { BadgeCheck, Play } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { LOGO_MAX_BYTES, parsePilot, type ClientBrand, type GiftPackage } from '@/lib/partner-brand/brand'
import { fromLocalInput, toLocalInput } from '@/lib/format/datetime-local'
import { Logo, PendingLogoCard } from '@/components/admin/partner-brand/PendingLogoCard'
import { usePartnerBrandErrorText } from '@/components/admin/partner-brand/usePartnerBrandErrorText'
import { RoutePartnerLink } from '@/components/admin/partner-brand/RoutePartnerLink'
import type { ClientEditorTabProps } from './ProfileTab'

const INPUT =
  'rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-tuggi-blue/40'

const HEX = /^#[0-9a-fA-F]{6}$/
/** Checkerboard behind the logo, so a transparent PNG shows as transparent. */
const CHECKER = {
  backgroundColor: '#fff',
  backgroundImage: 'linear-gradient(45deg,#e5e7eb 25%,transparent 25%,transparent 75%,#e5e7eb 75%),linear-gradient(45deg,#e5e7eb 25%,transparent 25%,transparent 75%,#e5e7eb 75%)',
  backgroundSize: '16px 16px',
  backgroundPosition: '0 0,8px 8px',
}

/** The partner's pair, only when the database accepted the color and paired the ink. Read, never computed. */
function brandPair(brand: ClientBrand): { color: string; ink: string } | null {
  return brand.brand_color && brand.brand_ink && !brand.brand_color_refusal ? { color: brand.brand_color, ink: brand.brand_ink } : null
}

/** The 88 px white plate the logo lives on in the portal preview. */
function Plate({ src }: { src: string | null }) {
  return (
    <div className="flex size-[88px] flex-none items-center justify-center overflow-hidden rounded-[18px] border border-gray-200 bg-white p-2">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {src && <img src={src} alt="" className="size-full object-contain" />}
    </div>
  )
}

/** The badge as it leaves in the app: plate, name and "by Tuggi", in the partner's color or the neutral. */
function Badge({ brand, name, src }: { brand: ClientBrand; name: string; src: string | null }) {
  const t = useTranslations('PartnerBrand.tab')
  const pair = brandPair(brand)
  return (
    <div
      style={pair ? { backgroundColor: pair.color, color: pair.ink } : undefined}
      className={`box-border flex min-h-[64px] w-full max-w-[358px] items-center gap-3 rounded-[14px] px-3 py-2.5 ${pair ? '' : 'border border-gray-200 bg-gray-50 text-gray-900'}`}>
      <div className="flex size-10 flex-none items-center justify-center overflow-hidden rounded-[10px] bg-white p-1">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {src && <img src={src} alt="" className="size-full object-contain" />}
      </div>
      <div className="flex min-w-0 flex-col">
        <span className="truncate text-[16px] font-bold">{name}</span>
        <span className="text-[12.5px] font-semibold">{t('previewBy')}</span>
      </div>
    </div>
  )
}

/** The "Iniciar Guia" button at rest, as in the app: the partner's pair or the app's blue, and the "with" line. */
function GuideButtonPreview({ brand, name }: { brand: ClientBrand; name: string }) {
  const t = useTranslations('PartnerBrand.tab')
  const pair = brandPair(brand)
  const ink = pair?.ink ?? '#FFFFFF'
  return (
    <div
      style={pair ? { backgroundColor: pair.color, color: pair.ink } : undefined}
      className={`box-border flex min-h-16 w-full max-w-[284px] items-center gap-3 rounded-[16px] px-2 py-2 ${pair ? '' : 'bg-tuggi-blue text-white'}`}>
      <div className="flex size-10 flex-none items-center justify-center rounded-full" style={{ backgroundColor: `${ink}20` }}>
        <Play size={24} fill="currentColor" aria-hidden />
      </div>
      <div className="flex min-w-0 flex-col">
        <span className="truncate text-[16px] font-semibold">{t('previewGuide')}</span>
        <span className="mt-1 truncate text-[13px] font-semibold leading-[18px]">{t('previewWith', { name })}</span>
      </div>
    </div>
  )
}

export function BrandTab({ client, clientId }: ClientEditorTabProps) {
  const t = useTranslations('PartnerBrand')
  const errorText = usePartnerBrandErrorText()
  const [brand, setBrand] = useState<ClientBrand | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [starts, setStarts] = useState('')
  const [ends, setEnds] = useState('')
  const [packages, setPackages] = useState<GiftPackage[]>([])
  const [uploading, setUploading] = useState(false)
  const [giftMessage, setGiftMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const [logoMessage, setLogoMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const [colorDraft, setColorDraft] = useState('')
  const [colorMessage, setColorMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)

  const load = useCallback(async () => {
    if (!clientId) return
    try {
      const res = await fetch(`/api/admin/clients/${clientId}/brand`)
      const data = await res.json()
      if (!res.ok) return setError(errorText(data.error))
      const next = data.brand as ClientBrand
      setBrand(next)
      setPackages((data.packages ?? []) as GiftPackage[])
      setColorDraft(next.brand_color ?? '')
      setStarts(toLocalInput(next.pilot_starts_at))
      setEnds(toLocalInput(next.pilot_ends_at))
      setError(null)
    } catch {
      setError(errorText({ code: 'read_failed' }))
    }
  }, [clientId, errorText])

  useEffect(() => {
    void load()
  }, [load])

  const savePilot = async () => {
    const body = { pilot_starts_at: fromLocalInput(starts), pilot_ends_at: fromLocalInput(ends) }
    const parsed = parsePilot(body)
    if (!parsed.ok) return setMessage({ ok: false, text: errorText(parsed.error) })
    setSaving(true)
    setMessage(null)
    try {
      const res = await fetch(`/api/admin/clients/${clientId}/brand`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) return setMessage({ ok: false, text: errorText(data.error) })
      setMessage({ ok: true, text: parsed.value.pilot_starts_at ? t('pilot.saved') : t('pilot.cleared') })
      void load()
    } catch {
      setMessage({ ok: false, text: errorText({ code: 'write_failed' }) })
    } finally {
      setSaving(false)
    }
  }

  // #1620: the admin sends the logo and picks the gift days for the partner who has no portal account.
  const uploadLogo = async (file: File | undefined) => {
    if (!file) return
    if (file.size > LOGO_MAX_BYTES) return setLogoMessage({ ok: false, text: errorText({ code: 'logo_too_large' }) })
    setUploading(true)
    setLogoMessage(null)
    try {
      const form = new FormData()
      form.append('file', file)
      const res = await fetch(`/api/admin/clients/${clientId}/brand/logo`, { method: 'POST', body: form })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) return setLogoMessage({ ok: false, text: errorText(data.error) })
      setLogoMessage({ ok: true, text: t('tab.uploaded') })
      void load()
    } catch {
      setLogoMessage({ ok: false, text: errorText({ code: 'write_failed' }) })
    } finally {
      setUploading(false)
    }
  }

  const saveGift = async (value: string) => {
    const giftDays = value === '' ? null : Number(value)
    setSaving(true)
    setGiftMessage(null)
    try {
      const res = await fetch(`/api/admin/clients/${clientId}/brand/gift-days`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gift_days: giftDays }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) return setGiftMessage({ ok: false, text: errorText(data.error) })
      setGiftMessage({ ok: true, text: giftDays === null ? t('gift.cleared') : t('gift.saved') })
      void load()
    } catch {
      setGiftMessage({ ok: false, text: errorText({ code: 'write_failed' }) })
    } finally {
      setSaving(false)
    }
  }

  const saveColor = async (color: string | null) => {
    setSaving(true)
    setColorMessage(null)
    try {
      const res = await fetch(`/api/admin/clients/${clientId}/brand/color`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ color }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) return setColorMessage({ ok: false, text: errorText(data.error) })
      // A refused color is saved and explained by the refusal line below; only a clean save says "saved".
      setColorMessage(data.brand_color_refusal ? null : { ok: true, text: color === null ? t('color.cleared') : t('color.saved') })
      void load()
    } catch {
      setColorMessage({ ok: false, text: errorText({ code: 'write_failed' }) })
    } finally {
      setSaving(false)
    }
  }

  if (!clientId) return null

  const previewName = `@${client?.slug ?? ''}`
  const pending = brand?.logo_status === 'pending' && brand.logo_path ? brand : null

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <h2 className="flex items-center gap-2 text-lg font-bold text-gray-900">
        <BadgeCheck size={20} className="text-tuggi-orange" />
        {t('tab.title')}
      </h2>
      {error && (
        <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}
      {brand === null && !error ? <p className="text-sm text-gray-500">{t('loading')}</p> : null}

      {brand && (
        <>
          <section aria-labelledby="brand-preview" className="space-y-3 rounded-lg border border-gray-200 bg-white p-4">
            <h3 id="brand-preview" className="text-sm font-bold uppercase tracking-wider text-gray-700">
              {t('tab.preview')}
            </h3>
            <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:gap-6">
              <div className="flex min-w-0 flex-1 flex-col gap-2 lg:max-w-[358px]">
                <span className="text-xs text-gray-600">{t('tab.previewBadge')}</span>
                <Badge brand={brand} name={previewName} src={brand.approved_logo_url} />
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <span className="text-xs text-gray-600">{t('tab.previewButton')}</span>
                <GuideButtonPreview brand={brand} name={previewName} />
              </div>
            </div>
            <p className="text-xs text-gray-600">{t('tab.previewNeutral')}</p>
          </section>

          <section aria-labelledby="brand-logo" className="space-y-3 rounded-lg border border-gray-200 bg-white p-4">
            <h3 id="brand-logo" className="text-sm font-bold uppercase tracking-wider text-gray-700">
              {t('tab.logo')}
            </h3>
            {pending ? (
              <ul className="m-0 p-0">
                <PendingLogoCard
                  clientId={brand.client_id}
                  logoPath={pending.logo_path as string}
                  logoUrl={pending.logo_url}
                  approvedLogoUrl={brand.approved_logo_url}
                  submittedAt={brand.logo_submitted_at}
                  onDecided={() => void load()}
                />
              </ul>
            ) : null}
            <div className="flex flex-wrap items-start gap-4">
              {brand.approved_logo_url ? (
                <div role="img" aria-label={t('logo.checker')} style={CHECKER} className="flex h-40 w-40 items-center justify-center overflow-hidden rounded-lg border border-gray-200 p-2">
                  {/* Signed URL of a private bucket: the image optimizer serves none of it. */}
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={brand.approved_logo_url} alt="" className="size-full object-contain" />
                </div>
              ) : (
                <Logo src={null} alt={t('logo.live')} empty={t('logo.noneLive')} />
              )}
              <div className="space-y-2 text-sm text-gray-700">
                <p>{brand.approved_logo_path ? t('tab.approved') : t('tab.noLogo')}</p>
                {brand.logo_status === 'rejected' && brand.logo_rejection_reason ? (
                  <p className="text-xs text-gray-600">{t('tab.lastRefusal', { reason: brand.logo_rejection_reason })}</p>
                ) : null}
                <label className="inline-block cursor-pointer rounded-md bg-tuggi-blue px-3 py-1.5 text-sm font-semibold text-white hover:bg-tuggi-blue/90 has-[:disabled]:opacity-50">
                  {uploading ? t('tab.uploading') : t('tab.upload')}
                  <input
                    type="file"
                    accept="image/png,image/jpeg"
                    disabled={uploading}
                    className="sr-only"
                    onChange={(e) => {
                      void uploadLogo(e.target.files?.[0])
                      e.target.value = ''
                    }}
                  />
                </label>
                <p className="text-xs text-gray-600">{t('tab.uploadHint')}</p>
                {logoMessage && (
                  <p role={logoMessage.ok ? 'status' : 'alert'} className={`text-sm ${logoMessage.ok ? 'text-green-800' : 'text-red-700'}`}>
                    {logoMessage.text}
                  </p>
                )}
              </div>
            </div>
          </section>

          <section aria-labelledby="brand-color" className="space-y-3 rounded-lg border border-gray-200 bg-white p-4">
            <h3 id="brand-color" className="text-sm font-bold uppercase tracking-wider text-gray-700">
              {t('color.title')}
            </h3>
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <label htmlFor="brand-color-picker" className="block text-xs font-semibold text-gray-700">
                  {t('color.pick')}
                </label>
                <input
                  id="brand-color-picker"
                  type="color"
                  value={HEX.test(colorDraft) ? colorDraft.toLowerCase() : '#1f4fd8'}
                  disabled={saving}
                  onChange={(e) => setColorDraft(e.target.value.toUpperCase())}
                  className="h-9 w-14 cursor-pointer rounded-md border border-gray-300 bg-white p-1"
                />
              </div>
              <div>
                <label htmlFor="brand-color-hex" className="block text-xs font-semibold text-gray-700">
                  {t('color.hex')}
                </label>
                <input
                  id="brand-color-hex"
                  type="text"
                  inputMode="text"
                  maxLength={7}
                  placeholder="#RRGGBB"
                  value={colorDraft}
                  disabled={saving}
                  onChange={(e) => setColorDraft(e.target.value.trim())}
                  className={`${INPUT} w-32 font-mono`}
                />
              </div>
              <button
                type="button"
                disabled={saving || !HEX.test(colorDraft) || colorDraft.toUpperCase() === (brand.brand_color ?? '')}
                onClick={() => void saveColor(colorDraft)}
                className="rounded-md bg-tuggi-blue px-3 py-1.5 text-sm font-semibold text-white hover:bg-tuggi-blue/90 disabled:opacity-50">
                {t('color.save')}
              </button>
              <button
                type="button"
                disabled={saving || !brand.brand_color}
                onClick={() => void saveColor(null)}
                className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50">
                {t('color.clear')}
              </button>
            </div>
            <p className="text-xs text-gray-600">{t('color.hint')}</p>
            {colorDraft !== '' && !HEX.test(colorDraft) && <p className="text-xs text-red-700">{errorText({ code: 'invalid_color' })}</p>}
            {brand.brand_color_refusal && (
              <p role="status" className="text-sm text-amber-800">
                {t(`color.refusal.${brand.brand_color_refusal}`)}
              </p>
            )}
            {colorMessage && (
              <p role={colorMessage.ok ? 'status' : 'alert'} className={`text-sm ${colorMessage.ok ? 'text-green-800' : 'text-red-700'}`}>
                {colorMessage.text}
              </p>
            )}
          </section>

          <section aria-labelledby="brand-gift" className="space-y-3 rounded-lg border border-gray-200 bg-white p-4">
            <h3 id="brand-gift" className="text-sm font-bold uppercase tracking-wider text-gray-700">
              {t('gift.title')}
            </h3>
            <div>
              <label htmlFor="gift-days" className="block text-xs font-semibold text-gray-700">
                {t('gift.label')}
              </label>
              <select
                id="gift-days"
                value={brand.gift_days === null ? '' : String(brand.gift_days)}
                disabled={saving}
                onChange={(e) => void saveGift(e.target.value)}
                className={INPUT}>
                <option value="">{t('gift.none')}</option>
                {packages.map((p) => (
                  <option key={p.days} value={p.days}>
                    {t('gift.unit', { days: p.days })}
                  </option>
                ))}
              </select>
            </div>
            {giftMessage && (
              <p role={giftMessage.ok ? 'status' : 'alert'} className={`text-sm ${giftMessage.ok ? 'text-green-800' : 'text-red-700'}`}>
                {giftMessage.text}
              </p>
            )}
          </section>

          <section aria-labelledby="brand-pilot" className="space-y-3 rounded-lg border border-gray-200 bg-white p-4">
            <h3 id="brand-pilot" className="text-sm font-bold uppercase tracking-wider text-gray-700">
              {t('pilot.title')}
            </h3>
            <p className="text-sm text-gray-600">{brand.pilot_starts_at ? t('pilot.intro') : t('pilot.none')}</p>
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <label htmlFor="pilot-starts" className="block text-xs font-semibold text-gray-700">
                  {t('pilot.starts')}
                </label>
                <input id="pilot-starts" type="datetime-local" value={starts} onChange={(e) => setStarts(e.target.value)} className={INPUT} />
              </div>
              <div>
                <label htmlFor="pilot-ends" className="block text-xs font-semibold text-gray-700">
                  {t('pilot.ends')}
                </label>
                <input id="pilot-ends" type="datetime-local" value={ends} onChange={(e) => setEnds(e.target.value)} className={INPUT} />
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => void savePilot()}
                className="rounded-md bg-tuggi-blue px-3 py-1.5 text-sm font-semibold text-white hover:bg-tuggi-blue/90 disabled:opacity-50">
                {t('save')}
              </button>
            </div>
            <p className="text-xs text-gray-600">{t('pilot.hint')}</p>
            {message && (
              <p role={message.ok ? 'status' : 'alert'} className={`text-sm ${message.ok ? 'text-green-800' : 'text-red-700'}`}>
                {message.text}
              </p>
            )}
          </section>

          <section aria-labelledby="brand-routes" className="space-y-3 rounded-lg border border-gray-200 bg-white p-4">
            <h3 id="brand-routes" className="text-sm font-bold uppercase tracking-wider text-gray-700">
              {t('routePartner.title')}
            </h3>
            <RoutePartnerLink clientId={brand.client_id} />
          </section>
        </>
      )}
    </div>
  )
}
