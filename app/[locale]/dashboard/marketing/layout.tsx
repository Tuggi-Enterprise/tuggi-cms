'use client';

import { useEffect } from 'react';
import { useRouter } from '@/navigation';
import { useCmsUser } from '@/lib/hooks/useCmsUser';
import { isMarketingEnabled } from '@/lib/modules/marketing';

// The marketing module layout is the gate only. The frame (ground, width, padding) is the page's
// own `PAGE` (padrao-paginas-cms section 5), and the move between Newsletter and Push stays in the
// menu (Header).
export default function MarketingLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const { role, isLoading } = useCmsUser();

  const enabled = isMarketingEnabled(role);
  useEffect(() => {
    if (!isLoading && !enabled) router.replace('/dashboard');
  }, [isLoading, enabled, router]);

  if (!isLoading && !enabled) return null;

  return <>{children}</>;
}
