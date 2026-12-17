'use client'

/**
 * /admin/offers (#1612, spec 1609 §7, m04): the offers of the Tuggi itself (BR-B2B-079 item 2.c, "ofertas da Tuggi pelo
 * CMS"): the Tuggi's own coupon or affiliate code (the eSIM, for instance), for creators to hang on a tip. Group
 * Marketing, next to the activation. The seal is fixed at "own service" (decision 10). The title cannot promise hours,
 * pass, subscription or access (item 7), and has up to 140 characters (item 6); the server has the last word.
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
import { OFFER_TITLE_MAX, offerPromisesAccess, type TuggiOffer } from '@/lib/tips/tips'
import { unwiredGateway, type NewTuggiOffer, type TipsError, type TipsGateway } from '@/lib/tips/tips-gateway'

const REDEEMS: TuggiOffer['redeem'][] = ['code', 'link', 'app']

export function TuggiOffersPageContent({ gateway = unwiredGateway }: { gateway?: TipsGateway }) {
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
                    <th scope="col" className={cn(HEAD_SOLO, 'left-0 z-20')}>{t('offers.name')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('offers.seal')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('offers.redeem')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('columns.state')}</th>
                    <th scope="col" className={HEAD_SOLO_NUM}>{t('offers.inPackages')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('offers.validUntil')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('columns.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((o) => (
                    <tr key={o.id} className={TABLE_ROW}>
                      <th scope="row" className={ROW_HEAD}><span className="font-bold text-gray-900 dark:text-white">{o.title}</span></th>
                      <td className={CELL}>{t('review.seal.own_service')}</td>
                      <td className={CELL}>{t(`offers.redeemWay.${o.redeem}`)}</td>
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
  const [draft, setDraft] = useState<NewTuggiOffer>({ title: '', redeem: 'code', instruction: '', validUntil: null })
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const title = draft.title.trim()
  const problem = !title ? 'required' : Array.from(title).length > OFFER_TITLE_MAX ? 'too_long' : offerPromisesAccess(title) ? 'blocked' : null

  const save = async () => {
    if (problem) return
    setBusy(true)
    setFailed(false)
    const res = await gateway.createTuggiOffer({ ...draft, title, instruction: draft.instruction.trim() })
    setBusy(false)
    if (res.ok) onCreated()
    else setFailed(true)
  }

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
          <button type="button" onClick={() => void save()} disabled={busy || problem !== null} className={SAVE_ACTION}>{t('offers.save')}</button>
        </>
      }
    >
      <div className="space-y-4">
        <div>
          <label htmlFor="offer-title" className={FIELD_LABEL}>{t('offers.name')}</label>
          <input id="offer-title" ref={first} value={draft.title} maxLength={OFFER_TITLE_MAX + 20} onChange={(e) => setDraft({ ...draft, title: e.target.value })} className={FIELD_INPUT} aria-describedby="offer-title-hint" />
          <p id="offer-title-hint" className={problem && problem !== 'required' ? FIELD_ERROR : FIELD_HINT}>
            {problem === 'blocked' ? t('offers.blocked') : problem === 'too_long' ? t('offers.tooLong', { max: OFFER_TITLE_MAX }) : t('offers.nameHint')}
          </p>
        </div>
        <div>
          <label htmlFor="offer-redeem" className={FIELD_LABEL}>{t('offers.redeem')}</label>
          <select id="offer-redeem" value={draft.redeem} onChange={(e) => setDraft({ ...draft, redeem: e.target.value as TuggiOffer['redeem'] })} className={FIELD_INPUT}>
            {REDEEMS.map((r) => <option key={r} value={r}>{t(`offers.redeemWay.${r}`)}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="offer-instruction" className={FIELD_LABEL}>{t('offers.instruction')}</label>
          <input id="offer-instruction" value={draft.instruction} onChange={(e) => setDraft({ ...draft, instruction: e.target.value })} className={FIELD_INPUT} />
          <p className={FIELD_HINT}>{t('offers.instructionHint')}</p>
        </div>
        <div>
          <label htmlFor="offer-valid" className={FIELD_LABEL}>{t('offers.validUntil')}</label>
          <input id="offer-valid" type="date" value={draft.validUntil ?? ''} onChange={(e) => setDraft({ ...draft, validUntil: e.target.value || null })} className={FIELD_INPUT} />
        </div>
        <p className={FIELD_HINT}>{t('offers.sealFixed')}</p>
        {failed && <p role="alert" className={FIELD_ERROR}>{t('review.failed')}</p>}
      </div>
    </DialogShell>
  )
}
