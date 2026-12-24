/**
 * Priorities (spy4x/ringmaster#338 and #407): every registered project in order, the first
 * getting the next free run, each with a weight and a "Focus today" switch, then the share mode and
 * the longest wait. The owner edits a draft (drags a row by its handle, moves it with the keyboard
 * on the handle or with its Move up and Move down buttons, steps weights, flips switches, picks the
 * mode and the wait) and saves it once; while the draft differs from the saved priorities a footer
 * counts the changes and offers Discard and Save. Under them, each repository's newest planning
 * order (spy4x/ringmaster#560). Pure: the draft and every outcome come in as
 * props, and every change goes out through a callback.
 *
 * @module
 */
import { Fragment, type JSX } from "preact"
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks"
import { IconArrowDown, IconArrowUp, IconChevronDown } from "@spy4x/preact-icons"
import { Button } from "@spy4x/preact-ui/button"
import { Card } from "@spy4x/preact-ui/card"
import { EmptyState } from "@spy4x/preact-ui/empty-state"
import { Section, Stack } from "@spy4x/preact-ui/layout"
import { Link } from "@spy4x/preact-ui/link"
import { LoadingSkeleton } from "@spy4x/preact-ui/loading-skeleton"
import { Notice } from "@spy4x/preact-ui/notice"
import { NumberStepper } from "@spy4x/preact-ui/number-stepper"
import { PageHeader } from "@spy4x/preact-ui/page-header"
import { SegmentedControl } from "@spy4x/preact-ui/segmented-control"
import { SettingGroup, SettingList, SettingRow } from "@spy4x/preact-ui/setting-row"
import { SortableList } from "@spy4x/preact-ui/sortable-list"
import { ToggleSwitch } from "@spy4x/preact-ui/toggle-switch"
import { TOUCH_HEIGHT } from "@spy4x/preact-ui/touch-target"
import {
  issueUrl,
  MAX_WAIT_HOURS,
  MAX_WEIGHT,
  type PlanOrder,
  type Priorities,
  projectLabel,
  type ShareMode,
} from "@domain/engine"
import { LINK, OfflineCopy, OfflinePage, ReadFailure, useWhen } from "./engine-parts.tsx"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { useAppText } from "./i18n.ts"
import { SKELETON_DELAY_MS } from "./now-text.ts"
import { type PrioritiesDraft, savedPosition, savedWeight, weightOf } from "./priorities-draft.ts"
import { type Navigate, PROJECT_NEW_PATH, runPath, ScreenForm } from "./progressive.tsx"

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

/** The id of a project's weight stepper. */
export const weightId = (name: string): string => `priorities-weight-${encodeURIComponent(name)}`

/** The ids of the longest wait's stepper and of the two hints. */
export const WAIT_ID = `priorities-wait`
const MODE_HINT_ID = `priorities-mode-hint`
const WAIT_HINT_ID = `priorities-wait-hint`

/**
 * A row's muted line: "was 3", "weight was 1", or both joined by " · ", each kept whole so a narrow
 * row wraps only between them; `null` when neither changed.
 */
function wasLine(
  t: Translator<string>,
  position: number | null,
  weight: number | null,
): JSX.Element | null {
  const parts = [
    position === null ? null : t.t(`Priorities.was`, { position }),
    weight === null ? null : t.t(`Priorities.weightWas`, { weight }),
  ].filter((part) => part !== null)
  if (parts.length === 0) return null
  return (
    <span class="text-xs text-muted" data-e2e="priorities-was">
      {parts.map((part, index) => (
        <Fragment key={part}>
          {index > 0 ? ` · ` : null}
          <span class="whitespace-nowrap">{part}</span>
        </Fragment>
      ))}
    </span>
  )
}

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
  /** Why the last read failed: the server refused, or it could not be reached; `null`: it did not. */
  failure: `refused` | `unreachable` | null
  /** The read came from an older server, which carries no priorities: the page cannot edit them. */
  unsupported?: boolean
  /**
   * When the device's copy shown was taken (ISO): the page says it is a copy, online or not.
   * `null` or left out: what it shows is the server's answer, or nothing.
   */
  readAt?: string | null
  onRetry: () => void
  /** Whether the browser has a network; offline the page can still edit but not save. */
  online: boolean
  /** Moves the project at index `from` to index `to` in the draft. */
  onMove: (from: number, to: number) => void
  /** Turns `name`'s "Focus today" on or off in the draft. */
  onFocus: (name: string, on: boolean) => void
  /** Sets `name`'s weight in the draft. */
  onWeight: (name: string, weight: number) => void
  /** Sets the share mode in the draft. */
  onMode: (mode: ShareMode) => void
  /** Sets the longest wait in the draft, in hours, 0 for off. */
  onWait: (hours: number) => void
  onDiscard: () => void
  onSave: () => void
  /** Each repository's newest planning order; left out (an older server) shows no section. */
  plans?: PlanOrder[]
  navigate?: Navigate
}

