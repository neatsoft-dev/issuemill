/**
 * The rows Now and a project's page share: a running run ({@link RunRow}) and a "Needs you" row
 * ({@link WaitingLine}), each inside the box the page's row cursor highlights
 * ({@link CursorRowBox}).
 *
 * @module
 */
import type { ComponentChildren, JSX } from "preact"
import { Elapsed, useFormat } from "@spy4x/preact-ui/format"
import { Link } from "@spy4x/preact-ui/link"
import type { useRowCursor } from "@spy4x/preact-ui/row-cursor"
import { githubHref, issueUrl, type RunningRun, type WaitingRow } from "@domain/engine"
import { EngineStatus, WaitingKind } from "./engine-parts.tsx"
import { centsMicros, duration, issueNumber, modeName, runStatus } from "./engine-overview-text.ts"
import { useAppText } from "./shell/i18n.ts"
import { age, answeredLine, dayAwareTime } from "./now-text.ts"
import { ProjectMark } from "./project-mark.tsx"
import type { Navigate } from "./shell/progressive.tsx"

/** A whole-row link: the house row with a visible focus ring. */
export const ROW =
  `flex min-w-0 flex-col gap-1 px-4 py-3 sm:px-6 sm:py-1 min-h-14 sm:min-h-9 justify-center focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus hover:bg-hover`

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

/**
 * A running run: on a phone the mark, project and issue, the title in two lines, then the "Now:"
 * line, the time and the cost; from `sm` the mark, project, issue and title, time and cost on one
 * line, with the "Now:" line under it.
 */
export function RunRow(
  { run, now, live, href, navigate, cursor }: {
    run: RunningRun
    now: number
    live: boolean
    href: string
    navigate?: Navigate
    cursor: CursorProps
  },
): JSX.Element {
  const t = useAppText()
  const issue = run.issue ? issueNumber(run.issue) : null
  const title = run.title ?? (issue ? null : modeName(run.mode, t))
  const elapsed = (
    <Elapsed
      start={run.startedAt}
      now={live ? undefined : now}
      labels={{ duration: (ms) => duration(ms / 1000) }}
    />
  )
  const figures = (
    <>
      {elapsed}
      {` · ${centsMicros(run.costMicros)}`}
    </>
  )
  return (
    <CursorRowBox cursor={cursor} e2e="now-running-row">
      <Link href={href} navigate={navigate} class={ROW}>
        <span class="flex min-w-0 items-center gap-2">
          <span class="shrink-0">
            <EngineStatus label={runStatus(`running`, t)} />
          </span>
          <ProjectLabel project={run.project} issue={issue} capped />
          <span class="hidden min-w-0 truncate font-medium sm:inline" dir="auto">{title}</span>
          <span class="ms-auto hidden shrink-0 text-sm text-muted sm:inline">{figures}</span>
        </span>
        {title
          ? <span class="line-clamp-2 wrap-anywhere sm:hidden" dir="auto">{title}</span>
          : null}
        <span class={`text-sm text-muted wrap-anywhere ${run.note ? `` : `sm:hidden`}`}>
          {run.note ? <span dir="auto">{t.t(`Now.nowNote`, { note: run.note })}</span> : null}
          <span class="sm:hidden">{run.note ? ` · ` : ``}{figures}</span>
        </span>
      </Link>
    </CursorRowBox>
  )
}

/**
 * The element the page's row cursor highlights and scrolls to. Preact passes no `ref` through
 * `Link`, so the cursor's props sit on this box around the row's link.
 */
export function CursorRowBox(
  { cursor, e2e, children }: { cursor: CursorProps; e2e: string; children: ComponentChildren },
): JSX.Element {
  return (
    <div
      ref={cursor.ref}
      aria-current={cursor[`aria-current`]}
      class={cursor.class}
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
