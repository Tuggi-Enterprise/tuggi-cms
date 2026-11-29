import { Metadata } from 'next'
import { Header } from '@/components/ui/Header'
import { GROUP_FRAME, GROUP_MAIN } from '@/components/ui/page-shell'

export const metadata: Metadata = {
  title: 'POI Migration | Tuggi CMS',
  description: 'Migrate POIs from homolog to core with full pipeline processing'
}

export default function PoiMigrationLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <div className={GROUP_FRAME}>
      <Header />
      <main className={GROUP_MAIN}>
        {children}
      </main>
    </div>
  )
}

