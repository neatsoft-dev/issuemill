/**
 * Projects (spy4x/ringmaster-prototype#237): every project with its runs going now against its lead limit,
 * the account it runs on, its queued items, what needs the owner and its spend over 7 days,
 * so a glance tells a busy project from an idle one. An account the host has no sign-in for says
 * so, since none of its runs start. A name opens the project's page; `j`/`k`/Enter move through the rows
 * and open one. Add project is the one action, hidden after a refusal; the SPA binds `c` to it.
 *
 * @module
 */
import type { JSX } from "preact"
import { useAppText } from "./shell/i18n.ts"
import { useEffect, useState } from "preact/hooks"
import { Button } from "@spy4x/preact-ui/button"
import { DataTable, type DataTableColumn } from "@spy4x/preact-ui/data-table"
import { EmptyState } from "@spy4x/preact-ui/empty-state"
import { useFormat } from "@spy4x/preact-ui/format"
import { Stack } from "@spy4x/preact-ui/layout"
import { Link } from "@spy4x/preact-ui/link"
import { LoadingSkeleton } from "@spy4x/preact-ui/loading-skeleton"
import { DashboardGroups, type DashboardScope } from "./dashboard-groups.tsx"
import { PageAction, PageHeader } from "@spy4x/preact-ui/page-header"
import { IconPlus } from "@spy4x/preact-icons"
import { TOUCH_HEIGHT } from "@spy4x/preact-ui/touch-target"
import type { Formatters } from "@spy4x/time/format"
import { ErrorState } from "@spy4x/preact-ui/error-state"
import { ToggleSwitch } from "@spy4x/preact-ui/toggle-switch"
import { NumberStepper } from "@spy4x/preact-ui/number-stepper"
import {
  ChangedLine,
  ConfirmChange,
  describedBy,
  leadLimitId,
  LIMITS_COPY_ID,
  LIMITS_OFFLINE_ID,
  liveId,
} from "./limits-parts.tsx"
import { LIMITS_TEXT as T } from "./limits-text.ts"
import type { LeadLimitState } from "./project-screen.tsx"
import { LEAD_LIMIT_MAX } from "./project-text.ts"
import {
  type AccountUsage,
  projectLabel,
  type ProjectListRow,
  type SettingChanges,
} from "@domain/engine"
import { usdMicros } from "./engine-overview-text.ts"
import { INLINE_ROW_LINK, OfflineCopy, OfflinePage, ReadFailure } from "./engine-parts.tsx"
import { SKELETON_DELAY_MS } from "./now-text.ts"
import { type Navigate, PROJECT_NEW_PATH, RINGMASTER_PATHS } from "./shell/progressive.tsx"
import { PROJECT_ADD_TEXT } from "./project-add-text.ts"

/** Every fixed string of the Projects page, in the spec's words. */
export const PROJECTS_TEXT = {
  title: `Projects`,
  subtitle: `Priorities determine how projects share run time.`,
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
  /** Running counts use the locale's digits. The lead control already labels an absent cap. */
  load: (runningText: string, limitText: string | null) =>
    limitText === null ? `${runningText} running` : `${runningText} of ${limitText} running`,
  queuedCount: (n: string) => `${n} queued`,
  needsYouCount: (n: number, text: string) => `${text} need${n === 1 ? `s` : ``} you`,
  noSignIn: `No sign-in on the host.`,
  signIn: `Sign in on the host or open the project to switch accounts.`,
  askAdmin: `Ask an admin to switch accounts.`,
  noGroup: `No active group. New runs can’t start.`,
  chooseGroup: `Open the project to choose a group.`,
} as const

/** On narrow screens, place controls below the project's identity and activity. */
const TABLE =
  `max-lg:[&_tr]:grid max-lg:[&_tr]:grid-cols-1 max-lg:[&_th:not(:first-child)]:hidden max-lg:[&_td:not(:first-child,:last-child)]:hidden max-lg:[&_td]:px-4 max-lg:[&_td:last-child]:pt-0 max-lg:[&_th]:px-4 max-lg:[&_table]:w-full max-lg:[&_table]:table-fixed lg:[&_td]:px-2 lg:[&_th]:px-2`

