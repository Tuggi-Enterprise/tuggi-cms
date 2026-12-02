/**
 * One side of a "before and after" card in a review queue: what is on the air (neutral) and what
 * was proposed (`accent`, the blue). Shared by the partner's place changes (#922) and the POI
 * suggestions (#1336, `docs/design/spec-sugerir-melhoria-poi-2026-11.md` §3.2).
 */
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

export function Side({ title, accent, children }: { title: string; accent?: boolean; children: ReactNode }) {
  return (
    <section
      className={cn(
        'flex min-w-0 flex-col gap-2 rounded-2xl p-3',
        accent ? 'bg-tuggi-blue/5 ring-1 ring-tuggi-blue/20 dark:bg-tuggi-blue/10' : 'bg-gray-50 dark:bg-gray-800/50'
      )}
    >
      <h3 className="text-[10px] font-bold uppercase tracking-widest text-gray-600 dark:text-gray-400">{title}</h3>
      {children}
    </section>
  )
}
