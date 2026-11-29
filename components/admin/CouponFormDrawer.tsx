'use client';

/**
 * CouponFormDrawer — single drawer for both creating and editing coupons.
 *
 * Edit mode is enabled by passing `coupon` (and an `id` is then known to
 * route the request to PATCH /api/admin/coupons/[id]). Create mode is the
 * default — POSTs to /api/admin/coupons.
 *
 * What's locked in edit mode (matches the backend allow-list):
 *   - code             already printed/distributed; renaming orphans campaigns
 *   - owner_client_id  re-attribution would misroute past + future redemptions
 *
 * A banner appears when editing a coupon that already has redemptions, so
 * the admin knows the changes affect users with active Premium gifts.
 *
 * The frame is the record drawer of padrao-paginas-cms §2 (#1320 lote 8): `RecordShell` in the
 * drawer strings, fields of `page-shell`, and `useDialogShell` for Escape and focus. It also opens
 * over the client record (#911), where one Escape closes only the coupon.
 */

import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle, Gift, Loader2, Lock, Save } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { RecordShell } from '@/components/admin/clients/shared/RecordShell';
import {
  CHECKBOX,
  DRAWER_OVERLAY,
  DRAWER_PANEL,
  FIELD_HINT,
  FIELD_INPUT,
  FIELD_LABEL,
  FIELD_REQUIRED,
  FIELD_WARNING,
  SAVE_ACTION,
  SECONDARY_ACTION,
} from '@/components/ui/page-shell';
import { useDialogShell } from '@/lib/hooks/use-dialog-shell';
import { cn } from '@/lib/utils';
import type {
  Coupon,
  CouponCreateInput,
  CouponEligibility,
  CouponGrantKind,
  CouponOwnerSummary,
} from '@/types/coupons';

interface CouponFormDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  /**
   * When provided, the drawer opens in edit mode pre-filled with the
   * coupon's current values. Code and owner_client_id become readonly.
   */
  coupon?: Coupon | null;
  /**
   * When set, the owner is fixed to this client id and the selector is
   * hidden. Used by the per-client Coupons tab in the Clients editor in
   * create mode.
   */
  lockedOwnerClientId?: string;
  /**
   * The record this drawer opens over, for the header (the client name in `CouponsTab`). The
   * drawer covers the client record whole, so it says whose coupon it is (padrao §2, Gaveta sobre
   * gaveta; #1320).
   */
  subtitle?: string;
}

const EMPTY_FORM: CouponCreateInput = {
  code: '',
  owner_client_id: null,
  // Partner coupons grant hours of balance (#787, BR-MONETIZACAO-047); days stay selectable.
  grant_kind: 'minutes',
  grant_minutes: null,
  duration_days: 7,
  eligibility: 'any',
  stack_with_active: true,
  max_redemptions: null,
  max_redemptions_per_user: 1,
  valid_from: null,
  valid_until: null,
  notes: null,
};

const MINUTES_PER_HOUR = 60;

/**
 * The grant as the API takes it: only the amount of the chosen kind, the other one NULL —
 * the shape of `coupons_natureza_ck` (BR-MONETIZACAO-047).
 */
function grantPayload(form: CouponCreateInput) {
  return form.grant_kind === 'minutes'
    ? { grant_kind: form.grant_kind, grant_minutes: form.grant_minutes, duration_days: null }
    : { grant_kind: form.grant_kind, grant_minutes: null, duration_days: form.duration_days };
}

/**
 * `valid_from` / `valid_until` come back from the API as ISO strings; the
 * <input type="datetime-local"> expects "YYYY-MM-DDTHH:mm". Strip the
 * trailing seconds + timezone so the value round-trips cleanly.
 */
function toDateTimeLocalValue(iso: string | null | undefined): string {
  if (!iso) return '';
  // Slice "2026-05-28T12:30:45.123Z" → "2026-05-28T12:30"
  return iso.slice(0, 16);
}

