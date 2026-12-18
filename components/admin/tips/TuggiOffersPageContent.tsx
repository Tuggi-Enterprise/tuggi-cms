'use client'

/**
 * /admin/offers (#1612, spec 1609 §7, m04): the offers of the Tuggi itself (BR-B2B-079 item 2.c, "ofertas da Tuggi pelo
 * CMS"): the Tuggi's own coupon or affiliate code (the eSIM, for instance), for creators to hang on a tip, and the queue
 * of the offers of creators and places waiting for a person (item 8). The seal is the curator's choice, no default
 * (item 4.b). The offer cannot promise hours, pass, subscription or access (item 7); the name has up to 60 characters,
 * what it gives up to 140 (item 6) and the instruction up to 160 (BR-B2B-080 item 2); the server has the last word.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { useFormatter, useTranslations } from 'next-intl'
import { Megaphone, Plus, RefreshCw } from 'lucide-react'
import { cn } from '@/lib/utils'
import { DialogShell } from '@/components/admin/credit/DialogShell'
import { CELL, DIM, DenseTableScroller, HEAD_SOLO, HEAD_SOLO_NUM, NUM, ROW_HEAD } from '@/components/ui/dense-table'
import {
  ERROR_PANEL, FIELD_ERROR, FIELD_HINT, FIELD_INPUT, FIELD_LABEL, ICON_BOX, PAGE, PAGE_COLUMN, PANEL, PRIMARY_ACTION,
  SAVE_ACTION, SECONDARY_ACTION, SPINNER, STATE_PANEL, STATUS_PILL, TABLE_ROW, TOOLBAR, TOOLBAR_COUNT, TOOLBAR_LABEL, TOOLBAR_ROW,
} from '@/components/ui/page-shell'
import {
  OFFER_BENEFIT_MAX, OFFER_CODE_MAX, OFFER_INSTRUCTION_MAX, OFFER_NAME_MAX, TUGGI_OFFER_SEALS, tuggiOfferProblem,
  type NewTuggiOffer, type OfferField, type RedeemWay, type TuggiOffer,
} from '@/lib/tips/tips'
import { httpTipsGateway } from '@/lib/tips/tips-http-gateway'
import { type TipsError, type TipsGateway } from '@/lib/tips/tips-gateway'
import { OfferContact } from './OfferContact'
import { OfferQueue } from './OfferQueue'

const REDEEMS: RedeemWay[] = ['spoken_code', 'link', 'call', 'whatsapp']
const EMPTY_OFFER: NewTuggiOffer = {
  name: '', benefit: '', seal: null, redeem: 'spoken_code', code: '', link: '', phone: '', whatsapp: '', instruction: '', validUntil: null,
}

export function TuggiOffersPageContent({ gateway = httpTipsGateway }: { gateway?: TipsGateway }) {
  const t = useTranslations('Pages.Tips')
  const format = useFormatter()
  const [rows, setRows] = useState<TuggiOffer[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<TipsError | null>(null)
  const [creating, setCreating] = useState(false)
  const [notice, setNotice] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    const res = await gateway.listTuggiOffers()
    if (res.ok) setRows(res.data)
    else setError(res.error)
    setLoading(false)
  }, [gateway])

  useEffect(() => { void load() }, [load])

  const retire = async (offer: TuggiOffer) => {
    const res = await gateway.retireTuggiOffer(offer.id)
    setNotice(res.ok ? t('offers.retired', { name: offer.title }) : t('review.failed'))
    if (res.ok) void load()
  }

  return (
    <div className={PAGE}>
      <div className={PAGE_COLUMN}>
        <div className={cn(TOOLBAR, 'mb-4')}>
          <div className={TOOLBAR_ROW}>
            <div className="flex flex-wrap items-center gap-x-8 gap-y-3 pl-2">
              <div className="flex items-center gap-3">
                <div className={ICON_BOX}><Megaphone className="h-5 w-5 text-tuggi-blue" aria-hidden="true" /></div>
                <div className="flex flex-col">
                  <h1 className={TOOLBAR_LABEL}>{t('offers.title')}</h1>
                  <span className={TOOLBAR_COUNT}>{loading || error ? ' ' : rows.length}</span>
                </div>
              </div>
              <div className="hidden h-8 w-px bg-gray-200 dark:bg-gray-800 lg:block" aria-hidden="true" />
              <p className="max-w-md text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">{t('offers.lead')}</p>
            </div>
            <div className="pr-2">
              <button type="button" onClick={() => setCreating(true)} className={PRIMARY_ACTION}>
                <Plus className="h-4 w-4" aria-hidden="true" /> {t('offers.create')}
              </button>
            </div>
          </div>
        </div>

        <p aria-live="polite" className="sr-only">{notice}</p>
        {notice && <p className="mb-3 text-sm text-gray-700 dark:text-gray-300">{notice}</p>}

        <OfferQueue gateway={gateway} onNotice={setNotice} />

        {loading ? (
          <div role="status" className={cn(STATE_PANEL, 'flex flex-col items-center')}>
            <div className={SPINNER} />
            <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500">{t('loading')}</p>
          </div>
        ) : error ? (
          <div role="alert" className={ERROR_PANEL}>
            <p className="text-sm text-red-800 dark:text-red-300">{t('review.failed')}</p>
            <button type="button" onClick={() => void load()} className={cn(SECONDARY_ACTION, 'mt-4 inline-flex items-center gap-2')}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" /> {t('retry')}
            </button>
          </div>
        ) : rows.length === 0 ? (
          <div className={STATE_PANEL}><p className="text-gray-500 dark:text-gray-400">{t('offers.empty')}</p></div>
        ) : (
          <div className={cn(PANEL, 'overflow-hidden')}>
            <DenseTableScroller>
              <table className="w-full border-collapse">
                <caption className="sr-only">{t('offers.title')}</caption>
                <thead>
                  <tr>
                    <th scope="col" className={cn(HEAD_SOLO, 'left-0 z-20')}>{t('offers.nameLabel')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('offers.seal')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('offers.redeem')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('offers.contact')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('columns.state')}</th>
                    <th scope="col" className={HEAD_SOLO_NUM}>{t('offers.inPackages')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('offers.validUntil')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('columns.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((o) => (
                    <tr key={o.id} className={TABLE_ROW}>
                      <th scope="row" className={cn(ROW_HEAD, 'whitespace-normal')}>
                        <span className="font-bold text-gray-900 dark:text-white">{o.title}</span>
                        <span className={cn(DIM, 'block text-xs font-normal')}>{o.benefit}</span>
                      </th>
                      <td className={CELL}>{t(`review.seal.${o.seal}`)}</td>
                      <td className={CELL}>{o.redeem.map((w) => t(`offers.redeemWay.${w}`)).join(', ')}</td>
                      <td className={cn(CELL, 'text-xs')}><OfferContact contact={o.contact} className="grid-cols-[5rem_1fr]" /></td>
                      <td className={CELL}><span className={cn(STATUS_PILL.base, o.active ? STATUS_PILL.on : STATUS_PILL.off)}>{t(o.active ? 'offers.active' : 'offers.retiredState')}</span></td>
                      <td className={NUM}>{o.packages}</td>
                      <td className={cn(CELL, DIM, 'text-xs')}>{o.validUntil ? format.dateTime(new Date(o.validUntil), { dateStyle: 'medium' }) : t('offers.noEnd')}</td>
                      <td className={CELL}>
                        {o.active && (
                          <button type="button" onClick={() => void retire(o)} className="text-xs font-semibold text-red-700 underline dark:text-red-400">{t('offers.retire')}</button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DenseTableScroller>
          </div>
        )}
      </div>
      {creating && (
        <CreateOfferDialog
          gateway={gateway}
          onClose={() => setCreating(false)}
          onCreated={() => { setCreating(false); setNotice(t('offers.saved')); void load() }}
        />
      )}
    </div>
  )
}

function CreateOfferDialog({ gateway, onClose, onCreated }: { gateway: TipsGateway; onClose: () => void; onCreated: () => void }) {
  const t = useTranslations('Pages.Tips')
  const first = useRef<HTMLInputElement | null>(null)
  const [draft, setDraft] = useState<NewTuggiOffer>(EMPTY_OFFER)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const [touched, setTouched] = useState(false)
  const problem = tuggiOfferProblem(draft)
  const set = (patch: Partial<NewTuggiOffer>) => setDraft((d) => ({ ...d, ...patch }))
  // a field shows its problem after the first try to save, so the form does not open in red
  const hint = (field: OfferField, normal: string, max?: number) => {
    const p = touched && problem?.field === field ? problem.problem : null
    if (!p) return { text: normal, error: false }
    return { text: p === 'too_long' ? t('offers.tooLong', { max: max ?? 0 }) : p === 'blocked' ? t('offers.blocked') : p === 'format' ? t(`offers.format.${field}`) : t('offers.required'), error: true }
  }
  const name = hint('name', t('offers.nameHint'), OFFER_NAME_MAX)
  const benefit = hint('benefit', t('offers.benefitHint'), OFFER_BENEFIT_MAX)
  const instruction = hint('instruction', t('offers.instructionHint'), OFFER_INSTRUCTION_MAX)

  const save = async () => {
    setTouched(true)
    if (problem) return
    setBusy(true)
    setFailed(null)
    const res = await gateway.createTuggiOffer(draft)
    setBusy(false)
    if (res.ok) onCreated()
    else setFailed(res.error === 'invalid' ? t('offers.invalid') : t('review.failed'))
  }

  const valueField = (way: RedeemWay) => ({ spoken_code: 'code', link: 'link', call: 'phone', whatsapp: 'whatsapp' } as const)[way]
  const field = valueField(draft.redeem)
  const valueHint = hint(field, t(`offers.${field}Hint`), OFFER_CODE_MAX)

  return (
    <DialogShell
      open
      title={t('offers.create')}
      busy={busy}
      onClose={onClose}
      initialFocusRef={first}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={busy} className={SECONDARY_ACTION}>{t('offers.cancel')}</button>
          <button type="button" onClick={() => void save()} disabled={busy} className={SAVE_ACTION}>{t('offers.save')}</button>
        </>
      }
    >
      <div className="space-y-4">
        <div>
          <label htmlFor="offer-name" className={FIELD_LABEL}>{t('offers.nameLabel')}</label>
          <input id="offer-name" ref={first} value={draft.name} maxLength={OFFER_NAME_MAX + 20} onChange={(e) => set({ name: e.target.value })} className={FIELD_INPUT} aria-describedby="offer-name-hint" />
          <p id="offer-name-hint" className={name.error ? FIELD_ERROR : FIELD_HINT}>{name.text}</p>
        </div>
        <div>
          <label htmlFor="offer-benefit" className={FIELD_LABEL}>{t('offers.name')}</label>
          <input id="offer-benefit" value={draft.benefit} maxLength={OFFER_BENEFIT_MAX + 20} onChange={(e) => set({ benefit: e.target.value })} className={FIELD_INPUT} aria-describedby="offer-benefit-hint" />
          <p id="offer-benefit-hint" className={benefit.error ? FIELD_ERROR : FIELD_HINT}>{benefit.text}</p>
        </div>
        <div>
          <label htmlFor="offer-seal" className={FIELD_LABEL}>{t('offers.seal')}</label>
          <select id="offer-seal" value={draft.seal ?? ''} onChange={(e) => set({ seal: TUGGI_OFFER_SEALS.find((s) => s === e.target.value) ?? null })} className={FIELD_INPUT} aria-describedby="offer-seal-hint">
            <option value="">{t('offers.sealChoose')}</option>
            {TUGGI_OFFER_SEALS.map((s) => <option key={s} value={s}>{t(`review.seal.${s}`)}</option>)}
          </select>
          <p id="offer-seal-hint" className={touched && problem?.field === 'seal' ? FIELD_ERROR : FIELD_HINT}>{t('offers.sealHint')}</p>
        </div>
        <div>
          <label htmlFor="offer-redeem" className={FIELD_LABEL}>{t('offers.redeem')}</label>
          <select id="offer-redeem" value={draft.redeem} onChange={(e) => set({ redeem: REDEEMS.find((r) => r === e.target.value) ?? 'spoken_code' })} className={FIELD_INPUT}>
            {REDEEMS.map((r) => <option key={r} value={r}>{t(`offers.redeemWay.${r}`)}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="offer-value" className={FIELD_LABEL}>{t(`offers.${field}`)}</label>
          <input
            id="offer-value"
            value={draft[field]}
            onChange={(e) => set({ [field]: e.target.value } as Partial<NewTuggiOffer>)}
            className={FIELD_INPUT}
            inputMode={field === 'phone' || field === 'whatsapp' ? 'tel' : field === 'link' ? 'url' : 'text'}
            aria-describedby="offer-value-hint"
          />
          <p id="offer-value-hint" className={valueHint.error ? FIELD_ERROR : FIELD_HINT}>{valueHint.text}</p>
        </div>
        <div>
          <label htmlFor="offer-instruction" className={FIELD_LABEL}>{t('offers.instruction')}</label>
          <input id="offer-instruction" value={draft.instruction} maxLength={OFFER_INSTRUCTION_MAX + 20} onChange={(e) => set({ instruction: e.target.value })} className={FIELD_INPUT} aria-describedby="offer-instruction-hint" />
          <p id="offer-instruction-hint" className={instruction.error ? FIELD_ERROR : FIELD_HINT}>{instruction.text}</p>
        </div>
        <div>
          <label htmlFor="offer-valid" className={FIELD_LABEL}>{t('offers.validUntil')}</label>
          <input id="offer-valid" type="date" value={draft.validUntil ?? ''} onChange={(e) => set({ validUntil: e.target.value || null })} className={FIELD_INPUT} />
        </div>
        {failed && <p role="alert" className={FIELD_ERROR}>{failed}</p>}
      </div>
    </DialogShell>
  )
}
