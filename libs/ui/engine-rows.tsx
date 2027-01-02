/**
 * The rows Now and a project's page share: a running run ({@link RunRow}) and a "Needs you" row
 * ({@link WaitingLine}), each inside the box the page's row cursor highlights
 * ({@link CursorRowBox}).
 *
 * @module
 */
import type { ComponentChildren, JSX } from "preact"
import { useEffect, useState } from "preact/hooks"
import { Elapsed, useFormat } from "@spy4x/preact-ui/format"
import { Rich } from "@spy4x/preact-ui/i18n"
import { Link } from "@spy4x/preact-ui/link"
import type { useRowCursor } from "@spy4x/preact-ui/row-cursor"
import { githubHref, issueUrl, type RunningRun, type WaitingRow } from "@domain/engine"
import { WaitingKind } from "./engine-parts.tsx"
import { centsMicros, duration, issueNumber, modeName } from "./engine-overview-text.ts"
import { useAppText } from "./shell/i18n.ts"
import { age, answeredLine, dayAwareTime } from "./now-text.ts"
import { ProjectMark } from "./project-mark.tsx"
import type { Navigate } from "./shell/progressive.tsx"

/** A whole-row link: the house row with a visible focus ring. */
export const ROW =
  `flex min-w-0 flex-col gap-1 px-4 py-3 sm:px-6 sm:py-1 min-h-14 sm:min-h-9 justify-center focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus hover:bg-hover`

/** Shared grid columns for Now's Running now list (mark+name, issue, title, time, cost). */
export const RUNNING_GRID =
  `grid grid-cols-[minmax(0,max-content)_max-content_1fr_max-content] gap-x-2 sm:grid-cols-[minmax(0,max-content)_max-content_minmax(0,1fr)_max-content_max-content] sm:gap-x-3`

/** Shared grid columns for a project page's Running now list (issue, title, time, cost). */
export const RUNNING_GRID_NO_PROJECT =
  `grid grid-cols-[max-content_1fr_max-content] gap-x-2 sm:grid-cols-[max-content_minmax(0,1fr)_max-content_max-content] sm:gap-x-3`

const RUNNING_ROW =
  `col-span-full grid grid-cols-subgrid items-center gap-y-1 px-4 py-3 sm:px-6 sm:py-1 min-h-14 sm:min-h-9 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus hover:bg-hover`

const MINUTE = 60 * 1000

/** One row the page's cursor moves over: where Enter and `o` take it. */
export interface CursorRow {
  /** The in-app page, or `null` when the row opens on GitHub. */
  page: string | null
  /** The row's GitHub address, only ever `https://github.com/…`. */
  github: string | null
  /** An unanswered "Needs you" row, which Enter opens in the decision dock. */
  ask?: WaitingRow
}

/**
 * Where a "Needs you" row leads: an unanswered one to the decision dock, an answered one to its
 * run's page, else its GitHub address.
 */
export function waitingTarget(row: WaitingRow, runHref: (id: string) => string): CursorRow {
  const github = githubHref(row.url) ?? (row.issue ? issueUrl(row.issue) : null)
  const page = row.runId ? runHref(row.runId) : null
  return row.answer === null ? { page, github, ask: row } : { page, github }
}

/**
 * A row's cursor props, and what happens when focus lands inside the row (Tab or a click), so a
 * page can move its cursor there and keep one highlighted row.
 */
export type CursorProps = ReturnType<ReturnType<typeof useRowCursor>[`rowProps`]> & {
  onFocusIn?: (event: FocusEvent) => void
}

/**
 * The project's colour mark, its name and the issue number ("shop #42"), in the row's own text
 * colour. A long name is cut short before the number is, so two projects' #42 stay apart. From `sm`
 * the label keeps its width beside a long title, up to half the row, so the title is cut instead.
 * `capped` sets that cap on the label itself, for a label that sits in the row's line; a label inside
 * a wrapper leaves it to the wrapper, since half of a wrapper sized by its content cuts short names.
 */
