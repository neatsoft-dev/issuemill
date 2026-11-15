/**
 * One run's page (docs/engine-run-page.md): its report, its facts and its progress notes, read
 * from the old engine's mirror. Every text the run wrote is untrusted and renders through
 * `AgentText`; only issue references and the owner's PR addresses become links.
 *
 * @module
 */
import type { ComponentChildren, JSX } from "preact"
import { useEffect, useRef } from "preact/hooks"
import { Button } from "@spy4x/preact-ui/button"
import { ErrorState } from "@spy4x/preact-ui/error-state"
import { FactList } from "@spy4x/preact-ui/fact-list"
import { useFormat, When } from "@spy4x/preact-ui/format"
import { Stack } from "@spy4x/preact-ui/layout"
import { Link } from "@spy4x/preact-ui/link"
import { LoadingSkeleton } from "@spy4x/preact-ui/loading-skeleton"
import { Notice } from "@spy4x/preact-ui/notice"
import { PageHeader } from "@spy4x/preact-ui/page-header"
import { Timeline, type TimelineItem } from "@spy4x/preact-ui/timeline"
import { WidgetCard } from "@spy4x/preact-ui/widget-card"
import {
  type EngineRunPage,
  PLAN_MODE,
  projectLabel,
  type RunEvent,
  type RunLink,
} from "@domain/engine"
import { AgentText, EngineStatus, InlineLinks, IssueLink, LINK, PrLink } from "./engine-parts.tsx"
import { duration, runNameAt, runStatus, TEXT, usd } from "./engine-overview-text.ts"
import {
  endedLine,
  eventTitle,
  RELATION_KINDS,
  RUN_TEXT,
  runHeading,
  statusLine,
} from "./engine-run-text.ts"
import type { Navigate } from "./progressive.tsx"

export interface EngineRunScreenProps {
  /** The run, or `null` while it loads, when it could not be read, or when there is none. */
  run: EngineRunPage | null
  /** Why the run could not be read, or `null`. */
  error: string | null
  /** The id asked for when the mirror holds no such run, else `null`. */
  missing: string | null
  /** Reads the run again. */
  onRetry: () => void
  /** The overview's title, for the link back to it. */
  overviewTitle?: string
  /** The overview's address. */
  overviewHref: string
  /** The address of a run's page, for the run this one picks up from. */
  runHref: (id: string) => string
  /** Follows a link without a page load: the app's router. Left out, links load the page. */
  navigate?: Navigate
}

/** The start of a run as "11 Nov 20:52", the way the dashboard names it. */
function useWhen(): (at: string) => string {
  const format = useFormat()
  return (at) => `${format.dayMonth(at)} ${format.time(at)}`
}

/** A run's page, with its loading, error and not-found states. Read-only. */
export function EngineRunScreen(
  {
    run,
    error,
    missing,
    onRetry,
    overviewTitle = TEXT.title,
    overviewHref,
    runHref,
    navigate,
  }: EngineRunScreenProps,
): JSX.Element {
  const when = useWhen()
  const root = useRef<HTMLDivElement>(null)
  const retried = useRef(false)
  // Once a retry brings the run, focus goes to its title: the Try again button is gone.
  useEffect(() => {
    if (!run || !retried.current) return
    retried.current = false
    const title = root.current?.querySelector<HTMLElement>(`h1`)
    if (!title) return
    title.tabIndex = -1
    title.focus()
  }, [run !== null])
  const back = { href: overviewHref, label: RUN_TEXT.backTo(overviewTitle) }
  const header = (title: string, subtitle?: string) => (
    <PageHeader
      title={title}
      // One line on a phone (the Facts card shows the issue's full title); it wraps from `sm` up.
      heading={
        <span dir="auto" class="block truncate sm:whitespace-normal sm:wrap-anywhere">
          {title}
        </span>
      }
      subtitle={subtitle}
      back={back}
      navigate={navigate}
      titleDataE2E="engine-run-title"
    />
  )
  // One wrapper in every state: the focus after a retry looks for the title inside it.
  return (
    <div ref={root}>
      <Stack gap="lg">
        {run
          ? header(runHeading(run, when(run.startedAt)), projectLabel(run.project))
          : header(missing === null ? RUN_TEXT.heading : RUN_TEXT.missingTitle)}
        {run
          ? <RunBody run={run} runHref={runHref} navigate={navigate} />
          : missing !== null
          ? (
            <p class="wrap-anywhere text-muted" data-e2e="engine-run-missing">
              {RUN_TEXT.missing(missing)}
            </p>
          )
          : error
          ? (
            <div class="flex flex-col items-start gap-3">
              <ErrorState message={`${RUN_TEXT.error} ${error}`} dataE2E="engine-run-error" />
              <Button
                variant="secondary"
                onClick={() => {
                  retried.current = true
                  onRetry()
                }}
              >
                {RUN_TEXT.retry}
              </Button>
            </div>
          )
          : (
            <div role="status" aria-label={RUN_TEXT.loading} data-e2e="engine-run-loading">
              <LoadingSkeleton rows={8} />
            </div>
          )}
      </Stack>
    </div>
  )
}

