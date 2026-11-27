/**
 * Priorities (spy4x/ringmaster-next#338): every registered project in order, the first getting the
 * next free run, each with a "Focus today" switch. The owner edits a draft (drags a row by its
 * handle, moves it with the keyboard on the handle or with its Move up and Move down buttons, flips
 * switches) and saves it once; while the draft differs from the saved priorities a footer counts the
 * changes and offers Discard and Save. Pure: the draft and every outcome come in as props, and every
 * change goes out through a callback.
 *
 * @module
 */
import type { JSX } from "preact"
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks"
import { IconArrowDown, IconArrowUp } from "@spy4x/preact-icons"
import { Button } from "@spy4x/preact-ui/button"
import { Card } from "@spy4x/preact-ui/card"
import { EmptyState } from "@spy4x/preact-ui/empty-state"
import { ErrorState } from "@spy4x/preact-ui/error-state"
import { Stack } from "@spy4x/preact-ui/layout"
import { Link } from "@spy4x/preact-ui/link"
import { LoadingSkeleton } from "@spy4x/preact-ui/loading-skeleton"
import { Notice } from "@spy4x/preact-ui/notice"
import { PageHeader } from "@spy4x/preact-ui/page-header"
import { SortableList } from "@spy4x/preact-ui/sortable-list"
import { ToggleSwitch } from "@spy4x/preact-ui/toggle-switch"
import { type Priorities, projectLabel } from "@domain/engine"
import { LINK } from "./engine-parts.tsx"
import { SKELETON_DELAY_MS } from "./now-text.ts"
import { type PrioritiesDraft, savedPosition } from "./priorities-draft.ts"
import { PRIORITIES_TEXT as T } from "./priorities-text.ts"
import { type Navigate, PROJECT_NEW_PATH, ScreenForm } from "./progressive.tsx"

/** A link or button alone on its line: the house touch target (ui-layout rule 8). */
const TAP = `min-h-11 sm:min-h-9`

/** A 44 px icon button, and the empty slot that stands in for one at an end of the list. */
const MOVE = `size-11 shrink-0`

/**
 * The library's rows drawn as one card's lines: no border, corner or gap of their own, a rule
 * between them, and the page's row padding, less at the start, where the 44 px handle already
 * pads its icon, so a phone leaves the name more room.
 */
const ROWS =
  `[&>ul]:gap-0 [&>ul]:divide-y [&>ul]:divide-subtle [&_li]:min-h-14 [&_li]:rounded-none [&_li]:border-0 [&_li]:py-3 [&_li]:ps-2 [&_li]:pe-4 sm:[&_li]:ps-4 sm:[&_li]:pe-6`

/** The id of the offline line, shown instead of Save while offline. */
const PRIORITIES_OFFLINE_ID = `priorities-offline`

/** The id of a project's Move up or Move down button, which keeps focus after a move. */
export const moveId = (name: string, up: boolean): string =>
  `priorities-${up ? `up` : `down`}-${encodeURIComponent(name)}`

/** The id of a project's "Focus today" switch. */
export const focusId = (name: string): string => `priorities-focus-${encodeURIComponent(name)}`

export interface PrioritiesScreenProps {
  /** The priorities the page holds as saved, or `null` until the first read arrives. */
  saved: Priorities | null
  /** The draft over `saved`, or `null` until the first read arrives. */
  draft: PrioritiesDraft | null
  /** How many changes the draft holds over `saved`; 0 hides the footer. */
  unsaved: number
  /** Whether a save is on its way: the form is disabled and refuses a second submit. */
  pending: boolean
  /** Whether the last save met a change made elsewhere: the notice shows while the draft differs. */
  conflict: boolean
  /** Why the last save failed, other than a 409, or `null`. */
  message: string | null
  /** Why the last read failed, or `null`. */
  error: string | null
  onRetry: () => void
  /** Whether the browser has a network; offline the page can still edit but not save. */
  online: boolean
  /** Moves the project at index `from` to index `to` in the draft. */
  onMove: (from: number, to: number) => void
  /** Turns `name`'s "Focus today" on or off in the draft. */
  onFocus: (name: string, on: boolean) => void
  onDiscard: () => void
  onSave: () => void
  navigate?: Navigate
}

