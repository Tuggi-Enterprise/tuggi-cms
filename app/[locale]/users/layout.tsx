import { Header } from '@/components/ui/Header'
import { GROUP_FRAME, GROUP_MAIN } from '@/components/ui/page-shell'

/**
 * The users group in the frame of the POIs group (padrao-paginas-cms section 0): the window does
 * not scroll, `main` does, so the summary bar sticks under the `Header` instead of sliding behind it.
 */
export default function UsersLayout({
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
