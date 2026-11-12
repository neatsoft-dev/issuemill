import { Fragment, type JSX } from "preact"
import { Badge } from "@spy4x/preact-ui/badge"
import { DataTable } from "@spy4x/preact-ui/data-table"
import { useFormat, When } from "@spy4x/preact-ui/format"
import { Link } from "@spy4x/preact-ui/link"
import { Notice } from "@spy4x/preact-ui/notice"
import { WidgetCard } from "@spy4x/preact-ui/widget-card"
import {
  type EngineQueueItem,
  type EngineRun,
  type EngineWaiting,
  githubHref,
  issueUrl,
  prLink,
  projectLabel,
  RUN_ALERT_USD,
  type WaitingRow,
} from "@domain/engine"
import {
  duration,
  issueNumber,
  queueStatus,
  runName,
  runStatus,
  type StatusLabel,
  TEXT,
  usd,
  waitingBadge,
} from "./engine-overview-text.ts"
import { dashboardProjectPath, type Navigate } from "./progressive.tsx"

/** The house focus ring for inline links. */
const LINK =
  `rounded-xs underline underline-offset-2 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-focus`

/** A group of "Waiting on you" shows at most this many rows. */
export const WAITING_PER_GROUP = 5

/** A newest GitHub check older than this makes the list stale. */
export const WAITING_STALE_MS = 30 * 60_000

/**
 * The projects with a page, and the router that follows a link to one. Left out, no project name
 * is a link.
 */
export interface ProjectPages {
  pages: readonly string[]
  navigate?: Navigate
}

/** A project's name, linked to its page when it has one. */
export function ProjectName(
  { name, pages, class: className = LINK }: { name: string; pages?: ProjectPages; class?: string },
): JSX.Element {
  return pages?.pages.includes(name)
    ? (
      <Link class={className} href={dashboardProjectPath(name)} navigate={pages.navigate}>
        {projectLabel(name)}
      </Link>
    )
    : <>{projectLabel(name)}</>
}

/** The issue as "#12", linked to GitHub when it is an `owner/repo#n`. */
function IssueLink({ issue }: { issue: string }): JSX.Element {
  const href = issueUrl(issue)
  return href ? <a class={LINK} href={href}>{issueNumber(issue)}</a> : <span>{issue}</span>
}

function StatusBadge({ label }: { label: StatusLabel }): JSX.Element {
  return (
    <span title={label.title}>
      <Badge text={label.text} color={label.color} type="outline" />
    </span>
  )
}

/**
 * The last runs: what each worked on, how long it took, its status and cost, and its project
 * unless `pages` is `null`, as on a project's own page.
 */
export function EngineRunsTable(
  { runs, now, pages }: { runs: readonly EngineRun[]; now: number; pages?: ProjectPages | null },
): JSX.Element {
  return (
    <DataTable<EngineRun, `id`>
      caption={TEXT.runsTitle}
      captionHidden
      mode="server"
      rows={runs}
      sort={[]}
      onSortChange={() => {}}
      rowKey={(run) => run.id}
      rowDataE2E="engine-run"
      columns={[
        {
          id: `run`,
          header: TEXT.runColumn,
          render: (run) => <RunCell run={run} now={now} pages={pages} />,
        },
        {
          // Status and cost share a column: three columns do not fit a 390 px phone.
          id: `status`,
          header: TEXT.statusCostColumn,
          align: `right`,
          render: (run) => (
            <div class="flex flex-col items-end gap-1">
              <StatusBadge label={runStatus(run.status)} />
              {run.costUsd > RUN_ALERT_USD
                ? <Badge text={TEXT.over(usd(RUN_ALERT_USD))} color="red" type="filled" />
                : null}
              {run.status === `running` && run.costUsd === 0
                ? (
                  <span>
                    <span aria-hidden="true">–</span>
                    <span class="sr-only">{TEXT.noSpendYet}</span>
                  </span>
                )
                : <span class="tabular-nums">{usd(run.costUsd)}</span>}
            </div>
          ),
        },
      ]}
    />
  )
}

