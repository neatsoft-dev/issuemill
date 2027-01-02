import type { AccountUsage, GroupChoice, GroupRef } from "./account.ts"
import type { WaitingAnswer } from "./answer.ts"
import type { GroupLimit } from "./budget.ts"
import type { LoadLimits } from "./load-limits.ts"
import type { Priorities } from "./priorities.ts"
import type { Provider } from "./provider.ts"
import type { RunMode } from "./run-mode.ts"
import type { WorkstationCpuReadback } from "./workstation-cpu.ts"

/** An account whose sign-in expired: the run that raised its hold, by the run's id and name. */
export interface SignInHold {
  id: string
  account: string
  name: string
}

/**
 * What Now shows, as `GET /api/engine/overview` answers it, or one project's page, as
 * `GET /api/engine/projects/:name` does. Times are ISO strings. The admin app reads more
 * ({@link AdminOverview}).
 */
export interface EngineOverview {
  /** The moment the overview was read. */
  now: string
  /**
   * The project the cards are scoped to; `null` for all projects. A project's page has its own
   * runs, spend, queue and waiting rows.
   */
  project: string | null
  /** Verified current short display name when different from `project` after a rename. */
  displayName?: string
  /**
   * The project's GitHub repository, `<owner>/<name>` with the installation's owner, as its page
   * links it; `null` on the overview of all projects.
   */
  repo: string | null
  /**
   * The projects that have a page, most runs first ({@link projectNames}); `null` on a project's
   * page.
   */
  projects: string[] | null
  /** The engine's state; `null` on a project's page. */
  banner: OverviewBanner | null
  /** One live sign-in hold per visible account, linked to the job that raised it. */
  signIns?: SignInHold[]
  /**
   * The groups that stand still now, oldest first; absent on a project's page, in the admin app's
   * overview and from an older server.
   */
  standstills?: Standstill[]
  /** Now's key figures; `null` on a project's page. */
  kpis: EngineKpis | null
  /** The last {@link RUNS_SHOWN} lead runs, newest first; `null` on Now. */
  runs: EngineRun[] | null
  /** Every run with status `running`, newest first, each with its newest progress note. */
  running: RunningRun[]
  /** True when a visible project is live, including those without a project cap. */
  anyLeadLimit: boolean
  /**
   * The project's lead limit on its page, as {@link ProjectListRow.leadLimit} reads it; `null` on
   * the overview of all projects.
   */
  leadLimit: number | null
  /** The account the project runs on, as its page shows it; `null` on the overview. */
  account: ProjectAccount | null
  /**
   * Whether the project's daily review is on (docs/engine-review.md), as its page shows it; `null`
   * on the overview of all projects.
   */
  review: boolean | null
  /**
   * What the project's sessions cost since 7 × 24 hours before {@link now}, in micros, as
   * {@link ProjectListRow.spend7Micros} reads it; `null` on the overview of all projects.
   */
  spend7Micros: number | null
  waiting: EngineWaiting
  /** `null` on Now. */
  queue: EngineQueue | null
  /** Host-wide shared CPU budget readback; omitted on a project's page and from an older server. */
  workstationCpu?: WorkstationCpuReadback
}

/**
 * An open stretch in which a group with queued work and room under its daily limit started no lead
 * run, old enough for its push (docs/queue-pushes.md, "Standstill pushes").
 */
export interface Standstill {
  id: string
  group: GroupRef
  /** When the group last could have started work and did not. */
  startedAt: string
  /** The newest cause, in the engine's words. */
  cause: string
  /** Whether {@link cause} is the overall ceiling of lead runs, so a running run must end first. */
  ceiling: boolean
  /** The red mains of the group's live projects, each with the issue that fixes it, if any. */
  redMains: { repo: string; issue: string | null }[]
}

/**
 * The admin app's overview of all projects, as `GET /api/admin/engine/overview` answers it: Now's,
 * and the cards only its Engine page shows.
 */
export interface AdminOverview extends EngineOverview {
  /** True when the mirror holds no run of any project and no imported session yet. */
  empty: boolean
  projects: string[]
  banner: BannerFacts
  /** What the lead's runs that started on the engine's local day cost, in micros (millionths of a dollar). */
  todayMicros: number
  kpis: EngineKpis
  /** Spend per day by kind of session, for the last {@link DAILY_DAYS} local days. */
  daily: EngineDaily
  runs: EngineRun[]
  queue: EngineQueue
  /** The cards across projects. The server always reads them; the screen shows none for `null`. */
  acrossProjects: EngineAcrossProjects | null
}