function RunBody(
  { run, runHref, navigate }: {
    run: EngineRunPage
    runHref: (id: string) => string
    navigate?: Navigate
  },
): JSX.Element {
  const when = useWhen()
  return (
    <>
      <WidgetCard title={RUN_TEXT.report} status="ready" loadingLabel={RUN_TEXT.loading}>
        <Report run={run} />
      </WidgetCard>
      <WidgetCard title={RUN_TEXT.facts} status="ready" loadingLabel={RUN_TEXT.loading}>
        <FactList facts={facts(run, when, runHref, navigate)} />
      </WidgetCard>
      <WidgetCard
        title={RUN_TEXT.notes}
        status={run.events.length ? `ready` : `empty`}
        loadingLabel={RUN_TEXT.loading}
        emptyLabel={RUN_TEXT.noNotes}
        dataE2E="engine-run-notes"
      >
        <Timeline
          label={RUN_TEXT.notesLabel}
          items={run.events.map((event, i) => timelineItem(event, i, when))}
        />
      </WidgetCard>
    </>
  )
}

/** A report section: a heading, an optional lead line, then the content or its empty text. */
function Part(
  { title, lead, empty, children }: {
    title: string
    lead?: string
    empty: string
    children?: ComponentChildren
  },
): JSX.Element {
  const id = `part-${title.toLowerCase().replaceAll(/\W+/g, `-`)}`
  const filled = children !== null && children !== undefined && children !== false
  return (
    <section aria-labelledby={id} class="flex flex-col gap-2">
      <h3 id={id} class="text-sm font-semibold">{title}</h3>
      {filled && lead ? <p class="text-sm text-muted">{lead}</p> : null}
      {filled ? children : <p class="text-sm text-muted">{empty}</p>}
    </section>
  )
}

/** A list of the run's own lines, each escaped. */
function TextList({ items }: { items: string[] }): JSX.Element {
  return (
    <ul class="flex list-disc flex-col gap-1 ps-6">
      {items.map((item, i) => (
        <li key={i}>
          <AgentText as="span" text={item} />
        </li>
      ))}
    </ul>
  )
}

/** A missing value: a dash, read as "None". */
function Missing(): JSX.Element {
  return (
    <span>
      <span aria-hidden="true">–</span>
      <span class="sr-only">{RUN_TEXT.none}</span>
    </span>
  )
}

/** `children`, or {@link Missing} when `value` is `null`. */
function orMissing<T>(value: T | null, children: (value: T) => ComponentChildren) {
  return value === null ? <Missing /> : children(value)
}

