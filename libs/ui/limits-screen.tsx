/**
 * Limits (spy4x/ringmaster-prototype#288): what the lead may spend and run, set from one page. The engine
 * comes first (spy4x/ringmaster#274): its pause, which a dialog confirms with a reason, and
 * the lead ceiling, a stepper. For an administrator, Pushes follows: whether the engine's pushes
 * are on and where they go, with "Send a test push" while they are (spy4x/issuemill#905,
 * `limits-pushes.tsx`). Then the load hold's five limits, read only, with one button that
 * opens a form dialog for them (spy4x/ringmaster#337). Then each account with its agent, its own
 * usage and any hold after a refusal at its limit, read only (spy4x/ringmaster#358, #365).
 * Then each group's daily limit, an inline field that saves once on Enter or blur; then one row per
 * project with its lead limit, a stepper that applies each step at once, and its live switch,
 * which a dialog confirms. No control saves a value the owner did not change. `j` and `k` move
 * between the buttons and steppers; the live switches are reached by Tab. Under each setting a
 * line says who changed it last, and when (spy4x/ringmaster#336).
 *
 * @module
 */
import { Fragment, type JSX } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { Button, buttonClasses } from "@spy4x/preact-ui/button"
import { Card } from "@spy4x/preact-ui/card"
import { ConfirmDialog } from "@spy4x/preact-ui/confirm-dialog"
import { Dropdown, DropdownItem } from "@spy4x/preact-ui/dropdown"
import { EmptyState } from "@spy4x/preact-ui/empty-state"
import { ErrorState } from "@spy4x/preact-ui/error-state"
import { Field } from "@spy4x/preact-ui/field"
import { useFormat, When } from "@spy4x/preact-ui/format"
import { useHotkeys } from "@spy4x/preact-ui/hotkeys"
import { Input } from "@spy4x/preact-ui/input"
import { Cluster, Stack } from "@spy4x/preact-ui/layout"
import { Link } from "@spy4x/preact-ui/link"
import { RadioChips } from "@spy4x/preact-ui/radio-chips"
import { LoadingSkeleton } from "@spy4x/preact-ui/loading-skeleton"
import { NumberStepper } from "@spy4x/preact-ui/number-stepper"
import { PageHeader } from "@spy4x/preact-ui/page-header"
import { SettingGroup, SettingList, SettingRow } from "@spy4x/preact-ui/setting-row"
import { ToggleSwitch } from "@spy4x/preact-ui/toggle-switch"
import { Tooltip } from "@spy4x/preact-ui/tooltip"
import { TOUCH_HEIGHT } from "@spy4x/preact-ui/touch-target"
import {
  type AccountUsage,
  type AccountWeek,
  type EngineProjectList,
  type GroupLimit,
  type GroupRef,
  type LoadLimits,
  MAX_LEAD_CEILING,
  MAX_LOAD_COUNT,
  MAX_PRESSURE_PERCENT,
  PAUSE_REASON_MAX,
  projectLabel,
  type ProjectListRow,
  reachedLimit,
  type SettingChange,
  type SettingChanges,
  usdToMicros,
} from "@domain/engine"
import { centsMicros, usd } from "./engine-overview-text.ts"
import { INLINE_ROW_LINK, LINK, OfflineCopy, OfflinePage, ReadFailure } from "./engine-parts.tsx"
import { BudgetField } from "./budget-field.tsx"
import { ALL_GROUPS_TEXT as G } from "./all-groups-text.ts"
import { type LimitsPushes, PUSH_TEST_BUTTON, PushesList } from "./limits-pushes.tsx"
import { LIMITS_TEXT as T } from "./limits-text.ts"
import { useAppText } from "./i18n.ts"
import { pauseEndLabel, SKELETON_DELAY_MS } from "./now-text.ts"
import { type Navigate, PROJECT_NEW_PATH, RINGMASTER_PATHS, ScreenForm } from "./progressive.tsx"
import type { LeadLimitState } from "./project-screen.tsx"
import { LEAD_LIMIT_MAX } from "./project-text.ts"

/** The start of every group limit field's `data-e2e`, which `j` and `k` look for. */
const GROUP_LIMIT_EDIT = `limits-group-limit-`
const HOUR_MS = 3600_000

/** `data-e2e` of group `id`'s daily limit field, around its edit button and its text field. */
export const groupLimitEdit = (id: string): string => `${GROUP_LIMIT_EDIT}${id}`

/** The id of the offline line every control points at while offline. */
export const LIMITS_OFFLINE_ID = `limits-offline`

/** The id of the copy's notice every control points at while online over a saved copy. */
export const LIMITS_COPY_ID = `limits-copy-notice`

/**
 * The page's props with why its setting controls are disabled: the id of the line that says so,
 * offline the offline line, online over a saved copy the copy's notice; `null` while they work.
 */
type Locked = LimitsScreenProps & { lock: string | null }

/** The id of a project's lead limit spinbutton, which focus returns to after its Undo. */
export const leadLimitId = (name: string): string => `limits-lead-${encodeURIComponent(name)}`

/** `data-e2e` of the pause button, which reads "Pause…" or "Resume". */
export const PAUSE_BUTTON = `limits-pause`

/** The start of every account's Pause/Resume button's `data-e2e`, which `j` and `k` look for. */
export const ACCOUNT_PAUSE_PREFIX = `limits-account-pause-`

/** `data-e2e` of account `name`'s Pause/Resume button. */
export const accountPauseButton = (name: string): string => `${ACCOUNT_PAUSE_PREFIX}${name}`

/** The id of the lead ceiling's spinbutton, which focus returns to after its Undo. */
export const CEILING_ID = `limits-ceiling`

/** The id of a project's live switch. */
export const liveId = (name: string): string => `limits-live-${encodeURIComponent(name)}`

/** `data-e2e` of the load limits' Change button, which focus returns to after its Undo. */
export const LOAD_BUTTON = `limits-load-change`

/** Why a load-limits save was refused: the words to show and, after a 409, the limits now. */
export interface LoadLimitsRefusal {
  message: string
  current?: LoadLimits
}

/**
 * The engine's own pause, the lead ceiling and the load limits, as the projects read gives them;
 * an older server sends no load limits, and the page then shows no load hold.
 */
export type LimitsEngine = Pick<
  EngineProjectList,
  `pause` | `pauseUntil` | `ceiling` | `loadLimits`
>

/** A pause as the person saw it when they opened a dialog; `null` when running. */
type SeenPause = NonNullable<AccountUsage[`pause`]> | null

/** The confirm dialog open on the page, if any. */
type LimitsDialog =
  | { kind: `pause`; seen: SeenPause }
  | { kind: `resume`; seen: SeenPause }
  | { kind: `accountPause`; name: string; resetAt: string | null; seen: SeenPause }
  | { kind: `accountResume`; name: string; seen: SeenPause }
  | { kind: `load` }
  | { kind: `live`; name: string; live: boolean }