/** A project's account and group on its page, and the accounts it may move to. */
export interface ProjectAccount {
  /** The account it runs on; `null` when it has none, so it belongs to no group and runs nothing. */
  name: string | null
  /** Whether the host has a sign-in for it; without one no run of the project starts. */
  signedIn: boolean
  /** The group it belongs to; `null` for none. */
  group: GroupRef | null
  /**
   * The name of the group it belonged to when that group is deleted, else `null`. Such a project
   * shows no group (`group` is `null`) and runs nothing until it moves to a live one.
   */
  deletedGroup: string | null
  /**
   * The accounts of its group the host has a sign-in for, by name. Empty when it belongs to no
   * group or its group has no signed-in account.
   */
  offered: string[]
  /** The coding agent of each of `offered`, by name; absent from an older server. */
  agents?: Record<string, Provider>
  /**
   * Why no run of it starts because of its account or group, as the supervisor refuses it; `null`
   * when they agree. The sign-in is `signedIn`'s.
   */
  problem: string | null
  /** The groups the person may move it to, each with its signed-in accounts. */
  groups: GroupChoice[]
}

/** The overview's cards across projects, each over the last {@link ACROSS_DAYS} × 24 hours. */
export interface EngineAcrossProjects {
  /** The {@link SPEND_SHOWN} projects whose sessions cost most, most first. */
  spend: ProjectSpend[]
  /** The {@link RANKED_SHOWN} kinds of lost time that cost most minutes, most first. */
  timeLost: TimeLost[]
  /** The {@link RANKED_SHOWN} slowest tool calls, slowest first. */
  slowSteps: SlowStep[]
  /** How many runs ended with each status, most first; a run still going is left out. */
  outcomes: RunOutcome[]
}

/** How many days back the cards across projects look, as 24-hour spans. */
export const ACROSS_DAYS = 7

/** How many projects "Spend by project" shows. */
export const SPEND_SHOWN = 8

/** How many rows "Time lost" and "Slowest steps" show. */
export const RANKED_SHOWN = 5

/** One project's sessions: what they cost, and how many there were. */
export interface ProjectSpend {
  /** The short project name ({@link projectOfSlug}); `workspace` and `other` included. */
  project: string
  /** Micros, millionths of a dollar. */
  micros: number
  sessions: number
}

/** One kind of lost time: the recorded lessons of one category, or the measured CI waits. */
export interface TimeLost {
  /** The category's name ({@link categoryName}), such as "CI wait". */
  label: string
  /** The first lesson's detail, clipped, with how many more; or "3 waits" with no lesson. */
  note: string
  minutes: number
  /** The lessons' tokens; `null` when none of them recorded any. */
  tokens: number | null
  /** What the measured CI waits cost, in micros; `null` for any other kind. */
  micros: number | null
}

/** One slow tool call. Its input is never read: it can hold prompts or secrets. */
export interface SlowStep {
  /** The tool's name, clipped to {@link MAX_TOOL} characters. */
  tool: string
  /** The short project name of the call's session. */
  project: string
  /** "run #12", "run 3f9a1c" or "own session" ({@link stepRun}). */
  run: string
  sec: number
  failed: boolean
}

/** How many runs ended with one status. */
export interface RunOutcome {
  status: string
  runs: number
}

/** How many days the spend card shows. */
export const DAILY_DAYS = 30

/** How many runs the runs card shows. */
export const RUNS_SHOWN = 20

/**
 * How many running runs the Now page reads at most, newest first. An old-engine run left
 * `running` after a crash stays so forever, so without a cap the list would only grow; newest
 * first keeps the live ones. A project page's filter runs after the cap, which loses nothing in
 * practice: the cap is far above any real number of runs going at once. A viewer who does not see
 * every group gets the newest of its own projects' runs, cut before the cap.
 */
export const RUNNING_MAX = 50

/** The key figures. Costs are micros, millionths of a dollar. */
export interface EngineKpis {
  merged7: number
  cost7Micros: number
  merged30: number
  cost30Micros: number
  runsToday: number
  runningNow: number
  failed7: number
}

