'use client';

import { useEffect, useState } from 'react';
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Gift,
  Plus,
  RotateCcw,
  Search,
  Power,
  PowerOff,
} from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { CELL, DIM, DenseTableScroller, HEAD_SOLO, NUM, HEAD_SOLO_NUM, ROW_HEAD } from '@/components/ui/dense-table';
import {
  CLEAR_FILTERS,
  ERROR_PANEL,
  ICON_BOX,
  PAGER_BUTTON,
  PANEL,
  PRIMARY_ACTION,
  SEARCH_INPUT,
  SECONDARY_ACTION,
  SIDEBAR_SELECT,
  SPINNER,
  STATE_PANEL,
  STATUS_PILL,
  TABLE_ROW,
  TAG,
  TOOLBAR,
  TOOLBAR_COUNT,
  TOOLBAR_LABEL,
  TOOLBAR_ROW,
} from '@/components/ui/page-shell';
import type { Coupon } from '@/types/coupons';
import { formatCouponGrant } from '@/lib/coupons/grant';

interface CouponsListAdminProps {
  onCreateNew: () => void;
  reloadKey?: number;
  /**
   * When set, scopes the list to a single owner — used by the per-client
   * Coupons tab in the Clients editor. The Owner column collapses (every
   * row would repeat the same name), the API call passes ?owner_client_id,
   * and the page heading goes (#911): the record's menu already says Cupons.
   * "Novo cupom" moves to the search row, and a client with no coupon and no
   * search or filter typed sees one sentence and the button, not an empty
   * table under a search bar.
   */
  ownerClientId?: string;
  /**
   * Called when the admin clicks a row to edit it. The caller is
   * responsible for opening the edit drawer with the selected coupon.
   * When omitted, the row is not clickable (legacy mode).
   */
  onEditCoupon?: (coupon: Coupon) => void;
}

const PAGE_SIZE = 20;

