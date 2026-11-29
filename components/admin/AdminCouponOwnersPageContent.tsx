'use client';

/**
 * Client-side content of the /admin/coupons/owners dashboard. See
 * AdminClientsPageContent for the rationale of living here instead of
 * directly under app/.
 *
 * Full width with the summary bar (padrao-paginas-cms 1.1, line 6): one table of owners, nothing to
 * filter, so no rail. The totals are facts of the bar, not cards of their own; the way back to the
 * coupons is the link of the bar. BR-MONETIZACAO-047: hours and days never add into one total.
 */

import { Suspense, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  useSessionContext,
  useSupabaseClient,
} from '@supabase/auth-helpers-react';
import { Award, TrendingUp } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { CELL, DIM, DenseTableScroller, HEAD_SOLO, HEAD_SOLO_NUM, NUM, ROW_HEAD } from '@/components/ui/dense-table';
import {
  ERROR_PANEL,
  ICON_BOX,
  PAGE,
  PAGE_COLUMN,
  PANEL,
  SPINNER,
  STATE_PANEL,
  TABLE_ROW,
  TOOLBAR,
  TOOLBAR_COUNT,
  TOOLBAR_LABEL,
  TOOLBAR_ROW,
} from '@/components/ui/page-shell';
import { formatDurationOrDash, optionalMinutes } from '@/lib/format/duration';

interface OwnerPerformance {
  owner_client_id: string;
  owner_name: string | null;
  owner_avatar_url: string | null;
  owner_client_type: string | null;
  coupon_count: number;
  active_coupon_count: number;
  redeemed_total: number;
  days_granted_total: number;
  /**
   * Minutes granted by `minutes` coupons (BR-MONETIZACAO-047), bigint. New column of the RPC
   * (#787): absent until the migration is applied, and then the page prints `—`, not `0 min`.
   */
  minutes_granted_total?: number | string | null;
  unique_users: number;
  converted_to_paid: number;
  last_redeemed_at: string | null;
}

function formatDate(iso: string | null) {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString();
}

function pct(numerator: number, denominator: number) {
  if (denominator === 0) return '—';
  return `${((numerator / denominator) * 100).toFixed(0)}%`;
}

