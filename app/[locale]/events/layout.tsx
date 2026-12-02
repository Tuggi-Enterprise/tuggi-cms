'use client';

import { useEffect } from 'react';
import { useRouter } from '@/navigation';
import { Header } from '@/components/ui/Header';
import { GROUP_FRAME, GROUP_MAIN } from '@/components/ui/page-shell';
import { useCmsUser } from '@/lib/hooks/useCmsUser';

// Layout do Módulo Eventos: gate por entitlement (espelha o layout do Marketing)
// + Header. Defesa em profundidade — o middleware.ts também bloqueia /events para
// quem não tem o módulo; aqui escondemos a UI de imediato no cliente.
export default function EventosLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const { hasEvents, isLoading } = useCmsUser();

  useEffect(() => {
    if (!isLoading && !hasEvents) router.replace('/dashboard');
  }, [isLoading, hasEvents, router]);

  if (!isLoading && !hasEvents) return null;

  return (
    <div className={GROUP_FRAME}>
      <Header />
      <main className={GROUP_MAIN}>{children}</main>
    </div>
  );
}