function RunCell(
  { run, now, pages }: { run: EngineRun; now: number; pages?: ProjectPages | null },
): JSX.Element {
  const format = useFormat()
  const when = `${format.dayMonth(run.startedAt)} ${format.time(run.startedAt)}`
  const end = run.endedAt ? Date.parse(run.endedAt) : now
  // A run without an issue has no title of its own: its mode and start time name it.
  const title = run.title ?? (run.issue ? run.name : runName(run, when))
  const details = [
    run.issue ? when : null,
    duration((end - Date.parse(run.startedAt)) / 1000),
    run.reviewRounds ? TEXT.reviewRounds(run.reviewRounds) : null,
    run.ciWaitSec ? TEXT.ciWait(duration(run.ciWaitSec)) : null,
    run.parent ? TEXT.picksUpFrom(run.parentIssue) : null,
  ].filter(Boolean)
  return (
    <div class="flex min-w-0 flex-col gap-1">
      <span class="line-clamp-2 font-medium wrap-anywhere">{title}</span>
      <span class="text-xs text-muted">
        {run.issue
          ? (
            <>
              <IssueLink issue={run.issue} />
              {` · `}
            </>
          )
          : null}
        {pages === null ? null : (
          <>
            <ProjectName name={run.project} pages={pages} />
            {` · `}
          </>
        )}
        {details.join(` · `)}
      </span>
    </div>
  )
}

/** Links after a label, comma-separated: "PRs seed#160, seed#161". */
function InlineLinks({ label, links }: { label: string; links: JSX.Element[] }): JSX.Element {
  return (
    <>
      {label}
      {` `}
      {links.map((link, i) => (
        <Fragment key={i}>
          {i > 0 ? `, ` : null}
          {link}
        </Fragment>
      ))}
    </>
  )
}

/** A pull request: a link when it is one of the owner's PRs, else its address as plain text. */
function PrLink({ url }: { url: string }): JSX.Element {
  const link = prLink(url)
  return link
    ? <a class={LINK} href={link.href}>{link.label}</a>
    : <span class="wrap-anywhere">{url}</span>
}

/** The open queue items: the issue, why it stopped, its PRs and what it waits on, and its status. */
export function EngineQueueTable({ items }: { items: readonly EngineQueueItem[] }): JSX.Element {
  return (
    <DataTable<EngineQueueItem, `issue`>
      caption={TEXT.queueTable}
      captionHidden
      mode="server"
      rows={items}
      sort={[]}
      onSortChange={() => {}}
      rowKey={(item) => item.issue}
      rowDataE2E="engine-queue-item"
      empty={<p class="text-sm text-muted">{TEXT.noneOpen}</p>}
      columns={[
        {
          id: `item`,
          header: TEXT.issueColumn,
          render: (item) => (
            <div class="flex min-w-0 flex-col gap-1">
              <span class="line-clamp-2 wrap-anywhere">
                <IssueLink issue={item.issue} /> {item.title}
              </span>
              {item.reason || item.attempts
                ? (
                  <span class="line-clamp-3 text-xs text-muted wrap-anywhere">
                    {[item.reason, item.attempts ? TEXT.attempts(item.attempts) : null]
                      .filter(Boolean).join(` · `)}
                  </span>
                )
                : null}
              {item.status === `waiting` && (item.prs.length || item.waitsOn.length)
                ? (
                  <span class="text-xs text-muted">
                    {item.prs.length
                      ? (
                        <InlineLinks
                          label={TEXT.prs(item.prs.length)}
                          links={item.prs.map((url, i) => <PrLink key={i} url={url} />)}
                        />
                      )
                      : null}
                    {item.prs.length && item.waitsOn.length ? ` · ` : null}
                    {item.waitsOn.length
                      ? (
                        <InlineLinks
                          label={TEXT.waitsOn}
                          links={item.waitsOn.map((issue, i) => (
                            <IssueLink
                              key={i}
                              issue={issue}
                            />
                          ))}
                        />
                      )
                      : null}
                  </span>
                )
                : null}
            </div>
          ),
        },
        {
          id: `status`,
          header: TEXT.statusColumn,
          render: (item) => <StatusBadge label={queueStatus(item.status, item.reason)} />,
        },
      ]}
    />
  )
}

/**
 * What waits on the owner, and how fresh the engine's GitHub check is. On the overview the rows
 * are grouped by project with the oldest item's project first; on `project`'s page they are one
 * list. Read-only: the old engine still takes the answers.
 */
