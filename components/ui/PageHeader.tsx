/**
 * The header of a CMS work page (docs/design/padrao-paginas-cms.md §2, #1319): back link in gray,
 * the `h1` with the orange icon of the page's menu entry, the description, extra lines under it
 * and the actions on the right. One header for every admin page, so no page draws its own.
 *
 * The description is a `div`, not a `p`: it receives `Badge`, which is a `div`.
 */

import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { ArrowLeft } from 'lucide-react'
import { Link } from '@/navigation'

export interface PageHeaderProps {
  title: ReactNode
  icon: LucideIcon
  description?: ReactNode
  back?: { href: string; label: string; onClick?: (event: React.MouseEvent<HTMLAnchorElement>) => void }
  actions?: ReactNode
  children?: ReactNode
}

export function PageHeader({ title, icon: Icon, description, back, actions, children }: PageHeaderProps) {
  return (
    <header className="mb-6">
      {back ? (
        <Link
          href={back.href}
          onClick={back.onClick}
          className="inline-flex items-center gap-1 text-sm text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-200"
        >
          <ArrowLeft size={14} aria-hidden="true" />
          {back.label}
        </Link>
      ) : null}
      <div className={`${back ? 'mt-1 ' : ''}flex flex-wrap items-start justify-between gap-3`}>
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-2xl font-bold text-gray-900 dark:text-white">
            <Icon size={22} className="shrink-0 text-tuggi-orange" aria-hidden="true" />
            {title}
          </h1>
          {description ? <div className="mt-1 text-sm text-gray-600 dark:text-gray-300">{description}</div> : null}
          {children}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
    </header>
  )
}