/** `days` oldest first; each kind of session has one amount per day, in micros. */
export interface EngineDaily {
  days: string[]
  kinds: Record<string, number[]>
}

/** A run as the banner sees it. */
export interface BannerRun {
  id: string
  /** `owner/repo#n`, when the run worked on an issue. */
  issue: string | null
  /**
   * The short project name, from the issue or the folder ({@link projectOf}): what Now cuts the
   * banner's runs to the viewer's groups by.
   */
  project: string
  status: string
  startedAt: string
  /** Micros, millionths of a dollar. */
  costMicros: number
}

/** A lead run of the runs card. */
export interface EngineRun extends BannerRun {
  name: string
  mode: RunMode
  /** The queue item's title of the run's issue. */
  title: string | null
  parent: string | null
  /** The parent run's `owner/repo#n`, when it worked on an issue. */
  parentIssue: string | null
  endedAt: string | null
  /** From the run's transcript; `null` while it has none. */
  reviewRounds: number | null
  ciWaitSec: number | null
}

/**
 * One run as the Runs page lists it. `GET /api/engine/runs` answers one page of these in
 * {@link EngineRunList}; the server filters, counts and pages them (docs/runs-page.md).
 */
export interface RunListRow {
  /** Only when this run caused a sign-in hold on an account the viewer can see. */
  signInAccount?: string
  id: string
  name: string
  mode: RunMode
  /** `owner/repo#n`, when the run worked on an issue. */
  issue: string | null
  /** The queue item's title of the run's issue. */
  title: string | null
  /** The short project name, from the issue or the folder ({@link projectOf}). */
  project: string
  status: string
  startedAt: string
  endedAt: string | null
  /** Micros, millionths of a dollar. */
  costMicros: number
}

/** Each filter menu of the Runs page, by its name: `status`, `project` and `kind`. */
export interface RunMenus<T> {
  status: T
  project: T
  kind: T
}

/** What `GET /api/engine/runs` answers: one page of the runs its filters and search keep. */
export interface EngineRunList {
  /** One page of the runs kept: running ones first, then the newest first, a tie by larger id. */
  runs: RunListRow[]
  /** The cursor of the next page, or `null` on the last page. */
  next: string | null
  /** How many runs are kept in all, on every page. */
  total: number
  /**
   * How many runs each menu's choice would show, among the runs every other filter keeps; a
   * choice with none is left out.
   */
  counts: RunMenus<Record<string, number>>
  /** Each menu's choices, over every run, and the chosen ones even when no run has them. */
  choices: RunMenus<string[]>
}

/**
 * One project as the Projects page lists it: how busy it is, how many runs it may have at once,
 * what waits, and what it cost over the last {@link ACROSS_DAYS} × 24 hours.
 */
export interface ProjectListRow {
  name: string
  /** Verified current short display name when different from `name` after a rename. */
  displayName?: string
  /** Its runs going now. */
  running: number
  /** The project cap. Zero, including a missing row, means unlimited. */
  leadLimit: number
  /** Its queue items with status `queued`: those waiting for a free lead slot. */
  queued: number
  /** Its unanswered "Needs you" rows, as Now counts them. */
  needsYou: number
  /** What its sessions cost over the last {@link ACROSS_DAYS} × 24 hours, in micros. */
  spend7Micros: number
  /** Whether the new engine starts its runs: a `queue_projects` row set off shadow mode. */
  live: boolean
  /** The group it belongs to; `null` for none. */
  group: GroupRef | null
}