/** The Priorities page; see the module's comment. */
export function PrioritiesScreen(props: PrioritiesScreenProps): JSX.Element {
  const { saved, draft, error, unsaved, online } = props
  return (
    <Stack gap="lg">
      <PageHeader title={T.title} subtitle={T.subtitle} titleDataE2E="page-title" />
      {online
        ? null
        : (
          <p id={PRIORITIES_OFFLINE_ID} class="text-sm text-muted" data-e2e="priorities-offline">
            {T.offline}
          </p>
        )}
      {props.conflict && unsaved > 0
        ? <Notice tone="warning" data-e2e="priorities-conflict">{T.conflict}</Notice>
        : null}
      {saved === null || draft === null
        ? (error !== null ? <ReadError message={error} onRetry={props.onRetry} /> : <Loading />)
        : draft.order.length === 0
        ? <Empty navigate={props.navigate} />
        : <PrioritiesForm {...props} saved={saved} draft={draft} />}
    </Stack>
  )
}

/** The list, its help and, while the draft differs, the footer with Discard and Save. */
function PrioritiesForm(
  props: PrioritiesScreenProps & { saved: Priorities; draft: PrioritiesDraft },
): JSX.Element {
  const { saved, draft, unsaved, pending, online, onMove } = props
  const root = useRef<HTMLDivElement>(null)
  // The button a move came from, so focus stays on it (or on the row's other one at an end).
  const moved = useRef<{ name: string; up: boolean } | null>(null)
  useLayoutEffect(() => {
    const from = moved.current
    if (!from || !root.current) return
    moved.current = null
    const page = root.current.ownerDocument
    ;(page.getElementById(moveId(from.name, from.up)) ??
      page.getElementById(moveId(from.name, !from.up)))?.focus()
  }, [draft])
  const items = draft.order.map((name) => ({ id: name }))
  const last = items.length - 1
  const on = new Set(draft.focus)
  const move = (name: string, up: boolean) => {
    const at = draft.order.indexOf(name)
    moved.current = { name, up }
    onMove(at, up ? at - 1 : at + 1)
  }
  return (
    <div ref={root}>
      <ScreenForm pending={pending} onSubmit={props.onSave}>
        <Stack gap="md">
          <Card class="overflow-hidden" data-e2e="priorities-list">
            <SortableList
              class={ROWS}
              items={items}
              itemLabel={(item) => projectLabel(item.id)}
              onMove={onMove}
              renderItem={(item) => {
                const index = draft.order.indexOf(item.id)
                const label = projectLabel(item.id)
                const was = savedPosition(saved, draft, item.id)
                return (
                  <div class="flex min-h-11 items-center gap-2 sm:gap-3" data-e2e="priorities-row">
                    <span class="w-5 shrink-0 text-end tabular-nums text-muted">{index + 1}</span>
                    <span class="flex min-w-0 flex-1 flex-col">
                      <span
                        class="line-clamp-2 wrap-anywhere font-medium"
                        data-e2e="priorities-name"
                      >
                        <bdi translate={false}>{label}</bdi>
                      </span>
                      {was === null
                        ? null
                        : (
                          <span class="text-xs text-muted" data-e2e="priorities-was">
                            {T.was(was)}
                          </span>
                        )}
                    </span>
                    {/* The label makes the switch's tap target as tall as a finger. */}
                    <label class={`${TAP} inline-flex shrink-0 cursor-pointer items-center`}>
                      <ToggleSwitch
                        id={focusId(item.id)}
                        value={on.has(item.id)}
                        ariaLabel={T.focus(label)}
                        onChange={(value) =>
                          props.onFocus(item.id, value)}
                      />
                    </label>
                    {last === 0 ? null : (
                      <>
                        <MoveButton
                          shown={index > 0}
                          id={moveId(item.id, true)}
                          label={T.moveUp(label)}
                          onClick={() => move(item.id, true)}
                        >
                          <IconArrowUp class="size-5" aria-hidden="true" />
                        </MoveButton>
                        <MoveButton
                          shown={index < last}
                          id={moveId(item.id, false)}
                          label={T.moveDown(label)}
                          onClick={() =>
                            move(item.id, false)}
                        >
                          <IconArrowDown class="size-5" aria-hidden="true" />
                        </MoveButton>
                      </>
                    )}
                  </div>
                )
              }}
            />
          </Card>
          <p class="text-sm text-muted">{T.help}</p>
          {unsaved === 0 ? null : (
            <div
              class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-end"
              data-e2e="priorities-footer"
            >
              <p
                class="text-sm text-muted sm:me-auto"
                aria-live="polite"
                data-e2e="priorities-unsaved"
              >
                {T.unsaved(unsaved)}
              </p>
              <Button
                type="button"
                variant="secondary"
                class={`${TAP} w-full sm:w-auto`}
                onClick={props.onDiscard}
                data-e2e="priorities-discard"
              >
                {T.discard}
              </Button>
              {online
                ? (
                  <Button
                    type="submit"
                    class={`${TAP} w-full sm:w-auto`}
                    data-e2e="priorities-save"
                  >
                    {pending ? T.saving : T.save}
                  </Button>
                )
                : null}
            </div>
          )}
          {props.message === null
            ? null
            : (
              <p role="alert" class="text-sm text-danger" data-e2e="priorities-error">
                {props.message}
              </p>
            )}
        </Stack>
      </ScreenForm>
    </div>
  )
}