/** The Priorities page; see the module's comment. */
export function PrioritiesScreen(props: PrioritiesScreenProps): JSX.Element {
  const { saved, draft, failure, unsaved, online, readAt = null } = props
  const t = useAppText()
  // A refusal is the server's no; an older server's read is no connection fault either, but
  // keeps the words it always had.
  const error = failure === `refused`
    ? t.t(`Priorities.readRefused`)
    : failure !== null || props.unsupported
    ? t.t(`Priorities.readError`)
    : null
  return (
    <Stack gap="lg">
      <PageHeader
        title={t.t(`Priorities.title`)}
        subtitle={t.t(`Priorities.subtitle`)}
        titleDataE2E="page-title"
      />
      {online
        ? null
        : (
          <p id={PRIORITIES_OFFLINE_ID} class="text-sm text-muted" data-e2e="priorities-offline">
            {t.t(`Priorities.offline`)}
          </p>
        )}
      {readAt === null
        ? null
        : <OfflineCopy page={OfflinePage.Page} at={readAt} dataE2E="priorities-copy" />}
      {props.conflict && unsaved > 0
        ? (
          <Notice tone="warning" data-e2e="priorities-conflict">
            {t.t(`Priorities.conflict`)}
          </Notice>
        )
        : null}
      {saved === null || draft === null
        ? (error !== null ? <ReadError message={error} onRetry={props.onRetry} /> : <Loading />)
        : (
          <>
            {/* Over a list already shown, as Limits does: a copy's notice or offline says why. */}
            {error !== null && readAt === null && online
              ? <ReadError message={error} onRetry={props.onRetry} />
              : null}
            {draft.order.length === 0 ? <Empty navigate={props.navigate} /> : (
              <>
                <PrioritiesForm {...props} saved={saved} draft={draft} />
                {props.plans === undefined
                  ? null
                  : <Plans plans={props.plans} navigate={props.navigate} />}
              </>
            )}
          </>
        )}
    </Stack>
  )
}

