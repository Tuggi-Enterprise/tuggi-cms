'use client'

/**
 * /admin/partner-brand (#1257, epic #1248): the curator's side of the Tuggi do parceiro, wave 1.
 * Contract `docs/contracts/tuggi-do-parceiro.md` §5.
 *
 * - Logos to decide (BR-B2B-070 item 2): nothing of the partner reaches the tourist before a human
 *   approves it here.
 * - Place suggestions to answer (#1261, BR-B2B-073 item 3.b), under the logos: link to a POI,
 *   create it, or refuse with a reason (`PlaceSuggestionQueue`).
 * - The brand term in days (item 7) and the three switches (item 4 and the gift per platform). The
 *   writes go to the routes that already own them: `/api/admin/reward-settings` and
 *   `/api/admin/trip-reminder/switches`; this page only names the keys of this product.
 * - The price of each gift package (item 9), optional and empty for now.
 *
 * The pilot of each partner lives in the client record, tab Marca (`BrandTab`).
 * Page gate: `resolveAccess` (proxy, admin only). API gate: `withAuth({ roles: ['admin'] })`.
 *
 * Frame: the page of several sections (docs/design/padrao-paginas-cms.md 5, #1320): two queues and
 * two settings of different nature, so the rail holds the title and one entry per section, and the
 * content shows the open one under the bar that names it.
 */

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { AlertCircle, BadgeCheck } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { cn } from '@/lib/utils'
import { CELL, HEAD_SOLO } from '@/components/ui/dense-table'
import {
  CHECKBOX,
  ERROR_PANEL,
  FIELD_HINT,
  FIELD_INPUT,
  FIELD_LABEL,
  ICON_BOX,
  MAIN,
  NAV_ITEM,
  NAV_ITEM_ACTIVE,
  NAV_ITEM_IDLE,
  PAGE,
  PAGE_ROW,
  PAGE_SUBTITLE,
  PAGE_TITLE,
  PANEL,
  SAVE_ACTION,
  SECTION_CARD,
  SIDEBAR,
  SIDEBAR_PANEL,
  STATE_PANEL,
  TOOLBAR_LABEL,
} from '@/components/ui/page-shell'
import {
  BRAND_TERM_KEY,
  formatMoneyInput,
  parseMoneyInput,
  partnerBrandHref,
  switchId,
  type GiftPackage,
  type PartnerBrandError,
  type PartnerBrandSettings,
  type PartnerSwitch,
  type PendingLogo,
} from '@/lib/partner-brand/brand'
import { parseRewardValue, validateRewardValue } from '@/lib/rewards/settings'
import { PendingLogoCard } from './PendingLogoCard'
import { PlaceSuggestionQueue, type QueueNotice } from './PlaceSuggestionQueue'
import { usePartnerBrandErrorText } from './usePartnerBrandErrorText'

/** The sections of the rail, in the order of the work: the two queues first, then the settings. */
const SECTIONS = ['logos', 'suggestions', 'settings', 'packages'] as const
type Section = (typeof SECTIONS)[number]
/** The title of each section, the one its block had when the four were stacked. */
const SECTION_TITLE_KEY: Record<Section, string> = {
  logos: 'logo.queueTitle',
  suggestions: 'suggestions.queueTitle',
  settings: 'settingsTitle',
  packages: 'packages.title',
}
/** The id of the bar heading that names the open section (`aria-labelledby` of the section). */
const headingId = (section: Section) => `partner-${section}`

/** The refusal of a route this page borrows (reward settings, switches) in this page's words. */
function borrowedError(code: unknown): PartnerBrandError {
  if (code === 'forbidden') return { code: 'forbidden' }
  if (code === 'invalid_value' || code === 'invalid_body' || code === 'above_cap') return { code: 'invalid_value' }
  return { code: 'write_failed' }
}

