import { Header } from '@/components/ui/Header'
import { GROUP_FRAME, GROUP_MAIN } from '@/components/ui/page-shell'

/**
 * The group layout of every work page (padrao-paginas-cms section 0): the window does not scroll,
 * `main` does. The page used to mount the `Header` itself, inside its own `cms-width`, so the bar
 * stopped at 1600 px while every other page drew it edge to edge.
 */
export default function POIImporterLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <div className={GROUP_FRAME}>
      <Header />
      <main className={GROUP_MAIN}>{children}</main>
    </div>
  )
}