export interface LimitsScreenProps {
  /** Every project's row, in the API's order, or `null` while none has arrived. */
  projects: ProjectListRow[] | null
  /** Why the last read of the projects failed: refused, or unreachable; `null`: it did not. */
  projectsFailure: `refused` | `unreachable` | null
  /**
   * When the device's copy shown was taken (ISO): the page says it is a copy, online or not.
   * `null` or left out: what it shows is the server's answer, or nothing.
   */
  readAt?: string | null
  onRetryProjects: () => void
  /** Where `name`'s lead limit stands while the page changes it. */
  leadLimitOf: (name: string) => LeadLimitState
  /** Sets `name`'s lead limit to `next`, at once. */
  onLeadLimit: (name: string, next: number) => void
  /** The engine's pause and ceiling, from the projects read; `null` while none has arrived. */
  engine: LimitsEngine | null
  /** Why the last pause or resume was not saved, or `null`. */
  pauseMessage: string | null
  /**
   * Pauses the engine for `reason`, already trimmed and valid, until `until` (an ISO time, `null`
   * for no end), or resumes it on `null`, after its dialog confirmed. `seen` is the pause shown
   * when the dialog opened. Resolves once the API answered either way; the dialog closes then.
   */
  onPause: (
    reason: string | null,
    until: string | null | undefined,
    seen: SeenPause,
  ) => Promise<void>
  /** Pauses or resumes one account after its dialog confirmed, with `seen` as in `onPause`. */
  onAccountPause?: (
    account: string,
    reason: string | null,
    until: string | null | undefined,
    seen: SeenPause,
  ) => Promise<void>
  /** Why `account`'s last pause or resume was not saved, or `null`. */
  accountPauseMessageOf?: (account: string) => string | null
  /** The clock the pause dialog's end and the status's "today" read. Default: the device's. */
  now?: () => Date
  /** Where the lead ceiling stands while the page changes it. */
  ceilingState: LeadLimitState
  /** Sets the lead ceiling to `next`, at once. */
  onCeiling: (next: number) => void
  /**
   * Saves the load limits `next`, already valid, from their dialog. Resolves with `null` once they
   * landed or nothing changed, and the dialog closes; or with a refusal, which keeps it open.
   * `base` is the limits the dialog opened with (or a 409 showed), sent as `expected`, so a change
   * made elsewhere while it is open is refused, never silently overwritten.
   */
  onLoadLimits: (next: LoadLimits, base: LoadLimits) => Promise<LoadLimitsRefusal | null>
  /** Why the last Undo of the load limits was refused, or `null`. */
  loadLimitsMessage?: string | null
  /** Why `name`'s last live switch was not saved, or `null`. */
  liveMessageOf: (name: string) => string | null
  /**
   * Turns Live on or off for `name` after confirmation. The dialog closes when the API responds,
   * even if the request fails.
   */
  onLive: (name: string, live: boolean) => Promise<void>
  /** Whether the browser has a network; offline every control is disabled. */
  online: boolean
  /** A project's page. */
  projectHref: (name: string) => string
  navigate?: Navigate
  /** Whether single-key shortcuts (`j`, `k`) are on. */
  singleKeys?: boolean
  /** Who changed each setting last, from the projects read; absent or `null`, no line shows. */
  changes?: SettingChanges | null
  /** Every account with its projects and last usage reading; none hides the group. */
  accounts?: readonly AccountUsage[]
  /** The groups an account of no group may be assigned to; absent, none is offered. */
  groups?: readonly GroupRef[]
  /** Assigns `account`, of no group, to `group`; absent, no Assign menu shows. */
  onAssignAccount?: (account: string, group: string) => void
  /** Why the last assignment was refused, or `null`. */
  assignMessage?: string | null
  /** Each group's daily limit and its projects' spend today; absent or none hides the group. */
  groupLimits?: readonly GroupLimit[]
  /**
   * Saves `next` as `group`'s daily limit over the one shown. Resolves with the words of a refusal,
   * which keep the field open, or `null` once it landed.
   */
  onGroupLimit?: (group: string, next: number) => Promise<string | null>
  /** Whether the engine's pushes are on, and its test push; absent, no Pushes group shows. */
  pushes?: LimitsPushes
}

/**
 * "Changed by Ada Lovelace, 3 days ago" under a setting: `the engine` for its own change, `a deleted
 * account` when the person's account is gone. Nothing when the setting was never changed here.
 */
function ChangedLine(
  { change, lead = T.changedBy, dataE2E }: {
    change: SettingChange | null | undefined
    lead?: string
    dataE2E: string
  },
): JSX.Element | null {
  if (!change) return null
  return (
    <span class="text-xs text-muted wrap-anywhere" data-e2e={dataE2E}>
      {lead}
      {` `}
      {change.engine
        ? T.byEngine
        : change.by === null
        ? T.byDeleted
        : <bdi translate={false}>{change.by}</bdi>}, <When at={change.at} />
    </span>
  )
}