function Report({ run }: { run: EngineRunPage }): JSX.Element {
  const r = run.report
  const running = run.status === `running`
  const line = statusLine(run)
  return (
    <div class="flex flex-col gap-6">
      {r?.injection
        ? (
          <Notice tone="danger" title={RUN_TEXT.injectionTitle}>
            <p class="mb-1 text-sm">{RUN_TEXT.injectionLead}</p>
            <AgentText text={r.injection} />
          </Notice>
        )
        : null}
      <div class="flex flex-col items-start gap-2" data-e2e="engine-run-status">
        <EngineStatus label={runStatus(run.status)} />
        <p>
          {running
            ? (
              <>
                {RUN_TEXT.started} <When at={run.startedAt} now={Date.parse(run.now)} />.{` `}
              </>
            )
            : null}
          {line}
        </p>
        {running && run.activity
          ? (
            <p data-e2e="engine-run-activity">
              <span class="font-medium">{RUN_TEXT.now}</span>
              {` `}
              <AgentText as="span" text={run.activity} />
            </p>
          )
          : null}
      </div>
      <Part
        title={RUN_TEXT.whatHappened}
        empty={running ? RUN_TEXT.reportLater : RUN_TEXT.noReport}
      >
        {r?.summary ? <AgentText text={r.summary} /> : null}
      </Part>
      <Part title={RUN_TEXT.needsYou} empty={RUN_TEXT.nothingNeedsYou}>
        {r?.needsOwner ? <AgentText text={r.needsOwner} /> : null}
      </Part>
      <Part title={RUN_TEXT.prs} empty={RUN_TEXT.noPrs}>
        {r?.prs.length
          ? (
            <ul class="flex flex-col gap-1">
              {r.prs.map((url, i) => (
                <li key={i}>
                  <PrLink url={url} />
                </li>
              ))}
            </ul>
          )
          : null}
      </Part>
      {run.status === `parked`
        ? (
          <Part title={RUN_TEXT.handoff} empty={RUN_TEXT.noHandoff}>
            {r?.handoff ? <AgentText text={r.handoff} /> : null}
          </Part>
        )
        : null}
      {run.status === `waiting` ? <WaitsOn run={run} /> : null}
      {run.mode === PLAN_MODE ? <PlanParts run={run} /> : null}
      {run.issue
        ? (
          <Part title={RUN_TEXT.relations} empty={RUN_TEXT.noRelations}>
            {run.links.length ? <Relations links={run.links} issue={run.issue} /> : null}
          </Part>
        )
        : null}
      {r?.alert
        ? (
          <Part title={RUN_TEXT.alert} empty="">
            <AgentText text={r.alert} />
          </Part>
        )
        : null}
      {r?.goodNews
        ? (
          <Part title={RUN_TEXT.goodNews} empty="">
            <AgentText text={r.goodNews} />
          </Part>
        )
        : null}
      <Part title={RUN_TEXT.noticed} empty={RUN_TEXT.noticedNothing}>
        {r?.noticed.length ? <TextList items={r.noticed} /> : null}
      </Part>
      <Part title={RUN_TEXT.lessons} empty={RUN_TEXT.noLessons}>
        {run.lessons.length
          ? (
            <ul class="flex flex-col gap-3">
              {run.lessons.map((lesson, i) => (
                <li key={i} class="flex flex-col gap-1">
                  <AgentText
                    as="span"
                    class="text-xs text-muted"
                    text={[lesson.kind, lesson.minutes ? duration(lesson.minutes * 60) : null]
                      .filter(Boolean).join(` · `)}
                  />
                  <AgentText text={lesson.detail} />
                </li>
              ))}
            </ul>
          )
          : null}
      </Part>
    </div>
  )
}

/** A waiting run's blockers and its pull requests. */
function WaitsOn({ run }: { run: EngineRunPage }): JSX.Element {
  const waitsOn = run.report?.waitsOn ?? []
  const prs = run.report?.prs ?? []
  return (
    <Part
      title={RUN_TEXT.waitsOn}
      lead={waitsOn.length ? RUN_TEXT.waitsOnLead : undefined}
      empty={RUN_TEXT.waitsOnNothing}
    >
      {waitsOn.length || prs.length
        ? (
          <>
            {waitsOn.length
              ? (
                <ul class="flex flex-wrap gap-x-4 gap-y-1">
                  {waitsOn.map((issue, i) => (
                    <li key={i}>
                      <IssueLink issue={issue} />
                    </li>
                  ))}
                </ul>
              )
              : <p class="text-sm text-muted">{RUN_TEXT.waitsOnNothing}</p>}
            {prs.length
              ? (
                <p class="text-sm">
                  <InlineLinks
                    label={RUN_TEXT.prsShort(prs.length)}
                    links={prs.map((url, i) => <PrLink key={i} url={url} />)}
                  />
                </p>
              )
              : null}
          </>
        )
        : null}
    </Part>
  )
}

/** A planning run's order and the relations it proposed, each with its reason. */
function PlanParts({ run }: { run: EngineRunPage }): JSX.Element {
  const r = run.report
  // An issue of another repository than the planned one is named with its repository.
  const own = `spy4x/${run.project}#0`
  return (
    <>
      <Part title={RUN_TEXT.queueOrder} lead={RUN_TEXT.queueOrderLead} empty={RUN_TEXT.noOrder}>
        {r?.order.length
          ? (
            <ol class="flex list-decimal flex-col gap-1 ps-6">
              {r.order.map((issue, i) => (
                <li key={i}>
                  <IssueLink issue={issue} from={own} />
                </li>
              ))}
            </ol>
          )
          : null}
      </Part>
      <Part title={RUN_TEXT.proposed} empty={RUN_TEXT.noProposed}>
        {r?.relations.length
          ? (
            <ul class="flex flex-col gap-1">
              {r.relations.map((relation, i) => (
                <li key={i} class="wrap-anywhere">
                  <IssueLink issue={relation.from} from={own} />
                  {relation.kind === `blocked_by` ? RUN_TEXT.blockedBy : RUN_TEXT.relatedTo}
                  <IssueLink issue={relation.to} from={own} />
                  {relation.reason ? `: ` : null}
                  {relation.reason ? <AgentText as="span" text={relation.reason} /> : null}
                </li>
              ))}
            </ul>
          )
          : null}
      </Part>
    </>
  )
}

