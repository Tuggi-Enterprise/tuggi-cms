'use client'

/**
 * Layout do Módulo Financeiro: gate por entitlement (espelha Locais e Eventos) + Header.
 * Defesa em profundidade junto do `proxy.ts`, que já barra quem não tem `finance` em
 * `enabled_modules` — admin passa por ser onipotente por código, em `lib/modules/index.ts`.
 *
 * Manda para `/dashboard` e não para `/unauthorized` pelo mesmo motivo dos outros dois: quem
 * chega aqui sem o módulo não teve permissão negada, está no lugar errado.
 */

import { useEffect } from 'react'
import { useRouter } from '@/navigation'
import { Header } from '@/components/ui/Header'
import { useCmsUser } from '@/lib/hooks/useCmsUser'
import { MODULES } from '@/lib/modules'
import { GROUP_FRAME, GROUP_MAIN } from '@/components/ui/page-shell'

export default function FinanceLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter()
  const { hasModule, isLoading } = useCmsUser()
  const allowed = hasModule(MODULES.FINANCE)

  useEffect(() => {
    if (!isLoading && !allowed) router.replace('/dashboard')
  }, [isLoading, allowed, router])

  if (!isLoading && !allowed) return null

  // The frame of the POIs group: the window does not scroll, `main` does, so the rail sticks
  // under the `Header` on the same line as the other pages (#1320).
  return (
    <div className={GROUP_FRAME}>
      <Header />
      <main className={GROUP_MAIN}>{children}</main>
    </div>
  )
}