/** The Limits page; see the module's comment. */
export function LimitsScreen(props: LimitsScreenProps): JSX.Element {
  const { projects, projectsFailure, engine, online, readAt = null, singleKeys = true } = props
  const page = useRef<HTMLDivElement>(null)
  const t = useAppText()
  const [dialog, setDialog] = useState<LimitsDialog | null>(null)
  useHotkeys([
    { keys: `j`, handler: () => moveFocus(page.current, 1) },
    { keys: `k`, handler: () => moveFocus(page.current, -1) },
  ], { enabled: singleKeys })
  const pending = projects === null && projectsFailure === null
  // A change made from old numbers could stop or overspend runs, so a copy is read-only.
  const lock = !online ? LIMITS_OFFLINE_ID : readAt === null ? null : LIMITS_COPY_ID
  const locked: Locked = { ...props, lock }
  const readError = projectsFailure === null ? null : (
    <ReadError
      message={projectsFailure === `refused` ? T.projectsRefused : T.projectsError}
      onRetry={props.onRetryProjects}
    />
  )
  return (
    <div ref={page}>
      <Stack gap="lg">
        <PageHeader title={T.title} subtitle={T.subtitle} titleDataE2E="page-title" />
        {online ? null : (
          <p
            id={LIMITS_OFFLINE_ID}
            class="text-sm text-muted"
            dir="auto"
            data-e2e="limits-offline"
          >
            {T.offline}
          </p>
        )}
        {readAt === null ? null : (
          <OfflineCopy
            page={OfflinePage.Page}
            at={readAt}
            id={LIMITS_COPY_ID}
            dataE2E="limits-copy"
          />
        )}
        {pending ? <Loading rows={4} /> : (
          <>
            <SettingGroup title={T.engineTitle} description={T.engineHelp} dataE2E="limits-engine">
              {engine !== null
                ? <EngineList {...locked} engine={engine} onOpen={setDialog} />
                : readError ?? <Loading rows={2} />}
            </SettingGroup>
            {props.pushes
              ? (
                <SettingGroup
                  title={T.pushesTitle}
                  description={T.pushesHelp}
                  dataE2E="limits-pushes"
                >
                  {props.pushes.status !== null
                    ? <PushesList {...props.pushes} status={props.pushes.status} lock={lock} />
                    : props.pushes.failure !== null
                    ? (
                      <ReadError
                        message={props.pushes.failure === `refused`
                          ? T.pushesRefused
                          : T.pushesError}
                        onRetry={props.pushes.onRetry}
                      />
                    )
                    : <Loading rows={1} label={T.pushesLoading} />}
                </SettingGroup>
              )
              : null}
            {engine === null || engine.loadLimits
              ? (
                <SettingGroup title={T.loadTitle} description={T.loadHelp} dataE2E="limits-load">
                  {engine?.loadLimits
                    ? <LoadList {...locked} limits={engine.loadLimits} onOpen={setDialog} />
                    : readError ?? <Loading rows={1} />}
                </SettingGroup>
              )
              : null}
            {props.accounts && props.accounts.length > 0
              ? (
                <SettingGroup
                  title={T.accountsTitle}
                  description={T.accountsHelp}
                  dataE2E="limits-accounts"
                >
                  <AccountList {...locked} accounts={props.accounts} onOpen={setDialog} />
                </SettingGroup>
              )
              : null}
            {props.groupLimits && props.groupLimits.length > 0 && props.onGroupLimit
              ? (
                <SettingGroup
                  title={T.groupLimitsTitle}
                  description={T.groupLimitsHelp}
                  dataE2E="limits-groups"
                >
                  <GroupLimitList
                    limits={props.groupLimits}
                    online={lock === null}
                    onGroupLimit={props.onGroupLimit}
                  />
                </SettingGroup>
              )
              : null}
            <SettingGroup title={T.leadTitle} description={T.leadHelp} dataE2E="limits-leads">
              {projects !== null
                ? (
                  <>
                    {lock === null ? readError : null}
                    <LeadList {...locked} projects={projects} onOpen={setDialog} />
                  </>
                )
                : readError ?? <Loading rows={3} />}
            </SettingGroup>
          </>
        )}
        <SettingList>
          <SettingRow
            label={G.limitsLabel}
            value={G.limitsValue}
            action={
              <Link
                class={`${INLINE_ROW_LINK} ${TOUCH_HEIGHT} inline-flex items-center`}
                href={RINGMASTER_PATHS.allGroups}
                navigate={props.navigate}
              >
                {G.limitsLink}
              </Link>
            }
            dataE2E="limits-all-groups"
          />
          <SettingRow
            label={t.t(`Priorities.limitsLabel`)}
            value={t.t(`Priorities.limitsValue`)}
            action={
              <Link
                class={`${INLINE_ROW_LINK} ${TOUCH_HEIGHT} inline-flex items-center`}
                href={RINGMASTER_PATHS.priorities}
                navigate={props.navigate}
              >
                {t.t(`Priorities.limitsLink`)}
              </Link>
            }
            dataE2E="limits-priorities"
          />
        </SettingList>
      </Stack>
      {dialog === null ? null : dialog.kind === `pause`
        ? (
          <PauseDialog
            onPause={(reason, until) => props.onPause(reason, until, dialog.seen)}
            now={props.now ?? deviceNow}
            onClose={() => setDialog(null)}
          />
        )
        : dialog.kind === `accountPause`
        ? (props.onAccountPause
          ? (
            <PauseDialog
              account={dialog.name}
              resetAt={dialog.resetAt}
              onPause={(reason, until) =>
                props.onAccountPause!(dialog.name, reason, until, dialog.seen)}
              now={props.now ?? deviceNow}
              onClose={() => setDialog(null)}
            />
          )
          : null)
        : dialog.kind === `load`
        ? (engine?.loadLimits
          ? (
            <LoadDialog
              known={engine.loadLimits}
              lock={lock}
              onSave={props.onLoadLimits}
              onClose={() => setDialog(null)}
            />
          )
          : null)
        : (
          <ConfirmChange
            dialog={dialog}
            onConfirm={() =>
              dialog.kind === `resume`
                ? props.onPause(null, undefined, dialog.seen)
                : dialog.kind === `accountResume`
                ? props.onAccountPause!(dialog.name, null, undefined, dialog.seen)
                : props.onLive(dialog.name, dialog.live)}
            onClose={() => setDialog(null)}
          />
        )}
    </div>
  )
}

/**
 * A confirm dialog that runs `onConfirm`, busy until it settles, then closes. Every way of
 * cancelling is refused while busy, as {@link ConfirmDialog} does: the request is already sent.
 */
function useConfirm(onConfirm: () => Promise<void>, onClose: () => void) {
  const [busy, setBusy] = useState(false)
  return {
    busy,
    run: () => {
      if (busy) return
      setBusy(true)
      void onConfirm().finally(onClose)
    },
  }
}

/** "Resume the engine?" or "Set shop live?": no input, one confirm. */
function ConfirmChange(
  { dialog, onConfirm, onClose }: {
    dialog: Exclude<LimitsDialog, { kind: `pause` | `accountPause` | `load` }>
    onConfirm: () => Promise<void>
    onClose: () => void
  },
): JSX.Element {
  const { busy, run } = useConfirm(onConfirm, onClose)
  const name = dialog.kind === `live` ? projectLabel(dialog.name) : ``
  const [title, message, confirm, e2e] = dialog.kind === `resume`
    ? [T.resumeTitle, T.resumeBody, T.resumeConfirm, `limits-resume-dialog`]
    : dialog.kind === `accountResume`
    ? [
      T.accountResumeTitle(dialog.name),
      T.accountResumeBody,
      T.resumeConfirm,
      `limits-account-resume-dialog`,
    ]
    : dialog.live
    ? [T.liveTitle(name), T.liveBody, T.liveConfirm, `limits-live-dialog`]
    : [T.liveOffTitle(name), T.liveOffBody, T.liveOffConfirm, `limits-live-dialog`]
  return (
    <ConfirmDialog
      title={title}
      message={message}
      confirmLabel={confirm}
      cancelLabel={T.cancel}
      busy={busy}
      onConfirm={run}
      onCancel={onClose}
      dataE2E={e2e}
      confirmDataE2E="limits-dialog-confirm"
      cancelDataE2E="limits-dialog-cancel"
    />
  )
}

/** The id of the pause dialog's reason field. */
const REASON_ID = `limits-pause-reason`

/** The device's clock, the default of {@link LimitsScreenProps.now}. */
const deviceNow = () => new Date()

/** The end choice the pause dialog opens with: in 1 hour. */
export const PAUSE_END_DEFAULT = `60`

/**
 * When a pause chosen at `now` ends, as an ISO time: `choice` minutes later, the next calendar
 * day at 09:00 in the device's time zone for `tomorrow`, or `null` (no end) for `never`.
 */
export function pauseEndAt(choice: string, now: Date): string | null {
  if (choice === `never`) return null
  if (choice !== `tomorrow`) return new Date(now.getTime() + Number(choice) * 60_000).toISOString()
  const end = new Date(now)
  end.setDate(end.getDate() + 1)
  end.setHours(9, 0, 0, 0)
  return end.toISOString()
}

/**
 * "Pause the engine?" with its required reason: 1 to {@link PAUSE_REASON_MAX} characters once
 * trimmed, checked here, so a bad reason sends nothing and focus goes to the field. Under it, when
 * the engine resumes on its own ({@link LIMITS_TEXT.pauseEnds}), counted from `now` at confirm.
 */
