import * as React from 'react'
import { cn } from '@/lib/utils'

/**
 * The hand-written prop list this component used to carry silently dropped everything it
 * did not name — including `aria-describedby`, which is how a field says out loud which
 * helper text explains it. Extending `TextareaHTMLAttributes` keeps every existing call
 * site working and stops the next accessibility attribute from disappearing in silence.
 *
 * Same base as `Input` (#1319, padrao-paginas-cms §1 "Campo"), without its fixed height: one
 * field style in the CMS. `cn` lets the caller's layout class win over the base instead of
 * fighting it by CSS order.
 */
export interface TextareaProps
  extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {}

export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ className, rows = 3, ...props }, ref) => {
    return (
      <textarea
        ref={ref}
        rows={rows}
        className={cn(
          'flex min-h-[80px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50',
          className
        )}
        {...props}
      />
    )
  }
)
Textarea.displayName = 'Textarea'