export function PartnerBrandPageContent() {
  const t = useTranslations('PartnerBrand')
  const errorText = usePartnerBrandErrorText()
  const [logos, setLogos] = useState<PendingLogo[] | null>(null)
  const [settings, setSettings] = useState<PartnerBrandSettings | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<QueueNotice | null>(null)
  const [section, setSection] = useState<Section>('logos')

  const loadLogos = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/partner-brand/logos')
      const data = await res.json()
      if (!res.ok) return setError(errorText(data.error))
      setLogos(data.logos ?? [])
    } catch {
      setError(errorText({ code: 'read_failed' }))
    }
  }, [errorText])

  const loadSettings = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/partner-brand/settings')
      const data = await res.json()
      if (!res.ok) return setError(errorText(data.error))
      setSettings(data as PartnerBrandSettings)
    } catch {
      setError(errorText({ code: 'read_failed' }))
    }
  }, [errorText])

  useEffect(() => {
    void loadLogos()
    void loadSettings()
  }, [loadLogos, loadSettings])

  const onDecided = (outcome: 'approved' | 'rejected' | 'stale') => {
    if (outcome !== 'stale') setNotice({ ok: true, text: t(`logo.done_${outcome}`) })
    void loadLogos()
  }

  const loadingPanel = <p className={cn(STATE_PANEL, 'text-sm text-gray-500 dark:text-gray-400')}>{t('loading')}</p>

  return (
    <div className={PAGE}>
      <div className={PAGE_ROW}>
        <aside className={SIDEBAR}>
          <div className={SIDEBAR_PANEL}>
            <div className="p-6">
              <div className="flex items-center gap-3">
                <div className={ICON_BOX}>
                  <BadgeCheck className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />
                </div>
                <h1 className={PAGE_TITLE}>{t('title')}</h1>
              </div>
              <p className={PAGE_SUBTITLE}>{t('subtitle')}</p>

              <nav aria-label={t('title')} className="mt-5 flex flex-col gap-1">
                {SECTIONS.map((option) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => setSection(option)}
                    aria-current={section === option ? 'page' : undefined}
                    className={cn(NAV_ITEM, section === option ? NAV_ITEM_ACTIVE : NAV_ITEM_IDLE)}>
                    {t(SECTION_TITLE_KEY[option])}
                    {/* Counter in text, gone at zero (section 5): the logos waiting for a decision. */}
                    {option === 'logos' && logos && logos.length > 0 && ` ${logos.length}`}
                  </button>
                ))}
              </nav>
            </div>
          </div>
        </aside>

        <div className={MAIN}>
          {/* The bar of section 5, without sticky. A div, not a main: the layout of the admin
              group already has the page's main. */}
          <div className="mb-6 rounded-3xl border border-gray-200 bg-white/80 shadow-2xl shadow-black/5 backdrop-blur-xl dark:border-gray-800 dark:bg-gray-900/80">
            <div className="p-4 pl-6">
              <span className={TOOLBAR_LABEL}>{t('title')}</span>
              <h2 id={headingId(section)} className="truncate text-lg font-bold leading-none text-gray-900 dark:text-white">
                {t(SECTION_TITLE_KEY[section])}
              </h2>
            </div>
          </div>

          {error && (
            <div role="alert" className={cn(ERROR_PANEL, 'mb-6 flex items-center gap-2 text-sm text-red-800 dark:text-red-300')}>
              <AlertCircle size={16} aria-hidden="true" /> {error}
            </div>
          )}
          {notice && (
            <p
              role={notice.ok ? 'status' : 'alert'}
              className={`mb-6 rounded-xl border px-3 py-2 text-sm ${
                notice.ok
                  ? 'border-green-200 bg-green-50 text-green-800 dark:border-green-900 dark:bg-green-950/40 dark:text-green-300'
                  : 'border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300'
              }`}>
              {notice.text}
            </p>
          )}

          {section === 'logos' && (
            <section aria-labelledby={headingId('logos')} className="space-y-3">
              <p className="text-sm text-gray-600 dark:text-gray-400">{t('logo.queueIntro')}</p>
              {logos === null ? (
                loadingPanel
              ) : logos.length === 0 ? (
                <p className={cn(STATE_PANEL, 'text-sm text-gray-500 dark:text-gray-400')}>{t('logo.queueEmpty')}</p>
              ) : (
                <ul className="m-0 flex flex-col gap-4 p-0">
                  {logos.map((logo) => (
                    <PendingLogoCard
                      key={`${logo.client_id}:${logo.logo_path}`}
                      clientId={logo.client_id}
                      logoPath={logo.logo_path}
                      logoUrl={logo.logo_url}
                      approvedLogoUrl={logo.approved_logo_url}
                      submittedAt={logo.logo_submitted_at}
                      title={
                        <Link
                          href={partnerBrandHref(logo.client_id)}
                          className="underline-offset-2 hover:underline">
                          {logo.client_name ?? t('logo.noName')}
                        </Link>
                      }
                      onDecided={onDecided}
                    />
                  ))}
                </ul>
              )}
            </section>
          )}

          {section === 'suggestions' && (
            <section aria-labelledby={headingId('suggestions')} className="space-y-3">
              <p className="text-sm text-gray-600 dark:text-gray-400">{t('suggestions.queueIntro')}</p>
              <PlaceSuggestionQueue onNotice={setNotice} />
            </section>
          )}

          {section === 'settings' && (settings ? <TermAndSwitches settings={settings} onChanged={loadSettings} /> : loadingPanel)}
          {section === 'packages' && (settings ? <Packages packages={settings.packages} onChanged={loadSettings} /> : loadingPanel)}
        </div>
      </div>
    </div>
  )
}