function PauseDialog(
  { account, resetAt = null, onPause, now, onClose }: {
    account?: string
    resetAt?: string | null
    onPause: (reason: string, until: string | null) => Promise<void>
    now: () => Date
    onClose: () => void
  },
): JSX.Element {
  const format = useFormat()
  const [openedAt] = useState(now)
  const [reason, setReason] = useState(``)
  const [end, setEnd] = useState(PAUSE_END_DEFAULT)
  const [endError, setEndError] = useState<string | null>(null)
  const [tried, setTried] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const trimmed = reason.trim()
  const problem = trimmed === ``
    ? (account ? T.accountReasonEmpty(account) : T.reasonEmpty)
    : trimmed.length > PAUSE_REASON_MAX
    ? T.reasonLong(PAUSE_REASON_MAX)
    : null
  const resetAhead = resetAt !== null && Date.parse(resetAt) > openedAt.getTime()
  const untilOf = (at: Date) => end === `reset` ? resetAt : pauseEndAt(end, at)
  const { busy, run } = useConfirm(() => onPause(trimmed, untilOf(now())), onClose)
  const options = T.pauseEnds.flatMap((option) => {
    const item = {
      value: option.value,
      label: option.label as string | JSX.Element,
      disabled: busy,
      inputAttributes: { "data-e2e": `limits-pause-end-${option.value}` },
    }
    if (option.value === `never` && resetAhead && resetAt) {
      return [
        {
          value: `reset`,
          label: (
            <span>
              {T.pauseEndWeeklyResetLead}
              <time dir="auto" dateTime={resetAt}>
                {pauseEndLabel(format, resetAt, openedAt)}
              </time>
              {`)`}
            </span>
          ),
          disabled: busy,
          inputAttributes: { "data-e2e": `limits-pause-end-reset` },
        },
        item,
      ]
    }
    return [item]
  })
  return (
    <ConfirmDialog
      title={account ? T.accountPauseTitle(account) : T.pauseTitle}
      confirmLabel={T.pauseConfirm}
      cancelLabel={T.cancel}
      busy={busy}
      onConfirm={() => {
        setTried(true)
        if (problem !== null) {
          field.current?.focus()
          return
        }
        if (end === `reset` && resetAt !== null && Date.parse(resetAt) <= now().getTime()) {
          setEndError(T.pauseEndResetPassed)
          return
        }
        setEndError(null)
        run()
      }}
      onCancel={onClose}
      dataE2E="limits-pause-dialog"
      confirmDataE2E="limits-dialog-confirm"
      cancelDataE2E="limits-dialog-cancel"
    >
      <Stack gap="md">
        <p dir="auto" data-e2e="limits-pause-body">
          {account ? T.accountPauseBody : T.pauseBody}
        </p>
        <Field id={REASON_ID} label={T.reasonLabel} error={tried ? problem : null} required>
          <Input
            ref={field}
            data-e2e="limits-pause-reason"
            autocomplete="off"
            value={reason}
            onInput={(event) => setReason(event.currentTarget.value)}
          />
        </Field>
        <RadioChips
          legend={T.pauseEndLegend}
          legendClass="pc-label mb-2"
          name="limits-pause-end"
          value={end}
          onChange={(next) => {
            setEnd(next)
            setEndError(null)
          }}
          options={options}
        />
        {endError === null
          ? null
          : (
            <p class="text-sm text-danger" role="alert" data-e2e="limits-pause-end-error">
              {endError}
            </p>
          )}
      </Stack>
    </ConfirmDialog>
  )
}

/** "Pause · Running · [Pause…]" and "Lead ceiling · help · − Off +", each with its refusal. */
function EngineList(
  { engine, changes, lock, pauseMessage, ceilingState, onCeiling, onOpen, now }:
    & Locked
    & { engine: LimitsEngine; onOpen: (dialog: LimitsDialog) => void },
): JSX.Element {
  const format = useFormat()
  const paused = engine.pause !== null
  return (
    <SettingList>
      <SettingRow
        label={T.pauseLabel}
        value={
          <span class="flex flex-col gap-2">
            <span dir="auto" class="wrap-anywhere" data-e2e="limits-pause-status">
              {!paused ? T.engineRunning : engine.pauseUntil
                ? (
                  <>
                    {`${T.pausedUntil} `}
                    <time dateTime={engine.pauseUntil}>
                      {pauseEndLabel(format, engine.pauseUntil, (now ?? deviceNow)())}
                    </time>
                    {`: ${engine.pause}`}
                  </>
                )
                : T.pausedFor(engine.pause!)}
            </span>
            <ChangedLine change={changes?.pause} dataE2E="limits-pause-changed" />
            {pauseMessage
              ? (
                <span id={`${PAUSE_BUTTON}-message`}>
                  <ErrorState message={pauseMessage} dataE2E="limits-pause-message" />
                </span>
              )
              : null}
          </span>
        }
        action={
          <Button
            variant="secondary"
            class={TOUCH_HEIGHT}
            disabled={lock !== null}
            onClick={() =>
              onOpen({
                kind: paused ? `resume` : `pause`,
                seen: engine.pause === null
                  ? null
                  : { reason: engine.pause, until: engine.pauseUntil ?? null },
              })}
            aria-describedby={describedBy(lock, pauseMessage, `${PAUSE_BUTTON}-message`)}
            data-e2e={PAUSE_BUTTON}
          >
            {paused ? T.resume : T.pauseOpen}
          </Button>
        }
        dataE2E="limits-pause-row"
      />
      <SettingRow
        label={T.ceilingLabel}
        value={
          <span class="flex flex-col gap-2">
            <span dir="auto" data-e2e="limits-ceiling-help">{T.ceilingHelp}</span>
            <ChangedLine change={changes?.ceiling} dataE2E="limits-ceiling-changed" />
            {ceilingState.message
              ? (
                <span id={`${CEILING_ID}-message`}>
                  <ErrorState message={ceilingState.message} dataE2E="limits-ceiling-message" />
                </span>
              )
              : null}
          </span>
        }
        action={
          <NumberStepper
            id={CEILING_ID}
            value={ceilingState.value ?? engine.ceiling}
            onChange={onCeiling}
            max={MAX_LEAD_CEILING}
            zeroLabel={T.off}
            disabled={lock !== null}
            label={T.ceilingLabel}
            aria-describedby={describedBy(lock, ceilingState.message, `${CEILING_ID}-message`)}
          />
        }
        stack
        dataE2E="limits-ceiling-row"
      />
    </SettingList>
  )
}

/**
 * Focuses the next (`by` 1) or previous (-1) limit on the page, in page order: the pause button,
 * the ceiling's stepper, "Send a test push", the load limits' Change button, each account's Pause
 * or Resume button, each group limit's edit button, then each project's stepper. The live switches
 * are left to Tab. With none focused, `j` takes the first and `k` the last; the ends do not wrap.
 */
function moveFocus(page: HTMLElement | null, by: 1 | -1): void {
  if (!page) return
  const controls = [
    ...page.querySelectorAll<HTMLElement>(
      `[data-e2e="${PAUSE_BUTTON}"]:not(:disabled), [data-e2e="${PUSH_TEST_BUTTON}"]:not(:disabled), [data-e2e="${LOAD_BUTTON}"]:not(:disabled), button[data-e2e^="${ACCOUNT_PAUSE_PREFIX}"]:not(:disabled), [data-e2e^="${GROUP_LIMIT_EDIT}"] button:not(:disabled), [role="spinbutton"]`,
    ),
  ]
  if (controls.length === 0) return
  const at = controls.indexOf(page.ownerDocument.activeElement as HTMLElement)
  const next = at < 0
    ? (by > 0 ? 0 : controls.length - 1)
    : Math.min(controls.length - 1, Math.max(0, at + by))
  controls[next].focus()
}

/** Nothing for {@link SKELETON_DELAY_MS}, then `rows` skeleton rows, named `label`. */
export function Loading(
  { rows, label = T.loading }: { rows: number; label?: string },
): JSX.Element {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), SKELETON_DELAY_MS)
    return () => clearTimeout(timer)
  }, [])
  return (
    <div role="status" aria-label={label} data-e2e="limits-loading">
      {shown ? <LoadingSkeleton rows={rows} /> : null}
    </div>
  )
}

/** A read that failed: its words and Try again. */
export function ReadError(
  { message, onRetry }: { message: string; onRetry: () => void },
): JSX.Element {
  return (
    <ReadFailure message={message} onRetry={onRetry} retryLabel={T.retry} dataE2E="limits-error" />
  )
}

