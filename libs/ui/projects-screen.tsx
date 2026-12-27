/**
 * Projects (spy4x/ringmaster-prototype#237): every project with its runs going now against its lead limit,
 * the account it runs on, its queued items, what needs the owner and its spend over 7 days,
 * so a glance tells a busy project from an idle one. An account the host has no sign-in for says
 * so, since none of its runs start. A row opens the project's page; `j`/`k`/Enter move through the rows
 * and open one. Add project is the one action, hidden after a refusal; the SPA binds `c` to it.
 *
 * @module
 */
import type { JSX } from "preact"
import { useEffect, useState } from "preact/hooks"
import { Button } from "@spy4x/preact-ui/button"
import { DataTable, type DataTableColumn } from "@spy4x/preact-ui/data-table"
import { EmptyState } from "@spy4x/preact-ui/empty-state"
import { useFormat } from "@spy4x/preact-ui/format"
import { Stack } from "@spy4x/preact-ui/layout"
import { Link } from "@spy4x/preact-ui/link"
import { LoadingSkeleton } from "@spy4x/preact-ui/loading-skeleton"
import { PageAction, PageHeader } from "@spy4x/preact-ui/page-header"
import { IconPlus } from "@spy4x/preact-icons"
import { TOUCH_HEIGHT } from "@spy4x/preact-ui/touch-target"
import type { Formatters } from "@spy4x/time/format"
import type { AccountUsage, ProjectListRow } from "@domain/engine"
import { usdMicros } from "./engine-overview-text.ts"
import { OfflineCopy, OfflinePage, ReadFailure, ROW_LINK_ONE_LINE } from "./engine-parts.tsx"
import { SKELETON_DELAY_MS } from "./now-text.ts"
import { type Navigate, PROJECT_NEW_PATH } from "./shell/progressive.tsx"
import { PROJECT_ADD_TEXT } from "./project-add-text.ts"

/** Every fixed string of the Projects page, in the spec's words. */
export const PROJECTS_TEXT = {
  title: `Projects`,
  subtitle: `Each project's account, lead limit, queue and spend`,
  caption: `Projects`,
  project: `Project`,
  account: `Account · group`,
  running: `Running`,
  queued: `Queued`,
  needsYou: `Needs you`,
  spend: `Spend · 7 days`,
  emptyTitle: `No projects yet`,
  emptyBody: `Add a project so the lead can work on its issues.`,
  loading: `Loading projects`,
  error: `Couldn't load projects. Check your connection, then try again.`,
  refused: `The server refused to show these projects. Sign in again, or try again later.`,
  retry: `Try again`,
  /**
   * Runs going now against the lead limit; a limit of 0 reads "Off". The numbers decide, the
   * texts are as the locale writes them (Arabic's "٠" is no `0`).
   */
  load: (running: number, runningText: string, limitText: string | null) =>
    limitText === null
      ? running === 0 ? `Lead limit Off` : `${runningText} running · lead limit Off`
      : `${runningText} of ${limitText} running`,
  queuedCount: (n: string) => `${n} queued`,
  needsYouCount: (n: number, text: string) => `${text} need${n === 1 ? `s` : ``} you`,
  /** An account the host has no sign-in for: none of its projects' runs start. */
  noSignIn: `no sign-in`,
  /** A project of no group, so with no account: none of its runs start. */
  noAccount: `No account`,
} as const

/**
 * On a phone only the Project column shows, its second line carrying the rest, so nothing scrolls
 * sideways. The phone's fixed layout gives that column the full table width.
 * Every row is positioned so its name link's `::after` covers the whole row.
 */
const TABLE =
  `[&_tbody_tr]:relative max-sm:[&_th:not(:first-child)]:hidden max-sm:[&_td:not(:first-child)]:hidden max-sm:[&_td]:px-4 max-sm:[&_th]:px-4 max-sm:[&_table]:w-full max-sm:[&_table]:table-fixed`

export interface ProjectsScreenProps {
  /** Every project, in the API's order; `null` until the first read arrives. */
  projects: ProjectListRow[] | null
  /** Why the last read failed: the server refused, or it could not be reached; `null`: it did not. */
  failure: `refused` | `unreachable` | null
  /** Reads the projects again. */
  onRetry: () => void
  /** Every account with whether the host has a sign-in for it; an account absent is not flagged. */
  accounts?: readonly AccountUsage[]
  /** A project's page. */
  projectHref: (name: string) => string
  navigate?: Navigate
  /**
   * When the device's copy shown was taken (ISO): the page says its rows are a copy. `null` or
   * left out: the rows are the server's answer, or none.
   */
  readAt?: string | null
  /** Whether single-key shortcuts (`j`, `k`) are on. */
  singleKeys?: boolean
}

