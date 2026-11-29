'use client'

/**
 * THE BOARD OF MATERIAL ORDERS — five columns, one direction.
 *
 * WHAT MAKES IT DIFFERENT FROM THE PARTNERSHIP BOARD: there the column is derived from four
 * tables and the drag fires an act that changes a fact elsewhere; here the column IS
 * `partner.material_orders.status`, and the drag is the write. So there is no `buildBoardView`
 * and no derivation to keep honest — only `planMaterialMove`, which says what a drop means, and
 * `groupByColumn`, which puts each card under its own status.
 *
 * NO OPTIMISTIC MOVE, same reason as the other board: the card lands in the next column because
 * the list was read again. Moving it first and snapping it back on failure teaches the operator
 * to distrust the board.
 *
 * THE DASHBOARD IS PART OF THIS COMPONENT and not a sibling: it is computed from the same
 * `orders` array, so no arrangement of props can make the figures count one set and the columns
 * another.
 *
 * ── FULL WIDTH, NO RAIL (#1320) ────────────────────────────────────────────────────────────
 *
 * A board is line 7 of the frame choice in docs/design/padrao-paginas-cms.md: the columns need
 * the width, and the only thing a rail here ever carried was the figures, which are numbers to
 * read and nothing to filter. So the page is `PAGE` with `PAGE_COLUMN` (section 1.1): the summary
 * bar with the title, the count of cards on the board and the search, the figures in one row
 * right under it, at every width, then the town table and the board.
 */

import { useCallback, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import { Package, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  ICON_BOX,
  PAGE,
  PAGE_COLUMN,
  SEARCH_INPUT,
  SECONDARY_ACTION,
  TOOLBAR,
  TOOLBAR_COUNT,
  TOOLBAR_LABEL,
  TOOLBAR_ROW,
} from '@/components/ui/page-shell'
import { cn } from '@/lib/utils'
import { MaterialCard } from '@/components/admin/materials/MaterialCard'
import {
  MaterialDestinations,
  MaterialFigures,
} from '@/components/admin/materials/MaterialSummary'
import {
  MATERIAL_COLUMNS,
  filterQueue,
  groupByColumn,
  planMaterialMove,
  summarizeMaterialQueue,
  type MaterialColumnId,
  type MaterialMoveStatus,
  type MaterialQueueOrder,
} from '@/lib/materials/order-queue'

interface MaterialBoardProps {
  locale: string
  orders: MaterialQueueOrder[]
  loading: boolean
  failed: boolean
  truncated: boolean
  busy: boolean
  onReload: () => void
  onMove: (order: MaterialQueueOrder, status: MaterialMoveStatus) => void
}

export function MaterialBoard({
  locale,
  orders,
  loading,
  failed,
  truncated,
  busy,
  onReload,
  onMove,
}: MaterialBoardProps) {
  const t = useTranslations('Materials')
  const [term, setTerm] = useState('')
  const [dragging, setDragging] = useState<MaterialQueueOrder | null>(null)
  const [refusal, setRefusal] = useState<{ id: string; message: string } | null>(null)

  const visible = useMemo(() => filterQueue(orders, term), [orders, term])
  // The tiles count the FILTERED set, because the filter is the operator saying "this is the
  // batch I am shipping" — a total that ignores the filter would be a number for another job.
  const summary = useMemo(() => summarizeMaterialQueue(visible), [visible])
  const columns = useMemo(() => groupByColumn(visible), [visible])

  const sensors = useSensors(
    // A few pixels of travel before a drag starts, so clicking a card's button is a click.
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor)
  )

  const onDragStart = useCallback(
    (event: DragStartEvent) => {
      setRefusal(null)
      setDragging(orders.find((order) => order.id === String(event.active.id)) ?? null)
    },
    [orders]
  )

  const onDragEnd = useCallback(
    (event: DragEndEvent) => {
      const order = dragging
      setDragging(null)
      if (!order || !event.over) return

      const plan = planMaterialMove(order, String(event.over.id) as MaterialColumnId)
      if (plan.kind === 'act') {
        onMove(order, plan.status)
        return
      }
      if (plan.kind === 'noop') return
      setRefusal({ id: order.id, message: t(`refused.${plan.reason}`) })
    },
    [dragging, onMove, t]
  )

  if (failed) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gray-50 p-6 dark:bg-gray-950">
        <div className="text-center">
          <p className="font-medium text-gray-900 dark:text-white">{t('errorTitle')}</p>
          <Button variant="outline" className="mt-3" onClick={onReload}>
            {t('retry')}
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className={PAGE}>
      <div className={PAGE_COLUMN}>
        {/* ── The bar: what the page is, how many cards are on the board, the search ──────── */}
        <div className={cn(TOOLBAR, 'mb-6')}>
          <div className={TOOLBAR_ROW}>
            <div className="flex flex-wrap items-center gap-x-8 gap-y-3 pl-2">
              <div className="flex items-center gap-3">
                <div className={ICON_BOX}>
                  <Package className="h-5 w-5 text-tuggi-blue" aria-hidden="true" />
                </div>
                <div className="flex flex-col">
                  <h1 className={TOOLBAR_LABEL}>{t('title')}</h1>
                  <span className={TOOLBAR_COUNT}>
                    {loading ? '\u00a0' : truncated ? t('atLeast', { count: visible.length }) : visible.length}
                  </span>
                </div>
              </div>
              <div className="hidden h-8 w-px bg-gray-200 dark:bg-gray-800 lg:block" aria-hidden="true" />
              <p className="max-w-md text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">{t('subtitle')}</p>
            </div>

            <div className="flex w-full flex-wrap items-center gap-3 pr-2 sm:w-auto">
              <label htmlFor="material-search" className="sr-only">
                {t('searchLabel')}
              </label>
              <div className="relative w-full sm:w-72">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500"
                  aria-hidden="true"
                />
                <input
                  id="material-search"
                  type="search"
                  value={term}
                  onChange={(event) => setTerm(event.target.value)}
                  placeholder={t('searchPlaceholder')}
                  className={SEARCH_INPUT}
                />
              </div>
              <button type="button" onClick={onReload} disabled={loading} className={cn(SECONDARY_ACTION, 'disabled:opacity-50')}>
                {t('reload')}
              </button>
            </div>
          </div>
        </div>

        {loading ? (
          <p role="status" className="p-8 text-center text-sm text-gray-500 dark:text-gray-400">
            {t('loading')}
          </p>
        ) : (
          <>
            {/* The figures right under the bar, in one row at every width (no rail: nothing to
                filter here, padrao-paginas-cms 1.1 line 7). */}
            <MaterialFigures summary={summary} truncated={truncated} />

            {truncated && (
              <p
                role="status"
                className="mb-4 rounded-2xl border border-gray-200 bg-white/70 p-3 text-sm text-gray-900 dark:border-gray-800 dark:bg-gray-900/70 dark:text-gray-200"
              >
                {t('truncated')}
              </p>
            )}

            <MaterialDestinations summary={summary} />

            <p className="mb-2 text-[11px] leading-snug text-gray-500 dark:text-gray-400">
              {t('dragHint')}
            </p>

            <DndContext sensors={sensors} onDragStart={onDragStart} onDragEnd={onDragEnd}>
              {/* The board scrolls sideways inside its own container; the page never does. */}
              <div className="flex gap-3 overflow-x-auto pb-4">
                {MATERIAL_COLUMNS.map((column) => (
                  <DroppableColumn key={column} id={column} count={columns[column].length}>
                    {columns[column].map((order) => (
                      <DraggableCard
                        key={order.id}
                        order={order}
                        locale={locale}
                        busy={busy}
                        onMove={onMove}
                        refusal={refusal?.id === order.id ? refusal.message : null}
                      />
                    ))}
                    {columns[column].length === 0 && (
                      <p className="px-1 py-4 text-xs text-gray-500 dark:text-gray-400">
                        {term ? t('emptyFiltered') : t('empty')}
                      </p>
                    )}
                  </DroppableColumn>
                ))}
              </div>
            </DndContext>
          </>
        )}
      </div>
    </div>
  )
}

