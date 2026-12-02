'use client'

/**
 * The Texts tab of the campaign drawer (#1318; spec 3.3, 10.5): the variables of the variant, the
 * variants (order arrows only where the order decides, `ORDERED_MODULES`), and the grid of the six
 * languages with title and body, both forms where the database carries a plural. "Translate from
 * Portuguese" fills the five other languages without saving (BR-COMUNICACAO-019 12.e); "undo"
 * brings back what was there until the next save.
 */

import { Fragment, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { ChevronDown, ChevronUp, FileText, Languages } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { CharCount } from '@/components/ui/CharCount'
import { CELL, DIM, HEAD_SOLO } from '@/components/ui/dense-table'
import { FIELD_INPUT, FIELD_INPUT_INVALID, FIELD_LABEL, SECTION_CARD, SECTION_TITLE } from '@/components/ui/page-shell'
import {
  ORDERED_MODULES,
  PUSH_BODY_MAX,
  PUSH_CAMPAIGN_LANGUAGES,
  TRANSLATION_TARGETS,
  limitsOf,
  measurePushText,
  pluralVariableOf,
  stripVariables,
  textFieldId,
  variantOrderHint,
  type DraftProblem,
  type DraftWarning,
  type PushCampaignForm,
  type PushText,
} from '@/lib/notifications/push-campaigns'
import { variableText, variantLabel, type Translate } from './labels'
import type { CampaignMeta, Draft } from './draft'
import { FieldError, type FocusTarget, type Update } from './shared'

type ByLanguage = Draft['texts'][string]

interface Props {
  t: Translate
  meta: CampaignMeta
  draft: Draft
  update: Update
  variant: string
  setVariant: (variant: string) => void
  setFocus: (focus: FocusTarget) => void
  problemOf: (field: string) => DraftProblem | undefined
  warningOf: (field: string) => DraftWarning | undefined
  problems: DraftProblem[]
}


export function PushCampaignTexts({ t, meta, draft, update, variant, setVariant, setFocus, problemOf, warningOf, problems }: Props) {
  const tLanguage = useTranslations('Pages.Marketing.Audience.language')
  const lastField = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null)
  const [translate, setTranslate] = useState<'idle' | 'translating' | 'done' | 'failed'>('idle')
  const [undo, setUndo] = useState<{ variant: string; texts: ByLanguage } | null>(null)
  const [machine, setMachine] = useState<Set<string>>(new Set())

  const variants = draft.variantOrder
  const forms = meta.forms[variant] ?? ['other']
  const variables = meta.variables[variant] ?? []
  const limits = limitsOf(meta.limits, variant)
  /** The inbox letter of the welcome is paragraphs, not a push line: a taller field. */
  const bodyRows = limits.body > PUSH_BODY_MAX ? 6 : 2
  const byLanguage: ByLanguage = draft.texts[variant] ?? {}
  const ordered = ORDERED_MODULES.includes(meta.module)

  const setText = (language: string, form: PushCampaignForm, part: 'title' | 'body', value: string) => {
    update((d) => {
      const current = d.texts[variant] ?? {}
      const byForm = current[language] ?? {}
      const text: PushText = { title: byForm[form]?.title ?? '', body: byForm[form]?.body ?? '', [part]: value }
      return { texts: { ...d.texts, [variant]: { ...current, [language]: { ...byForm, [form]: text } } } }
    })
    if (machine.has(`${variant}:${language}`)) {
      setMachine((m) => {
        const next = new Set(m)
        next.delete(`${variant}:${language}`)
        return next
      })
    }
  }

  const insertVariable = (name: string) => {
    const el = lastField.current
    if (!el || !el.id.startsWith(`text:${variant}:`)) return
    const [, , language, form, part] = el.id.split(':') as [string, string, string, PushCampaignForm, 'title' | 'body']
    const token = `{{${name}}}`
    const start = el.selectionStart ?? el.value.length
    const end = el.selectionEnd ?? start
    setText(language, form, part, el.value.slice(0, start) + token + el.value.slice(end))
    requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(start + token.length, start + token.length)
    })
  }

  const move = (index: number, delta: -1 | 1) => {
    update((d) => {
      const order = [...d.variantOrder]
      const target = index + delta
      if (target < 0 || target >= order.length) return {}
      ;[order[index], order[target]] = [order[target], order[index]]
      return { variantOrder: order }
    })
  }

  const ptReady = forms.every((form) => {
    const pt = byLanguage.pt?.[form]
    return (
      !!pt?.title.trim() &&
      !!pt?.body.trim() &&
      measurePushText(pt.title) <= limits.title &&
      measurePushText(pt.body) <= limits.body
    )
  })

  const runTranslate = async () => {
    const pt = byLanguage.pt ?? {}
    setTranslate('translating')
    try {
      const response = await fetch('/api/admin/push-campaigns/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(forms.includes('one') ? { other: pt.other, one: pt.one } : { other: pt.other }),
      })
      const body = await response.json().catch(() => null)
      if (!response.ok || !body?.translations) throw new Error('translate')
      setUndo({ variant, texts: byLanguage })
      update((d) => {
        const current = { ...(d.texts[variant] ?? {}) }
        for (const language of TRANSLATION_TARGETS) current[language] = body.translations[language]
        return { texts: { ...d.texts, [variant]: current } }
      })
      setMachine((m) => new Set([...m, ...TRANSLATION_TARGETS.map((l) => `${variant}:${l}`)]))
      setTranslate('done')
    } catch {
      setTranslate('failed')
    }
  }

  const undoTranslation = () => {
    if (!undo) return
    update((d) => ({ texts: { ...d.texts, [undo.variant]: undo.texts } }))
    setMachine((m) => new Set([...m].filter((key) => !key.startsWith(`${undo.variant}:`))))
    setUndo(null)
    setTranslate('idle')
  }

  const filledLanguages = (key: string) =>
    PUSH_CAMPAIGN_LANGUAGES.filter((language) => {
      const entry = draft.texts[key]?.[language]
      return (meta.forms[key] ?? ['other']).every((form) => entry?.[form]?.title.trim() && entry?.[form]?.body.trim())
    })

  const translating = translate === 'translating'

  return (
    <section aria-labelledby="texts-title" className={SECTION_CARD}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h3 id="texts-title" className={cn(SECTION_TITLE, 'mb-0')}>
          <FileText className="h-4 w-4 text-tuggi-blue" aria-hidden="true" />
          {t('texts.title')}
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          {undo && undo.variant === variant ? (
            <Button variant="ghost" size="sm" onClick={undoTranslation}>{t('texts.undo_translation')}</Button>
          ) : null}
          <Button
            variant="outline"
            size="sm"
            className="dark:text-gray-100"
            onClick={() => void runTranslate()}
            disabled={!ptReady || translating}
            title={ptReady ? t('texts.translate_hint') : t('texts.translate_needs_pt')}
          >
            <Languages className="mr-1.5 h-4 w-4" aria-hidden="true" />
            {translating ? t('texts.translating') : t('texts.translate')}
          </Button>
        </div>
      </div>
      {!ptReady ? <p className={`mt-1 text-right text-xs ${DIM}`}>{t('texts.translate_needs_pt')}</p> : null}
      {translate === 'done' ? (
        <p role="status" className={`mt-1 text-right text-xs ${DIM}`}>{t('texts.translated', { count: TRANSLATION_TARGETS.length })}</p>
      ) : null}
      {translate === 'failed' ? (
        <p role="alert" className="mt-2 flex flex-wrap items-center justify-end gap-2 text-sm text-red-700">
          {t('texts.translate_failed')}
          <Button variant="ghost" size="sm" onClick={() => void runTranslate()}>{t('texts.retry')}</Button>
        </p>
      ) : null}

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">
        <span className="font-semibold text-gray-700 dark:text-gray-200">{t('variables.title')}:</span>
        {variables.length === 0 ? (
          <span className={DIM}>{t('variables.none')}</span>
        ) : (
          variables.map((name) => (
            <span key={name} className="inline-flex items-center gap-1.5">
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => insertVariable(name)}
                title={t('variables.hint')}
                className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-xs text-gray-900 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-100"
              >
                {`{{${name}}}`}
              </button>
              {variableText(t, meta.module, name, 'label') ? <span className={DIM}>{variableText(t, meta.module, name, 'label')}</span> : null}
            </span>
          ))
        )}
      </div>

      {variants.length > 1 ? (
        <div className="mt-4">
          <div className="overflow-x-auto rounded-lg border border-gray-200 dark:border-gray-800">
            <table className="w-full border-collapse">
              <caption className="sr-only">{t('variants.title')}</caption>
              <thead>
                <tr>
                  <th scope="col" className={`${HEAD_SOLO} w-10`}>{t('variants.col_position')}</th>
                  <th scope="col" className={HEAD_SOLO}>{t('variants.col_variant')}</th>
                  <th scope="col" className={HEAD_SOLO}>{t('variants.col_languages')}</th>
                  {ordered ? <th scope="col" className={`${HEAD_SOLO} w-24`}>{t('variants.col_order')}</th> : null}
                </tr>
              </thead>
              <tbody>
                {variants.map((key, index) => {
                  const filled = filledLanguages(key)
                  const missing = PUSH_CAMPAIGN_LANGUAGES.filter((l) => !filled.includes(l))
                  const label = variantLabel(t, key)
                  const hasError = problems.some((p) => p.variant === key)
                  return (
                    <tr
                      key={key}
                      onClick={() => setVariant(key)}
                      aria-current={key === variant ? 'true' : undefined}
                      className={`cursor-pointer border-t border-gray-100 dark:border-gray-800 ${key === variant ? 'bg-tuggi-blue/5' : 'hover:bg-gray-50 dark:hover:bg-gray-800/50'} ${hasError ? 'text-red-700' : ''}`}
                    >
                      <td className={`${CELL} tabular-nums`}>{index + 1}</td>
                      <td className={CELL}>
                        <button type="button" onClick={() => setVariant(key)} className={`text-left ${key === variant ? 'font-semibold' : ''} ${hasError ? 'text-red-700' : ''}`}>
                          {label}
                        </button>
                      </td>
                      <td className={`${CELL} whitespace-nowrap`}>
                        {missing.length === 0 ? (
                          <span className={DIM}>{t('variants.languages_full', { count: filled.length, total: PUSH_CAMPAIGN_LANGUAGES.length })}</span>
                        ) : (
                          t('variants.languages_missing', { count: filled.length, total: PUSH_CAMPAIGN_LANGUAGES.length, missing: missing.join(', ') })
                        )}
                      </td>
                      {ordered ? (
                        <td className={`${CELL} py-0 whitespace-nowrap`}>
                          <Button variant="ghost" size="icon" className="h-8 w-8" disabled={index === 0} aria-label={t('variants.move_up', { variant: label })} onClick={(e) => { e.stopPropagation(); move(index, -1) }}>
                            <ChevronUp className="h-4 w-4" aria-hidden="true" />
                          </Button>
                          <Button variant="ghost" size="icon" className="h-8 w-8" disabled={index === variants.length - 1} aria-label={t('variants.move_down', { variant: label })} onClick={(e) => { e.stopPropagation(); move(index, 1) }}>
                            <ChevronDown className="h-4 w-4" aria-hidden="true" />
                          </Button>
                        </td>
                      ) : null}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <p className={`mt-1 text-xs ${DIM}`}>{t(`variants.${variantOrderHint(meta.module)}`)}</p>
        </div>
      ) : null}

      <div className="mt-4 divide-y divide-gray-100 dark:divide-gray-800">
        {PUSH_CAMPAIGN_LANGUAGES.map((language) => {
          const isMachine = machine.has(`${variant}:${language}`)
          const locked = translating && language !== 'pt'
          return (
            <div key={language} className={`grid grid-cols-1 gap-2 py-3 md:grid-cols-[90px_minmax(0,1fr)] ${locked ? 'opacity-60' : ''}`}>
              <div className="pt-1 text-sm font-semibold text-gray-900 dark:text-white">
                {tLanguage(language)}
                {language === 'pt' ? <span className={`ml-1 block text-xs font-normal ${DIM}`}>{t('texts.base')}</span> : null}
                {isMachine ? <span className={`block text-xs font-normal ${DIM}`}>{t('texts.machine')}</span> : null}
              </div>
              <div className="min-w-0 space-y-3">
                {forms.map((form) => {
                  const text = byLanguage[language]?.[form] ?? { title: '', body: '' }
                  return (
                    <Fragment key={form}>
                      {forms.length > 1 ? (
                        <p className={`text-xs font-semibold ${DIM}`}>
                          {form === 'one' ? t('texts.form_one', { variable: `{{${pluralVariableOf(variables)}}}` }) : t('texts.form_other')}
                        </p>
                      ) : null}
                      <div className="grid grid-cols-1 gap-3 2xl:grid-cols-[260px_minmax(0,1fr)]">
                        {(['title', 'body'] as const).map((part) => {
                          const id = textFieldId(variant, language, form, part)
                          const problem = problemOf(id)
                          const warning = warningOf(id)
                          const max = limits[part]
                          const common = {
                            id,
                            value: text[part],
                            readOnly: locked,
                            onFocus: (event: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
                              lastField.current = event.currentTarget
                              setFocus({ variant, language, form, part })
                            },
                            'aria-invalid': problem ? true : undefined,
                            'aria-describedby': problem ? `${id}-error` : undefined,
                          }
                          return (
                            <div key={part} className="min-w-0">
                              <div className="flex items-baseline justify-between">
                                <label htmlFor={id} className={FIELD_LABEL}>
                                  {part === 'title' ? t('texts.title_label') : t('texts.body_label')}
                                </label>
                                <CharCount value={stripVariables(text[part])} max={max} className={measurePushText(text[part]) > max ? 'text-red-700' : undefined} />
                              </div>
                              {part === 'title' ? (
                                <input {...common} className={cn(FIELD_INPUT, problem && FIELD_INPUT_INVALID)} onChange={(event) => setText(language, form, part, event.target.value)} />
                              ) : (
                                <textarea {...common} className={cn(FIELD_INPUT, problem && FIELD_INPUT_INVALID, 'resize-none')} rows={bodyRows} onChange={(event) => setText(language, form, part, event.target.value)} />
                              )}
                              <FieldError id={id} t={t} problem={problem} />
                              {warning ? <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">{t('texts.warnings.variable_missing', warning.values ?? {})}</p> : null}
                            </div>
                          )
                        })}
                      </div>
                    </Fragment>
                  )
                })}
              </div>
            </div>
          )
        })}
      </div>
      <p className={`mt-2 text-xs ${DIM}`}>{t('texts.counter_hint')} {t('texts.fallback_hint')}</p>
    </section>
  )
}