function ProjectLabel(
  { project, issue, capped }: { project: string; issue: string | null; capped?: boolean },
): JSX.Element {
  return (
    <span
      class={`flex min-w-0 items-center font-medium ${capped ? `sm:max-w-[50%] sm:shrink-0` : ``}`}
    >
      <ProjectMark name={project} />
      <span class="min-w-0 truncate" dir="auto">{project}</span>
      {issue ? <span class="shrink-0 whitespace-pre">{` ${issue}`}</span> : null}
    </span>
  )
}

function NoteLine(
  { note, noteAt, live, now }: { note: string; noteAt: string; live: boolean; now: number },
): JSX.Element {
  const t = useAppText()
  const format = useFormat()
  const [tick, setTick] = useState(() => Date.now())
  useEffect(() => {
    if (!live) return
    setTick(Date.now())
    const timer = setInterval(() => setTick(Date.now()), MINUTE)
    return () => clearInterval(timer)
  }, [live, noteAt])
  const parsed = Date.parse(noteAt)
  const parts = !live || Number.isNaN(parsed)
    ? t.parts(`Now.noteAt`, { time: dayAwareTime(format, noteAt, new Date(now)), note })
    : tick - parsed < MINUTE
    ? t.parts(`Now.noteJustNow`, { note })
    : t.parts(`Now.noteAgo`, { age: age(tick - parsed), note })
  return (
    <Rich
      parts={parts}
      tags={{ note: (text) => <bdi>{text}</bdi> }}
    />
  )
}

/**
 * A running run on shared CSS subgrid columns: mark + project name (when `showProject`), issue
 * number, title, time, and cost. On a phone the title sits on its own full-width line below, and
 * a useful progress note (with its age on a live page or clock time otherwise) sits below that.
 * From `sm` the main cells share one line and the note aligns under the title.
 */
export function RunRow(
  { run, now, live, href, navigate, cursor, showProject = true }: {
    run: RunningRun
    now: number
    live: boolean
    href: string
    navigate?: Navigate
    cursor: CursorProps
    showProject?: boolean
  },
): JSX.Element {
  const t = useAppText()
  const issue = run.issue ? issueNumber(run.issue) : null
  const title = run.title ?? (issue ? null : modeName(run.mode, t))
  const hasNote = Boolean(run.note && run.noteAt)
  const issueCol = showProject ? `col-start-2` : `col-start-1`
  const titleDesktopCol = showProject
    ? `sm:col-span-1 sm:col-start-3 sm:row-start-1 sm:line-clamp-1`
    : `sm:col-span-1 sm:col-start-2 sm:row-start-1 sm:line-clamp-1`
  const timeCol = showProject ? `col-start-3 sm:col-start-4` : `col-start-2 sm:col-start-3`
  const costCol = showProject ? `col-start-4 sm:col-start-5` : `col-start-3 sm:col-start-4`
  const noteDesktopCol = showProject
    ? `sm:col-start-3 sm:col-end-6 sm:row-start-2`
    : `sm:col-start-2 sm:col-end-5 sm:row-start-2`
  return (
    <CursorRowBox
      cursor={cursor}
      e2e="now-running-row"
      class="col-span-full grid grid-cols-subgrid"
    >
      <Link href={href} navigate={navigate} class={RUNNING_ROW}>
        {showProject
          ? (
            <span
              class="col-start-1 row-start-1 flex min-w-0 items-center font-medium"
              title={run.project}
            >
              <ProjectMark name={run.project} />
              <span class="min-w-0 max-w-[6.5rem] truncate sm:max-w-[10rem]" dir="auto">
                {run.project}
              </span>
            </span>
          )
          : null}
        <span class={`${issueCol} row-start-1 whitespace-nowrap font-medium tabular-nums`}>
          {issue ?? ``}
        </span>
        <span
          class={`col-span-full row-start-2 min-w-0 line-clamp-2 wrap-anywhere font-medium ${titleDesktopCol}`}
          dir="auto"
        >
          {title ?? ``}
        </span>
        <span
          class={`${timeCol} row-start-1 justify-self-end whitespace-nowrap text-sm text-muted tabular-nums`}
        >
          <Elapsed
            start={run.startedAt}
            now={live ? undefined : now}
            labels={{ duration: (ms) => duration(ms / 1000) }}
          />
        </span>
        <span
          class={`${costCol} row-start-1 justify-self-end whitespace-nowrap text-sm text-muted tabular-nums`}
        >
          {centsMicros(run.costMicros)}
        </span>
        {hasNote
          ? (
            <span
              class={`col-span-full row-start-3 text-sm text-muted wrap-anywhere ${noteDesktopCol}`}
              dir="auto"
            >
              <NoteLine note={run.note!} noteAt={run.noteAt!} live={live} now={now} />
            </span>
          )
          : null}
      </Link>
    </CursorRowBox>
  )
}