export function EngineWaitingCard(
  { waiting, now, project = null, pages }: {
    waiting: EngineWaiting
    now: number
    project?: string | null
    pages?: ProjectPages
  },
): JSX.Element {
  const checked = waiting.checkedAt
  const stale = checked !== null && now - Date.parse(checked) > WAITING_STALE_MS
  const projects = new Set(waiting.rows.map((row) => row.project)).size
  const checkedLine = checked && !stale
    ? (
      <>
        {TEXT.checkedGitHub} <When at={checked} now={now} />.
      </>
    )
    : null
  const caption = waiting.rows.length === 0 ? checkedLine ?? undefined : (
    <>
      {project === null
        ? TEXT.waitingCount(waiting.rows.length, projects)
        : `${TEXT.items(waiting.rows.length)}.`}
      {checkedLine ? <>{` `}{checkedLine}</> : null}
    </>
  )
  return (
    <WidgetCard
      title={TEXT.waitingTitle}
      caption={caption}
      status="ready"
      size="full"
      loadingLabel={TEXT.loading}
      dataE2E="engine-waiting"
    >
      <div class="flex flex-col gap-4">
        {checked === null
          ? <Notice tone="info" title={TEXT.neverCheckedTitle}>{TEXT.neverCheckedBody}</Notice>
          : null}
        {stale
          ? (
            <Notice tone="warning">
              {TEXT.lastChecked} <When at={checked!} now={now} />. {TEXT.staleTail}
            </Notice>
          )
          : null}
        {waiting.failures.map((failure) => (
          <Notice key={failure.repo} tone="warning" class="wrap-anywhere">
            {TEXT.couldNotRead(failure.repo)} <When at={failure.at} now={now} />. {TEXT.missingTail}
          </Notice>
        ))}
        {waiting.rows.length === 0
          ? checked !== null
            ? (
              <p class="text-sm text-muted">
                {project === null
                  ? TEXT.nothingWaiting
                  : TEXT.nothingWaitingIn(projectLabel(project))}
              </p>
            )
            : null
          : project === null
          ? <WaitingGroups rows={waiting.rows} now={now} pages={pages} />
          : <WaitingList rows={waiting.rows} now={now} />}
      </div>
    </WidgetCard>
  )
}

function WaitingGroups(
  { rows, now, pages }: { rows: readonly WaitingRow[]; now: number; pages?: ProjectPages },
): JSX.Element {
  // Rows come oldest first, so a group's first row is its oldest and groups keep that order.
  const groups = new Map<string, WaitingRow[]>()
  for (const row of rows) groups.set(row.project, [...groups.get(row.project) ?? [], row])
  return (
    <div class="flex flex-col gap-6">
      {[...groups].map(([project, items]) => {
        const more = items.length - WAITING_PER_GROUP
        const page = pages?.pages.includes(project) === true
        return (
          <section key={project} class="flex flex-col gap-1" data-e2e="engine-waiting-group">
            <h3 class="flex flex-wrap items-baseline gap-x-2 font-medium wrap-anywhere">
              <ProjectName name={project} pages={pages} />
              <span class="text-sm font-normal text-muted">{TEXT.items(items.length)}</span>
            </h3>
            <WaitingList rows={items.slice(0, WAITING_PER_GROUP)} now={now} />
            {more > 0
              ? page
                ? (
                  <Link
                    class={`${LINK} self-start text-sm`}
                    href={dashboardProjectPath(project)}
                    navigate={pages?.navigate}
                  >
                    {TEXT.moreOnPage(more, projectLabel(project))}
                  </Link>
                )
                : <p class="text-sm text-muted">{TEXT.more(more)}</p>
              : null}
          </section>
        )
      })}
    </div>
  )
}

function WaitingList({ rows, now }: { rows: readonly WaitingRow[]; now: number }): JSX.Element {
  return (
    <ul class="flex flex-col divide-y divide-border">
      {rows.map((row, i) => <WaitingLine key={i} row={row} now={now} />)}
    </ul>
  )
}

/**
 * One row: the title, linked to GitHub when the row has a GitHub address or an issue, its issue
 * when that differs from the link, the reason under it, and the kind badge and since on the right.
 * An outsider's badge comes before the title. All text is plain text.
 */
function WaitingLine({ row, now }: { row: WaitingRow; now: number }): JSX.Element {
  const label = waitingBadge(row.kind)
  const href = githubHref(row.url) ?? (row.issue ? issueUrl(row.issue) : null)
  const outside = row.kind === `outside`
  const badge = <Badge text={label.text} color={label.color} type="outline" />
  return (
    <li class="flex items-start justify-between gap-3 py-3" data-e2e="engine-waiting-row">
      <div class="flex min-w-0 flex-col gap-1">
        <p class="wrap-anywhere">
          {outside ? <>{badge}{` `}</> : null}
          {href ? <a class={LINK} href={href}>{row.title}</a> : <span>{row.title}</span>}
          {row.ask && row.url && row.issue
            ? (
              <>
                {` `}
                <IssueLink issue={row.issue} />
              </>
            )
            : null}
        </p>
        {row.reason ? <p class="text-sm text-muted wrap-anywhere">{row.reason}</p> : null}
      </div>
      <div class="flex shrink-0 flex-col items-end gap-1 text-sm text-muted">
        {outside ? null : badge}
        <When at={row.since} now={now} />
      </div>
    </li>
  )
}