function AdminCouponOwnersContent() {
  const t = useTranslations('Coupons.owners');
  const router = useRouter();
  const { session, isLoading: sessionLoading } = useSessionContext();
  const supabase = useSupabaseClient();
  const [isAuthorized, setIsAuthorized] = useState(false);
  const [authChecking, setAuthChecking] = useState(true);
  const [owners, setOwners] = useState<OwnerPerformance[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const checkAuth = async () => {
      if (sessionLoading) return;
      if (!session) {
        router.push('/login');
        return;
      }
      try {
        const { data: cmsUser } = await supabase
          .schema('core')
          .from('cms_users')
          .select('role')
          .eq('email', session.user.email)
          .single();
        if (cmsUser?.role !== 'admin') {
          router.push('/unauthorized');
          return;
        }
        setIsAuthorized(true);
      } catch (err) {
        console.error('Auth error:', err);
        router.push('/unauthorized');
      } finally {
        setAuthChecking(false);
      }
    };
    checkAuth();
  }, [session, sessionLoading, router, supabase]);

  useEffect(() => {
    if (!isAuthorized) return;
    (async () => {
      try {
        setLoading(true);
        setError(null);
        const res = await fetch('/api/admin/coupons/owners');
        const data = await res.json();
        if (!res.ok) {
          setError(data.error || t('errors.loadFailed'));
          return;
        }
        setOwners(data.owners || []);
      } catch (err) {
        console.error(err);
        setError(t('errors.loadNetwork'));
      } finally {
        setLoading(false);
      }
    })();
  }, [isAuthorized, t]);

  if (authChecking) return <PageWait />;
  if (!isAuthorized) return null;

  const totalRedemptions = owners.reduce((s, o) => s + o.redeemed_total, 0);
  const totalConverted = owners.reduce((s, o) => s + o.converted_to_paid, 0);
  const totalDays = owners.reduce((s, o) => s + Number(o.days_granted_total), 0);
  const ownerMinutes = owners.map(o => optionalMinutes(o.minutes_granted_total));
  const totalMinutes = ownerMinutes.some(m => m != null)
    ? ownerMinutes.reduce<number>((s, m) => s + (m ?? 0), 0)
    : null;

  /** A fact of the bar (padrao-paginas-cms 1.1 (d)): the label, then the number in strong ink. */
  const fact = (label: string, value: React.ReactNode) => (
    <span className="text-[11px] text-gray-500 dark:text-gray-400">
      {label} <strong className="text-gray-900 dark:text-white">{value}</strong>
    </span>
  );

  return (
    <div className={PAGE}>
      {/* A div, not a main: the layout of the admin group already has the page's main. */}
      <div className={PAGE_COLUMN}>
        <div className={TOOLBAR}>
          <div className={TOOLBAR_ROW}>
            <div className="flex flex-wrap items-center gap-x-8 gap-y-3 pl-2">
              <div className="flex items-center gap-3">
                <div className={ICON_BOX}>
                  <Award className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />
                </div>
                <div className="flex flex-col">
                  <h1 className={TOOLBAR_LABEL}>{t('title')}</h1>
                  <span className={TOOLBAR_COUNT}>{loading ? ' ' : owners.length}</span>
                </div>
              </div>
              <div className="hidden h-8 w-px bg-gray-200 dark:bg-gray-800 lg:block" aria-hidden="true" />
              <p className="max-w-md text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">{t('subtitle')}</p>
              {!loading && !error && (
                <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                  {fact(t('totalRedemptions'), totalRedemptions)}
                  {fact(t('convertedToPaid'), `${totalConverted} (${pct(totalConverted, totalRedemptions)})`)}
                  {fact(t('daysGranted'), totalDays)}
                  {fact(t('hoursGranted'), formatDurationOrDash(totalMinutes))}
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-4 pr-2">
              <Link href="/admin/coupons" className="text-sm font-semibold text-primary-800 hover:underline dark:text-tuggi-blue">
                {t('backToCoupons')}
              </Link>
            </div>
          </div>
        </div>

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
        ) : owners.length === 0 ? (
          !error && (
            <div className={STATE_PANEL}>
              <div className="mb-4 inline-flex rounded-2xl bg-gray-100 p-4 dark:bg-gray-800">
                <TrendingUp className="h-8 w-8 text-gray-500 dark:text-gray-400" aria-hidden="true" />
              </div>
              <p className="text-gray-500 dark:text-gray-400">{t('empty')}</p>
            </div>
          )
        ) : (
          <section className={`${PANEL} overflow-hidden`}>
            <DenseTableScroller>
              <table className="w-full border-collapse">
                <caption className="sr-only">{t('title')}</caption>
                <thead>
                  <tr>
                    <th scope="col" className={cn(HEAD_SOLO, 'left-0 z-20')}>{t('headers.owner')}</th>
                    <th scope="col" className={HEAD_SOLO_NUM}>{t('headers.coupons')}</th>
                    <th scope="col" className={HEAD_SOLO_NUM}>{t('headers.redemptions')}</th>
                    <th scope="col" className={HEAD_SOLO_NUM}>{t('headers.uniqueUsers')}</th>
                    <th scope="col" className={HEAD_SOLO_NUM}>{t('headers.converted')}</th>
                    <th scope="col" className={HEAD_SOLO_NUM}>{t('headers.daysGranted')}</th>
                    <th scope="col" className={HEAD_SOLO_NUM}>{t('headers.hoursGranted')}</th>
                    <th scope="col" className={HEAD_SOLO}>{t('headers.lastRedeemed')}</th>
                  </tr>
                </thead>
                <tbody>
                  {owners.map(o => (
                    <tr key={o.owner_client_id} className={TABLE_ROW}>
                      <th scope="row" className={cn(ROW_HEAD, 'font-normal')}>
                        <div className="flex items-center gap-2">
                          {o.owner_avatar_url ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={o.owner_avatar_url} alt="" className="h-7 w-7 rounded-full object-cover" />
                          ) : (
                            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-tuggi-blue/10 text-xs font-bold text-primary-800 dark:text-tuggi-blue">
                              {(o.owner_name ?? '?').charAt(0)}
                            </span>
                          )}
                          <div>
                            <p className="text-sm font-bold text-gray-900 dark:text-white">{o.owner_name ?? 'Unknown'}</p>
                            {o.owner_client_type && <p className={cn('text-xs', DIM)}>{o.owner_client_type}</p>}
                          </div>
                        </div>
                      </th>
                      <td className={NUM}>
                        {o.coupon_count}
                        <span className={DIM}>
                          {' '}
                          ({o.active_coupon_count} {t('activeSuffix')})
                        </span>
                      </td>
                      <td className={cn(NUM, 'font-bold text-gray-900 dark:text-white')}>
                        <Link
                          href={`/admin/coupons/redemptions?owner=${o.owner_client_id}`}
                          className="hover:text-tuggi-blue hover:underline"
                          title={t('openRedemptions')}>
                          {o.redeemed_total}
                        </Link>
                      </td>
                      <td className={NUM}>{o.unique_users}</td>
                      <td className={NUM}>
                        {o.converted_to_paid} <span className={cn('text-xs', DIM)}>({pct(o.converted_to_paid, o.unique_users)})</span>
                      </td>
                      <td className={NUM}>{o.days_granted_total}</td>
                      <td className={NUM}>{formatDurationOrDash(optionalMinutes(o.minutes_granted_total))}</td>
                      <td className={cn(CELL, 'whitespace-nowrap text-xs', DIM)}>{formatDate(o.last_redeemed_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DenseTableScroller>
          </section>
        )}
      </div>
    </div>
  );
}

/** The wait of the session check and of the Suspense, in the page frame. */
function PageWait() {
  const t = useTranslations('Coupons.owners');
  return (
    <div className={PAGE}>
      <div role="status" className={`${STATE_PANEL} mt-6 flex flex-col items-center`}>
        <div className={SPINNER} />
        <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500">{t('loading')}</p>
      </div>
    </div>
  );
}

export function AdminCouponOwnersPageContent() {
  return (
    <Suspense fallback={<PageWait />}>
      <AdminCouponOwnersContent />
    </Suspense>
  );
}