/** "2 of 3 running", or the lead limit Off: the one fact every row shows. */
export function loadText(row: ProjectListRow, format: Formatters): string {
  return PROJECTS_TEXT.load(
    row.running,
    format.number(row.running),
    row.leadLimit === 0 ? null : format.number(row.leadLimit),
  )
}

/**
 * The page's header, with Add project as its one action unless the server refused the page
 * (`canAdd` false): an action that cannot happen is hidden (ui-layout rule 3). `c` opens it too:
 * the SPA's shortcut rows bind the key, so the action binds none.
 */
function Header({ navigate, canAdd }: { navigate?: Navigate; canAdd: boolean }): JSX.Element {
  return (
    <PageHeader
      title={PROJECTS_TEXT.title}
      subtitle={PROJECTS_TEXT.subtitle}
      titleDataE2E="page-title"
      navigate={navigate}
      action={canAdd
        ? (
          <PageAction
            label={PROJECT_ADD_TEXT.title}
            Icon={IconPlus}
            href={PROJECT_NEW_PATH}
            navigate={navigate}
            dataE2E="project-add-open"
          />
        )
        : undefined}
    />
  )
}

/** Nothing for {@link SKELETON_DELAY_MS}, then skeletons shaped like the rows. */
function Loading(): JSX.Element {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), SKELETON_DELAY_MS)
    return () => clearTimeout(timer)
  }, [])
  return (
    <div role="status" aria-label={PROJECTS_TEXT.loading} data-e2e="projects-loading">
      {shown ? <LoadingSkeleton rows={4} /> : null}
    </div>
  )
}

/** The read failed: a refusal's words or the connection's, and Try again. */
function ReadError(
  { failure, onRetry }: { failure: `refused` | `unreachable`; onRetry: () => void },
): JSX.Element {
  return (
    <ReadFailure
      message={failure === `refused` ? PROJECTS_TEXT.refused : PROJECTS_TEXT.error}
      onRetry={onRetry}
      retryLabel={PROJECTS_TEXT.retry}
      dataE2E="projects-error"
    />
  )
}

/** The notice that the rows are the device's copy, else the last read's failure, if any. */
function Problem(
  { readAt = null, failure, onRetry }: Pick<ProjectsScreenProps, `readAt` | `failure` | `onRetry`>,
): JSX.Element | null {
  if (readAt !== null) {
    return <OfflineCopy page={OfflinePage.Projects} at={readAt} dataE2E="projects-offline" />
  }
  return failure !== null ? <ReadError failure={failure} onRetry={onRetry} /> : null
}

/** The Projects page; see the module's comment. */
export function ProjectsScreen(props: ProjectsScreenProps): JSX.Element {
  const { projects, failure, onRetry, navigate } = props
  // A refused read means the server refuses this page, so adding a project cannot happen either.
  const canAdd = failure !== `refused`
  let body: JSX.Element
  if (projects === null) {
    body = failure === null ? <Loading /> : <ReadError failure={failure} onRetry={onRetry} />
  } else if (projects.length === 0) {
    body = (
      <>
        <Problem {...props} />
        <div data-e2e="projects-empty">
          <EmptyState
            title={PROJECTS_TEXT.emptyTitle}
            headingLevel={2}
            description={PROJECTS_TEXT.emptyBody}
            action={canAdd
              ? (
                <Button
                  href={PROJECT_NEW_PATH}
                  navigate={navigate}
                  class={TOUCH_HEIGHT}
                  data-e2e="projects-empty-add"
                >
                  {PROJECT_ADD_TEXT.title}
                </Button>
              )
              : undefined}
          />
        </div>
      </>
    )
  } else {
    body = (
      <>
        <Problem {...props} />
        <ProjectsTable {...props} projects={projects} />
      </>
    )
  }
  return (
    <Stack gap="lg">
      <Header navigate={navigate} canAdd={canAdd} />
      {body}
    </Stack>
  )
}

/** A count, or nothing when it is 0: a zero is a fact with no value (spec principle 6). */
const shown = (n: number, format: Formatters): string | null => n === 0 ? null : format.number(n)

