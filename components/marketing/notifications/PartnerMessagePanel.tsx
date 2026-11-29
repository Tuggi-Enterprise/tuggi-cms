'use client';

/**
 * THE PARTNER MESSAGE TAB of the push composer (#1264, BR-COMUNICACAO-026 items 4, 6 and 7).
 *
 * The partner asks, the curator writes the six fields in each language, approves or refuses with a
 * reason, schedules a wall-clock hour (9h to 20h in each person's zone), unschedules or cancels.
 * The list and the detail carry the exact numbers (6.e, 9). Every rule is the database's: this
 * panel shows the counters of the copy and turns each refusal into a sentence that says what to do
 * (`PartnerMessages.errors`). Routes: `app/api/admin/partner-messages`.
 *
 * Out of this slice: uploading the one e-mail image (7.g). The Edge Function sends it when a message
 * has `image_path`; the CMS does not write one yet.
 *
 * Frame (#1320 lote 9): the section bar of `NotificationManager` names the section, so the panel
 * opens with its description. The list is the dense table of `dense-table.tsx` in a panel, every
 * other block a section card, and every field the record field of padrao-paginas-cms §2.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ArrowLeft, CalendarClock, Check, Plus, Undo2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  ERROR_PANEL, FIELD_HINT, FIELD_INPUT, FIELD_LABEL, PANEL, PRIMARY_ACTION, SAVE_ACTION, SECONDARY_ACTION,
  SECTION_CARD, SECTION_TITLE, SIDEBAR_SELECT, STATUS_PILL, TABLE_ROW,
} from '@/components/ui/page-shell';
import { CELL, DIM, DenseTableScroller, HEAD_SOLO, HEAD_SOLO_NUM, NUM, ROW_HEAD } from '@/components/ui/dense-table';
import { CharCount } from '@/components/ui/CharCount';
import { cn } from '@/lib/utils';
import {
  ACTIONS_BY_STATUS,
  buttonNeedsRef,
  PARTNER_MESSAGE_BUTTON_KINDS,
  PARTNER_MESSAGE_FIELDS,
  PARTNER_MESSAGE_LANGS,
  PARTNER_MESSAGE_STATUSES,
  REASON_MAX,
  REQUESTED_BY_MAX,
  type PartnerMessage,
  type PartnerMessageAction,
  type PartnerMessageButtonKind,
  type PartnerMessageError,
  type PartnerMessageLang,
  type PartnerMessageNumbers,
  type PartnerMessageRow,
  type PartnerMessageSender,
  type PartnerMessageText,
} from '@/lib/partner-message/message';

type Notice = { ok: boolean; text: string };
type View = { kind: 'list' } | { kind: 'detail'; id: string } | { kind: 'edit'; message: PartnerMessage | null };

const API = '/api/admin/partner-messages';
const NUMBER_KEYS: (keyof PartnerMessageNumbers)[] = [
  'reach', 'queued', 'capped', 'no_language', 'push_sent', 'push_failed',
  'email_sent', 'email_failed', 'opened', 'app_opened', 'email_clicked', 'opted_out_7d',
];

/** One sentence per refusal, saying what to do. */
function useErrorText() {
  const t = useTranslations('PartnerMessages');
  const tLang = useTranslations('Pages.Marketing.Audience.language');
  const tField = useTranslations('PartnerMessages.editor.fields');
  return useCallback(
    (error: PartnerMessageError | undefined): string => {
      if (!error) return t('errors.write_failed');
      if (error.code === 'invalid_field') {
        const rule = error.field?.rule ?? 'unknown';
        const known = ['length', 'push_marks', 'no_link', 'missing', 'image_alt', 'language', 'button', 'image_path', 'requested_by', 'texts', 'client_id'];
        const lang = error.field?.lang && (PARTNER_MESSAGE_LANGS as readonly string[]).includes(error.field.lang) ? tLang(error.field.lang) : (error.field?.lang ?? '');
        const key = error.field?.key;
        const field = key && PARTNER_MESSAGE_FIELDS.some((f) => f.key === key) ? tField(key) : (key ?? '');
        return t(`errors.field.${known.includes(rule) ? rule : 'unknown'}`, { lang, field });
      }
      if (error.code === 'wrong_state') {
        const state = error.state && (PARTNER_MESSAGE_STATUSES as readonly string[]).includes(error.state) ? t(`status.${error.state}`) : (error.state ?? '');
        return t('errors.wrong_state', { state });
      }
      if (error.code === 'monthly_cap') return error.cap ? t('errors.monthly_cap', { cap: error.cap }) : t('errors.monthly_cap_plain');
      return t(`errors.${error.code}`);
    },
    [t, tLang, tField]
  );
}