/** The issue's relations by kind, each a link to GitHub; a blocker also shows open or closed. */
function Relations({ links, issue }: { links: RunLink[]; issue: string }): JSX.Element {
  return (
    <dl class="flex flex-col gap-1">
      {RELATION_KINDS.map(([kind, label]) => {
        const mine = links.filter((link) => link.kind === kind)
        return mine.length
          ? (
            <div key={kind} class="flex flex-wrap gap-x-2">
              <dt class="text-muted">{label}</dt>
              <dd>
                <ul class="flex flex-wrap gap-x-4 gap-y-1">
                  {mine.map((link) => (
                    <li key={link.issue}>
                      <IssueLink issue={link.issue} from={issue} />
                      {kind === `blocked_by` && link.open !== null
                        ? (
                          <span class="text-muted">
                            {link.open ? RUN_TEXT.open : RUN_TEXT.closed}
                          </span>
                        )
                        : null}
                    </li>
                  ))}
                </ul>
              </dd>
            </div>
          )
          : null
      })}
    </dl>
  )
}

/** The facts, in the old page's order; a missing value is a dash read as "None". */
function facts(
  run: EngineRunPage,
  when: (at: string) => string,
  runHref: (id: string) => string,
  navigate?: Navigate,
) {
  const end = Date.parse(run.endedAt ?? run.now)
  return [
    { label: RUN_TEXT.status, value: <EngineStatus label={runStatus(run.status)} /> },
    {
      label: RUN_TEXT.issue,
      value: orMissing(
        run.issue,
        (issue) => (
          <span class="wrap-anywhere" data-e2e="engine-run-issue">
            <IssueLink issue={issue} />
            {run.title ? ` ` : null}
            {run.title ? <AgentText as="span" text={run.title} /> : null}
          </span>
        ),
      ),
    },
    { label: RUN_TEXT.project, value: projectLabel(run.project) },
    {
      label: RUN_TEXT.model,
      value: orMissing(run.model, (model) => <AgentText as="span" text={model} />),
    },
    {
      label: RUN_TEXT.started,
      value: <time dateTime={run.startedAt}>{when(run.startedAt)}</time>,
    },
    {
      label: RUN_TEXT.duration,
      value: `${duration((end - Date.parse(run.startedAt)) / 1000)}${
        run.endedAt ? `` : RUN_TEXT.soFar
      }`,
    },
    {
      label: RUN_TEXT.cost,
      value: run.costUsd === null || (run.status === `running` && run.costUsd === 0)
        ? <Missing />
        : <span class="tabular-nums">{usd(run.costUsd)}</span>,
    },
    { label: RUN_TEXT.turns, value: orMissing(run.turns, (n) => n) },
    { label: RUN_TEXT.reviewRounds, value: orMissing(run.reviewRounds, (n) => n) },
    { label: RUN_TEXT.ciWait, value: orMissing(run.ciWaitSec, (sec) => duration(sec)) },
    {
      label: RUN_TEXT.picksUpFrom,
      value: orMissing(run.parent, (parent) => (
        <Link
          class={LINK}
          href={runHref(parent.id)}
          navigate={navigate}
          data-e2e="engine-run-parent"
        >
          {runNameAt(
            { issue: parent.issue, mode: parent.mode ?? undefined },
            when(parent.startedAt),
          )}
        </Link>
      )),
    },
  ]
}

/** A timeline entry: a note is the run's own text, the rest is the old engine's record. */
function timelineItem(event: RunEvent, index: number, when: (at: string) => string): TimelineItem {
  const note = event.kind === `note`
  return {
    id: index,
    title: note
      ? <AgentText as="span" class="font-normal" text={event.detail} />
      : eventTitle(event.kind),
    at: event.at,
    when: when(event.at),
    description: note || event.kind === `stop` ? null : (
      <AgentText
        as="span"
        text={event.kind === `end` ? endedLine(event.detail) : event.detail}
      />
    ),
    tone: event.kind === `over100` ? `warning` : `neutral`,
  }
}
