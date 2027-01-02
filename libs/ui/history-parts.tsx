/**
 * What the pages of a history share, such as the daily digests and the weekly messages: a list of
 * rows newest first with "Show more", and on one entry's page the links to its neighbours, with
 * their loading and error states.
 *
 * @module
 */
import type { ComponentChildren, JSX, RefObject } from "preact"
import { useEffect, useRef } from "preact/hooks"
import { Button } from "@spy4x/preact-ui/button"
import { Card } from "@spy4x/preact-ui/card"
import { ErrorState } from "@spy4x/preact-ui/error-state"
import { Link } from "@spy4x/preact-ui/link"
import { LoadingSkeleton } from "@spy4x/preact-ui/loading-skeleton"
import { useRowCursor } from "@spy4x/preact-ui/row-cursor"
import { TOUCH_HEIGHT } from "@spy4x/preact-ui/touch-target"
import { LINK, ReadFailure, ROW_LINK } from "./engine-parts.tsx"
import { useWaited } from "./notes/notes-screen.tsx"
import type { Navigate } from "./shell/progressive.tsx"

/** The strings every history shares. */
export const HISTORY_TEXT = {
  retry: `Try again`,
  more: `Show more`,
  older: `← Older`,
  newer: `Newer →`,
} as const

/** Where "Show more" stands: nothing asked, reading, or the last one failed. */
export type HistoryMoreState = `idle` | `loading` | `failed`

/** The widths of the skeleton's text lines, so they read as a ragged paragraph. */
const LINE_WIDTHS = [`w-3/4`, `w-full`, `w-5/6`, `w-2/3`]

/**
 * Nothing for a fast read, then `rows` skeleton cards, or `lines` text lines for an entry's body.
 */
export function HistoryLoading(
  { label, rows, lines, dataE2E }: {
    label: string
    rows?: number
    lines?: number
    dataE2E: string
  },
): JSX.Element {
  const shown = useWaited(true)
  return (
    <div role="status" aria-label={label} data-e2e={dataE2E}>
      {!shown
        ? null
        : lines === undefined
        ? <LoadingSkeleton rows={rows} />
        : (
          <div class="space-y-3" aria-hidden="true">
            {Array.from({ length: lines }, (_, i) => (
              <div
                key={i}
                class={`h-4 animate-pulse rounded bg-track motion-reduce:animate-none ${
                  LINE_WIDTHS[i % LINE_WIDTHS.length]
                }`}
              />
            ))}
          </div>
        )}
    </div>
  )
}

/** A read failed: `message` and Try again. */
export function HistoryError(
  { message, onRetry, dataE2E }: { message: string; onRetry: () => void; dataE2E: string },
): JSX.Element {
  return (
    <ReadFailure
      message={message}
      onRetry={onRetry}
      retryLabel={HISTORY_TEXT.retry}
      dataE2E={dataE2E}
    />
  )
}

/** When an entry or the not-found state arrives, focus goes to the title, as on a run's page. */
export function useTitleFocus(root: RefObject<HTMLElement>, shown: string | null): void {
  useEffect(() => {
    if (shown === null) return
    const title = root.current?.querySelector<HTMLElement>(`h1`)
    if (!title) return
    title.tabIndex = -1
    title.focus()
  }, [shown])
}

/** One row of a history: a link to the entry, and a muted line about it. */
export interface HistoryRow {
  id: string
  href: string
  title: string
  meta: ComponentChildren
}

export interface HistoryRowsProps {
  rows: HistoryRow[]
  /** Whether an older page exists. */
  hasMore: boolean
  /** Where "Show more" stands. */
  more: HistoryMoreState
  /** Reads the next page. */
  onMore: () => void
  text: { loadingMore: string; moreError: string }
  /** The start of each `data-e2e` name, such as `digests`. */
  e2e: string
  navigate?: Navigate
  /** Whether single-key shortcuts (`j`, `k`) are on. */
  singleKeys?: boolean
}

/** The rows, which `j`, `k` and Enter move through and open, and "Show more" while there are more. */
export function HistoryRows(props: HistoryRowsProps): JSX.Element {
  const { rows, e2e, navigate, singleKeys = true } = props
  const list = useRef<HTMLDivElement>(null)
  const cursor = useRowCursor({
    count: rows.length,
    rowKeys: rows.map((row) => row.id),
    onOpen: (index) => navigate?.(rows[index].href),
    enabled: singleKeys,
  })
  // The row count when "Show more" was pressed: the first new row takes the focus once it arrives.
  const focusFrom = useRef<number | null>(null)
  useEffect(() => {
    const from = focusFrom.current
    if (from === null || rows.length <= from) return
    focusFrom.current = null
    list.current?.querySelectorAll<HTMLElement>(`[data-e2e="${e2e}-row-link"]`)[from]?.focus()
  }, [rows.length])
  useEffect(() => {
    if (props.more === `failed`) focusFrom.current = null
  }, [props.more])

  return (
    <>
      <Card class="overflow-hidden">
        <div ref={list} class="divide-y divide-subtle">
          {rows.map(({ id, href, title, meta }, index) => {
            const row = cursor.rowProps(index)
            return (
              <div
                key={id}
                {...row}
                class={`relative flex min-h-14 flex-col justify-center gap-1 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-6 ${
                  row.class ?? ``
                }`}
                data-e2e={`${e2e}-row`}
              >
                <Link
                  href={href}
                  navigate={navigate}
                  class={ROW_LINK}
                  data-e2e={`${e2e}-row-link`}
                >
                  {title}
                </Link>
                <span
                  class="text-sm text-muted wrap-anywhere sm:text-end"
                  data-e2e={`${e2e}-row-meta`}
                >
                  {meta}
                </span>
              </div>
            )
          })}
        </div>
      </Card>
      {props.hasMore
        ? (
          <div class="flex flex-col items-center gap-3" data-e2e={`${e2e}-more-area`}>
            {props.more === `failed`
              ? <ErrorState message={props.text.moreError} dataE2E={`${e2e}-more-error`} />
              : null}
            <Button
              variant="secondary"
              class={`${TOUCH_HEIGHT} min-w-48`}
              busy={props.more === `loading`}
              busyLabel={props.text.loadingMore}
              onClick={() => {
                focusFrom.current = rows.length
                props.onMore()
              }}
              data-e2e={`${e2e}-more`}
            >
              {props.more === `failed` ? HISTORY_TEXT.retry : HISTORY_TEXT.more}
            </Button>
          </div>
        )
        : null}
    </>
  )
}

/** A neighbour's page and its link's full name. */
export interface HistoryStep {
  href: string
  name: string
}

/** The links to the older and the newer entry; nothing when there is neither. */
export function HistorySteps(
  { older, newer, e2e, navigate }: {
    older: HistoryStep | null
    newer: HistoryStep | null
    /** The start of each `data-e2e` name, such as `digest`. */
    e2e: string
    navigate?: Navigate
  },
): JSX.Element | null {
  if (!older && !newer) return null
  const link = (step: HistoryStep, side: `older` | `newer`) => (
    <Link
      href={step.href}
      navigate={navigate}
      class={`${LINK} ${TOUCH_HEIGHT} inline-flex items-center`}
      aria-label={step.name}
      data-e2e={`${e2e}-${side}`}
    >
      {HISTORY_TEXT[side]}
    </Link>
  )
  return (
    <div class="flex justify-between gap-4 border-t border-subtle pt-4" data-e2e={`${e2e}-steps`}>
      {older ? link(older, `older`) : <span />}
      {newer ? link(newer, `newer`) : null}
    </div>
  )
}