/** The ids a control points at: why it is disabled ({@link Locked}), then its own message. */
const describedBy = (lock: string | null, message: string | null, messageId: string) =>
  [lock, message ? messageId : null].filter(Boolean).join(` `) || undefined

/** From this percent of its limit a group's row says what is left; display only, no queue reads it. */
const NEAR_LIMIT_PERCENT = 80

/**
 * "Clients · $4.00 of $50 spent today · [$50]": one row per group with its daily limit's field
 * ({@link BudgetField}), in the danger tone with why when its projects start nothing: a limit of
 * 0 never set, or today's spend at or over it. From {@link NEAR_LIMIT_PERCENT} of the limit, a
 * muted line says what is left today.
 */
function GroupLimitList(
  { limits, online, onGroupLimit }: {
    limits: readonly GroupLimit[]
    online: boolean
    onGroupLimit: (group: string, next: number) => Promise<string | null>
  },
): JSX.Element {
  return (
    <SettingList>
      {limits.map((group) => {
        const warning = group.limitUsd === 0
          ? T.groupLimitUnset
          : reachedLimit(group.todayMicros, group.limitUsd)
          ? T.groupLimitAt
          : null
        const spend = centsMicros(group.todayMicros)
        const limitMicros = usdToMicros(group.limitUsd)
        const near = warning === null && group.limitUsd > 0 &&
          group.todayMicros * 100 >= limitMicros * NEAR_LIMIT_PERCENT
        return (
          <SettingRow
            key={group.id}
            label={group.name}
            value={
              <span class="flex flex-col gap-1">
                <span dir="auto" data-e2e="limits-group-spent">
                  {group.limitUsd === 0
                    ? T.spentToday(spend)
                    : T.spentOfLimit(spend, usd(group.limitUsd))}
                </span>
                {warning === null
                  ? null
                  : (
                    <span class="text-sm text-danger" dir="auto" data-e2e="limits-group-warning">
                      {warning}
                    </span>
                  )}
                {near
                  ? (
                    <span class="text-sm text-muted" dir="auto" data-e2e="limits-group-near">
                      {T.groupLimitNear(centsMicros(limitMicros - group.todayMicros))}
                    </span>
                  )
                  : null}
              </span>
            }
            action={
              <BudgetField
                budgetUsd={group.limitUsd}
                online={online}
                onBudget={(next) => onGroupLimit(group.id, next)}
                dataE2E={groupLimitEdit(group.id)}
                editLabel={T.groupLimitEdit(group.name)}
                inputLabel={T.groupLimitInput(group.name)}
              />
            }
            dataE2E="limits-group-row"
          />
        )
      })}
    </SettingList>
  )
}

/**
 * The reset time's button: a 44 px tap target on a phone (36 px from `sm`), with negative margins
 * so the muted line keeps its height. The focus ring sits on the time itself rather than on that
 * taller box.
 */
const RESET_TRIGGER =
  `-my-4 items-center sm:-my-3 focus-visible:ring-0 focus-visible:ring-offset-0 ${TOUCH_HEIGHT}`

/**
 * Where the hidden tooltip sits, since it still takes up room and can make the page scroll
 * sideways. A page scrolls only toward its end: right on an English page, left on an Arabic one.
 * So the tooltip opens from the time's end toward its start, not centred on it, and on a
 * right-to-left page from the time's start toward its end. The page's direction decides, not the
 * line's: an Arabic page's English pace line runs left to right, where `end-0` alone would grow the
 * tooltip to the left, off the page; `start-0` grows it to the right, where the page cannot scroll.
 * Shown, the tooltip still slides into view.
 */
const RESET_TIP =
  `start-auto end-0 translate-x-0 [&:dir(rtl)]:translate-x-0 [[dir=rtl]_&]:start-0 [[dir=rtl]_&]:end-auto`

/**
 * An account's weekly pace, one muted line from `week` as the overview carries it, worked out at
 * render with no timer, in hours up to two days and days after them, through
 * `Intl.RelativeTimeFormat` ("in 30 hours": the house `When` reads "a moment ago" for a future
 * time): "Behind pace: 62% of the week left · resets in 30 hours" while the ranking
 * prefers it, "On pace · week resets in 3 days" on or ahead of pace, and "Week reset 3 hours ago ·
 * no run has read it since" once the reset has passed. Nothing without `week`. Only "Behind pace"
 * stands out, in the text colour: no warning tone, since pace stops nothing. The time keeps on one
 * line and is a button whose tooltip shows the exact reset on hover, on keyboard focus and on a
 * tap.
 */
export function AccountPaceLine(
  { week }: { week: AccountWeek | null | undefined },
): JSX.Element | null {
  const format = useFormat()
  if (!week) return null
  const hours = (Date.parse(week.resetsAt) - Date.now()) / HOUR_MS
  const state = hours <= 0 ? `reset` : week.pace > 0 ? `behind` : `on`
  // Hours up to two days, as "tomorrow" could mean 25 or 47 hours to the reset; days after.
  const relative = new Intl.RelativeTimeFormat(format.locale, { numeric: `auto` })
  const when = Math.abs(hours) < 48
    ? relative.format(Math.round(hours), `hour`)
    : relative.format(Math.round(hours / 24), `day`)
  const time = (lead: string) => (
    <span class="whitespace-nowrap">
      {`${lead} `}
      <Tooltip
        ariaLabel={when}
        content={format.exact(week.resetsAt)}
        focusable
        class={RESET_TRIGGER}
        contentClass={RESET_TIP}
      >
        <time
          class="rounded-sm group-focus-visible:ring-2 group-focus-visible:ring-focus"
          dir="auto"
          dateTime={week.resetsAt}
        >
          {when}
        </time>
      </Tooltip>
    </span>
  )
  return (
    <span
      class="text-xs text-muted tabular-nums text-start"
      dir="auto"
      data-e2e="limits-account-pace"
      data-state={state}
    >
      {state === `reset`
        ? <>{time(T.accountWeekReset)}{` · ${T.accountWeekNotRead}`}</>
        : state === `behind`
        ? (
          <>
            <span class="font-medium text-foreground">{T.accountBehindPace(week.left)}</span>
            {` · `}
            {time(T.accountResets)}
          </>
        )
        : <>{`${T.accountOnPace} · `}{time(T.accountWeekResets)}</>}
    </span>
  )
}

/**
 * An account's runs, merged PRs and spend, one muted line for today and one for 7 days; today's
 * spend is set against its group's daily limit when `groupLimits` has its group. Nothing without
 * `stats`, as an older server's read has none.
 */
export function AccountStatsLines(
  { account, groupLimits }: { account: AccountUsage; groupLimits: readonly GroupLimit[] },
): JSX.Element | null {
  const stats = account.stats
  if (stats === undefined) return null
  const limit = groupLimits.find((group) => group.id === account.group?.id)
  const today = centsMicros(stats.spendTodayMicros)
  const line = (text: string) => (
    <span
      class="text-xs text-muted tabular-nums wrap-anywhere"
      dir="auto"
      data-e2e="limits-account-stats"
    >
      {text}
    </span>
  )
  return (
    <>
      {line(T.accountToday(
        [
          T.accountRuns(stats.runsToday),
          T.accountMerged(stats.mergedToday),
          limit ? T.accountOfGroupLimit(today, usd(limit.limitUsd)) : today,
        ].join(` · `),
      ))}
      {line(T.accountWeek(
        [
          T.accountRuns(stats.runs7),
          T.accountMerged(stats.merged7),
          centsMicros(stats.spend7Micros),
        ].join(` · `),
      ))}
    </>
  )
}

