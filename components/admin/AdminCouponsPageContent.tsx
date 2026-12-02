'use client';

/**
 * Client-side content of the /admin/coupons page. See the analogous
 * AdminClientsPageContent doc for the reason it lives here instead of
 * directly under app/.
 *
 * Full width with a row of filters (padrao-paginas-cms 1.1, line 5): the search and one select of
 * state, so no rail. The bar, the filters and the dense table are `CouponsListAdmin`'s, which the
 * client record also mounts without the bar.
 */

import { Suspense, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  useSessionContext,
  useSupabaseClient,
} from '@supabase/auth-helpers-react';
import { PAGE, PAGE_COLUMN, SPINNER, STATE_PANEL } from '@/components/ui/page-shell';
import { CouponsListAdmin } from '@/components/admin/CouponsListAdmin';
import { CouponFormDrawer } from '@/components/admin/CouponFormDrawer';
import type { Coupon } from '@/types/coupons';

function AdminCouponsContent() {
  const router = useRouter();
  const { session, isLoading: sessionLoading } = useSessionContext();
  const supabase = useSupabaseClient();
  const [isAuthorized, setIsAuthorized] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingCoupon, setEditingCoupon] = useState<Coupon | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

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
        setIsLoading(false);
      }
    };
    checkAuth();
  }, [session, sessionLoading, router, supabase]);

  if (isLoading) return <PageWait />;
  if (!isAuthorized) return null;

  const openCreate = () => {
    setEditingCoupon(null);
    setDrawerOpen(true);
  };

  const openEdit = (coupon: Coupon) => {
    setEditingCoupon(coupon);
    setDrawerOpen(true);
  };

  const closeDrawer = () => {
    setDrawerOpen(false);
    // Hold the coupon reference long enough for the slide-out animation
    // not to flicker — clearing it immediately would jump to create copy.
    setTimeout(() => setEditingCoupon(null), 200);
  };

  return (
    <div className={PAGE}>
      {/* A div, not a main: the layout of the admin group already has the page's main. */}
      <div className={PAGE_COLUMN}>
        <CouponsListAdmin
          onCreateNew={openCreate}
          onEditCoupon={openEdit}
          reloadKey={reloadKey}
        />
      </div>

      <CouponFormDrawer
        isOpen={drawerOpen}
        coupon={editingCoupon}
        onClose={closeDrawer}
        onSuccess={() => setReloadKey(k => k + 1)}
      />
    </div>
  );
}

/** The wait of the session check and of the Suspense, in the page frame. */
function PageWait() {
  const t = useTranslations('Coupons.list');
  return (
    <div className={PAGE}>
      <div role="status" className={`${STATE_PANEL} mt-6 flex flex-col items-center`}>
        <div className={SPINNER} />
        <p className="mt-4 text-xs font-semibold uppercase tracking-widest text-gray-500">{t('loading')}</p>
      </div>
    </div>
  );
}

export function AdminCouponsPageContent() {
  return (
    <Suspense fallback={<PageWait />}>
      <AdminCouponsContent />
    </Suspense>
  );
}
