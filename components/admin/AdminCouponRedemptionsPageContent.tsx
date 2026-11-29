'use client';

/**
 * Client-side content of /admin/coupons/redemptions — card #787, spec
 * `docs/design/spec-cms-resgates-de-cupom-2026-09.md`. Full width with a row of filters
 * (padrao-paginas-cms 1.1, line 5): the code and one select of owner, so no rail. The totals are
 * facts of the bar (#1320 lote 6), the dense table sits in its panel.
 *
 * The filter lives in the URL (`?coupon=<CODE>&owner=<client_id>`) so a link is shareable and the
 * browser's back button restores it. BR-MONETIZACAO-047: hours and days never add into one total.
 */

import { Suspense, useEffect, useState, type ReactNode } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ChevronLeft, ChevronRight, ListChecks, RotateCcw, Search } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { CELL, DIM, DenseTableScroller, HEAD_SOLO, ROW_HEAD } from '@/components/ui/dense-table';
import {
  CLEAR_FILTERS,
  ERROR_PANEL,
  ICON_BOX,
  PAGE,
  PAGE_COLUMN,
  PAGER_BUTTON,
  PANEL,
  SEARCH_INPUT,
  SECONDARY_ACTION,
  SIDEBAR_SELECT,
  SPINNER,
  STATE_PANEL,
  TABLE_ROW,
  TOOLBAR,
  TOOLBAR_COUNT,
  TOOLBAR_LABEL,
  TOOLBAR_ROW,
} from '@/components/ui/page-shell';
import { formatDuration } from '@/lib/format/duration';
import { useCmsUser } from '@/lib/hooks/useCmsUser';
import {
  redemptionGrant,
  type CouponRedemption,
  type RedemptionTotals,
} from '@/lib/coupons/redemptions';

const PAGE_SIZE = 20;
const EMPTY_TOTALS: RedemptionTotals = { redemptions: 0, minutes_granted: 0, days_granted: 0 };

interface OwnerOption {
  owner_client_id: string;
  owner_name: string | null;
}

export interface CouponRedemptionsViewProps {
  rows: CouponRedemption[];
  totals: RedemptionTotals;
  loading: boolean;
  error: string | null;
  /** The RPC is not deployed yet (route answered 503 `not_available`). */
  unavailable: boolean;
  filtered: boolean;
  onFilterByCode: (code: string) => void;
  onClearFilters: () => void;
  /** The row of filters, under the bar; the page passes it, the component test does not. */
  filters?: ReactNode;
}

/**
 * Bar + table, without data fetching or routing — mounted as-is by the component test.
 * The days fact only exists when the filter holds at least one redemption in days.
 */