/** What `GET /api/engine/projects` answers. */
export interface EngineProjectList {
  /** Every project with a page, in the order of `projectNames`: most runs first, then by name. */
  projects: ProjectListRow[]
  /**
   * The new engine's own pause reason, `null` when it runs: the one `engine.pause.set` compares
   * `expected` with, never the old engine's mirrored pause.
   */
  pause: string | null
  /**
   * When that pause ends on its own, as an ISO time; `null` with no end or no pause. Absent from
   * an older server or the device's older copy: the page shows no end.
   */
  pauseUntil?: string | null
  /** The lead ceiling in force, as `engine.ceiling.set` compares it: 0 is none. */
  ceiling: number
  /**
   * The load-hold limit in force on a live pass, as `engine.load_limits.set` compares it.
   * Absent from an older server: Limits shows no load hold.
   */
  loadLimits?: LoadLimits
  /**
   * The project priorities in force, as `engine.priorities.set` compares them. Absent from an older
   * server: the Priorities page shows its read error.
   */
  priorities?: Priorities
  /**
   * Each repository's newest planning run that ended done, newest first. Absent from an older
   * server: Priorities shows no planning section.
   */
  plans?: PlanOrder[]
  /**
   * Every account a project runs on or the host has a sign-in for, by name, with its usage: what
   * Limits shows and Add project offers (those with `signedIn`). Absent from an older server:
   * Limits shows no accounts and Add project offers none.
   */
  accounts?: AccountUsage[]
  /**
   * The groups the person is a member of, each with its signed-in accounts: where Limits may move
   * an account and Add project offers them. Absent from an older server.
   */
  groups?: GroupChoice[]
  /**
   * The same groups, each with its daily limit and its projects' spend today: what Limits shows and
   * sets. Absent from an older server: Limits shows no group limits.
   */
  groupLimits?: GroupLimit[]
  /** Who changed each Limits setting last; absent from an older server: the page shows no line. */
  changes?: SettingChanges
  /** Host-wide shared CPU budget readback; absent from an older server. */
  workstationCpu?: WorkstationCpuReadback
  /** Host-wide count of running runs across all groups, without other groups' run details. */
  runningCount?: number
}

/** The order a repository's planning run gave its issues, as the run answered it. */
export interface PlanOrder {
  /** The repository planned, `owner/repo`. */
  repo: string
  /** The planning run's id. */
  runId: string
  /** When the run ended, ISO 8601. */
  endedAt: string
  /** The issues as `owner/repo#n`, first to last, each once. */
  order: string[]
}

/** Who changed a setting last, and when. */
export interface SettingChange {
  /** When, ISO 8601. */
  at: string
  /** The person's name or sign-in address, or `null` for the engine or an unknown source. */
  by: string | null
  /** True when the audit row has neither actor nor request. */
  engine: boolean
}

/** The newest change of each Limits setting made here; a setting never changed here has none. */
export interface SettingChanges {
  pause: SettingChange | null
  ceiling: SettingChange | null
  loadLimits: SettingChange | null
  workstationCpu?: SettingChange | null
  /** By project name; a project absent has none. */
  leadLimit: Record<string, SettingChange>
  live: Record<string, SettingChange>
}

/** How many characters of a running run's newest progress note Now shows. */
export const MAX_NOW_NOTE = 200

/**
 * A progress note as Now's progress note line shows it: its whitespace, line breaks included,
 * collapsed to single spaces, then cut to {@link MAX_NOW_NOTE} characters with an ellipsis. An
 * empty note is `null`, as is none.
 */
export function nowNote(detail: string | null): string | null {
  const line = (detail ?? ``).replace(/\s+/g, ` `).trim()
  if (line === ``) return null
  return line.length > MAX_NOW_NOTE ? `${line.slice(0, MAX_NOW_NOTE - 1)}…` : line
}

/** A run going now, as Now lists it. */
export interface RunningRun extends EngineRun {
  /**
   * Its newest progress note on one line, cut to {@link MAX_NOW_NOTE} characters; `null` while it
   * has none or only its first note.
   */
  note: string | null
  /**
   * When `note` was written, as an ISO timestamp; `null` when `note` is `null` or only one note
   * exists, and absent on copies saved before this field existed.
   */
  noteAt?: string | null
}

/** The queue card: how many items have each status, and the open ones in the old order. */
export interface EngineQueue {
  counts: Record<string, number>
  open: EngineQueueItem[]
}

/** A queue item that is blocked, waiting, claimed or queued. */
export interface EngineQueueItem {
  issue: string
  title: string
  status: string
  /**
   * Why the planner queued the item where it is (`engine_queue.source`): `p1`, `p1-tooling`,
   * `tooling`, `milestone:<title>`, `backlog`, `unblock:<issue>` or `unfinished`; empty when
   * nothing set one.
   */
  source: string
  reason: string | null
  /**
   * Why the tick's last pass skipped the item, as the engine wrote it; null when it was not
   * skipped or the item comes from the old engine.
   */
  skipped: string | null
  attempts: number
  /** The PRs in the answer of the item's last run. */
  prs: string[]
  /** The issues (`owner/repo#n`) a waiting item waits on. */
  waitsOn: string[]
  /** The item's open "blocked by" links, by issue; an unknown state counts as open. */
  blockers: QueueBlocker[]
}