function TermAndSwitches({ settings, onChanged }: { settings: PartnerBrandSettings; onChanged: () => void }) {
  const t = useTranslations('PartnerBrand')
  const errorText = usePartnerBrandErrorText()
  const [term, setTerm] = useState(settings.term_days === null ? '' : String(settings.term_days))
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)

  const saveTerm = async () => {
    const value = parseRewardValue(term)
    if (validateRewardValue(value, 'days')) return setMessage({ ok: false, text: errorText({ code: 'invalid_value' }) })
    setBusy('term')
    setMessage(null)
    try {
      const res = await fetch('/api/admin/reward-settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: BRAND_TERM_KEY, value }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) return setMessage({ ok: false, text: errorText(borrowedError(data.error?.code)) })
      setMessage({ ok: true, text: t('term.saved', { days: value }) })
      onChanged()
    } catch {
      setMessage({ ok: false, text: errorText({ code: 'write_failed' }) })
    } finally {
      setBusy(null)
    }
  }

  const toggle = async (row: PartnerSwitch) => {
    setBusy(row.key)
    setMessage(null)
    try {
      const res = await fetch('/api/admin/trip-reminder/switches', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: row.key, is_on: !row.is_on }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) return setMessage({ ok: false, text: errorText(borrowedError(data.error?.code)) })
      setMessage({ ok: true, text: t(row.is_on ? 'switches.saved_off' : 'switches.saved_on', { label: t(`switches.items.${switchId(row.key)}.label`) }) })
      onChanged()
    } catch {
      setMessage({ ok: false, text: errorText({ code: 'write_failed' }) })
    } finally {
      setBusy(null)
    }
  }

  return (
    <section aria-labelledby={headingId('settings')} className={SECTION_CARD}>
      {message && (
        <p
          role={message.ok ? 'status' : 'alert'}
          className={`mb-4 text-sm ${message.ok ? 'text-green-800 dark:text-green-300' : 'text-red-700 dark:text-red-400'}`}>
          {message.text}
        </p>
      )}

      <div>
        <label htmlFor="partner-term" className={FIELD_LABEL}>
          {t('term.label')}
        </label>
        <div className="mt-1 flex items-center gap-2">
          <input
            id="partner-term"
            inputMode="numeric"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void saveTerm()}
            className={cn(FIELD_INPUT, 'w-24')}
          />
          <span className="text-sm text-gray-600 dark:text-gray-400">{t('term.unit')}</span>
          <button type="button" disabled={busy !== null} onClick={() => void saveTerm()} className={SAVE_ACTION}>
            {t('save')}
          </button>
        </div>
        <p className={FIELD_HINT}>{settings.term_days === null ? t('term.missing') : t('term.hint')}</p>
      </div>

      <ul className="mt-5 flex flex-col gap-3 p-0">
        {settings.switches.map((row) => {
          const id = switchId(row.key)
          return (
            <li key={row.key} className="flex list-none items-start gap-3">
              <input
                id={`partner-switch-${id}`}
                type="checkbox"
                checked={row.is_on}
                disabled={busy !== null}
                onChange={() => void toggle(row)}
                className={cn(CHECKBOX, 'mt-1')}
              />
              <label htmlFor={`partner-switch-${id}`} className="text-sm">
                <span className="font-semibold text-gray-900 dark:text-white">{t(`switches.items.${id}.label`)}</span>
                <span className="ml-2 text-xs text-gray-600 dark:text-gray-400">{row.is_on ? t('switches.on') : t('switches.off')}</span>
                <span className="block text-xs text-gray-600 dark:text-gray-400">{t(`switches.items.${id}.hint`)}</span>
              </label>
            </li>
          )
        })}
        {settings.switches.length === 0 && <li className="list-none text-sm text-gray-600 dark:text-gray-400">{t('switches.missing')}</li>}
      </ul>
    </section>
  )
}