export interface ProjectsScreenProps {
  scope?: DashboardScope
  online: boolean
  canEdit: boolean
  changes?: SettingChanges | null
  leadLimitOf: (name: string) => LeadLimitState
  onLeadLimit: (name: string, next: number, known: number) => void
  liveMessageOf: (name: string) => string | null
  onLive: (name: string, live: boolean) => Promise<void>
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

/** Every project shows its active count, even with no project limit. */
export function loadText(row: ProjectListRow, format: Formatters): string {
  return PROJECTS_TEXT.load(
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
    return (
      <OfflineCopy
        page={OfflinePage.Projects}
        at={readAt}
        dataE2E="projects-offline"
        id={LIMITS_COPY_ID}
      />
    )
  }
  return failure !== null ? <ReadError failure={failure} onRetry={onRetry} /> : null
}

/** The Projects page; see the module's comment. */
export function ProjectsScreen(props: ProjectsScreenProps): JSX.Element {
  const t = useAppText()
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
      <DashboardGroups {...props.scope} />
      {!!projects?.length && (
        <div class="flex flex-wrap items-center justify-between gap-x-4 text-sm">
          <div class="grid gap-2 text-muted lg:flex-1">
            <p id="automation-help">{T.liveHelp}</p>
            <p>{T.leadHelp}</p>
          </div>
          <div class="flex items-center gap-4">
            <Link
              class={`${INLINE_ROW_LINK} ${TOUCH_HEIGHT} inline-flex items-center`}
              href={RINGMASTER_PATHS.limits}
              navigate={navigate}
            >
              {t.t(`Frame.limits`)}
            </Link>
            <Link
              class={`${INLINE_ROW_LINK} ${TOUCH_HEIGHT} inline-flex items-center`}
              href={RINGMASTER_PATHS.priorities}
              navigate={navigate}
            >
              {props.canEdit ? t.t(`Priorities.limitsLink`) : t.t(`Priorities.limitsViewLink`)}
            </Link>
          </div>
        </div>
      )}
      {!props.online && <p id={LIMITS_OFFLINE_ID} class="text-sm text-muted">{T.offline}</p>}
      {body}
    </Stack>
  )
}

/** A count, or nothing when it is 0: a zero is a fact with no value (spec principle 6). */
const shown = (n: number, format: Formatters): string | null => n === 0 ? null : format.number(n)