/**
 * The element the page's row cursor highlights and scrolls to. Preact passes no `ref` through
 * `Link`, so the cursor's props sit on this box around the row's link.
 */
export function CursorRowBox(
  { cursor, e2e, class: className, children }: {
    cursor: CursorProps
    e2e: string
    class?: string
    children: ComponentChildren
  },
): JSX.Element {
  return (
    <div
      ref={cursor.ref}
      aria-current={cursor[`aria-current`]}
      class={[cursor.class, className].filter(Boolean).join(` `) || undefined}
      data-e2e={e2e}
      onFocusIn={cursor.onFocusIn}
    >
      {children}
    </div>
  )
}

/**
 * A "Needs you" row: its kind, title, project, age and when it was pushed, on one line from `sm`
 * while they fit, else the time under the title. An unanswered row is a button that opens the
 * decision dock; an answered one says what it was answered with and when, and links to its run, or
 * to GitHub in a new tab.
 */
export function WaitingLine(
  { row, now, target, navigate, cursor, onOpenAsk }: {
    row: WaitingRow
    now: number
    target: CursorRow
    navigate?: Navigate
    cursor: CursorProps
    onOpenAsk: (row: WaitingRow) => void
  },
): JSX.Element {
  const t = useAppText()
  const format = useFormat()
  const meta = [
    row.answer !== null
      ? answeredLine(row.kind, row.answer, dayAwareTime(format, row.answer.at, new Date()), t)
      : age(now - Date.parse(row.since)),
    row.answer === null && row.pushedAt
      ? t.t(`Now.pushed`, { time: dayAwareTime(format, row.pushedAt, new Date()) })
      : null,
  ].filter(Boolean).join(` · `)
  const body = (
    <>
      <span class="flex min-w-0 flex-col gap-1 sm:grow sm:basis-md sm:flex-row sm:items-center sm:gap-2">
        <span class="flex min-w-0 items-center gap-2 sm:max-w-[50%] sm:shrink-0">
          <span class="shrink-0">
            <WaitingKind kind={row.kind} />
          </span>
          <ProjectLabel project={row.project} issue={row.issue ? issueNumber(row.issue) : null} />
        </span>
        <span class="line-clamp-2 min-w-0 wrap-anywhere sm:line-clamp-1 sm:flex-1" dir="auto">
          {row.title}
        </span>
      </span>
      <span class="min-w-0 text-sm wrap-anywhere text-muted">{meta}</span>
    </>
  )
  // The title's side asks for `basis-md`; a time or answer that does not fit beside it wraps under.
  const layout = `${ROW} sm:flex-row sm:flex-wrap sm:items-center sm:justify-start sm:gap-x-4`
  const href = target.page ?? target.github
  return (
    <CursorRowBox cursor={cursor} e2e="now-needs-row">
      {target.ask
        ? (
          <button
            type="button"
            class={`${layout} w-full cursor-pointer text-start`}
            onClick={() => onOpenAsk(row)}
          >
            {body}
          </button>
        )
        : href === null
        ? <div class={layout}>{body}</div>
        : (
          <Link
            href={href}
            navigate={target.page !== null ? navigate : undefined}
            // GitHub opens in a new tab, as Enter's `onOpenUrl` opens it.
            target={target.page === null ? `_blank` : undefined}
            rel={target.page === null ? `noopener noreferrer` : undefined}
            class={layout}
          >
            {body}
          </Link>
        )}
    </CursorRowBox>
  )
}