function buildFormFromCoupon(coupon: Coupon): CouponCreateInput {
  return {
    code: coupon.code,
    owner_client_id: coupon.owner_client_id,
    grant_kind: coupon.grant_kind ?? 'until',
    grant_minutes: coupon.grant_minutes,
    // Kept filled even on an hours coupon, so switching the selector back has a value.
    duration_days: coupon.duration_days ?? EMPTY_FORM.duration_days,
    eligibility: coupon.eligibility,
    stack_with_active: coupon.stack_with_active,
    max_redemptions: coupon.max_redemptions,
    max_redemptions_per_user: coupon.max_redemptions_per_user,
    valid_from: coupon.valid_from ? toDateTimeLocalValue(coupon.valid_from) : null,
    valid_until: coupon.valid_until ? toDateTimeLocalValue(coupon.valid_until) : null,
    notes: coupon.notes,
  };
}

export function CouponFormDrawer({
  isOpen,
  onClose,
  onSuccess,
  coupon,
  lockedOwnerClientId,
  subtitle,
}: CouponFormDrawerProps) {
  const t = useTranslations('Coupons.form');
  const isEditing = Boolean(coupon);
  const isOwnerLocked = Boolean(lockedOwnerClientId);
  const [form, setForm] = useState<CouponCreateInput>(EMPTY_FORM);
  const [owners, setOwners] = useState<CouponOwnerSummary[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Reset/populate when re-opened
  useEffect(() => {
    if (!isOpen) return;
    if (coupon) {
      setForm(buildFormFromCoupon(coupon));
    } else {
      setForm({ ...EMPTY_FORM, owner_client_id: lockedOwnerClientId ?? null });
    }
    setError(null);
    setSuccess(null);
  }, [isOpen, coupon, lockedOwnerClientId]);

  // Owner list — refetched every time the drawer opens (in create mode
  // with the selector visible). We used to early-return when the cache
  // had any entries, but that made newly-created clients invisible until
  // a full page reload. The endpoint is cheap and capped at 200 rows.
  useEffect(() => {
    if (!isOpen || isOwnerLocked || isEditing) return;
    const controller = new AbortController();
    (async () => {
      try {
        const res = await fetch('/api/admin/clients?limit=200', { signal: controller.signal });
        if (controller.signal.aborted) return;
        const data = await res.json();
        if (controller.signal.aborted) return;
        if (res.ok && Array.isArray(data.clients)) {
          setOwners(
            data.clients.map((c: any) => ({
              id: c.id,
              name: c.name,
              client_type: c.client_type,
              avatar_url: c.avatar_url,
            }))
          );
        }
      } catch (err) {
        if ((err as Error)?.name !== 'AbortError') {
          console.warn('Could not load owners list', err);
        }
      }
    })();
    return () => controller.abort();
  }, [isOpen, isOwnerLocked, isEditing]);

  const set = <K extends keyof CouponCreateInput>(
    key: K,
    value: CouponCreateInput[K]
  ) => setForm(prev => ({ ...prev, [key]: value }));

  /** The cap refusal names the cap in hours, read back from the API (never declared here). */
  const refusalText = (data: { code?: string; cap_minutes?: number }) =>
    data.code === 'above_cap' && data.cap_minutes
      ? t('validation.aboveCap', { hours: data.cap_minutes / MINUTES_PER_HOUR })
      : null;

  const submit = async () => {
    setError(null);
    setSuccess(null);

    if (!isEditing && form.code.trim().length < 3) {
      setError(t('validation.codeMinLength'));
      return;
    }
    if (form.grant_kind === 'until' && (form.duration_days ?? 0) < 1) {
      setError(t('validation.durationMin'));
      return;
    }
    // The cap (BR-MONETIZACAO-063) is the database's; only the shape is checked here.
    if (
      form.grant_kind === 'minutes' &&
      !(Number.isInteger(form.grant_minutes) && (form.grant_minutes ?? 0) >= 1)
    ) {
      setError(t('validation.hoursRange'));
      return;
    }

    try {
      setSubmitting(true);
      if (isEditing && coupon) {
        // PATCH: only send the fields the backend allow-list accepts.
        const patch = {
          ...grantPayload(form),
          eligibility: form.eligibility,
          stack_with_active: form.stack_with_active,
          max_redemptions: form.max_redemptions ?? null,
          max_redemptions_per_user: form.max_redemptions_per_user,
          valid_from: form.valid_from || null,
          valid_until: form.valid_until || null,
          notes: form.notes,
        };
        const res = await fetch(`/api/admin/coupons/${coupon.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        });
        const data = await res.json();
        if (!res.ok) {
          setError(refusalText(data) ?? data.error ?? t('errors.update'));
          return;
        }
        setSuccess(t('success.updated', { code: data.coupon.code }));
        onSuccess();
        setTimeout(onClose, 900);
      } else {
        const res = await fetch('/api/admin/coupons', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...form, ...grantPayload(form) }),
        });
        const data = await res.json();
        if (!res.ok) {
          setError(refusalText(data) ?? data.error ?? t('errors.create'));
          return;
        }
        setSuccess(t('success.created', { code: data.coupon.code }));
        onSuccess();
        setTimeout(onClose, 900);
      }
    } catch (err) {
      console.error(err);
      setError(isEditing ? t('errors.networkUpdate') : t('errors.networkCreate'));
    } finally {
      setSubmitting(false);
    }
  };

  const requestClose = useCallback(() => {
    if (!submitting) onClose();
  }, [submitting, onClose]);
  const closeRef = useDialogShell(isOpen, requestClose) as React.RefObject<HTMLButtonElement | null>;

  if (!isOpen) return null;

  const redeemed = coupon?.redeemed_count ?? 0;
  const showRedemptionWarning = isEditing && redeemed > 0;

  return (
    <div
      className={DRAWER_OVERLAY}
      onClick={event => {
        if (event.target === event.currentTarget) requestClose();
      }}>
      <RecordShell
        role="dialog"
        aria-modal="true"
        aria-labelledby="coupon-drawer-title"
        className={DRAWER_PANEL}
        icon={<Gift className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />}
        title={isEditing ? t('editTitle', { code: coupon?.code ?? '' }) : t('createTitle')}
        titleId="coupon-drawer-title"
        subtitle={subtitle}
        closeLabel={t('cancel')}
        onClose={requestClose}
        closeRef={closeRef}>
        <div className="flex min-w-0 flex-1 flex-col">
          <main className="flex-1 overflow-y-auto p-4 lg:p-8">
            <div className="space-y-5">
              {error && (
                <div
                  role="alert"
                  className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-400">
                  <AlertCircle size={16} className="shrink-0" /> {error}
                </div>
              )}
              {success && (
                <div
                  role="status"
                  className="flex items-center gap-2 rounded-xl border border-green-200 bg-green-50 p-3 text-sm text-green-700 dark:border-green-800 dark:bg-green-900/20 dark:text-green-400">
                  <CheckCircle size={16} /> {success}
                </div>
              )}
              {showRedemptionWarning && (
                <div className={FIELD_WARNING}>
                  <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                  <p>{t('redemptionWarning', { count: redeemed })}</p>
                </div>
              )}

              {/* Code — readonly in edit mode */}
              <div>
                <label htmlFor="coupon-code" className={FIELD_LABEL}>
                  {t('code')} {!isEditing && <span className={FIELD_REQUIRED}>*</span>}
                  {isEditing && <Lock size={12} className="ml-1 inline text-gray-500" aria-hidden="true" />}
                </label>
                <input
                  id="coupon-code"
                  type="text"
                  value={form.code}
                  onChange={e => set('code', e.target.value.toUpperCase())}
                  placeholder={t('codePlaceholder')}
                  maxLength={32}
                  readOnly={isEditing}
                  disabled={isEditing}
                  className={cn(FIELD_INPUT, 'font-mono uppercase tracking-wider disabled:opacity-60')}
                />
                <p className={FIELD_HINT}>{isEditing ? t('codeHelp.edit') : t('codeHelp.create')}</p>
              </div>

              {/* Owner — readonly in edit mode; hidden when locked in create mode */}
              {isEditing ? (
                <div>
                  <label htmlFor="coupon-owner" className={FIELD_LABEL}>
                    {t('owner')} <Lock size={12} className="ml-1 inline text-gray-500" aria-hidden="true" />
                  </label>
                  <input
                    id="coupon-owner"
                    type="text"
                    value={coupon?.owner?.name ?? (coupon?.owner_client_id ? t('ownerAttributed') : t('noOwner'))}
                    readOnly
                    disabled
                    className={cn(FIELD_INPUT, 'disabled:opacity-60')}
                  />
                  <p className={FIELD_HINT}>{t('ownerHelp')}</p>
                </div>
              ) : (
                !isOwnerLocked && (
                  <div>
                    <label htmlFor="coupon-owner" className={FIELD_LABEL}>
                      {t('ownerCreateHelp')}
                    </label>
                    <select
                      id="coupon-owner"
                      value={form.owner_client_id ?? ''}
                      onChange={e => set('owner_client_id', e.target.value === '' ? null : e.target.value)}
                      className={FIELD_INPUT}>
                      <option value="">{t('noOwner')}</option>
                      {owners.map(o => (
                        <option key={o.id} value={o.id}>
                          {o.name}
                          {o.client_type ? ` · ${o.client_type}` : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                )
              )}

              {/* Grant — days of access (`until`) or hours of balance (`minutes`), BR-MONETIZACAO-047 */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <label htmlFor="coupon-grant-kind" className={FIELD_LABEL}>
                    {t('grantKind')}
                  </label>
                  <select
                    id="coupon-grant-kind"
                    value={form.grant_kind}
                    onChange={e => set('grant_kind', e.target.value as CouponGrantKind)}
                    className={FIELD_INPUT}>
                    <option value="minutes">{t('grantKindHours')}</option>
                    <option value="until">{t('grantKindDays')}</option>
                  </select>
                </div>
                {form.grant_kind === 'minutes' ? (
                  <div>
                    <label htmlFor="coupon-hours" className={FIELD_LABEL}>
                      {t('hours')} <span className={FIELD_REQUIRED}>*</span>
                    </label>
                    <input
                      id="coupon-hours"
                      type="number"
                      min={1}
                      step={1}
                      value={form.grant_minutes == null ? '' : form.grant_minutes / MINUTES_PER_HOUR}
                      onChange={e => {
                        const hours = parseInt(e.target.value);
                        set('grant_minutes', Number.isFinite(hours) ? hours * MINUTES_PER_HOUR : null);
                      }}
                      className={FIELD_INPUT}
                    />
                    <p className={FIELD_HINT}>{t('hoursHelp')}</p>
                  </div>
                ) : (
                  <div>
                    <label htmlFor="coupon-days" className={FIELD_LABEL}>
                      {t('duration')} <span className={FIELD_REQUIRED}>*</span>
                    </label>
                    <input
                      id="coupon-days"
                      type="number"
                      min={1}
                      value={form.duration_days ?? ''}
                      onChange={e => set('duration_days', parseInt(e.target.value) || 1)}
                      className={FIELD_INPUT}
                    />
                    <p className={FIELD_HINT}>{t('daysHelp')}</p>
                  </div>
                )}
              </div>

              {/* Eligibility + Stack */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <label htmlFor="coupon-eligibility" className={FIELD_LABEL}>
                    {t('eligibility')}
                  </label>
                  <select
                    id="coupon-eligibility"
                    value={form.eligibility}
                    onChange={e => set('eligibility', e.target.value as CouponEligibility)}
                    className={FIELD_INPUT}>
                    <option value="any">{t('anyUser')}</option>
                    <option value="new_subscribers_only">{t('newSubscribersOnly')}</option>
                  </select>
                </div>
                <div>
                  <p className={FIELD_LABEL}>{t('stack')}</p>
                  <label className="inline-flex items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
                    <input
                      type="checkbox"
                      checked={form.stack_with_active}
                      onChange={e => set('stack_with_active', e.target.checked)}
                      className={CHECKBOX}
                    />
                    {t('stackHelp')}
                  </label>
                </div>
              </div>

              {/* Limits */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <label htmlFor="coupon-max-redemptions" className={FIELD_LABEL}>
                    {t('maxRedemptions')}
                  </label>
                  <input
                    id="coupon-max-redemptions"
                    type="number"
                    min={1}
                    placeholder={t('maxRedemptionsPlaceholder')}
                    value={form.max_redemptions ?? ''}
                    onChange={e =>
                      set('max_redemptions', e.target.value === '' ? null : parseInt(e.target.value) || null)
                    }
                    className={FIELD_INPUT}
                  />
                  {isEditing && <p className={FIELD_HINT}>{t('alreadyRedeemed', { count: redeemed })}</p>}
                </div>
                <div>
                  <label htmlFor="coupon-max-per-user" className={FIELD_LABEL}>
                    {t('maxPerUser')}
                  </label>
                  <input
                    id="coupon-max-per-user"
                    type="number"
                    min={1}
                    value={form.max_redemptions_per_user}
                    onChange={e => set('max_redemptions_per_user', parseInt(e.target.value) || 1)}
                    className={FIELD_INPUT}
                  />
                </div>
              </div>

              {/* Validity window */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <label htmlFor="coupon-valid-from" className={FIELD_LABEL}>
                    {t('validFrom')}
                  </label>
                  <input
                    id="coupon-valid-from"
                    type="datetime-local"
                    value={form.valid_from ?? ''}
                    onChange={e => set('valid_from', e.target.value || null)}
                    className={FIELD_INPUT}
                  />
                </div>
                <div>
                  <label htmlFor="coupon-valid-until" className={FIELD_LABEL}>
                    {t('validUntil')}
                  </label>
                  <input
                    id="coupon-valid-until"
                    type="datetime-local"
                    value={form.valid_until ?? ''}
                    onChange={e => set('valid_until', e.target.value || null)}
                    className={FIELD_INPUT}
                  />
                </div>
              </div>

              {/* Notes */}
              <div>
                <label htmlFor="coupon-notes" className={FIELD_LABEL}>
                  {t('notes')}
                </label>
                <textarea
                  id="coupon-notes"
                  rows={2}
                  value={form.notes ?? ''}
                  onChange={e => set('notes', e.target.value || null)}
                  placeholder={t('notesPlaceholder')}
                  className={cn(FIELD_INPUT, 'resize-none')}
                />
              </div>
            </div>
          </main>

          <footer className="flex flex-wrap items-center justify-end gap-3 border-t border-gray-100 px-4 py-4 dark:border-gray-800 lg:px-8 lg:py-5">
            <button
              type="button"
              onClick={requestClose}
              disabled={submitting}
              className={cn(SECONDARY_ACTION, 'disabled:opacity-50')}>
              {t('cancel')}
            </button>
            <button type="button" onClick={submit} disabled={submitting} className={SAVE_ACTION}>
              {submitting ? (
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
              ) : (
                <Save size={14} aria-hidden="true" />
              )}
              {isEditing ? t('saveButton') : t('createButton')}
            </button>
          </footer>
        </div>
      </RecordShell>
    </div>
  );
}

/**
 * Backwards-compat alias — older imports keep working without churn while
 * we migrate the two callers (the standalone /admin/coupons page and the
 * Clients editor's CouponsTab) to the new name.
 */
export { CouponFormDrawer as CouponCreateDrawer };