/**
 * One row per account, read only: its agent (Claude Code, Codex or Antigravity) while signed
 * in; its last session and weekly usage and when it was read, as information, or that no recent
 * run reported it; under it, its weekly pace and reset
 * ({@link AccountPaceLine}), which stays when the reading is too old for the usage line; any hold
 * after a refusal at the usage limit with the time it ends; its projects, each name whole; and in
 * the danger tone when it has no sign-in, since then its projects start nothing. An account with
 * no sign-in and no usage shows only the danger line, not the not-read one: two lines would
 * explain the same gap twice and read as a contradiction. Usage percentages never get a warning
 * tone: they stop nothing.
 */
function AccountList(
  {
    accounts,
    groups = [],
    groupLimits = [],
    onAssignAccount,
    assignMessage = null,
    onAccountPause,
    accountPauseMessageOf,
    now,
    lock,
    onOpen,
  }:
    & Locked
    & {
      accounts: readonly AccountUsage[]
      onOpen: (dialog: LimitsDialog) => void
    },
): JSX.Element {
  const format = useFormat()
  const list = useRef<HTMLDivElement>(null)
  // The account just assigned: its trigger leaves, so focus goes to its new "Group: X" line.
  const assigned = useRef<string | null>(null)
  useEffect(() => {
    const name = assigned.current
    if (name === null) return
    if (!accounts.some((account) => account.name === name && account.group !== null)) return
    assigned.current = null
    const lines = list.current?.querySelectorAll<HTMLElement>(`[data-account-group]`) ?? []
    ;[...lines].find((line) => line.getAttribute(`data-account-group`) === name)?.focus()
  }, [accounts])
  return (
    <div ref={list} class="contents">
      <SettingList>
        {accounts.map((account) => {
          const usage = account.usage
          const warning = account.signedIn ? null : T.accountNoSignIn
          const paused = account.pause ?? null
          const pauseBtnId = accountPauseButton(account.name)
          const accountPauseMessage = accountPauseMessageOf?.(account.name) ?? null
          const assignButton = account.group === null && onAssignAccount && groups.length > 0
            ? (lock !== null
              ? (
                // The menu's trigger cannot be disabled, and a menu of greyed items says
                // nothing about why: a disabled button points at the line that does.
                <Button
                  variant="secondary"
                  size="md"
                  class={TOUCH_HEIGHT}
                  disabled
                  aria-label={T.assignGroupFor(account.name)}
                  aria-describedby={lock}
                  data-e2e={`limits-account-assign-${account.name}`}
                >
                  {T.assignGroup}
                </Button>
              )
              : (
                <Dropdown
                  trigger={T.assignGroup}
                  triggerLabel={T.assignGroupFor(account.name)}
                  triggerClasses={`${buttonClasses(`secondary`, `md`)} ${TOUCH_HEIGHT}`}
                  triggerDataE2E={`limits-account-assign-${account.name}`}
                >
                  {groups.map((group) => (
                    <DropdownItem
                      key={group.id}
                      dataE2E={`limits-account-assign-group`}
                      onClick={() => {
                        assigned.current = account.name
                        onAssignAccount(account.name, group.id)
                      }}
                    >
                      <bdi>{group.name}</bdi>
                    </DropdownItem>
                  ))}
                </Dropdown>
              ))
            : null
          const pauseButton = onAccountPause
            ? (
              <Button
                variant="secondary"
                class={TOUCH_HEIGHT}
                disabled={lock !== null}
                onClick={() =>
                  onOpen(
                    paused !== null
                      ? { kind: `accountResume`, name: account.name, seen: paused }
                      : {
                        kind: `accountPause`,
                        name: account.name,
                        resetAt: account.week?.resetsAt ?? null,
                        seen: null,
                      },
                  )}
                aria-label={paused !== null
                  ? T.accountResumeFor(account.name)
                  : T.accountPauseOpenFor(account.name)}
                aria-describedby={describedBy(lock, accountPauseMessage, `${pauseBtnId}-message`)}
                data-e2e={pauseBtnId}
              >
                {paused !== null ? T.resume : T.pauseOpen}
              </Button>
            )
            : null
          return (
            <SettingRow
              key={account.name}
              label={account.name}
              value={
                <span class="flex flex-col gap-1">
                  {account.provider === undefined
                    ? null
                    : (
                      <span class="text-xs text-muted" data-e2e="limits-account-agent">
                        {T.accountAgent(account.provider)}
                      </span>
                    )}
                  {paused === null ? null : (
                    <span
                      class="text-sm text-warning wrap-anywhere"
                      dir="auto"
                      data-e2e="limits-account-pause"
                    >
                      {paused.until
                        ? (
                          <>
                            {`${T.pausedUntil} `}
                            <time dir="auto" dateTime={paused.until}>
                              {pauseEndLabel(format, paused.until, (now ?? deviceNow)())}
                            </time>
                            {`: `}
                            <bdi>{paused.reason}</bdi>
                          </>
                        )
                        : (
                          <>
                            {`${T.pausedPrefix} `}
                            <bdi>{paused.reason}</bdi>
                          </>
                        )}
                    </span>
                  )}
                  {usage === null
                    ? (warning === null
                      ? (
                        <span class="text-muted" dir="auto" data-e2e="limits-account-not-read">
                          {T.accountNotRead}
                        </span>
                      )
                      : null)
                    : (
                      <span class="tabular-nums" data-e2e="limits-account-usage">
                        {T.accountUsage(usage.session, usage.weekly)}
                        <span class="text-xs text-muted">
                          {` · ${T.accountRead} `}
                          <When at={usage.readAt} />
                        </span>
                      </span>
                    )}
                  <AccountPaceLine week={account.week} />
                  <AccountStatsLines account={account} groupLimits={groupLimits} />
                  {paused !== null || account.hold === null
                    ? null
                    : (
                      <span class="text-sm text-warning" dir="auto" data-e2e="limits-account-hold">
                        {`${
                          account.hold.signIn
                            ? T.accountSignInHeld
                            : account.hold.failures
                            ? T.accountFailHeld
                            : T.accountHeld
                        } `}
                        <time dir="auto" dateTime={account.hold.until}>
                          {format.dateTime(account.hold.until)}
                        </time>.
                      </span>
                    )}
                  {warning === null ? null : (
                    <span
                      class="text-sm text-danger"
                      dir="auto"
                      data-e2e="limits-account-warning"
                    >
                      {warning}
                    </span>
                  )}
                  {account.group === null
                    ? (
                      <>
                        <span
                          class="text-sm text-danger"
                          dir="auto"
                          data-e2e="limits-account-no-group"
                        >
                          {T.accountNoGroup}
                        </span>
                        {onAssignAccount && groups.length === 0
                          ? (
                            <span
                              class="text-sm text-muted"
                              dir="auto"
                              data-e2e="limits-assign-no-groups"
                            >
                              {T.assignNoGroups}
                            </span>
                          )
                          : null}
                      </>
                    )
                    : (
                      <span
                        class="text-xs text-muted wrap-anywhere outline-none focus-visible:ring-2 focus-visible:ring-focus"
                        data-e2e="limits-account-group"
                        data-account-group={account.name}
                        tabIndex={-1}
                      >
                        <bdi>{T.accountGroup(account.group.name)}</bdi>
                      </span>
                    )}
                  <span class="text-xs text-muted" dir="auto" data-e2e="limits-account-projects">
                    {account.projects.length === 0
                      ? T.accountNoProjects
                      : <ProjectNames names={account.projects} />}
                  </span>
                  {accountPauseMessage === null ? null : (
                    <span id={`${pauseBtnId}-message`}>
                      <ErrorState
                        message={accountPauseMessage}
                        class="mx-0 max-w-none text-start"
                        dataE2E="limits-account-pause-message"
                      />
                    </span>
                  )}
                </span>
              }
              action={assignButton || pauseButton
                ? (
                  <Cluster gap="sm">
                    {assignButton}
                    {pauseButton}
                  </Cluster>
                )
                : undefined}
              stack
              dataE2E="limits-account-row"
            />
          )
        })}
      </SettingList>
      <ErrorState message={assignMessage} dataE2E="limits-account-message" />
    </div>
  )
}