function Packages({ packages, onChanged }: { packages: GiftPackage[]; onChanged: () => void }) {
  const t = useTranslations('PartnerBrand')
  return (
    <section aria-labelledby={headingId('packages')} className="space-y-3">
      <p className="text-sm text-gray-600 dark:text-gray-400">{t('packages.intro')}</p>
      {/* The dense table (DS-COMPONENTE-081) in its panel; it scrolls sideways at 390. */}
      <div className={`${PANEL} overflow-x-auto`}>
        <table className="w-full border-collapse">
          <thead>
            <tr>
              <th scope="col" className={HEAD_SOLO}>{t('packages.days')}</th>
              <th scope="col" className={HEAD_SOLO}>{t('packages.price')}</th>
              <th scope="col" className={HEAD_SOLO}>{t('packages.currency')}</th>
              <th scope="col" className={HEAD_SOLO} />
            </tr>
          </thead>
          <tbody>
            {packages.map((p) => (
              <PackageRow key={p.days} pkg={p} onChanged={onChanged} />
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function PackageRow({ pkg, onChanged }: { pkg: GiftPackage; onChanged: () => void }) {
  const t = useTranslations('PartnerBrand')
  const errorText = usePartnerBrandErrorText()
  const [price, setPrice] = useState(formatMoneyInput(pkg.price_cents))
  const [currency, setCurrency] = useState(pkg.price_currency ?? '')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)

  const save = async () => {
    const cents = parseMoneyInput(price)
    if (cents !== null && Number.isNaN(cents)) return setMessage({ ok: false, text: errorText({ code: 'invalid_price' }) })
    setBusy(true)
    setMessage(null)
    try {
      const res = await fetch('/api/admin/partner-brand/packages', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ days: pkg.days, price_cents: cents, price_currency: currency.trim() || null }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) return setMessage({ ok: false, text: errorText(data.error) })
      setMessage({ ok: true, text: t('packages.saved') })
      onChanged()
    } catch {
      setMessage({ ok: false, text: errorText({ code: 'write_failed' }) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <tr className="border-t border-gray-100 dark:border-gray-800">
      <td className={cn(CELL, 'font-semibold')}>{t('packages.daysValue', { days: pkg.days })}</td>
      <td className={CELL}>
        <input
          aria-label={t('packages.priceOf', { days: pkg.days })}
          inputMode="decimal"
          value={price}
          placeholder={t('packages.pricePlaceholder')}
          onChange={(e) => setPrice(e.target.value)}
          className={cn(FIELD_INPUT, 'w-28 py-2')}
        />
      </td>
      <td className={CELL}>
        <input
          aria-label={t('packages.currencyOf', { days: pkg.days })}
          value={currency}
          maxLength={3}
          placeholder="BRL"
          onChange={(e) => setCurrency(e.target.value.toUpperCase())}
          className={cn(FIELD_INPUT, 'w-20 py-2 uppercase tracking-wider')}
        />
      </td>
      <td className={CELL}>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={busy} onClick={() => void save()} className={SAVE_ACTION}>
            {t('save')}
          </button>
          {message && (
            <span
              role={message.ok ? 'status' : 'alert'}
              className={`text-xs ${message.ok ? 'text-green-800 dark:text-green-300' : 'text-red-700 dark:text-red-400'}`}>
              {message.text}
            </span>
          )}
        </div>
      </td>
    </tr>
  )
}