/**
 * A Move up or Move down icon button, out of the Tab order (the handle and the switch are a row's
 * two stops), or an empty slot of its size at an end of the list, so the columns line up.
 */
function MoveButton(
  { shown, id, label, onClick, children }: {
    shown: boolean
    id: string
    label: string
    onClick: () => void
    children: JSX.Element
  },
): JSX.Element {
  if (!shown) return <span class={MOVE} aria-hidden="true" />
  return (
    <Button
      type="button"
      variant="icon"
      id={id}
      class={MOVE}
      tabIndex={-1}
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      {children}
    </Button>
  )
}

/** No project registered yet: how to add the first one. */
function Empty({ navigate }: { navigate?: Navigate }): JSX.Element {
  return (
    <Card data-e2e="priorities-empty">
      <EmptyState
        inset
        title={T.emptyTitle}
        description={T.emptyBody}
        headingLevel={2}
        action={
          <Link
            class={`${LINK} ${TAP} inline-flex items-center`}
            href={PROJECT_NEW_PATH}
            navigate={navigate}
          >
            {T.addProject}
          </Link>
        }
      />
    </Card>
  )
}

/** Nothing for {@link SKELETON_DELAY_MS}, then skeleton rows. */
function Loading(): JSX.Element {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), SKELETON_DELAY_MS)
    return () => clearTimeout(timer)
  }, [])
  return (
    <div role="status" aria-label={T.loading} data-e2e="priorities-loading">
      {shown ? <LoadingSkeleton rows={4} /> : null}
    </div>
  )
}

/** The read failed: why, and Try again, as Limits shows it. */
function ReadError(
  { message, onRetry }: { message: string; onRetry: () => void },
): JSX.Element {
  return (
    <div class="flex flex-col items-start gap-3" data-e2e="priorities-read-error">
      <ErrorState message={message} class="mx-0 max-w-none self-stretch text-start" />
      <Button variant="secondary" onClick={onRetry} class={TAP}>{T.retry}</Button>
    </div>
  )
}
