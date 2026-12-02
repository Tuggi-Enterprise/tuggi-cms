import { Header } from '@/components/ui/Header'
import { GROUP_FRAME, GROUP_MAIN } from '@/components/ui/page-shell'

/** The admin group in the frame of the POIs group: the window does not scroll, `main` does. */
export default function AdminLayout({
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
