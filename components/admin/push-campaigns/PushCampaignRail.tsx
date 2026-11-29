'use client'

/**
 * The rail of the campaign page (#1318; spec 3.7): the live preview of the field focused last,
 * "send me a test" with exactly what the preview shows, and the last 7 days read from the same
 * list row as `/admin/push-campaigns`, so list and page never disagree.
 */

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { Send } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { TuggiLogo } from '@/components/ui/TuggiLogo'
import { DIM } from '@/components/ui/dense-table'
import { Link } from '@/navigation'
import { fillVariables, pluralVariableOf, reportTypeOf, variablesIn, type PushCampaignRow } from '@/lib/notifications/push-campaigns'
import { variableText, variantLabel, type Translate } from './labels'
import { OpenedValue } from './PushCampaignListContent'
import type { CampaignMeta, Draft } from './draft'
import type { FocusTarget } from './shared'

type TestState = { state: 'idle' } | { state: 'sending' } | { state: 'sent'; at: Date } | { state: 'no_device' } | { state: 'failed' }

export function PushCampaignRail({
  t,
  locale,
  meta,
  draft,
  focus,
  variant,
  row,
}: {
  t: Translate
  locale: string
  meta: CampaignMeta
  draft: Draft
  focus: FocusTarget | null
  variant: string
  row: PushCampaignRow | null
}) {
  const tLanguage = useTranslations('Pages.Marketing.Audience.language')
  const tPreview = useTranslations('Pages.Notifications.preview')
  const [test, setTest] = useState<TestState>({ state: 'idle' })

  const target = focus && focus.variant === variant ? focus : { variant, language: 'pt', form: 'other' as const }
  const forms = meta.forms[target.variant] ?? ['other']
  const form = forms.includes(target.form) ? target.form : 'other'
  const text = draft.texts[target.variant]?.[target.language]?.[form] ?? { title: '', body: '' }
  const samples = Object.fromEntries(
    variablesIn(`${text.title} ${text.body}`).map((name) => [name, variableText(t, meta.module, name, 'example') ?? `{{${name}}}`])
  )
  const title = fillVariables(text.title, samples)
  const body = fillVariables(text.body, samples)
  const caption = [
    variantLabel(t, target.variant),
    tLanguage(target.language),
    forms.length > 1 ? (form === 'one' ? t('texts.form_one', { variable: `{{${pluralVariableOf(meta.variables[target.variant] ?? [])}}}` }) : t('texts.form_other')) : null,
  ]
    .filter(Boolean)
    .join(' · ')

  const sendTest = async () => {
    setTest({ state: 'sending' })
    try {
      const response = await fetch('/api/admin/push-campaigns/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, body }),
      })
      const answer = await response.json().catch(() => null)
      if (answer?.outcome === 'sent') setTest({ state: 'sent', at: new Date() })
      else if (answer?.outcome === 'no_device') setTest({ state: 'no_device' })
      else setTest({ state: 'failed' })
    } catch {
      setTest({ state: 'failed' })
    }
  }

  const number = new Intl.NumberFormat(locale)
  const reportType = reportTypeOf(meta.push_kind)
  const reportHref = reportType ? `/dashboard/reports/push?type=${encodeURIComponent(reportType)}` : '/dashboard/reports/push'

  return (
    <aside className="min-w-0 space-y-4 lg:sticky lg:top-24 lg:self-start">
      <section aria-labelledby="preview-title" className="rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-gray-900">
        <h2 id="preview-title" className="text-lg font-bold text-gray-900 dark:text-white">{t('preview.title')}</h2>
        <p className={`mt-1 text-xs ${DIM}`}>{caption}</p>
        <div className="mt-2 rounded-xl border border-gray-200 bg-white p-3 dark:border-gray-700 dark:bg-gray-900">
          <div className="flex items-center gap-2">
            <TuggiLogo size="sm" showText={false} className="h-5 w-5" />
            <span className={`text-xs ${DIM}`}>
              {tPreview('app_name')} · {tPreview('now')}
            </span>
          </div>
          <p className={`mt-2 line-clamp-1 break-words text-sm font-semibold ${title ? 'text-gray-900 dark:text-white' : DIM}`}>
            {title || tPreview('placeholder_title')}
          </p>
          <p className={`line-clamp-2 break-words text-sm ${body ? 'text-gray-700 dark:text-gray-300' : DIM}`}>
            {body || tPreview('placeholder_body')}
          </p>
        </div>
        <p className={`mt-2 text-xs ${DIM}`}>{t('preview.sample_hint')} {tPreview('truncated')}</p>
        <Button variant="outline" size="sm" className="mt-3" onClick={() => void sendTest()} disabled={!title.trim() || !body.trim() || test.state === 'sending'}>
          <Send className="mr-1.5 h-4 w-4" aria-hidden="true" />
          {test.state === 'sending' ? t('test.sending') : t('test.button')}
        </Button>
        <p className={`mt-1 text-xs ${DIM}`}>{t('test.hint')}</p>
        <div aria-live="polite">
          {test.state === 'sent' ? <p className="mt-2 text-xs text-green-700">{t('test.sent')}</p> : null}
          {test.state === 'no_device' ? <p role="alert" className="mt-2 text-xs text-red-700">{t('test.no_device')}</p> : null}
          {test.state === 'failed' ? <p role="alert" className="mt-2 text-xs text-red-700">{t('test.failed')}</p> : null}
        </div>
      </section>

      {meta.id ? (
        <section aria-labelledby="last7-title" className="rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-gray-900">
          <h2 id="last7-title" className="text-lg font-bold text-gray-900 dark:text-white">{t('report.period_7')}</h2>
          {row && row.sent_7d === 0 ? (
            <p className={`mt-2 text-sm ${DIM}`}>{t('report.empty_title')}</p>
          ) : (
            <div className="mt-2 grid grid-cols-2 gap-3">
              <div className="rounded-lg border border-gray-200 p-3 dark:border-gray-800" title={t('report.sent_hint')}>
                <p className="text-[10px] font-bold uppercase tracking-widest text-gray-500">{t('report.sent')}</p>
                <p className="text-xl font-bold tabular-nums text-gray-900 dark:text-white">
                  {row?.sent_7d === null || row?.sent_7d === undefined ? <span className={`text-sm ${DIM}`}>{t('list.no_data')}</span> : number.format(row.sent_7d)}
                </p>
              </div>
              <div className="rounded-lg border border-gray-200 p-3 dark:border-gray-800" title={t('report.opened_hint')}>
                <p className="text-[10px] font-bold uppercase tracking-widest text-gray-500">{t('report.opened')}</p>
                <p className="text-xl font-bold tabular-nums text-gray-900 dark:text-white">
                  <OpenedValue sent={row?.sent_7d ?? null} opened={row?.opened_7d ?? null} t={t} locale={locale} />
                </p>
              </div>
            </div>
          )}
          <Link href={reportHref} className="mt-3 inline-block text-sm font-semibold text-primary-800 hover:underline dark:text-tuggi-blue">
            {t('report.link')}
          </Link>
        </section>
      ) : null}
    </aside>
  )
}
