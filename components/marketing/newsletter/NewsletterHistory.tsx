'use client';

/**
 * THE HISTORY, and the one window in which a send can still be called off.
 *
 * `scheduled` was rendered here as one more badge in a list ordered by `created_at` — no way to
 * see WHEN it goes out, no way to see WHO it goes out to, and no button at all.
 * `NewsletterService.deleteCampaign` existed and no screen ever called it. So the schedule, which
 * is the only undo this module has, had no undo of its own.
 *
 * Now the scheduled campaigns come first, in their own section, each with its time in the
 * operator's own zone, the audience it was saved with, and a `Cancel`. Cancelling writes
 * `status='cancelled'`; it NEVER deletes (CLAUDE.md §3) — a row that disappears takes with it
 * what was going to be sent and who stopped it.
 *
 * A row whose time has passed and is STILL `scheduled` is highlighted, because that combination
 * does not describe the campaign — it describes the cron.
 *
 * Frame (#1320 lote 9): the queue is a section card of padrao-paginas-cms §2, the history a panel
 * of §5 with one row per campaign. A list and not the dense table: the row opens its numbers in
 * place, and the columns have no header text of their own yet.
 */

import { useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Loader2, ChevronDown, AlertTriangle, Ban, Clock, History } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  ERROR_PANEL, PANEL, SECONDARY_ACTION, SECTION_CARD, SECTION_TITLE, SPINNER, STATE_PANEL, STATUS_PILL,
} from '@/components/ui/page-shell';
import { NewsletterService } from '@/lib/services/newsletter-service';
import { describeFilters } from '@/components/marketing/shared/audience-description';
import type { NewsletterCampaign, NewsletterCampaignStats } from '@/types/newsletter';

/** The tone of the state pill of padrao-paginas-cms §0 for each campaign status. */
const STATUS_TONE: Record<string, string> = {
  draft: STATUS_PILL.off,
  scheduled: STATUS_PILL.scheduled,
  sending: STATUS_PILL.scheduled,
  sent: STATUS_PILL.on,
  failed: STATUS_PILL.failed,
  cancelled: STATUS_PILL.off,
};