/** The table over projects that exist. */
function ProjectsTable(
  { projects, accounts = [], projectHref, navigate, singleKeys = true }: ProjectsScreenProps & {
    projects: ProjectListRow[]
  },
): JSX.Element {
  const format = useFormat()
  const signedOut = new Set(accounts.filter((a) => !a.signedIn).map((a) => a.name))
  const account = (row: ProjectListRow, extra = ``) => (
    <AccountName
      name={row.account}
      group={row.group?.name ?? null}
      signedIn={row.account === null || !signedOut.has(row.account)}
      class={extra}
    />
  )
  const columns: DataTableColumn<ProjectListRow, `name`>[] = [
    {
      id: `project`,
      header: PROJECTS_TEXT.project,
      render: (row) => {
        const queued = shown(row.queued, format)
        const needsYou = shown(row.needsYou, format)
        return (
          // A zero-minimum grid column: the nowrap name does not hold the table's column open.
          <div class="grid min-w-48 max-w-sm grid-cols-1 gap-1 max-sm:min-w-0 max-sm:max-w-none">
            <Link
              href={projectHref(row.name)}
              navigate={navigate}
              // A name is Latin: read left to right, so the cut takes its end, not its start.
              class={`${ROW_LINK_ONE_LINE} [direction:ltr] rtl:text-right`}
              data-e2e="projects-row-link"
            >
              <bdi>{row.name}</bdi>
            </Link>
            {/* One line on a phone: the load truncates, the counts and the spend stay whole. */}
            <span
              class="flex min-w-0 items-center gap-x-2 whitespace-nowrap text-muted sm:hidden"
              data-e2e="projects-row-meta"
            >
              <bdi class="w-0 min-w-0 flex-1 truncate rtl:text-right">{loadText(row, format)}</bdi>
              {account(row, `shrink-0`)}
              {queued ? <bdi class="shrink-0">{PROJECTS_TEXT.queuedCount(queued)}</bdi> : null}
              {needsYou
                ? <bdi class="shrink-0">{PROJECTS_TEXT.needsYouCount(row.needsYou, needsYou)}</bdi>
                : null}
              {row.spend7Micros === 0
                ? null
                : <bdi class="shrink-0 tabular-nums">{usdMicros(row.spend7Micros)}</bdi>}
            </span>
          </div>
        )
      },
    },
    {
      id: `account`,
      header: PROJECTS_TEXT.account,
      render: (row) => account(row),
    },
    {
      id: `running`,
      header: PROJECTS_TEXT.running,
      render: (row) => <bdi class="whitespace-nowrap">{loadText(row, format)}</bdi>,
    },
    {
      id: `queued`,
      header: PROJECTS_TEXT.queued,
      align: `right`,
      render: (row) => <bdi class="tabular-nums">{shown(row.queued, format)}</bdi>,
    },
    {
      id: `needs-you`,
      header: PROJECTS_TEXT.needsYou,
      align: `right`,
      render: (row) => <bdi class="tabular-nums">{shown(row.needsYou, format)}</bdi>,
    },
    {
      id: `spend`,
      header: PROJECTS_TEXT.spend,
      align: `right`,
      render: (row) => (
        <bdi class="tabular-nums whitespace-nowrap">
          {row.spend7Micros === 0 ? null : usdMicros(row.spend7Micros)}
        </bdi>
      ),
    },
  ]
  return (
    <DataTable
      class={TABLE}
      columns={columns}
      rows={projects}
      sort={[]}
      onSortChange={() => {}}
      caption={PROJECTS_TEXT.caption}
      captionHidden
      rowKey={(row) => row.name}
      rowDataE2E="projects-row"
      cursor={{ onOpen: (row) => navigate?.(projectHref(row.name)), enabled: singleKeys }}
    />
  )
}

/**
 * An account's name and its group, with "no sign-in" in the danger tone when the host has none for
 * it, and "no account" in the danger tone for a project of no group, whose runs never start.
 */
function AccountName(
  { name, group, signedIn, class: extra }: {
    name: string | null
    group: string | null
    signedIn: boolean
    class: string
  },
): JSX.Element {
  if (name === null) {
    return (
      <span class={`whitespace-nowrap text-danger ${extra}`} data-e2e="projects-row-account">
        {PROJECTS_TEXT.noAccount}
      </span>
    )
  }
  return (
    <bdi class={`whitespace-nowrap ${extra}`} translate={false} data-e2e="projects-row-account">
      {name}
      {signedIn ? null : <span class="text-danger">{` · ${PROJECTS_TEXT.noSignIn}`}</span>}
      {group === null
        ? null
        : <span class="text-muted" data-e2e="projects-row-group">{` · ${group}`}</span>}
    </bdi>
  )
}