/** The table over projects that exist. */
function ProjectsTable(
  { projects, accounts = [], projectHref, navigate, singleKeys = true, ...settings }:
    & ProjectsScreenProps
    & {
      projects: ProjectListRow[]
    },
): JSX.Element {
  const format = useFormat()
  const t = useAppText()
  const [dialog, onOpen] = useState<{ kind: `live`; name: string; live: boolean } | null>(null)
  const lock = !settings.online ? LIMITS_OFFLINE_ID : settings.readAt ? LIMITS_COPY_ID : null
  const editing = settings.canEdit && lock === null && !settings.failure
  const signedOut = new Set(accounts.filter((a) => !a.signedIn).map((a) => a.name))
  const account = (row: ProjectListRow) => (
    <AccountName
      name={row.account}
      group={row.group?.name ?? null}
      signedIn={row.account === null || !signedOut.has(row.account)}
      canEdit={settings.canEdit}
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
          <div class="grid min-w-0 grid-cols-1 gap-1 lg:w-32">
            <Link
              href={projectHref(row.name)}
              navigate={navigate}
              class={`${INLINE_ROW_LINK} ${TOUCH_HEIGHT} flex w-fit max-w-full items-center font-medium`}
              data-e2e="projects-row-link"
            >
              <bdi class="wrap-anywhere">{row.name}</bdi>
            </Link>

            <span
              class="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-muted lg:hidden"
              data-e2e="projects-row-meta"
            >
              <bdi class="rtl:text-right">{loadText(row, format)}</bdi>
              {account(row)}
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
    {
      id: `settings`,
      header: `${T.live} · ${t.t(`Project.leadLimit`)}`,
      render: (project) => {
        const { changes, leadLimitOf, liveMessageOf, onLeadLimit } = settings
        const name = projectLabel(project.name)
        const state = leadLimitOf(project.name)
        const id = leadLimitId(project.name)
        const switchId = liveId(project.name)
        const liveMessage = liveMessageOf(project.name)
        return (
          <div
            class="flex flex-col gap-1 lg:w-64"
            data-e2e="limits-row"
          >
            <div class="flex flex-wrap items-end justify-between gap-2">
              {/* The label makes the word a touch target too: a click on it presses the switch. */}
              <label
                title={T.liveHelp}
                class={`${TOUCH_HEIGHT} inline-flex w-fit cursor-pointer flex-col items-start justify-end gap-1`}
              >
                <span class="text-xs text-muted lg:hidden" data-e2e="limits-live-label">
                  {T.live}
                </span>
                <span class={`${TOUCH_HEIGHT} inline-flex items-center gap-2`}>
                  <ToggleSwitch
                    id={switchId}
                    value={project.live}
                    onChange={(live) => onOpen({ kind: `live`, name: project.name, live })}
                    disabled={!editing}
                    ariaLabel={T.liveOf(name)}
                    aria-describedby={[
                      `automation-help`,
                      describedBy(lock, liveMessage, `${switchId}-message`),
                    ].filter(Boolean).join(` `)}
                  />
                  {project.live ? T.on : T.off}
                </span>
              </label>
              <div title={T.leadHelp} class="flex w-fit flex-col gap-1">
                <span class="text-xs text-muted lg:hidden">{t.t(`Project.leadLimit`)}</span>
                <NumberStepper
                  id={id}
                  value={state.value ?? project.leadLimit}
                  onChange={(next) => onLeadLimit(project.name, next, project.leadLimit)}
                  max={LEAD_LIMIT_MAX}
                  zeroLabel={T.unlimited}
                  disabled={!editing}
                  label={T.leadLimitOf(name)}
                  aria-describedby={describedBy(lock, state.message, `${id}-message`)}
                />
              </div>
            </div>
            {/* Right under the switch, and named, so it never reads as the lead limit's. */}
            <ChangedLine
              change={changes?.live[project.name]}
              lead={T.liveChanged}
              dataE2E="limits-live-changed"
            />
            {liveMessage
              ? (
                <span id={`${switchId}-message`}>
                  <ErrorState message={liveMessage} dataE2E="limits-live-message" />
                </span>
              )
              : null}
            <ChangedLine
              change={changes?.leadLimit[project.name]}
              lead={T.leadLimitChanged}
              dataE2E="limits-lead-changed"
            />

            {state.message
              ? (
                <span id={`${id}-message`}>
                  <ErrorState message={state.message} dataE2E="limits-lead-message" />
                </span>
              )
              : null}
          </div>
        )
      },
    },
  ]
  return (
    <>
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
      {dialog && editing && projects.some((row) => row.name === dialog.name) && (
        <ConfirmChange
          dialog={dialog}
          onConfirm={() => settings.onLive(dialog.name, dialog.live)}
          onClose={() => onOpen(null)}
        />
      )}
    </>
  )
}

/** Show what blocks new runs and how the viewer can resolve it. */
function AccountName(
  { name, group, signedIn, canEdit }: {
    name: string | null
    group: string | null
    signedIn: boolean
    canEdit: boolean
  },
): JSX.Element {
  const reason = name === null ? PROJECTS_TEXT.noGroup : signedIn ? null : PROJECTS_TEXT.noSignIn
  return (
    <bdi class="wrap-anywhere whitespace-normal" data-e2e="projects-row-account">
      {name === null ? null : <bdi translate={false}>{name}</bdi>}
      {group === null ? null : (
        <span class="text-muted" data-e2e="projects-row-group">
          {` · `}
          <bdi translate={false}>{group}</bdi>
        </span>
      )}
      {reason && (
        <>
          <span class="block text-danger">{name === null ? reason : ` ${reason}`}</span>
          {` `}
          {name === null
            ? PROJECTS_TEXT.chooseGroup
            : canEdit
            ? PROJECTS_TEXT.signIn
            : PROJECTS_TEXT.askAdmin}
        </>
      )}
    </bdi>
  )
}