function DroppableColumn({
  id,
  count,
  children,
}: {
  id: MaterialColumnId
  count: number
  children: React.ReactNode
}) {
  const t = useTranslations('Materials')
  const s = useTranslations('Clients.profile.material.statuses')
  const { isOver, setNodeRef } = useDroppable({ id })
  const headingId = `material-column-${id}`

  return (
    <section
      aria-labelledby={headingId}
      ref={setNodeRef}
      className={`flex w-72 flex-shrink-0 flex-col rounded-3xl border bg-gray-50/60 p-3 dark:bg-gray-900/40 ${
        isOver ? 'border-primary-800 dark:border-tuggi-blue' : 'border-gray-200 dark:border-gray-800'
      }`}
    >
      <header className="mb-3 px-1">
        <div className="flex items-baseline justify-between gap-2">
          <h2 id={headingId} className="text-sm font-semibold tracking-tight text-gray-900 dark:text-white">
            {s(id)}
          </h2>
          <span className="shrink-0 text-xs font-medium text-gray-500 dark:text-gray-400">{count}</span>
        </div>
        <p className="mt-1 text-[11px] leading-snug text-gray-500 dark:text-gray-400">
          {t(`columnHints.${id}`)}
        </p>
      </header>

      <div className="flex flex-col gap-2">{children}</div>
    </section>
  )
}

function DraggableCard(props: {
  order: MaterialQueueOrder
  locale: string
  busy: boolean
  onMove: (order: MaterialQueueOrder, status: MaterialMoveStatus) => void
  refusal: string | null
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: props.order.id })

  // `attributes` is NOT spread whole: it carries `role="button"`, which would overwrite the
  // card's `<article>`. The keyboard sensor needs a focusable element and the role-description,
  // and those two only.
  const { tabIndex, 'aria-roledescription': roleDescription, 'aria-describedby': describedBy } =
    attributes

  return (
    <div ref={setNodeRef}>
      <MaterialCard
        order={props.order}
        locale={props.locale}
        busy={props.busy}
        onMove={props.onMove}
        dragging={isDragging}
        refusal={props.refusal}
        dragHandleProps={{
          ...listeners,
          tabIndex,
          'aria-roledescription': roleDescription,
          'aria-describedby': describedBy,
        }}
      />
    </div>
  )
}