export function NewsletterHistory() {
  const t = useTranslations('Pages.Marketing.Newsletter');
  const tAudience = useTranslations('Pages.Marketing.Audience');
  const locale = useLocale();
  const [campaigns, setCampaigns] = useState<NewsletterCampaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [openId, setOpenId] = useState<string | null>(null);
  const [stats, setStats] = useState<Record<string, NewsletterCampaignStats>>({});
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    NewsletterService.listCampaigns()
      .then(setCampaigns)
      .catch(console.error)
      .finally(() => setLoading(false));
  }, []);

  /**
   * The scheduled ones, soonest first — the opposite of the rest of the list. History is read
   * newest-first because the last send is the interesting one; a queue is read by what happens
   * next, because that is the one still worth stopping.
   */
  const scheduled = useMemo(
    () =>
      campaigns
        .filter((c) => c.status === 'scheduled')
        .sort((a, b) => (a.scheduled_for ?? '').localeCompare(b.scheduled_for ?? '')),
    [campaigns]
  );
  const rest = useMemo(() => campaigns.filter((c) => c.status !== 'scheduled'), [campaigns]);

  const dateTime = useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }),
    [locale]
  );

  const toggle = async (id: string) => {
    if (openId === id) { setOpenId(null); return; }
    setOpenId(id);
    if (!stats[id]) {
      try {
        const { stats: s } = await NewsletterService.getCampaign(id);
        setStats((prev) => ({ ...prev, [id]: s }));
      } catch (e) {
        console.error(e);
      }
    }
  };

  const cancel = async (id: string) => {
    setCancelling(id);
    setError(null);
    try {
      const updated = await NewsletterService.cancelCampaign(id);
      setCampaigns((prev) => prev.map((c) => (c.id === id ? updated : c)));
    } catch (e: any) {
      setError(t('history.cancelFailed', { reason: e?.message ?? String(e) }));
    } finally {
      setCancelling(null);
    }
  };

  if (loading) {
    return (
      <div role="status" className={cn(STATE_PANEL, 'flex flex-col items-center')}>
        <div className={SPINNER} />
        <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500 dark:text-gray-400">{t('history.loading')}</p>
      </div>
    );
  }

  if (campaigns.length === 0) {
    return (
      <div className={STATE_PANEL}>
        <div className="inline-flex p-4 bg-gray-100 dark:bg-gray-800 rounded-2xl mb-4">
          <History className="h-8 w-8 text-gray-500 dark:text-gray-400" />
        </div>
        <p className="text-gray-500 dark:text-gray-400">{t('history.empty')}</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {error && (
        <div role="alert" className={ERROR_PANEL}>
          <p className="text-sm text-red-800 dark:text-red-300">{error}</p>
        </div>
      )}

      <section className={SECTION_CARD}>
        <h2 className={SECTION_TITLE}>
          <Clock className="h-4 w-4 text-tuggi-blue" />
          {t('history.scheduledTitle')}
        </h2>
        {scheduled.length === 0 ? (
          <p className="text-sm text-gray-500 dark:text-gray-400">{t('history.scheduledEmpty')}</p>
        ) : (
          <ul className="divide-y divide-gray-100 dark:divide-gray-800">
            {scheduled.map((c) => {
              const when = c.scheduled_for ? new Date(c.scheduled_for) : null;
              const overdue = when !== null && when.getTime() < Date.now();
              const lines = describeFilters(c.audience_filters ?? {}, tAudience, {});
              return (
                <li
                  key={c.id}
                  className={cn(
                    'flex flex-wrap items-start justify-between gap-3 py-4 first:pt-0 last:pb-0',
                    overdue && 'rounded-xl bg-red-50/60 px-3 first:pt-4 last:pb-4 dark:bg-red-950/30'
                  )}
                >
                  <div className="min-w-0">
                    <div className="font-semibold text-gray-900 dark:text-white">{c.name}</div>
                    <div className="text-xs text-gray-600 dark:text-gray-400">
                      {when ? dateTime.format(when) : '—'}
                    </div>
                    <div className="mt-1 text-xs text-gray-600 dark:text-gray-400">
                      <span className="font-semibold">{t('history.audience')}: </span>
                      {lines.length === 0 ? (
                        <span className="font-bold text-amber-700 dark:text-amber-400">{t('history.wholeBase')}</span>
                      ) : (
                        lines.join(' · ')
                      )}
                    </div>
                    {overdue && (
                      <p className="mt-1 flex items-center gap-1.5 text-xs font-bold text-red-800 dark:text-red-300">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        {t('history.overdue')}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => cancel(c.id)}
                    disabled={cancelling !== null}
                    className={cn(SECONDARY_ACTION, 'inline-flex items-center gap-2 disabled:opacity-50')}
                  >
                    {cancelling === c.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Ban className="h-4 w-4" />}
                    {cancelling === c.id ? t('history.cancelling') : t('history.cancel')}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className={cn(PANEL, 'overflow-hidden')}>
        <header className="border-b border-gray-200 px-5 py-4 dark:border-gray-800">
          <h2 className="text-sm font-semibold text-gray-900 dark:text-white">{t('history.sentTitle')}</h2>
        </header>
        <ul className="divide-y divide-gray-100 dark:divide-gray-800">
          {rest.map((c) => {
            const s = stats[c.id];
            const open = openId === c.id;
            return (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => toggle(c.id)}
                  aria-expanded={open}
                  className="w-full flex items-center justify-between gap-3 px-5 py-3 text-left hover:bg-gray-50 dark:hover:bg-gray-800/50"
                >
                  <div className="min-w-0">
                    <div className="font-semibold text-gray-900 dark:text-white">{c.name}</div>
                    <div className="text-xs text-gray-600 dark:text-gray-400">
                      {dateTime.format(new Date(c.sent_at ?? c.created_at))}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    <span className={cn(STATUS_PILL.base, STATUS_TONE[c.status] || STATUS_PILL.off)}>
                      {t(`status.${c.status}`)}
                    </span>
                    <ChevronDown className={cn('h-4 w-4 text-gray-500 dark:text-gray-400 transition-transform', open && 'rotate-180')} />
                  </div>
                </button>

                {open && (
                  <div className="px-5 pb-4 grid grid-cols-2 sm:grid-cols-5 gap-3">
                    {s ? (
                      <>
                        <Metric label={t('history.total')} value={s.total} />
                        <Metric label={t('history.delivered')} value={s.delivered} />
                        <Metric label={t('history.opened')} value={s.opened} />
                        <Metric label={t('history.clicked')} value={s.clicked} />
                        <Metric label={t('history.openRate')} value={`${Math.round(s.open_rate * 100)}%`} highlight />
                      </>
                    ) : (
                      <div role="status" className="col-span-full flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" /> {t('history.loading')}
                      </div>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

function Metric({ label, value, highlight }: { label: string; value: number | string; highlight?: boolean }) {
  return (
    <div className={cn('rounded-xl p-3 text-center', highlight ? 'bg-tuggi-blue/5' : 'bg-gray-50 dark:bg-gray-800/50')}>
      <div className={cn('text-lg font-bold', highlight ? 'text-primary-800 dark:text-tuggi-blue' : 'text-gray-900 dark:text-white')}>{value}</div>
      <div className="text-xs text-gray-600 dark:text-gray-400">{label}</div>
    </div>
  );
}