export function CouponsListAdmin({
  onCreateNew,
  reloadKey,
  ownerClientId,
  onEditCoupon,
}: CouponsListAdminProps) {
  const t = useTranslations('Coupons.list');
  const tClient = useTranslations('Clients.coupons');
  const tFilters = useTranslations('Shared.FiltersSidebar');
  const isScopedToOwner = Boolean(ownerClientId);
  const [coupons, setCoupons] = useState<Coupon[]>([]);
  const [loading, setLoading] = useState(true);
  // searchInput tracks what the user has typed; `search` is the
  // debounced value actually sent to the API.
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<'all' | 'active' | 'inactive'>('all');
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState({
    page: 1,
    limit: PAGE_SIZE,
    total: 0,
    pages: 1,
  });
  const [error, setError] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const fetchCoupons = async (searchPage = 1) => {
    try {
      setLoading(true);
      setError(null);
      const params = new URLSearchParams({
        page: String(searchPage),
        limit: String(PAGE_SIZE),
      });
      if (search) params.append('search', search);
      if (status !== 'all') params.append('status', status);
      if (ownerClientId) params.append('owner_client_id', ownerClientId);

      const res = await fetch(`/api/admin/coupons?${params}`);
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || t('errors.fetchFailed'));
        return;
      }
      setCoupons(data.coupons || []);
      setPagination(data.pagination);
      setPage(searchPage);
    } catch (err) {
      console.error(err);
      setError(t('errors.loadFailed'));
    } finally {
      setLoading(false);
    }
  };

  // Debounce searchInput → search (300ms). Keeps the API call cadence
  // reasonable when the admin types fast and avoids out-of-order
  // responses from in-flight requests racing the latest keystroke.
  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchInput), 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    fetchCoupons(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, status, reloadKey, ownerClientId]);

  const toggleActive = async (coupon: Coupon) => {
    try {
      setTogglingId(coupon.id);
      const res = await fetch(`/api/admin/coupons/${coupon.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_active: !coupon.is_active }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || t('errors.updateFailed'));
        return;
      }
      setCoupons(prev =>
        prev.map(c => (c.id === coupon.id ? { ...c, is_active: data.coupon.is_active } : c))
      );
    } catch (err) {
      console.error(err);
      setError(t('errors.updateNetwork'));
    } finally {
      setTogglingId(null);
    }
  };

  const formatDate = (iso: string | null) => {
    if (!iso) return '—';
    return new Date(iso).toLocaleDateString();
  };

  // Inside the record the button keeps the record's accessible ink (#911, axe in CT); the global
  // page takes the main action of the bar (padrao-paginas-cms §1.1).
  const newCouponButton = isScopedToOwner ? (
    <button
      type="button"
      onClick={onCreateNew}
      className="inline-flex items-center gap-1.5 rounded-lg bg-primary-800 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-primary-800/90">
      <Plus size={16} />
      {t('newCoupon')}
    </button>
  ) : (
    <button type="button" onClick={onCreateNew} className={PRIMARY_ACTION}>
      <Plus className="h-4 w-4" aria-hidden="true" />
      {t('newCoupon')}
    </button>
  );

  const filtered = Boolean(searchInput || status !== 'all');
  const clearFilters = () => {
    setSearchInput('');
    setStatus('all');
  };

  if (isScopedToOwner && !loading && !error && coupons.length === 0 && !filtered) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-gray-200 bg-white p-4">
        <p className="text-sm text-gray-700">{tClient('emptyScoped')}</p>
        {newCouponButton}
      </div>
    );
  }

  return (
    <>
      {/* The bar of the global page (padrao-paginas-cms §1.1); inside a client record the menu
          already names it. */}
      {!isScopedToOwner && (
        <div className={TOOLBAR}>
          <div className={TOOLBAR_ROW}>
            <div className="flex flex-wrap items-center gap-x-8 gap-y-3 pl-2">
              <div className="flex items-center gap-3">
                <div className={ICON_BOX}>
                  <Gift className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />
                </div>
                <div className="flex flex-col">
                  <h1 className={TOOLBAR_LABEL}>{t('title')}</h1>
                  <span className={TOOLBAR_COUNT}>{loading ? ' ' : pagination.total}</span>
                </div>
              </div>
              <div className="hidden h-8 w-px bg-gray-200 dark:bg-gray-800 lg:block" aria-hidden="true" />
              <p className="max-w-md text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">{t('subtitle')}</p>
            </div>
            <div className="flex flex-wrap items-center gap-4 pr-2">
              <Link href="/admin/coupons/owners" className="text-sm font-semibold text-primary-800 hover:underline dark:text-tuggi-blue">
                {t('ownerPerformance')}
              </Link>
              <Link href="/admin/coupons/redemptions" className="text-sm font-semibold text-primary-800 hover:underline dark:text-tuggi-blue">
                {t('redemptions')}
              </Link>
              {newCouponButton}
            </div>
          </div>
        </div>
      )}

      {/* Row of filters (padrao-paginas-cms 1.1, line 5): the search and one select. */}
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500" aria-hidden="true" />
          <input
            type="search"
            aria-label={t('searchPlaceholder')}
            placeholder={t('searchPlaceholder')}
            value={searchInput}
            onChange={e => setSearchInput(e.target.value.toUpperCase())}
            className={cn(SEARCH_INPUT, 'uppercase tracking-wider')}
          />
        </div>
        <select
          aria-label={t('headers.status')}
          value={status}
          onChange={e => setStatus(e.target.value as typeof status)}
          className={cn(SIDEBAR_SELECT, 'w-auto min-w-[160px]')}>
          <option value="all">{t('statusAll')}</option>
          <option value="active">{t('statusActive')}</option>
          <option value="inactive">{t('statusInactive')}</option>
        </select>
        {filtered && (
          <button type="button" onClick={clearFilters} className={CLEAR_FILTERS} title={tFilters('clear')} aria-label={tFilters('clear')}>
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
        {isScopedToOwner && <div className="ml-auto">{newCouponButton}</div>}
      </div>

      {/* A failed read or a failed toggle; the table stays under it when it has rows. */}
      {error && (
        <div role="alert" className={cn(ERROR_PANEL, 'mb-6 flex items-center gap-2')}>
          <AlertCircle className="h-4 w-4 shrink-0 text-red-800 dark:text-red-300" aria-hidden="true" />
          <p className="text-sm text-red-800 dark:text-red-300">{error}</p>
        </div>
      )}

      {loading ? (
        <div role="status" className={`${STATE_PANEL} flex flex-col items-center`}>
          <div className={SPINNER} />
          <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500">{t('loading')}</p>
        </div>
      ) : coupons.length === 0 ? (
        <div className={STATE_PANEL}>
          <div className="mb-4 inline-flex rounded-2xl bg-gray-100 p-4 dark:bg-gray-800">
            <Gift className="h-8 w-8 text-gray-500 dark:text-gray-400" aria-hidden="true" />
          </div>
          <p className="text-gray-500 dark:text-gray-400">{t('noCoupons')}</p>
          {filtered && (
            <button type="button" onClick={clearFilters} className={cn(SECONDARY_ACTION, 'mt-6 inline-flex items-center gap-2')}>
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              {tFilters('clear')}
            </button>
          )}
        </div>
      ) : (
        <section className={`${PANEL} overflow-hidden`}>
          <DenseTableScroller>
            <table className="w-full border-collapse">
              <caption className="sr-only">{t('title')}</caption>
              <thead>
                <tr>
                  <th scope="col" className={cn(HEAD_SOLO, 'left-0 z-20')}>{t('headers.code')}</th>
                  {!isScopedToOwner && <th scope="col" className={HEAD_SOLO}>{t('headers.owner')}</th>}
                  <th scope="col" className={HEAD_SOLO}>{t('headers.duration')}</th>
                  <th scope="col" className={HEAD_SOLO}>{t('headers.eligibility')}</th>
                  <th scope="col" className={HEAD_SOLO_NUM}>{t('headers.redemptions')}</th>
                  <th scope="col" className={HEAD_SOLO}>{t('headers.validity')}</th>
                  <th scope="col" className={HEAD_SOLO}>{t('headers.status')}</th>
                  <th scope="col" className={HEAD_SOLO}>{t('headers.created')}</th>
                  <th scope="col" className={HEAD_SOLO} />
                </tr>
              </thead>
              <tbody>
                {coupons.map(c => (
                  <tr
                    key={c.id}
                    className={cn(TABLE_ROW, onEditCoupon && 'cursor-pointer')}
                    onClick={() => onEditCoupon?.(c)}
                    title={onEditCoupon ? t('clickToEdit') : undefined}
                  >
                    <th scope="row" className={cn(ROW_HEAD, 'whitespace-nowrap font-mono text-sm font-bold tracking-wider text-gray-900 dark:text-white')}>
                      {onEditCoupon ? (
                        // The code opens the record by keyboard too, not only the click on the row.
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onEditCoupon(c);
                          }}
                          className="hover:text-tuggi-blue hover:underline">
                          {c.code}
                        </button>
                      ) : (
                        c.code
                      )}
                    </th>
                    {!isScopedToOwner && (
                      <td className={CELL} onClick={(e) => e.stopPropagation()}>
                        {c.owner ? (
                          <Link
                            href={`/admin/clients?clientId=${c.owner_client_id}&tab=coupons`}
                            className="group flex items-center gap-2"
                            title={t('openClient')}
                          >
                            {c.owner.avatar_url ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img src={c.owner.avatar_url} alt="" className="h-6 w-6 rounded-full object-cover" />
                            ) : (
                              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-tuggi-blue/10 text-[10px] font-bold text-primary-800 dark:text-tuggi-blue">
                                {c.owner.name?.charAt(0) ?? '?'}
                              </span>
                            )}
                            <span className="transition-colors group-hover:text-tuggi-blue group-hover:underline">{c.owner.name}</span>
                            {c.owner.client_type && <span className={cn('text-xs', DIM)}>· {c.owner.client_type}</span>}
                          </Link>
                        ) : (
                          <span className={DIM}>—</span>
                        )}
                      </td>
                    )}
                    <td className={cn(CELL, 'whitespace-nowrap')}>{formatCouponGrant(c, t('days'))}</td>
                    <td className={cn(CELL, 'whitespace-nowrap text-xs')}>
                      {c.eligibility === 'new_subscribers_only' ? t('newSubscribers') : t('anyUser')}
                      {c.stack_with_active && <span className={cn(TAG, 'ml-2')}>{t('stack')}</span>}
                    </td>
                    <td className={NUM} onClick={(e) => e.stopPropagation()}>
                      {c.redeemed_count > 0 ? (
                        <Link
                          href={`/admin/coupons/redemptions?coupon=${encodeURIComponent(c.code)}`}
                          className="hover:text-tuggi-blue hover:underline"
                          title={t('openRedemptions')}>
                          {c.redeemed_count}
                        </Link>
                      ) : (
                        c.redeemed_count
                      )}
                      <span className={DIM}> / {c.max_redemptions ?? '∞'}</span>
                    </td>
                    <td className={cn(CELL, 'whitespace-nowrap text-xs', DIM)}>
                      {formatDate(c.valid_from)} → {formatDate(c.valid_until)}
                    </td>
                    <td className={CELL}>
                      <span className={cn(STATUS_PILL.base, c.is_active ? STATUS_PILL.on : STATUS_PILL.off)}>
                        {c.is_active ? t('active') : t('inactive')}
                      </span>
                    </td>
                    <td className={cn(CELL, 'whitespace-nowrap text-xs', DIM)}>{formatDate(c.created_at)}</td>
                    <td className={cn(CELL, 'text-right')}>
                      {/* stopPropagation: the toggle does not open the record of the row. */}
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleActive(c);
                        }}
                        disabled={togglingId === c.id}
                        title={c.is_active ? t('deactivate') : t('activate')}>
                        {c.is_active ? (
                          <>
                            <PowerOff className="mr-1 h-3.5 w-3.5" aria-hidden="true" /> {t('deactivate')}
                          </>
                        ) : (
                          <>
                            <Power className="mr-1 h-3.5 w-3.5" aria-hidden="true" /> {t('activate')}
                          </>
                        )}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DenseTableScroller>
        </section>
      )}

      {pagination.pages > 1 && (
        <div className="mt-8 flex items-center justify-center gap-3">
          <button
            type="button"
            disabled={page <= 1 || loading}
            onClick={() => fetchCoupons(page - 1)}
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
            onClick={() => fetchCoupons(page + 1)}
            aria-label={t('next')}
            className={PAGER_BUTTON}>
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}
    </>
  );
}