/** The list, its help and, while the draft differs, the footer with Discard and Save. */
function PrioritiesForm(
  props: PrioritiesScreenProps & { saved: Priorities; draft: PrioritiesDraft },
): JSX.Element {
  const { saved, draft, unsaved, pending, online, onMove } = props
  const t = useAppText()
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
                const was = wasLine(
                  t,
                  savedPosition(saved, draft, item.id),
                  savedWeight(saved, draft, item.id),
                )
                return (
                  <div
                    class="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 sm:flex-nowrap sm:gap-x-3"
                    data-e2e="priorities-row"
                  >
                    <span class="w-5 shrink-0 text-end tabular-nums text-muted">{index + 1}</span>
                    <span class="flex min-w-0 flex-1 flex-col">
                      <span
                        class="line-clamp-2 wrap-anywhere font-medium"
                        data-e2e="priorities-name"
                      >
                        <bdi translate={false}>{label}</bdi>
                      </span>
                      {was}
                    </span>
                    {last === 0 ? null : (
                      <>
                        <MoveButton
                          shown={index > 0}
                          id={moveId(item.id, true)}
                          label={t.t(`Priorities.moveUp`, { name: label })}
                          onClick={() => move(item.id, true)}
                        >
                          <IconArrowUp class="size-5" aria-hidden="true" />
                        </MoveButton>
                        <MoveButton
                          shown={index < last}
                          id={moveId(item.id, false)}
                          label={t.t(`Priorities.moveDown`, { name: label })}
                          onClick={() => move(item.id, false)}
                        >
                          <IconArrowDown class="size-5" aria-hidden="true" />
                        </MoveButton>
                      </>
                    )}
                    {/* Line 2 on a phone, under the position; the row's end from `sm`. */}
                    <div class="flex basis-full items-center gap-2 sm:ms-auto sm:basis-auto sm:gap-3">
                      <span class="text-sm text-muted" aria-hidden="true">
                        {t.t(`Priorities.weight`)}
                      </span>
                      <NumberStepper
                        id={weightId(item.id)}
                        value={weightOf(draft.weights, item.id)}
                        onChange={(next) => props.onWeight(item.id, next)}
                        max={MAX_WEIGHT}
                        disabled={pending}
                        label={t.t(`Priorities.weightLabel`, { name: label })}
                      />
                      {/* The label makes the switch's tap target as tall as a finger. */}
                      <label
                        class={`${TOUCH_HEIGHT} ms-auto inline-flex shrink-0 cursor-pointer items-center sm:ms-0`}
                      >
                        <ToggleSwitch
                          id={focusId(item.id)}
                          value={on.has(item.id)}
                          ariaLabel={t.t(`Priorities.focus`, { name: label })}
                          onChange={(value) => props.onFocus(item.id, value)}
                        />
                      </label>
                    </div>
                  </div>
                )
              }}
            />
          </Card>
          <p class="text-sm text-muted">{t.t(`Priorities.help`)}</p>
          <Sharing draft={draft} pending={pending} onMode={props.onMode} onWait={props.onWait} />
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
                {t.t(`Priorities.unsaved`, { count: unsaved })}
              </p>
              <Button
                type="button"
                variant="secondary"
                class={`${TOUCH_HEIGHT} w-full sm:w-auto`}
                onClick={props.onDiscard}
                data-e2e="priorities-discard"
              >
                {t.t(`Priorities.discard`)}
              </Button>
              {online
                ? (
                  <Button
                    type="submit"
                    class={`${TOUCH_HEIGHT} w-full sm:w-auto`}
                    data-e2e="priorities-save"
                  >
                    {pending ? t.t(`Priorities.saving`) : t.t(`Priorities.save`)}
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
 * A Move up or Move down icon button, out of the Tab order (the handle, the weight and the switch
 * are a row's three stops), or an empty slot of its size at an end of the list, so the columns line
 * up.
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

/**
 * The share mode and the longest wait, a group of its own after the projects' card, each with a
 * hint that says what the value chosen does. A pending save disables the wait's stepper itself: it
 * is a `div`, which the form's disabled fieldset does not reach; the mode's segments are buttons,
 * which it does.
 */
function Sharing(
  { draft, pending, onMode, onWait }: {
    draft: PrioritiesDraft
    pending: boolean
    onMode: (mode: ShareMode) => void
    onWait: (hours: number) => void
  },
): JSX.Element {
  // SegmentedControl takes no `aria-describedby`, so its radiogroup gets the hint's id here.
  const mode = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    mode.current?.querySelector(`[role="radiogroup"]`)?.setAttribute(
      `aria-describedby`,
      MODE_HINT_ID,
    )
  }, [])
  const t = useAppText()
  // The two share modes, in the control's order.
  const modes = [
    { value: `share`, label: t.t(`Priorities.modeShare`) },
    { value: `strict`, label: t.t(`Priorities.modeStrict`) },
  ] as const
  return (
    <SettingGroup title={t.t(`Priorities.sharing`)} dataE2E="priorities-sharing">
      <SettingList>
        <SettingRow
          label={t.t(`Priorities.mode`)}
          value={
            <span id={MODE_HINT_ID} data-e2e="priorities-mode-hint">
              {draft.mode === `share` ? t.t(`Priorities.shareHint`) : t.t(`Priorities.strictHint`)}
            </span>
          }
          action={
            <div ref={mode} data-e2e="priorities-mode">
              <SegmentedControl
                options={modes}
                value={draft.mode}
                onChange={onMode}
                ariaLabel={t.t(`Priorities.mode`)}
              />
            </div>
          }
          dataE2E="priorities-mode-row"
        />
        <SettingRow
          label={t.t(`Priorities.wait`)}
          value={
            <span id={WAIT_HINT_ID} data-e2e="priorities-wait-hint">
              {draft.waitHours === 0
                ? t.t(`Priorities.waitOffHint`)
                : t.t(`Priorities.waitHint`, { count: draft.waitHours })}
            </span>
          }
          action={
            <NumberStepper
              id={WAIT_ID}
              value={draft.waitHours}
              onChange={onWait}
              max={MAX_WAIT_HOURS}
              largeStep={6}
              zeroLabel={t.t(`Priorities.waitOff`)}
              disabled={pending}
              label={t.t(`Priorities.wait`)}
              aria-describedby={WAIT_HINT_ID}
            />
          }
          dataE2E="priorities-wait-row"
        />
      </SettingList>
    </SettingGroup>
  )
}

/**
 * Each repository's newest planning order, one closed disclosure per repository: its name, issue
 * count and end in the summary; inside, a link to the run and its issues in order, each linked to
 * GitHub. With none, one line says so.
 */
function Plans({ plans, navigate }: { plans: PlanOrder[]; navigate?: Navigate }): JSX.Element {
  const when = useWhen()
  const t = useAppText()
  return (
    <Section
      title={t.t(`Priorities.plansTitle`)}
      description={t.t(`Priorities.plansHelp`)}
      data-e2e="priorities-plans"
    >
      {plans.length === 0
        ? <p class="text-sm text-muted">{t.t(`Priorities.plansNone`)}</p>
        : (
          <Card class="divide-y divide-subtle overflow-hidden">
            {plans.map((plan) => (
              <details key={plan.runId} class="group/plan" data-e2e="priorities-plan">
                {/* The chevron stands in for the marker a flex summary loses, and turns when it opens. */}
                <summary
                  class={`${TOUCH_HEIGHT} flex cursor-pointer items-center gap-2 px-4 py-3 sm:px-6 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus`}
                >
                  <span class="min-w-0 flex-1 wrap-anywhere">
                    <bdi class="font-medium" translate={false}>{plan.repo}</bdi>
                    {` · ${t.t(`Priorities.planIssues`, { count: plan.order.length })} · `}
                    <time class="whitespace-nowrap text-muted" dateTime={plan.endedAt}>
                      {when(plan.endedAt)}
                    </time>
                  </span>
                  <IconChevronDown
                    aria-hidden="true"
                    class="size-4 shrink-0 transition-transform group-open/plan:rotate-180"
                  />
                </summary>
                <div class="flex flex-col gap-2 px-4 pb-4 sm:px-6">
                  <Link
                    class={`${LINK} ${TOUCH_HEIGHT} inline-flex w-fit items-center`}
                    href={runPath(plan.runId)}
                    navigate={navigate}
                  >
                    {t.t(`Priorities.openRun`)}
                  </Link>
                  <ol class="list-decimal ps-6 text-sm leading-6 marker:text-muted">
                    {plan.order.map((ref) => (
                      <li key={ref}>
                        <a
                          class={`${LINK} ${TOUCH_HEIGHT} inline-flex max-w-full items-center wrap-anywhere`}
                          href={issueUrl(ref) ?? undefined}
                          translate={false}
                        >
                          {ref}
                        </a>
                      </li>
                    ))}
                  </ol>
                </div>
              </details>
            ))}
          </Card>
        )}
    </Section>
  )
}

/** No project registered yet: how to add the first one. */
function Empty({ navigate }: { navigate?: Navigate }): JSX.Element {
  const t = useAppText()
  return (
    <Card data-e2e="priorities-empty">
      <EmptyState
        inset
        title={t.t(`Priorities.emptyTitle`)}
        description={t.t(`Priorities.emptyBody`)}
        headingLevel={2}
        action={
          <Link
            class={`${LINK} ${TOUCH_HEIGHT} inline-flex items-center`}
            href={PROJECT_NEW_PATH}
            navigate={navigate}
          >
            {t.t(`Now.addProject`)}
          </Link>
        }
      />
    </Card>
  )
}

/** Nothing for {@link SKELETON_DELAY_MS}, then skeleton rows. */
function Loading(): JSX.Element {
  const t = useAppText()
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), SKELETON_DELAY_MS)
    return () => clearTimeout(timer)
  }, [])
  return (
    <div role="status" aria-label={t.t(`Priorities.loading`)} data-e2e="priorities-loading">
      {shown ? <LoadingSkeleton rows={4} /> : null}
    </div>
  )
}

/** The read failed: why, and Try again, as Limits shows it. */
function ReadError(
  { message, onRetry }: { message: string; onRetry: () => void },
): JSX.Element {
  const t = useAppText()
  return (
    <ReadFailure
      message={message}
      onRetry={onRetry}
      retryLabel={t.t(`Now.retry`)}
      dataE2E="priorities-read-error"
    />
  )
}