async function call(path: string, init?: RequestInit): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  try {
    const res = await fetch(path, init);
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: res.ok, data };
  } catch {
    return { ok: false, data: { error: { code: 'read_failed' } } };
  }
}

/** A wall clock `2026-12-01T10:00:00` as written, in the reader's locale, without any zone shift. */
function wallClock(value: string | null, locale: string): string {
  if (!value) return '';
  const [d, time = ''] = value.split('T');
  const [y, m, day] = d.split('-').map(Number);
  const [hh = 0, mm = 0] = time.split(':').map(Number);
  return new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, day, hh, mm)));
}

function instant(value: string | null, locale: string): string {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(date);
}

/** `datetime-local` value of an instant, in the browser's zone. */
function toLocalInput(value: string | null): string {
  const date = value ? new Date(value) : new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** The state pill of padrao-paginas-cms §0: approved waits for an hour, scheduled has one. */
const statusTone: Record<string, string> = {
  draft: STATUS_PILL.off,
  approved: STATUS_PILL.pending,
  scheduled: STATUS_PILL.scheduled,
  sent: STATUS_PILL.on,
  refused: STATUS_PILL.failed,
  cancelled: STATUS_PILL.off,
};

/** The box of a write that failed, at the top of the block (padrao-paginas-cms §2, Erro ao salvar). */
const SAVE_ERROR =
  'p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-xl text-red-700 dark:text-red-400 text-sm';

export function PartnerMessagePanel() {
  const t = useTranslations('PartnerMessages');
  const locale = useLocale();
  const errorText = useErrorText();
  const [senders, setSenders] = useState<PartnerMessageSender[]>([]);
  const [clientFilter, setClientFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [rows, setRows] = useState<PartnerMessageRow[] | null>(null);
  const [view, setView] = useState<View>({ kind: 'list' });
  const [notice, setNotice] = useState<Notice | null>(null);

  const loadSenders = useCallback(async () => {
    const { ok, data } = await call(`${API}/senders`);
    if (ok) setSenders((data.senders as PartnerMessageSender[]) ?? []);
    else setNotice({ ok: false, text: errorText(data.error as PartnerMessageError) });
  }, [errorText]);

  const loadRows = useCallback(async () => {
    const q = new URLSearchParams();
    if (clientFilter) q.set('client_id', clientFilter);
    if (statusFilter) q.set('status', statusFilter);
    const { ok, data } = await call(`${API}${q.size ? `?${q.toString()}` : ''}`);
    if (ok) setRows((data.messages as PartnerMessageRow[]) ?? []);
    else setNotice({ ok: false, text: errorText(data.error as PartnerMessageError) });
  }, [clientFilter, statusFilter, errorText]);

  useEffect(() => {
    void loadSenders();
  }, [loadSenders]);
  useEffect(() => {
    void loadRows();
  }, [loadRows]);

  const senderLabel = (s: PartnerMessageSender) =>
    `${t('senderOption', { name: s.partner_name ?? '', handle: s.partner_handle ?? '', yes: s.audience_yes, used: s.used_this_month, cap: s.monthly_cap })}${s.can_send ? '' : ` · ${t('cannotSend')}`}`;

  const backToList = (n?: Notice) => {
    if (n) setNotice(n);
    setView({ kind: 'list' });
    void loadRows();
    void loadSenders();
  };

  return (
    <div className="space-y-6">
      <p className="max-w-3xl text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">{t('subtitle')}</p>

      {notice && (
        notice.ok ? (
          <p role="status" className="rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm font-medium text-green-800 break-words dark:border-green-900 dark:bg-green-950/40 dark:text-green-300">
            {notice.text}
          </p>
        ) : (
          <div role="alert" className={ERROR_PANEL}>
            <p className="text-sm text-red-800 dark:text-red-300 break-words">{notice.text}</p>
          </div>
        )
      )}

      {view.kind === 'list' && (
        <section className={cn(PANEL, 'overflow-hidden')}>
          <div className="flex flex-wrap items-end gap-3 border-b border-gray-200 px-5 py-4 dark:border-gray-800">
            <div>
              <label htmlFor="pm-client" className={FIELD_LABEL}>{t('partner')}</label>
              <select id="pm-client" value={clientFilter} onChange={(e) => setClientFilter(e.target.value)} className={cn(SIDEBAR_SELECT, 'w-auto min-w-[16rem]')}>
                <option value="">{t('allPartners')}</option>
                {senders.map((s) => (
                  <option key={s.client_id} value={s.client_id}>
                    {senderLabel(s)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="pm-status" className={FIELD_LABEL}>{t('col.status')}</label>
              <select id="pm-status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className={cn(SIDEBAR_SELECT, 'w-auto min-w-[10rem]')}>
                <option value="">{t('allStatuses')}</option>
                {PARTNER_MESSAGE_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {t(`status.${s}`)}
                  </option>
                ))}
              </select>
            </div>
            <button type="button" className={cn(PRIMARY_ACTION, 'ml-auto')} onClick={() => { setNotice(null); setView({ kind: 'edit', message: null }); }}>
              <Plus className="h-4 w-4" />
              {t('newMessage')}
            </button>
          </div>

          {rows === null ? (
            <p role="status" className="py-8 text-center text-sm text-gray-500 dark:text-gray-400">{t('loading')}</p>
          ) : rows.length === 0 ? (
            <p className="py-8 text-center text-sm text-gray-500 dark:text-gray-400">{t('empty')}</p>
          ) : (
            <DenseTableScroller>
              <table className="w-full min-w-[960px] border-collapse">
                <thead>
                  <tr>
                    <th scope="col" className={HEAD_SOLO}>{t('col.title')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('col.partner')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('col.status')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('col.sendAt')}</th>
                    <th scope="col" className={HEAD_SOLO_NUM}>{t('col.reach')}</th>
                    <th scope="col" className={HEAD_SOLO_NUM}>{t('col.pushSent')}</th>
                    <th scope="col" className={HEAD_SOLO_NUM}>{t('col.emailSent')}</th>
                    <th scope="col" className={HEAD_SOLO_NUM}>{t('col.opened')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className={TABLE_ROW}>
                      <th scope="row" className={cn(ROW_HEAD, 'text-sm font-normal')}>
                        <button type="button" className="text-left font-medium text-primary-800 hover:underline dark:text-tuggi-blue" onClick={() => { setNotice(null); setView({ kind: 'detail', id: r.id }); }}>
                          {r.title || t('noTitle')}
                        </button>
                        <span className={cn('ml-2 text-xs', DIM)}>{r.languages.join(' · ')}</span>
                      </th>
                      <td className={CELL}>{r.partner_name} <span className={DIM}>@{r.partner_handle}</span></td>
                      <td className={CELL}>
                        <span className={cn(STATUS_PILL.base, statusTone[r.status])}>{t(`status.${r.status}`)}</span>
                      </td>
                      <td className={cn(CELL, 'tabular-nums whitespace-nowrap')}>{r.local_send_at ? wallClock(r.local_send_at, locale) : <span className={DIM}>{t('notScheduled')}</span>}</td>
                      <td className={NUM}>{r.reach}</td>
                      <td className={NUM}>{r.push_sent}</td>
                      <td className={NUM}>{r.email_sent}</td>
                      <td className={NUM}>{r.opened}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DenseTableScroller>
          )}
        </section>
      )}

      {view.kind === 'detail' && (
        <PartnerMessageDetail
          id={view.id}
          onBack={backToList}
          onEdit={(message) => setView({ kind: 'edit', message })}
          onNotice={setNotice}
        />
      )}

      {view.kind === 'edit' && (
        <PartnerMessageEditor
          message={view.message}
          senders={senders}
          senderLabel={senderLabel}
          onClose={() => (view.message ? setView({ kind: 'detail', id: view.message.id }) : backToList())}
          onSaved={(message) => {
            setNotice({ ok: true, text: t('editor.saved') });
            setView({ kind: 'detail', id: message.id });
          }}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ the guide of item 7

function RefusalGuide() {
  const t = useTranslations('PartnerMessages.guide');
  const examples = t.raw('examples') as string[];
  return (
    <aside className={SECTION_CARD}>
      <h3 className={SECTION_TITLE}>{t('title')}</h3>
      <div className="space-y-3 text-sm">
        <p className="text-gray-600 dark:text-gray-400">{t('intro')}</p>
        <ul className="list-disc pl-5 space-y-1 text-gray-700 dark:text-gray-300">
          {examples.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
        <p className="text-gray-600 dark:text-gray-400">{t('more')}</p>
      </div>
    </aside>
  );
}

// ------------------------------------------------------------------ the editor

type Draft = Partial<Record<PartnerMessageLang, PartnerMessageText>>;

function PartnerMessageEditor({
  message,
  senders,
  senderLabel,
  onClose,
  onSaved,
}: {
  message: PartnerMessage | null;
  senders: PartnerMessageSender[];
  senderLabel: (s: PartnerMessageSender) => string;
  onClose: () => void;
  onSaved: (m: PartnerMessage) => void;
}) {
  const t = useTranslations('PartnerMessages');
  const tLang = useTranslations('Pages.Marketing.Audience.language');
  const errorText = useErrorText();
  const [clientId, setClientId] = useState(message?.client_id ?? '');
  const [requestedBy, setRequestedBy] = useState(message?.requested_by ?? '');
  const [requestedAt, setRequestedAt] = useState(toLocalInput(message?.requested_at ?? null));
  const [buttonKind, setButtonKind] = useState<PartnerMessageButtonKind>(message?.button_kind ?? 'partner_place');
  const [buttonRef, setButtonRef] = useState(message?.button_ref ?? '');
  const [texts, setTexts] = useState<Draft>(() => (message?.texts && Object.keys(message.texts).length ? message.texts : { pt: {} }));
  const langs = PARTNER_MESSAGE_LANGS.filter((l) => texts[l] !== undefined);
  const [active, setActive] = useState<PartnerMessageLang>(langs[0] ?? 'pt');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const setField = (lang: PartnerMessageLang, key: string, value: string) =>
    setTexts((prev) => ({ ...prev, [lang]: { ...(prev[lang] ?? {}), [key]: value } }));

  const save = async () => {
    setSaving(true);
    setError(null);
    const body = {
      ...(message ? {} : { client_id: clientId }),
      requested_by: requestedBy,
      requested_at: requestedAt ? new Date(requestedAt).toISOString() : '',
      button_kind: buttonKind,
      button_ref: buttonNeedsRef(buttonKind) ? buttonRef.trim() : null,
      image_path: message?.image_path ?? null,
      texts,
    };
    const { ok, data } = await call(message ? `${API}/${message.id}` : API, {
      method: message ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    setSaving(false);
    if (!ok) {
      const err = data.error as PartnerMessageError | undefined;
      if (err?.field?.lang && (PARTNER_MESSAGE_LANGS as readonly string[]).includes(err.field.lang)) setActive(err.field.lang as PartnerMessageLang);
      return setError(errorText(err));
    }
    onSaved(data.message as PartnerMessage);
  };

  const version = texts[active] ?? {};

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      <section className={cn(SECTION_CARD, 'lg:col-span-2')}>
        <div className="mb-5 flex items-center justify-between gap-3">
          <h3 className={cn(SECTION_TITLE, 'mb-0')}>{message ? t('editor.editTitle') : t('editor.newTitle')}</h3>
          <Button variant="ghost" size="sm" onClick={onClose}>
            <X className="h-4 w-4 mr-1" />
            {t('editor.close')}
          </Button>
        </div>
        <div className="space-y-4">
          {error && <p role="alert" className={SAVE_ERROR}>{error}</p>}
          {!message && (
            <div>
              <label htmlFor="pm-sender" className={FIELD_LABEL}>{t('partner')}</label>
              <select id="pm-sender" value={clientId} onChange={(e) => setClientId(e.target.value)} className={FIELD_INPUT}>
                <option value="" disabled>{t('partner')}</option>
                {senders.map((s) => (
                  <option key={s.client_id} value={s.client_id}>{senderLabel(s)}</option>
                ))}
              </select>
            </div>
          )}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <div className="flex items-center justify-between">
                <label htmlFor="pm-requested-by" className={FIELD_LABEL}>{t('editor.requestedBy')}</label>
                <CharCount value={requestedBy} max={REQUESTED_BY_MAX} />
              </div>
              <input id="pm-requested-by" value={requestedBy} onChange={(e) => setRequestedBy(e.target.value)} className={FIELD_INPUT} />
              <p className={FIELD_HINT}>{t('editor.requestedByHint')}</p>
            </div>
            <div>
              <label htmlFor="pm-requested-at" className={FIELD_LABEL}>{t('editor.requestedAt')}</label>
              <input id="pm-requested-at" type="datetime-local" value={requestedAt} onChange={(e) => setRequestedAt(e.target.value)} className={FIELD_INPUT} />
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label htmlFor="pm-button-kind" className={FIELD_LABEL}>{t('editor.buttonKind')}</label>
              <select id="pm-button-kind" value={buttonKind} onChange={(e) => setButtonKind(e.target.value as PartnerMessageButtonKind)} className={FIELD_INPUT}>
                {PARTNER_MESSAGE_BUTTON_KINDS.map((k) => (
                  <option key={k} value={k}>{t(`editor.buttonKinds.${k}`)}</option>
                ))}
              </select>
            </div>
            {buttonNeedsRef(buttonKind) && (
              <div>
                <label htmlFor="pm-button-ref" className={FIELD_LABEL}>{t('editor.buttonRef')}</label>
                <input id="pm-button-ref" value={buttonRef} onChange={(e) => setButtonRef(e.target.value)} className={cn(FIELD_INPUT, 'font-mono text-xs')} />
              </div>
            )}
          </div>

          <div role="group" aria-labelledby="pm-languages">
            <p id="pm-languages" className={FIELD_LABEL}>{t('editor.languages')}</p>
            <div className="flex flex-wrap gap-2 mt-1">
              {PARTNER_MESSAGE_LANGS.map((l) =>
                texts[l] !== undefined ? (
                  <span
                    key={l}
                    className={cn(
                      'inline-flex items-center rounded-full border text-sm',
                      active === l
                        ? 'border-tuggi-blue bg-tuggi-blue/10 text-primary-800 dark:text-tuggi-blue'
                        : 'border-gray-200 text-gray-700 dark:border-gray-700 dark:text-gray-300'
                    )}
                  >
                    <button type="button" aria-pressed={active === l} className="px-3 py-1 font-semibold" onClick={() => setActive(l)}>{tLang(l)}</button>
                    {langs.length > 1 && (
                      <button
                        type="button"
                        aria-label={t('editor.removeLanguage', { lang: tLang(l) })}
                        className="pr-2 text-gray-500 hover:text-red-700 dark:text-gray-400 dark:hover:text-red-400"
                        onClick={() => {
                          setTexts((prev) => {
                            const next = { ...prev };
                            delete next[l];
                            return next;
                          });
                          if (active === l) setActive(langs.find((x) => x !== l) ?? 'pt');
                        }}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </span>
                ) : (
                  <button key={l} type="button" className="rounded-full border border-dashed border-gray-300 px-3 py-1 text-sm text-gray-600 hover:text-gray-900 dark:border-gray-600 dark:text-gray-400 dark:hover:text-white" onClick={() => { setTexts((prev) => ({ ...prev, [l]: {} })); setActive(l); }}>
                    {t('editor.addLanguage', { lang: tLang(l) })}
                  </button>
                )
              )}
            </div>
          </div>

          {PARTNER_MESSAGE_FIELDS.map((f) => {
            const id = `pm-${active}-${f.key}`;
            const value = (version[f.key] as string | undefined) ?? '';
            return (
              <div key={f.key}>
                <div className="flex items-center justify-between">
                  <label htmlFor={id} className={FIELD_LABEL}>{t(`editor.fields.${f.key}`)}</label>
                  <CharCount value={value} max={f.max} />
                </div>
                {f.multiline ? (
                  <textarea id={id} rows={7} value={value} onChange={(e) => setField(active, f.key, e.target.value)} className={cn(FIELD_INPUT, 'resize-none')} />
                ) : (
                  <input id={id} value={value} onChange={(e) => setField(active, f.key, e.target.value)} className={FIELD_INPUT} />
                )}
                <p className={FIELD_HINT}>{t(`editor.hints.${f.key}`)}</p>
              </div>
            );
          })}

          <div className="flex justify-end border-t border-gray-100 pt-4 dark:border-gray-800">
            <button type="button" className={SAVE_ACTION} onClick={save} disabled={saving || (!message && !clientId)}>
              {saving ? t('editor.saving') : t('editor.save')}
            </button>
          </div>
        </div>
      </section>
      <RefusalGuide />
    </div>
  );
}

// ------------------------------------------------------------------ the detail

function PartnerMessageDetail({
  id,
  onBack,
  onEdit,
  onNotice,
}: {
  id: string;
  onBack: (n?: Notice) => void;
  onEdit: (m: PartnerMessage) => void;
  onNotice: (n: Notice | null) => void;
}) {
  const t = useTranslations('PartnerMessages');
  const tLang = useTranslations('Pages.Marketing.Audience.language');
  const locale = useLocale();
  const errorText = useErrorText();
  const [message, setMessage] = useState<PartnerMessage | null>(null);
  const [pending, setPending] = useState<PartnerMessageAction | null>(null);
  const [reason, setReason] = useState('');
  const [sendAt, setSendAt] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { ok, data } = await call(`${API}/${id}`);
    if (ok) setMessage(data.message as PartnerMessage);
    else setError(errorText(data.error as PartnerMessageError));
  }, [id, errorText]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (action: PartnerMessageAction) => {
    setBusy(true);
    setError(null);
    const body =
      action === 'refuse' || action === 'cancel' ? { action, reason } : action === 'schedule' ? { action, local_send_at: sendAt } : { action };
    const { ok, data } = await call(`${API}/${id}/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    setBusy(false);
    if (!ok) return setError(errorText(data.error as PartnerMessageError));
    setMessage(data.message as PartnerMessage);
    setPending(null);
    setReason('');
    onNotice({ ok: true, text: t(`actions.done.${action}`) });
  };

  const langs = useMemo(() => PARTNER_MESSAGE_LANGS.filter((l) => message?.texts?.[l]), [message]);

  if (!message) {
    return (
      <section className={cn(SECTION_CARD, 'space-y-3')}>
        <Button variant="ghost" size="sm" onClick={() => onBack()}><ArrowLeft className="h-4 w-4 mr-1" />{t('detail.back')}</Button>
        {error ? <p role="alert" className={SAVE_ERROR}>{error}</p> : <p role="status" className="text-sm text-gray-500 dark:text-gray-400">{t('loading')}</p>}
      </section>
    );
  }

  const actions = ACTIONS_BY_STATUS[message.status] ?? [];
  const needsInput = pending === 'refuse' || pending === 'cancel' || pending === 'schedule';

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      <div className="lg:col-span-2 space-y-6">
        <section className={SECTION_CARD}>
          <div className="mb-5 space-y-2">
            <Button variant="ghost" size="sm" className="w-fit" onClick={() => onBack()}><ArrowLeft className="h-4 w-4 mr-1" />{t('detail.back')}</Button>
            <div className="flex flex-wrap items-center gap-3">
              <h3 className="text-lg font-bold text-gray-900 dark:text-white">{message.texts?.pt?.title ?? message.texts?.en?.title ?? t('noTitle')}</h3>
              <span className={cn(STATUS_PILL.base, statusTone[message.status])}>{t(`status.${message.status}`)}</span>
            </div>
            <p className="text-sm text-gray-600 dark:text-gray-400">
              {message.partner_name} @{message.partner_handle} · {t('detail.requested', { who: message.requested_by, when: instant(message.requested_at, locale) })}
            </p>
          </div>
          <div className="space-y-4 text-sm text-gray-800 dark:text-gray-200">
            {error && <p role="alert" className={SAVE_ERROR}>{error}</p>}
            <div>
              <p className="font-semibold">{t('detail.buttonNow')}</p>
              {message.button_url ? (
                <p className="font-mono text-xs break-all">{message.button_url}</p>
              ) : (
                <p className="text-amber-700 dark:text-amber-400">{t('detail.buttonOff')}</p>
              )}
              {message.approved_button_url && message.approved_button_url !== message.button_url && (
                <p className={FIELD_HINT}>{t('detail.approvedButton')}: <span className="font-mono break-all">{message.approved_button_url}</span></p>
              )}
            </div>
            {message.local_send_at && <p><CalendarClock className="inline h-4 w-4 mr-1" />{t('detail.sendAt', { when: wallClock(message.local_send_at, locale) })}</p>}
            <p>{t('detail.audienceNow', { count: message.audience_yes_now })}</p>
            {message.refusal_reason && <p><span className="font-semibold">{t('detail.refusalReason')}:</span> {message.refusal_reason}</p>}
            {message.cancel_reason && <p><span className="font-semibold">{t('detail.cancelReason')}:</span> {message.cancel_reason}</p>}

            {actions.length > 0 && (
              <div className="space-y-3 border-t border-gray-100 pt-4 dark:border-gray-800">
                <div className="flex flex-wrap gap-2">
                  {message.status === 'draft' && (
                    <button type="button" className={SECONDARY_ACTION} onClick={() => onEdit(message)}>{t('actions.edit')}</button>
                  )}
                  {actions.map((a) => (
                    <button
                      key={a}
                      type="button"
                      className={a === 'approve' || a === 'schedule' ? SAVE_ACTION : cn(SECONDARY_ACTION, 'inline-flex items-center gap-1 disabled:opacity-50')}
                      disabled={busy}
                      onClick={() => {
                        setError(null);
                        if (a === 'approve' || a === 'unschedule') return void act(a);
                        if (a === 'schedule' && !sendAt) setSendAt(`${toLocalInput(null).slice(0, 10)}T10:00`);
                        setPending(a);
                      }}
                    >
                      {a === 'approve' && <Check className="h-4 w-4" />}
                      {a === 'unschedule' && <Undo2 className="h-4 w-4" />}
                      {t(`actions.${a}`)}
                    </button>
                  ))}
                </div>
                {needsInput && (
                  <div className="rounded-xl border border-gray-200 p-3 space-y-2 dark:border-gray-700">
                    {pending === 'schedule' ? (
                      <>
                        <label htmlFor="pm-send-at" className={FIELD_LABEL}>{t('actions.sendAt')}</label>
                        <input id="pm-send-at" type="datetime-local" value={sendAt} onChange={(e) => setSendAt(e.target.value)} className={FIELD_INPUT} />
                        <p className={FIELD_HINT}>{t('actions.sendAtHint')}</p>
                      </>
                    ) : (
                      <>
                        <div className="flex items-center justify-between">
                          <label htmlFor="pm-reason" className={FIELD_LABEL}>{t('actions.reason')}</label>
                          <CharCount value={reason} max={REASON_MAX} />
                        </div>
                        <textarea id="pm-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} className={cn(FIELD_INPUT, 'resize-none')} />
                        <p className={FIELD_HINT}>{t('actions.reasonHint')}</p>
                      </>
                    )}
                    <div className="flex gap-2 justify-end">
                      <Button variant="ghost" onClick={() => setPending(null)}>{t('actions.back')}</Button>
                      <button type="button" className={SAVE_ACTION} disabled={busy} onClick={() => pending && void act(pending)}>{t('actions.confirm')}</button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>

        <section className={SECTION_CARD}>
          <h3 className={SECTION_TITLE}>{t('detail.numbers')}</h3>
          <dl className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {NUMBER_KEYS.map((k) => (
              <div key={k} className="rounded-xl bg-gray-50 dark:bg-gray-800/50 px-3 py-2">
                <dt className="text-xs text-gray-500 dark:text-gray-400">{t(`detail.numberLabels.${k}`)}</dt>
                <dd className="text-lg font-bold tabular-nums text-gray-900 dark:text-white">{message.numbers?.[k] ?? 0}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">{t('detail.numbersNote')}</p>
        </section>

        {langs.map((l) => {
          const v = message.texts[l] ?? {};
          return (
            <section key={l} className={SECTION_CARD}>
              <h3 className={SECTION_TITLE}>{tLang(l)}</h3>
              <dl className="space-y-2 text-sm">
                {PARTNER_MESSAGE_FIELDS.filter((f) => v[f.key]).map((f) => (
                  <div key={f.key}>
                    <dt className="text-xs font-semibold text-gray-500 dark:text-gray-400">{t(`editor.fields.${f.key}`)}</dt>
                    <dd className="whitespace-pre-line text-gray-800 dark:text-gray-200">{v[f.key]}</dd>
                  </div>
                ))}
              </dl>
            </section>
          );
        })}
      </div>
      {message.status === 'draft' ? <RefusalGuide /> : <div />}
    </div>
  );
}
