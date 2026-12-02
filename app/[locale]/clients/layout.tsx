import { Header } from '@/components/ui/Header'
import { GROUP_FRAME, GROUP_MAIN } from '@/components/ui/page-shell'

/**
 * Layout das páginas de cliente/coordenador (/clients/*). Mesmo padrão de
 * dashboard/layout.tsx e admin/layout.tsx: Header global + <main> rolável.
 * Antes /clients não tinha layout, então a página do coordenador aparecia sem header.
 */
export default function ClientsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className={GROUP_FRAME}>
      <Header />
      <main className={GROUP_MAIN}>
        {children}
      </main>
    </div>
  )
}