/** An issue a queue item is blocked by, with its title when the link recorded one. */
export interface QueueBlocker {
  issue: string
  title: string | null
}

/** The "Needs you" card: rows oldest first, and how fresh the GitHub part is. */
export interface EngineWaiting {
  rows: WaitingRow[]
  /** The newest GitHub check; `null` when none was ever made. */
  checkedAt: string | null
  failures: WaitingFailure[]
}

/** One thing only the owner can move: an open ask, or a blocked queue item without one. */
export interface WaitingRow {
  project: string
  /** An ask's kind, or `blocked` for a queue item. */
  kind: string
  title: string
  /** A GitHub ask's address as the engine read it; `null` for every other row. */
  url: string | null
  issue: string | null
  /** The run that asked, or the queue item's last run. */
  runId: string | null
  /** Another ask's context or a blocked item's reason; empty for a decision. */
  reason: string
  /**
   * A decision's choices, or a GitHub question's parsed ones, the recommended one first; empty for
   * every other row.
   */
  options: DecisionChoice[]
  /** What a decision says the owner needs to know; empty for every other row. */
  context: string
  since: string
  /** True for an open ask, false for a blocked queue item. */
  ask: boolean
  /**
   * The ask's `engine_asks` id, which `engine.answer` addresses it by; `null` for a
   * blocked queue item, addressed by its `issue` and `since` instead.
   */
  askId: string | null
  /** The row's live answer (not undone); `null` while it waits unanswered. */
  answer: WaitingAnswer | null
  /** When the first ask push for its run went out at or after `since`; `null` when none did. */
  pushedAt: string | null
}

/** One choice of a decision: its label and what picking it means. */
export interface DecisionChoice {
  label: string
  detail: string
}

/** One repository the engine could not read, or read only in part, on its last try. */
export interface WaitingFailure {
  repo: string
  at: string
  error: string
}

/** The reason of a blocked queue item that has none. */
export const BLOCKED_REASON = `Failed twice and needs a look.`

/** The engine's state as Now shows it. */
export interface OverviewBanner {
  now: string
  /** Why a pass is paused (`readPassPause`); `null` while the lead runs. */
  paused: string | null
  /**
   * When that pause ends on its own, as an ISO time: the own pause's end while a project is live;
   * `null` with no end, no pause or the mirrored pause. Absent from an older server or the device's
   * older copy: Now shows no end.
   */
  pausedUntil?: string | null
  /**
   * When GitHub takes the engine's requests again, as an ISO time; `null` while it does. Absent from
   * an older server or the device's older copy.
   */
  githubUntil?: string | null
  /** Today's spend in micros, millionths of a dollar ({@link AdminOverview.todayMicros}). */
  todayMicros: number
  /**
   * The sum of the daily limits of the groups that own an account (on Now, of those the reader
   * sees), in whole dollars: the most the engine may spend today across them all. Each group stops at its own limit; nothing stops at
   * this sum.
   */
  limitsUsd: number
  /**
   * The groups held for the rest of the engine's day: each owns an account and has spent its
   * daily limit, above 0, by name; on Now and the admin app, of those the reader sees.
   */
  held: GroupLimit[]
  /** Host-wide count of running runs across all groups, without other groups' run details. */
  runningCount?: number
}

/** Everything the admin app's "Needs you" banner decides from. */
export interface BannerFacts extends OverviewBanner {
  /** The runs that started in the last 24 hours. */
  runs: BannerRun[]
  /** End times of the headless stalls of the last 24 hours. */
  stalls: string[]
  /** The newest imported session time; `null` when nothing was ever imported. */
  lastImport: string | null
}

/**
 * The group id of the hint that the mirror changed the engine tables: not a real group, so the
 * SPA's pull reads the overview again instead of a group's notes.
 */
export const ENGINE_CHANGE_GROUP_ID = `engine`

/** The aggregate name of the hint with {@link ENGINE_CHANGE_GROUP_ID}. */
export const ENGINE_AGGREGATE = `engine`