/**
 * "Projects: a, b, c", each name with its comma in a block of its own, so a long list wraps
 * only between names. A single name wider than the row still breaks inside, rather than make the
 * page scroll sideways.
 */
function ProjectNames({ names }: { names: readonly string[] }): JSX.Element {
  return (
    <>
      {T.accountProjects}
      {names.map((name, index) => (
        <Fragment key={`${index}:${name}`}>
          {` `}
          <span class="inline-block max-w-full wrap-anywhere" data-e2e="limits-account-project">
            <bdi translate={false}>{name}</bdi>
            {index < names.length - 1 ? `,` : null}
          </span>
        </Fragment>
      ))}
    </>
  )
}

/** One row per project, in the API's order, or how to add the first one. */
function LeadList(
  props: Locked & {
    projects: ProjectListRow[]
    onOpen: (dialog: LimitsDialog) => void
  },
): JSX.Element {
  const { projects, navigate } = props
  if (projects.length === 0) {
    return (
      // Inside a card of its own, as wide as the budget's, never a dashed box beside it.
      <Card data-e2e="limits-empty">
        <EmptyState
          inset
          title={T.emptyTitle}
          description={T.emptyBody}
          headingLevel={3}
          action={
            <Link
              class={`${LINK} ${TOUCH_HEIGHT} inline-flex items-center`}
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
  return (
    // A long project name wraps, at most to two lines, instead of pushing the stepper away.
    <div class="[&_dt]:line-clamp-2 [&_dt]:wrap-anywhere">
      <SettingList>
        {projects.map((project) => <LeadRow key={project.name} {...props} project={project} />)}
      </SettingList>
    </div>
  )
}

/**
 * "shop · 2 running · View project · [ ] Live · − 3 +", why under it after a
 * refusal. The switch only opens its dialog; the read's `live` moves it once the API confirmed.
 */
function LeadRow(
  {
    project,
    changes,
    lock,
    leadLimitOf,
    onLeadLimit,
    liveMessageOf,
    onOpen,
    projectHref,
    navigate,
  }:
    & Locked
    & { project: ProjectListRow; onOpen: (dialog: LimitsDialog) => void },
): JSX.Element {
  const format = useFormat()
  const name = projectLabel(project.name)
  const state = leadLimitOf(project.name)
  const id = leadLimitId(project.name)
  const switchId = liveId(project.name)
  const liveMessage = liveMessageOf(project.name)
  return (
    <SettingRow
      label={name}
      value={
        <span class="flex flex-col gap-2">
          <span class="flex flex-wrap items-center gap-x-1">
            <span data-e2e="limits-running">
              {T.running(project.running, format.number(project.running))}
            </span>
            {/* On a phone the link wraps under the count, so the dot would end a line alone. */}
            <span aria-hidden="true" class="hidden sm:inline">·</span>
            <Link
              class={`${INLINE_ROW_LINK} ${TOUCH_HEIGHT} inline-flex items-center`}
              href={projectHref(project.name)}
              navigate={navigate}
              aria-label={T.viewProjectLabel(name)}
              data-e2e="limits-view-project"
            >
              {T.viewProject}
            </Link>
          </span>
          <ChangedLine
            change={changes?.leadLimit[project.name]}
            lead={T.leadLimitChangedBy}
            dataE2E="limits-lead-changed"
          />
          {/* The label makes the word a touch target too: a click on it presses the switch. */}
          <label class={`${TOUCH_HEIGHT} inline-flex w-fit cursor-pointer items-center gap-2`}>
            <ToggleSwitch
              id={switchId}
              value={project.live}
              onChange={(live) => onOpen({ kind: `live`, name: project.name, live })}
              disabled={lock !== null}
              ariaLabel={T.liveOf(name)}
              aria-describedby={describedBy(lock, liveMessage, `${switchId}-message`)}
            />
            <span data-e2e="limits-live-label">{T.live}</span>
          </label>
          {/* Right under the switch, and named, so it never reads as the lead limit's. */}
          <ChangedLine
            change={changes?.live[project.name]}
            lead={T.liveChangedBy}
            dataE2E="limits-live-changed"
          />
          {liveMessage
            ? (
              <span id={`${switchId}-message`}>
                <ErrorState message={liveMessage} dataE2E="limits-live-message" />
              </span>
            )
            : null}
          {state.message
            ? (
              <span id={`${id}-message`}>
                <ErrorState message={state.message} dataE2E="limits-lead-message" />
              </span>
            )
            : null}
        </span>
      }
      action={
        <NumberStepper
          id={id}
          value={state.value ?? project.leadLimit}
          onChange={(next) => onLeadLimit(project.name, next)}
          max={LEAD_LIMIT_MAX}
          zeroLabel={T.off}
          disabled={lock !== null}
          label={T.leadLimitOf(name)}
          aria-describedby={describedBy(lock, state.message, `${id}-message`)}
        />
      }
      dataE2E="limits-row"
    />
  )
}

/** The load limits in the form's order, each with its field's words and highest value. */
const LOAD_FIELDS: readonly {
  key: keyof LoadLimits
  label: string
  /** The accessible name, when the label alone repeats another field's. */
  name?: string
  hint: string
  max: number
}[] = [
  { key: `pressure`, label: T.loadPressure, hint: T.loadPressureHint, max: MAX_PRESSURE_PERCENT },
  { key: `ci`, label: T.loadCi, hint: T.loadCiHint, max: MAX_LOAD_COUNT },
  {
    key: `pressureOther`,
    label: T.loadPressure,
    name: T.loadPressureFocus,
    hint: T.loadPressureFocusHint,
    max: MAX_PRESSURE_PERCENT,
  },
  {
    key: `ciOther`,
    label: T.loadCi,
    name: T.loadCiFocus,
    hint: T.loadCiFocusHint,
    max: MAX_LOAD_COUNT,
  },
  { key: `finishCap`, label: T.loadFinishCap, hint: T.loadFinishCapHint, max: MAX_LOAD_COUNT },
]

/** The id of a load limit's field, and its `data-e2e`. */
export const loadFieldId = (key: keyof LoadLimits): string => `limits-load-${key}`

/** The id of the finishing runs' fieldset help. */
const FINISH_HELP_ID = `limits-load-finish-help`

/** `text` as a whole number from 0 to `max`, or `null`: `40.5`, `1e2`, `-1` and `` are none. */
function wholeIn(text: string, max: number): number | null {
  const trimmed = text.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const value = Number(trimmed)
  return value <= max ? value : null
}

/** Each limit as its field shows it. */
const asText = (limits: LoadLimits) =>
  Object.fromEntries(LOAD_FIELDS.map(({ key }) => [key, String(limits[key])])) as Record<
    keyof LoadLimits,
    string
  >

/**
 * "Change load limits": five whole-number fields in three fieldsets, checked on Save before any
 * request, focus going to the first bad one. A focus-only limit at or above its hold-every-run limit
 * (neither off) gets a muted hint and still saves. While the save is on its way the fields are
 * disabled and the dialog cannot be cancelled. A refusal keeps the dialog open with why
 * above the buttons, the typed values kept, or after a 409 the limits now, and focus on the first
 * field. Offline or over a saved copy (`lock`, see {@link Locked}), Save sends nothing and says so.
 */
function LoadDialog(
  { known, lock, onSave, onClose }: {
    known: LoadLimits
    lock: string | null
    onSave: (next: LoadLimits, base: LoadLimits) => Promise<LoadLimitsRefusal | null>
    onClose: () => void
  },
): JSX.Element {
  // The limits the fields started from; a newer read while the dialog is open does not move it.
  const [base, setBase] = useState(known)
  const [values, setValues] = useState(() => asText(known))
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  // Bumped after each refusal: focus goes to the first field once it is enabled again, as on open.
  const [refusals, setRefusals] = useState(0)
  const fields = useRef<Partial<Record<keyof LoadLimits, HTMLInputElement | null>>>({})
  const submit = useRef<HTMLButtonElement>(null)
  useEffect(() => fields.current.pressure?.focus(), [refusals])
  const parsed = Object.fromEntries(
    LOAD_FIELDS.map(({ key, max }) => [key, wholeIn(values[key], max)]),
  ) as Record<keyof LoadLimits, number | null>
  const neverActs = (low: number | null, high: number | null) =>
    low !== null && high !== null && low > 0 && high > 0 && low >= high

  async function save() {
    setTried(true)
    if (lock !== null) return
    const bad = LOAD_FIELDS.find(({ key }) => parsed[key] === null)
    if (bad) {
      fields.current[bad.key]?.focus()
      return
    }
    setBusy(true)
    setMessage(null)
    const refused = await onSave(parsed as LoadLimits, base)
    if (refused === null) return onClose()
    setBusy(false)
    setMessage(refused.message)
    if (refused.current) {
      setBase(refused.current)
      setValues(asText(refused.current))
    }
    setRefusals((n) => n + 1)
  }

  const field = (at: number) => {
    const { key, label, name, hint, max } = LOAD_FIELDS[at]
    const never = key === `pressureOther`
      ? neverActs(parsed.pressureOther, parsed.pressure)
      : key === `ciOther`
      ? neverActs(parsed.ciOther, parsed.ci)
      : false
    return (
      <Field
        id={loadFieldId(key)}
        label={label}
        hint={
          // Each its own direction, so a right-to-left page reads the numbers in order.


            <>
              <span dir="auto">{hint}</span>
              {never
                ? (
                  <span class="block" dir="auto" data-e2e="limits-load-never">
                    {T.loadNeverActs}
                  </span>
                )
                : null}
            </>

        }
        error={tried && parsed[key] === null ? T.loadWhole(max) : null}
      >
        <Input
          ref={(input) => {
            fields.current[key] = input
          }}
          // showModal() runs after this dialog's effects and focuses the autofocus element.
          autoFocus={key === `pressure`}
          inputMode="numeric"
          autocomplete="off"
          aria-label={name}
          value={values[key]}
          onInput={(event) => {
            const typed = event.currentTarget.value
            setValues((now) => ({ ...now, [key]: typed }))
          }}
          data-e2e={loadFieldId(key)}
        />
      </Field>
    )
  }

  const legend = `mb-2 text-sm font-semibold`
  return (
    <ConfirmDialog
      title={T.loadDialogTitle}
      confirmLabel={T.loadSave}
      cancelLabel={T.cancel}
      busy={busy}
      busyLabel={T.loadSaving}
      onConfirm={() => submit.current?.click()}
      onCancel={onClose}
      dataE2E="limits-load-dialog"
      confirmDataE2E="limits-dialog-confirm"
      cancelDataE2E="limits-dialog-cancel"
    >
      <ScreenForm pending={busy} onSubmit={() => void save()}>
        <div class="flex flex-col gap-6">
          <fieldset class="flex flex-col gap-3">
            <legend class={legend}>{T.loadAllLegend}</legend>
            {field(0)}
            {field(1)}
          </fieldset>
          <fieldset class="flex flex-col gap-3">
            <legend class={legend}>{T.loadFocusLegend}</legend>
            {field(2)}
            {field(3)}
          </fieldset>
          <fieldset class="flex flex-col gap-3" aria-describedby={FINISH_HELP_ID}>
            <legend class={legend}>{T.loadFinishLegend}</legend>
            <p id={FINISH_HELP_ID} dir="auto" class="text-sm text-muted">{T.loadFinishHelp}</p>
            {field(4)}
          </fieldset>
          {lock === null
            ? null
            : (
              <p class="text-sm text-muted" dir="auto" data-e2e="limits-load-offline">
                {lock === LIMITS_OFFLINE_ID ? T.loadOffline : T.loadCopy}
              </p>
            )}
          <ErrorState
            message={message}
            class="mx-0 max-w-none text-start"
            dataE2E="limits-load-dialog-message"
          />
        </div>
        {/* Enter submits only through a submit button, and the dialog's Save sits outside. */}
        <button ref={submit} type="submit" hidden />
      </ScreenForm>
    </ConfirmDialog>
  )
}

/**
 * "Limits · Hold every new run: CPU above 40% · CI above 4 … · [Change…]": the five load limits as
 * text, who changed them last, and why an Undo was refused.
 */
function LoadList(
  { limits, changes, lock, loadLimitsMessage = null, onOpen }: Locked & {
    limits: LoadLimits
    onOpen: (dialog: LimitsDialog) => void
  },
): JSX.Element {
  const messageId = `${LOAD_BUTTON}-message`
  return (
    <SettingList>
      <SettingRow
        label={T.loadLabel}
        value={
          <span class="flex flex-col gap-2">
            {/* Each line its own direction, so a right-to-left page reads it whole and in order. */}
            <span class="flex flex-col gap-1 tabular-nums">
              <span dir="auto" data-e2e="limits-load-all">
                {T.loadAll(limits.pressure, limits.ci)}
              </span>
              <span dir="auto" data-e2e="limits-load-focus">
                {T.loadFocus(limits.pressureOther, limits.ciOther)}
              </span>
              <span dir="auto" data-e2e="limits-load-finish">
                {T.loadFinish(limits.finishCap)}
              </span>
            </span>
            <ChangedLine change={changes?.loadLimits} dataE2E="limits-load-changed" />
            {loadLimitsMessage
              ? (
                <span id={messageId}>
                  <ErrorState message={loadLimitsMessage} dataE2E="limits-load-message" />
                </span>
              )
              : null}
          </span>
        }
        action={
          <Button
            variant="secondary"
            class={TOUCH_HEIGHT}
            disabled={lock !== null}
            onClick={() => onOpen({ kind: `load` })}
            aria-label={T.loadOpenLabel}
            aria-describedby={describedBy(lock, loadLimitsMessage, messageId)}
            data-e2e={LOAD_BUTTON}
          >
            {T.loadOpen}
          </Button>
        }
        dataE2E="limits-load-row"
      />
    </SettingList>
  )
}