export function CouponRedemptionsView({
  rows,
  totals,
  loading,
  error,
  unavailable,
  filtered,
  onFilterByCode,
  onClearFilters,
  filters,
}: CouponRedemptionsViewProps) {
  const t = useTranslations('Coupons.redemptions');
  const tOwners = useTranslations('Coupons.owners');
  const showDays = totals.days_granted > 0;

  const grantText = (row: CouponRedemption) => {
    const grant = redemptionGrant(row);
    if (!grant) return '—';
    return grant.unit === 'minutes'
      ? formatDuration(grant.amount)
      : t('days', { count: grant.amount });
  };

  return (
    <>
      <div className={TOOLBAR}>
        <div className={TOOLBAR_ROW}>
          <div className="flex flex-wrap items-center gap-x-8 gap-y-3 pl-2">
            <div className="flex items-center gap-3">
              <div className={ICON_BOX}>
                <ListChecks className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />
              </div>
              <div className="flex flex-col">
                <h1 className={TOOLBAR_LABEL}>{t('title')}</h1>
                <span className={TOOLBAR_COUNT} data-testid="total-redemptions">
                  {loading ? ' ' : totals.redemptions}
                </span>
              </div>
            </div>
            <div className="hidden h-8 w-px bg-gray-200 dark:bg-gray-800 lg:block" aria-hidden="true" />
            <p className="max-w-md text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">{t('subtitle')}</p>
            {/* BR-MONETIZACAO-047: hours and days are two facts, never one number. */}
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <span className="text-[11px] text-gray-500 dark:text-gray-400" data-testid="total-hours">
                {t('cards.hoursGranted')} <strong className="text-gray-900 dark:text-white">{formatDuration(totals.minutes_granted)}</strong>
              </span>
              {showDays && (
                <span className="text-[11px] text-gray-500 dark:text-gray-400" data-testid="total-days">
                  {t('cards.daysGranted')} <strong className="text-gray-900 dark:text-white">{t('days', { count: totals.days_granted })}</strong>
                </span>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-4 pr-2">
            <Link href="/admin/coupons" className="text-sm font-semibold text-primary-800 hover:underline dark:text-tuggi-blue">
              {tOwners('backToCoupons')}
            </Link>
          </div>
        </div>
      </div>

      {filters}

      {error && (
        <div role="alert" className={cn(ERROR_PANEL, 'mb-6')}>
          <p className="text-sm text-red-800 dark:text-red-300">{error}</p>
        </div>
      )}

      {loading ? (
        <div role="status" className={`${STATE_PANEL} flex flex-col items-center`}>
          <div className={SPINNER} />
          <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500">{t('loading')}</p>
        </div>
      ) : rows.length === 0 ? (
        !error && (
          <div className={STATE_PANEL}>
            <div className="mb-4 inline-flex rounded-2xl bg-gray-100 p-4 dark:bg-gray-800">
              <ListChecks className="h-8 w-8 text-gray-500 dark:text-gray-400" aria-hidden="true" />
            </div>
            <p className="text-gray-500 dark:text-gray-400">{unavailable ? t('unavailable') : filtered ? t('emptyFiltered') : t('empty')}</p>
            {filtered && !unavailable && (
              <button type="button" onClick={onClearFilters} className={cn(SECONDARY_ACTION, 'mt-6 inline-flex items-center gap-2')}>
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                {t('clearFilters')}
              </button>
            )}
          </div>
        )
      ) : (
        <section className={`${PANEL} overflow-hidden`}>
          <DenseTableScroller>
            <table className="w-full border-collapse">
              <caption className="sr-only">{t('title')}</caption>
              <thead>
                <tr>
                  <th scope="col" className={cn(HEAD_SOLO, 'left-0 z-20')}>{t('headers.code')}</th>
                  <th scope="col" className={HEAD_SOLO}>{t('headers.owner')}</th>
                  <th scope="col" className={HEAD_SOLO}>{t('headers.nickname')}</th>
                  <th scope="col" className={HEAD_SOLO}>{t('headers.redeemedAt')}</th>
                  <th scope="col" className={HEAD_SOLO}>{t('headers.granted')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(r => (
                  <tr key={r.redemption_id} className={TABLE_ROW}>
                    <th scope="row" className={cn(ROW_HEAD, 'whitespace-nowrap')}>
                      <button
                        type="button"
                        onClick={() => onFilterByCode(r.coupon_code)}
                        title={t('filterByCode')}
                        className="font-mono text-sm font-bold tracking-wider text-gray-900 hover:text-tuggi-blue hover:underline dark:text-white">
                        {r.coupon_code}
                      </button>
                    </th>
                    <td className={CELL}>{r.owner_name ?? <span className={DIM}>—</span>}</td>
                    <td className={cn(CELL, 'max-w-[260px]')}>
                      <p className="truncate" title={r.nickname ?? undefined}>
                        {r.nickname ?? '—'}
                      </p>
                    </td>
                    <td className={cn(CELL, 'whitespace-nowrap text-xs', DIM)}>{new Date(r.redeemed_at).toLocaleString()}</td>
                    <td className={cn(CELL, 'whitespace-nowrap font-semibold text-gray-900 dark:text-white')} data-testid="granted">
                      {grantText(r)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DenseTableScroller>
        </section>
      )}
    </>
  );
}

function AdminCouponRedemptionsContent() {
  const t = useTranslations('Coupons.redemptions');
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  // Same gate as the route: admin only. `/api/auth/check` already proved the session server-side.
  const { isAdmin, isLoading: authChecking } = useCmsUser();
  const isAuthorized = !authChecking && isAdmin;

  const coupon = (searchParams.get('coupon') ?? '').toUpperCase();
  const owner = searchParams.get('owner') ?? '';
  const filtered = Boolean(coupon || owner);

  const [codeInput, setCodeInput] = useState(coupon);
  const [owners, setOwners] = useState<OwnerOption[]>([]);
  const [rows, setRows] = useState<CouponRedemption[]>([]);
  const [totals, setTotals] = useState<RedemptionTotals>(EMPTY_TOTALS);
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState({ page: 1, limit: PAGE_SIZE, total: 0, pages: 1 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    if (!authChecking && !isAdmin) router.push('/unauthorized');
  }, [authChecking, isAdmin, router]);

  /** `push` keeps the previous filter in history; `replace` for typing, one entry per word. */
  const setFilter = (next: { coupon?: string; owner?: string }, mode: 'push' | 'replace' = 'push') => {
    const params = new URLSearchParams();
    const c = next.coupon ?? coupon;
    const o = next.owner ?? owner;
    if (c) params.set('coupon', c);
    if (o) params.set('owner', o);
    const qs = params.toString();
    router[mode](qs ? `${pathname}?${qs}` : pathname);
  };

  // Back/forward changes the URL: the input follows it.
  useEffect(() => setCodeInput(coupon), [coupon]);

  // Debounce the typed code into the URL (300 ms, as CouponsListAdmin does).
  useEffect(() => {
    if (codeInput === coupon) return;
    const timer = setTimeout(() => setFilter({ coupon: codeInput.trim() }, 'replace'), 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codeInput]);

  useEffect(() => {
    if (!isAuthorized) return;
    fetch('/api/admin/coupons/owners')
      .then(res => (res.ok ? res.json() : { owners: [] }))
      .then(data => setOwners(data.owners || []))
      .catch(() => setOwners([]));
  }, [isAuthorized]);

  const fetchPage = async (target: number) => {
    try {
      setLoading(true);
      setError(null);
      setUnavailable(false);
      const params = new URLSearchParams({ page: String(target), limit: String(PAGE_SIZE) });
      if (coupon) params.set('coupon', coupon);
      if (owner) params.set('owner', owner);
      const res = await fetch(`/api/admin/coupons/redemptions?${params}`);
      const data = await res.json();
      if (!res.ok) {
        setRows([]);
        setTotals(EMPTY_TOTALS);
        if (data.code === 'not_available') setUnavailable(true);
        else setError(data.error || t('errors.loadFailed'));
        return;
      }
      setRows(data.redemptions || []);
      setTotals(data.totals || EMPTY_TOTALS);
      setPagination(data.pagination);
      setPage(target);
    } catch (err) {
      console.error(err);
      setError(t('errors.loadNetwork'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isAuthorized) return;
    fetchPage(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthorized, coupon, owner]);

  if (authChecking) return <PageWait />;
  if (!isAuthorized) return null;

  const clearFilters = () => {
    setCodeInput('');
    router.push(pathname);
  };

  return (
    <div className={PAGE}>
      {/* A div, not a main: the layout of the admin group already has the page's main. */}
      <div className={PAGE_COLUMN}>
        <CouponRedemptionsView
          rows={rows}
          totals={totals}
          loading={loading}
          error={error}
          unavailable={unavailable}
          filtered={filtered}
          onFilterByCode={code => setFilter({ coupon: code })}
          onClearFilters={clearFilters}
          filters={
            // Row of filters (padrao-paginas-cms 1.1, line 5): in the URL, the reset at the end once one is on.
            <div className="mb-6 flex flex-wrap items-center gap-3">
              <div className="relative w-full sm:w-72">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500" aria-hidden="true" />
                <input
                  type="search"
                  aria-label={t('searchPlaceholder')}
                  placeholder={t('searchPlaceholder')}
                  value={codeInput}
                  onChange={e => setCodeInput(e.target.value.toUpperCase())}
                  className={cn(SEARCH_INPUT, 'uppercase tracking-wider')}
                />
              </div>
              <select
                aria-label={t('headers.owner')}
                value={owner}
                onChange={e => setFilter({ owner: e.target.value })}
                className={cn(SIDEBAR_SELECT, 'w-auto min-w-[160px]')}>
                <option value="">{t('ownerAll')}</option>
                {owners.map(o => (
                  <option key={o.owner_client_id} value={o.owner_client_id}>
                    {o.owner_name ?? o.owner_client_id}
                  </option>
                ))}
              </select>
              {filtered && (
                <button type="button" onClick={clearFilters} className={CLEAR_FILTERS} title={t('clearFilters')} aria-label={t('clearFilters')}>
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </div>
          }
        />

        {pagination.pages > 1 && (
          <div className="mt-8 flex items-center justify-center gap-3">
            <button
              type="button"
              disabled={page <= 1 || loading}
              onClick={() => fetchPage(page - 1)}
              aria-label={t('prev')}
              className={PAGER_BUTTON}>
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>
            <span className="text-sm font-medium text-gray-500 dark:text-gray-400">
              {t('pagination', { current: pagination.page, total: pagination.pages, count: pagination.total })}
            </span>
            <button
              type="button"
              disabled={page >= pagination.pages || loading}
              onClick={() => fetchPage(page + 1)}
              aria-label={t('next')}
              className={PAGER_BUTTON}>
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/** The wait of the session check and of the Suspense, in the page frame. */
function PageWait() {
  const t = useTranslations('Coupons.redemptions');
  return (
    <div className={PAGE}>
      <div role="status" className={`${STATE_PANEL} mt-6 flex flex-col items-center`}>
        <div className={SPINNER} />
        <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500">{t('loading')}</p>
      </div>
    </div>
  );
}

export function AdminCouponRedemptionsPageContent() {
  return (
    <Suspense fallback={<PageWait />}>
      <AdminCouponRedemptionsContent />
    </Suspense>
  );
}
