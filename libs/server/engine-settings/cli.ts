/**
 * `deno task engine:settings` (docs/homelab-engine-jobs.md, "Read and change the settings"):
 *
 * - no arguments reads every engine setting the Limits and Priorities pages show;
 * - `set <name> <value> [--project <name or repo>] [--group <name>] [--account <name>]
 *   [--until <time>]` changes one setting through its setter in this folder, as the owner, with the
 *   value it has just read as `expected` (`live`, `cloud`, `review`, `checks`, `merge-without-ci`,
 *   `merge-on-green`, `merge-all`, `manual-only`, `restart-main`, `reserve-files`,
 *   `approval-checks`, `trunk-check` and `command` take none). `--until` ends a `pause` or an
 *   `account-pause`;
 * - `group create <name>` makes a group the owner owns, `group move-account <account> <group>`
 *   moves an account into a group, and `group move-project <project> <group>` moves a project into
 *   a group.
 *
 * A set checks its value with the API's body and refuses with the API's messages, and the setter
 * writes the same row, audit row and change notice as a set from the page. A per-project set on
 * another name of a live project is refused; to know, it may ask GitHub. Prints nothing itself;
 * the entry script prints the outcome as one JSON line. Settings only: no env value or token is
 * read here.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import {
  ACCOUNT_COMMAND_MAX,
  AccountCommand,
  CeilingBody,
  commandArgv,
  EngineError,
  type EngineFixedCode,
  GroupLimitBody,
  GroupPauseBody,
  type GroupRef,
  LeadLimitBody,
  type LoadLimits,
  LoadLimitsBody,
  matchesClaudeAccount,
  MICROS_PER_USD,
  PAUSE_REASON_MAX,
  PAUSE_UNTIL_MAX_DAYS,
  PauseBody,
  pauseSeen,
  type Priorities,
  PrioritiesBody,
  type ProjectChecks,
  ProjectChecksBody,
  ProjectCloudBody,
  ProjectLiveBody,
  ProjectReviewBody,
  ProjectStopBody,
  Provider,
  TrunkCheckName,
  type WorkstationCpu,
} from "@domain/engine"
import { parseGroupName } from "@domain/groups"
import { UserRole } from "@domain/identity"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { readProjectNames } from "@server/engine-overview/projects.ts"
import { readProjectReview } from "@server/engine-review/+lib.ts"
import {
  type GitHub,
  ownUsage,
  readActivePause,
  readOwnProjects,
} from "@server/engine-queue/+lib.ts"
import { readAccountProviders, readOfferedAccounts } from "./account.ts"
import {
  type AccountCommandChange,
  readAccountCommands,
  setAccountCommand,
} from "./account-command.ts"
import {
  type AccountPause,
  readAccountPauses,
  setAccountPause,
  type SetAccountPauseOutcome,
} from "./account-pause.ts"
import { setGroupPause, type SetGroupPauseOutcome } from "./group-pause.ts"
import type { ProjectActor } from "./add-project.ts"
import {
  createGroup,
  type CreateGroupOutcome,
  moveAccount,
  type MoveAccountOutcome,
  readGroupSummaries,
  readProjectGroups,
  setGroupLimit,
  type SetGroupLimitOutcome,
  setProjectGroup,
  type SetProjectGroupOutcome,
} from "./groups.ts"
import { readCeiling, setCeiling, type SetCeilingOutcome } from "./ceiling.ts"
import { readProjectCloud, setProjectCloud, type SetProjectCloudOutcome } from "./cloud.ts"
import { readLeadLimit, setLeadLimit, type SetLeadLimitOutcome } from "./lead-limit.ts"
import { readProjectLive, setProjectLive, type SetProjectLiveOutcome } from "./live.ts"
import {
  type CheckRuleChange,
  readProjectChecks,
  setProjectChecks,
  type SetProjectChecksOutcome,
} from "./checks.ts"
import { readLoadLimits, setLoadLimits, type SetLoadLimitsOutcome } from "./load-limits.ts"
import { setPause, type SetPauseOutcome } from "./pause.ts"
import { readPriorities, setPriorities, type SetPrioritiesOutcome } from "./priorities.ts"
import { setProjectReview, type SetProjectReviewOutcome } from "./review.ts"
import { readProjectStop, setProjectStop, type SetProjectStopOutcome } from "./stop.ts"
import {
  readWorkstationCpu,
  readWorkstationCpuStatus,
  type WorkstationCpuStatus,
} from "./workstation-cpu.ts"

/** One project's settings as the read prints them. */
export interface ProjectSettings {
  name: string
  /** `owner/name` of a registered project; `null` for one known only from its runs or queue. */
  repo: string | null
  live: boolean
  cloud: boolean
  review: boolean
  /** The checks a PR's head needs green by name, and whether it may merge with none. */
  checks: ProjectChecks
  /** Why the project is stopped; `null` when it is not. */
  stop: string | null
  leadLimit: number
  /** Its live group; `null` when it belongs to no group or its group is deleted. */
  group: GroupRef | null
}

/** One account's last usage reading and how old it is. */
export interface UsageReading {
  account: string
  session: number
  weekly: number
  readAt: string
  ageMinutes: number
  /** Whether this reading is current ({@link ownUsage}); Limits shows no old one. */
  trusted: boolean
}

/** One live group as the read prints it: its accounts, its projects and its daily limit. */
export interface GroupSettings {
  id: string
  name: string
  accounts: string[]
  projects: string[]
  /** Whole dollars; 0 starts nothing. */
  limitUsd: number
  todayUsd: number
  /** The active pause on the group, or `null` when not paused. */
  pause: { reason: string; until: string | null } | null
}

/** Everything the read prints: the settings, each group's limit and spend, and the usage readings. */
export interface EngineSettings {
  pause: { reason: string | null; until: string | null }
  ceiling: number
  loadLimits: LoadLimits
  priorities: Priorities
  /** The accounts the host has a sign-in for. */
  signedIn: string[]
  /** The coding agent of each signed-in account, by name. */
  providers: Record<string, Provider>
  /** The command the usage ping runs as each Claude Code account that has one (`set command`). */
  commands: { account: string; command: string }[]
  /** The accounts the owner pauses now (`set account-pause`), by name. */
  accountPauses: { account: string; reason: string; until: string | null }[]
  usage: UsageReading[]
  projects: ProjectSettings[]
  groups: GroupSettings[]
  /** The saved CPU budgets and the dispatcher's last check of them; no command sets them yet. */
  workstationCpu: {
    settings: WorkstationCpu
    configured: boolean
    status: (WorkstationCpuStatus & { checkedAt: string }) | null
  }
}

/** What the command reads and writes; {@link sqlSettingsStore} is the real one. */
export interface SettingsStore {
  /** The owner's user id: the oldest live administrator; `null` when there is none. */
  owner(): Promise<number | null>
  /** The name of the live project stored under GitHub repository `id`; `null` when none is. */
  liveProjectOfRepo(id: number): Promise<string | null>
  read(now: Date): Promise<EngineSettings>
  setPause(
    value: string | null,
    expected: AccountPause | null,
    actor: ProjectActor,
    until: Date | null,
    now: Date,
  ): Promise<SetPauseOutcome>
  setCeiling(value: number, expected: number, actor: ProjectActor): Promise<SetCeilingOutcome>
  setLoadLimits(
    value: LoadLimits,
    expected: LoadLimits,
    actor: ProjectActor,
  ): Promise<SetLoadLimitsOutcome>
  setPriorities(
    value: Priorities,
    expected: Priorities,
    actor: ProjectActor,
  ): Promise<SetPrioritiesOutcome>
  setProjectLive(
    project: string,
    live: boolean,
    actor: ProjectActor,
  ): Promise<SetProjectLiveOutcome>
  setProjectCloud(
    project: string,
    cloud: boolean,
    actor: ProjectActor,
  ): Promise<SetProjectCloudOutcome>
  setProjectReview(
    project: string,
    on: boolean,
    actor: ProjectActor,
  ): Promise<SetProjectReviewOutcome>
  /** Sets the fields of a project's check rule that `rule` has; a missing field keeps its value. */
  setProjectChecks(
    project: string,
    rule: CheckRuleChange,
    actor: ProjectActor,
  ): Promise<SetProjectChecksOutcome>
  setProjectStop(
    project: string,
    value: string | null,
    expected: string | null,
    actor: ProjectActor,
  ): Promise<SetProjectStopOutcome>
  setLeadLimit(
    project: string,
    value: number,
    expected: number,
    actor: ProjectActor,
  ): Promise<SetLeadLimitOutcome>
  /** Sets `account`'s command, or clears it with `null`. */
  setAccountCommand(
    account: string,
    value: string | null,
    actor: ProjectActor,
  ): Promise<AccountCommandChange>
  /** Pauses `account` for the reason `value` until `until`, or resumes it with `null`. */
  setAccountPause(
    account: string,
    value: string | null,
    expected: AccountPause | null,
    actor: ProjectActor,
    until: Date | null,
    now: Date,
  ): Promise<SetAccountPauseOutcome>
  setGroupLimit(
    group: string,
    value: number,
    expected: number,
    actor: ProjectActor,
    now: Date,
  ): Promise<SetGroupLimitOutcome>
  /** Pauses `group` for the reason `value` until `until`, or resumes it with `null`. */
  setGroupPause(
    group: string,
    value: string | null,
    expected: AccountPause | null,
    actor: ProjectActor,
    until: Date | null,
    now: Date,
  ): Promise<SetGroupPauseOutcome>
  /** Makes group `name` owned by `ownerId`, or answers the live one of that name. */
  createGroup(name: string, ownerId: number, requestId: string): Promise<CreateGroupOutcome>
  /** Moves `account` into `group`, by id. */
  moveAccount(account: string, group: string, actor: ProjectActor): Promise<MoveAccountOutcome>
  /** Moves `project` into `group`, by id, when its group now is `expected`. */
  moveProject(
    project: string,
    group: string,
    expected: string | null,
    actor: ProjectActor,
  ): Promise<SetProjectGroupOutcome>
}

/** What the command needs. */
export interface SettingsCliDeps {
  store: SettingsStore
  github: Pick<GitHub, "repoIdentity">
  now(): Date
}

/** A command's outcome: its exit code and the one JSON value it prints. */
export interface SettingsCliOutcome {
  code: number
  body:
    | { success: true; output: unknown }
    | { success: false; error: string; code?: string }
}

/** What the arguments ask for, or why they are refused. */
export type SettingsAction =
  | { read: true }
  | {
    set: {
      name: string
      value: string
      project: string | null
      group: string | null
      account: string | null
      until: string | null
    }
  }
  | { create: string }
  | { move: { account: string; group: string } }
  | { moveProject: { project: string; group: string } }
  | { refused: string }

const USAGE = `usage: engine:settings [set <name> <value> [--project <name>] [--group <name>] ` +
  `[--account <name>] [--until <time>] | group create <name> | ` +
  `group move-account <account> <group> | group move-project <project> <group>]`

/**
 * Reads the arguments: none is a read, `set` a change, `group` a group command. Flags take the
 * word after them, never one that starts with `--`. A group name may have spaces: the words after
 * `create` are the name, and none may start with `--` either.
 */
export function settingsAction(args: readonly string[]): SettingsAction {
  if (args.length === 0) return { read: true }
  if (args[0] === `group`) {
    const flag = args.slice(2).find((word) => word.startsWith(`--`))
    if (flag) return { refused: `unknown flag ${flag}` }
    if (args[1] === `create` && args.length > 2) return { create: args.slice(2).join(` `) }
    if (args[1] === `move-account` && args.length > 3) {
      return { move: { account: args[2], group: args.slice(3).join(` `) } }
    }
    if (args[1] === `move-project` && args.length > 3) {
      return { moveProject: { project: args[2], group: args.slice(3).join(` `) } }
    }
    return { refused: USAGE }
  }
  if (args[0] !== `set`) return { refused: USAGE }
  const words: string[] = []
  const flags: Record<string, string> = {}
  for (let i = 1; i < args.length; i++) {
    const arg = args[i]
    if ([`--project`, `--group`, `--account`, `--until`].includes(arg)) {
      const value = args[++i]
      if (value === undefined || value.startsWith(`--`)) return { refused: `${arg} takes a value` }
      flags[arg.slice(2)] = value
    } else if (arg.startsWith(`--`)) return { refused: `unknown flag ${arg}` }
    else words.push(arg)
  }
  const [name, ...rest] = words
  if (!name || rest.length === 0) return { refused: USAGE }
  return {
    set: {
      name,
      value: rest.join(` `),
      project: flags.project ?? null,
      group: flags.group ?? null,
      account: flags.account ?? null,
      until: flags.until ?? null,
    },
  }
}

/** One set as a setting's handler sees it. */
interface SetInput {
  store: SettingsStore
  state: EngineSettings
  value: string
  /** The project's name, for a per-project setting. */
  project: string
  /** The group, for a per-group setting. */
  group: GroupSettings | null
  /** The account's name, for a per-account setting. */
  account: string
  until: string | null
  actor: ProjectActor
  now: Date
}

/** A setting: whether it is per project, and how it sets. Refusals throw {@link EngineError}. */
interface Setting {
  perProject: boolean
  /** Whether it takes `--group <name>`, which it then needs. */
  perGroup?: boolean
  /** Whether it takes `--account <name>`, which it then needs. */
  perAccount?: boolean
  set(input: SetInput): Promise<unknown>
}

/** A whole number, or `NaN`, which the setting's body then refuses. */
const whole = (text: string) => /^-?\d+$/.test(text) ? Number(text) : NaN
/** Whether the value is the word `off`, in any letter case. */
const isOff = (text: string) => text.toLowerCase() === `off`
/** `on` or `off` in any letter case, or `undefined`, which the setting's body then refuses. */
const onOff = (text: string) => text.toLowerCase() === `on` ? true : isOff(text) ? false : undefined
/** Comma-separated check names, or none for `off`. */
const checkNames = (text: string) => isOff(text) ? [] : text.split(`,`).map((name) => name.trim())
/** A reason, or `null` for `off`, which clears it. */
const reasonOrOff = (text: string) => isOff(text) ? null : text
/** A deno task name for trunk-based landings, or `null` for `off`, which clears it. */
const trunkCheckOrOff = (text: string) => isOff(text) ? null : text

/** `body(payload)`, or the setting's `INVALID` error when the payload is not one. */
function checked<T>(
  body: (payload: unknown) => T | type.errors,
  payload: unknown,
  code: EngineFixedCode,
): T {
  const result = body(payload)
  if (result instanceof type.errors) throw new EngineError(code)
  return result
}

/** A priorities setting: `change` makes the new priorities from the ones in force. */
function priority(perProject: boolean, change: (input: SetInput) => Priorities): Setting {
  return {
    perProject,
    async set(input) {
      const expected = input.state.priorities
      const body = checked(
        PrioritiesBody,
        { value: change(input), expected },
        `PRIORITIES_INVALID`,
      )
      const result = await input.store.setPriorities(body.value, body.expected, input.actor)
      if (result.outcome === `invalid`) throw new EngineError(`PRIORITIES_INVALID`)
      if (result.outcome === `changed`) throw new EngineError(`PRIORITIES_CHANGED`, result.current)
      return result.change
    },
  }
}

// Only the operator CLI may set these switches.
const CLI_CHECKS = ProjectChecksBody.merge({
  "mergeAll?": `boolean`,
  "manualOnly?": `boolean`,
  "restartMain?": `boolean`,
  "reserveFiles?": `boolean`,
  "approvals?": ProjectChecksBody.get(`required`),
  "trunkCheck?": TrunkCheckName.or(`null`),
})

/**
 * One field of a project's check rule, `parse`d from the value: the rule read with the new field
 * must pass the API's body, but only that field is sent, so the store keeps the other fields as
 * they are when it writes and a concurrent set of another field is not lost. It has no
 * `expected`, as a live set has none.
 */
function projectChecks<K extends keyof ProjectChecks>(
  field: K,
  parse: (value: string) => unknown,
): Setting {
  return {
    perProject: true,
    async set({ store, state, value, project, actor }) {
      const rule = { ...projectIn(state, project).checks, [field]: parse(value) }
      const body = checked(CLI_CHECKS, rule, `PROJECT_CHECKS_INVALID`)
      const result = await store.setProjectChecks(project, { [field]: body[field] }, actor)
      if (result.outcome === `not_found`) throw new EngineError(`PROJECT_NOT_FOUND`)
      return result.change
    },
  }
}

/** The project's settings in `state`; the caller has found it already. */
const projectIn = (state: EngineSettings, name: string) =>
  state.projects.find((project) => project.name === name) as ProjectSettings

/**
 * Why `set budget` is refused: the engine-wide daily budget is gone, and each group's daily limit
 * is the only dollar limit (docs/engine-budget.md).
 */
export const NO_BUDGET = `there is no engine-wide budget any more: each group has its own daily ` +
  `limit; set it with "set group-limit <dollars> --group <name>"`

/**
 * Whether a pause's end `end` (`null`: none) is ahead of `now`, within
 * {@link PAUSE_UNTIL_MAX_DAYS} days: the API's check.
 */
function endAhead(end: Date | null, now: Date): boolean {
  const ahead = end === null ? 1 : end.getTime() - now.getTime()
  return ahead > 0 && ahead <= PAUSE_UNTIL_MAX_DAYS * 86_400_000
}

/** Every setting by its name. */
export const SETTINGS: Record<string, Setting> = {
  pause: {
    perProject: false,
    async set({ store, state, value, until, actor, now }) {
      const { reason: expected, until: expectedUntil } = state.pause
      const payload = { value: reasonOrOff(value), expected, expectedUntil, until }
      const body = checked(PauseBody, payload, `PAUSE_INVALID`)
      const end = body.until ?? null
      if (!endAhead(end, now)) throw new EngineError(`PAUSE_INVALID`)
      const result = await store.setPause(body.value, pauseSeen(body), actor, end, now)
      if (result.outcome === `changed`) throw new EngineError(`PAUSE_CHANGED`, result.current)
      return result.change
    },
  },
  ceiling: {
    perProject: false,
    async set({ store, state, value, actor }) {
      const body = checked(
        CeilingBody,
        { value: whole(value), expected: state.ceiling },
        `CEILING_INVALID`,
      )
      const result = await store.setCeiling(body.value, body.expected, actor)
      if (result.outcome === `changed`) throw new EngineError(`CEILING_CHANGED`, result.current)
      return result.change
    },
  },
  "load-pressure": {
    perProject: false,
    async set({ store, state, value, actor }) {
      const body = checked(
        LoadLimitsBody,
        { value: { pressure: whole(value) }, expected: state.loadLimits },
        `LOAD_LIMITS_INVALID`,
      )
      const result = await store.setLoadLimits(body.value, body.expected, actor)
      if (result.outcome === `changed`) throw new EngineError(`LOAD_LIMITS_CHANGED`, result.current)
      return result.change
    },
  },
  "wait-hours": priority(false, ({ state, value }) => ({
    ...state.priorities,
    waitHours: whole(value),
  })),
  order: priority(false, ({ state, value }) => ({
    ...state.priorities,
    order: value.split(`,`).map((name) => name.trim()),
  })),
  weight: priority(true, ({ state, value, project }) => ({
    ...state.priorities,
    weights: { ...state.priorities.weights, [project]: whole(value) },
  })),
  live: {
    perProject: true,
    async set({ store, value, project, actor }) {
      const body = checked(ProjectLiveBody, { live: onOff(value) }, `PROJECT_LIVE_INVALID`)
      const result = await store.setProjectLive(project, body.live, actor)
      if (result.outcome === `not_found`) throw new EngineError(`PROJECT_NOT_FOUND`)
      return result.change
    },
  },
  cloud: {
    perProject: true,
    async set({ store, value, project, actor }) {
      const body = checked(ProjectCloudBody, { cloud: onOff(value) }, `PROJECT_CLOUD_INVALID`)
      const result = await store.setProjectCloud(project, body.cloud, actor)
      if (result.outcome === `not_found`) throw new EngineError(`PROJECT_NOT_FOUND`)
      return result.change
    },
  },
  review: {
    perProject: true,
    async set({ store, value, project, actor }) {
      const body = checked(ProjectReviewBody, { on: onOff(value) }, `PROJECT_REVIEW_INVALID`)
      const result = await store.setProjectReview(project, body.on, actor)
      if (result.outcome === `not_found`) throw new EngineError(`PROJECT_NOT_FOUND`)
      return result.change
    },
  },
  checks: projectChecks(`required`, checkNames),
  "merge-without-ci": projectChecks(`withoutCi`, onOff),
  "merge-on-green": projectChecks(`merging`, onOff),
  "merge-all": projectChecks(`mergeAll`, onOff),
  "manual-only": projectChecks(`manualOnly`, onOff),
  "restart-main": projectChecks(`restartMain`, onOff),
  "reserve-files": projectChecks(`reserveFiles`, onOff),
  "approval-checks": projectChecks(`approvals`, checkNames),
  "trunk-check": projectChecks(`trunkCheck`, trunkCheckOrOff),
  stop: {
    perProject: true,
    async set({ store, state, value, project, actor }) {
      const payload = { value: reasonOrOff(value), expected: projectIn(state, project).stop }
      const body = checked(ProjectStopBody, payload, `PROJECT_STOP_INVALID`)
      const result = await store.setProjectStop(project, body.value, body.expected, actor)
      if (result.outcome === `not_found`) throw new EngineError(`PROJECT_NOT_FOUND`)
      if (result.outcome === `changed`) {
        throw new EngineError(`PROJECT_STOP_CHANGED`, result.current)
      }
      return result.change
    },
  },
  "lead-limit": {
    perProject: true,
    async set({ store, state, value, project, actor }) {
      const payload = { value: whole(value), expected: projectIn(state, project).leadLimit }
      const body = checked(LeadLimitBody, payload, `LEAD_LIMIT_INVALID`)
      const result = await store.setLeadLimit(project, body.value, body.expected, actor)
      if (result.outcome === `not_found`) throw new EngineError(`PROJECT_NOT_FOUND`)
      if (result.outcome === `changed`) throw new EngineError(`LEAD_LIMIT_CHANGED`, result.current)
      return result.change
    },
  },
  command: {
    perProject: false,
    perAccount: true,
    set({ store, state, value, account, actor }) {
      if (!state.signedIn.includes(account)) throw new EngineError(`ACCOUNT_NOT_SIGNED_IN`)
      if (state.providers[account] !== Provider.Claude) throw new Refusal(NOT_CLAUDE)
      const command = isOff(value) ? null : AccountCommand(value)
      if (
        command instanceof type.errors ||
        !matchesClaudeAccount(account, command === null ? null : commandArgv(command))
      ) throw new Refusal(BAD_COMMAND)
      return store.setAccountCommand(account, command, actor)
    },
  },
  "account-pause": {
    perProject: false,
    perAccount: true,
    async set({ store, state, value, account, until, actor, now }) {
      const paused = state.accountPauses.find((one) => one.account === account)
      if (!paused && !state.signedIn.includes(account)) {
        throw new Refusal(`${account} has no sign-in on this machine; nothing was saved`)
      }
      const body = PauseBody({
        value: reasonOrOff(value),
        expected: paused?.reason ?? null,
        expectedUntil: paused?.until ?? null,
        until,
      })
      if (body instanceof type.errors) throw new Refusal(BAD_ACCOUNT_PAUSE)
      const end = body.until ?? null
      if (!endAhead(end, now)) throw new Refusal(BAD_ACCOUNT_PAUSE)
      const seen = pauseSeen(body)
      const result = await store.setAccountPause(account, body.value, seen, actor, end, now)
      if (result.outcome === `not_found`) {
        throw new Refusal(`${account} was not found; nothing was saved`)
      }
      if (result.outcome === `changed`) {
        throw new Refusal(
          `${account}'s pause changed since it was read: it is now ` +
            (result.current === null ? `not paused` : `paused: ${result.current}`) +
            `; nothing was saved`,
        )
      }
      return result.change
    },
  },
  "group-limit": {
    perProject: false,
    perGroup: true,
    async set({ store, value, group, actor, now }) {
      const { id, limitUsd } = group as GroupSettings
      const payload = { group: id, value: whole(value), expected: limitUsd }
      const body = checked(GroupLimitBody, payload, `GROUP_LIMIT_INVALID`)
      const result = await store.setGroupLimit(body.group, body.value, body.expected, actor, now)
      if (result.outcome === `not_found`) throw new EngineError(`GROUP_NOT_FOUND`)
      if (result.outcome === `changed`) throw new EngineError(`GROUP_LIMIT_CHANGED`, result.current)
      return result.change
    },
  },
  "group-pause": {
    perProject: false,
    perGroup: true,
    async set({ store, value, group, until, actor, now }) {
      const { id, name, pause } = group as GroupSettings
      const body = GroupPauseBody({
        group: id,
        value: reasonOrOff(value),
        expected: pause?.reason ?? null,
        expectedUntil: pause?.until ?? null,
        until,
      })
      if (body instanceof type.errors) throw new Refusal(BAD_GROUP_PAUSE)
      const end = body.until ?? null
      if (!endAhead(end, now)) throw new Refusal(BAD_GROUP_PAUSE)
      const seen = pauseSeen(body)
      const result = await store.setGroupPause(body.group, body.value, seen, actor, end, now)
      if (result.outcome === `not_found`) throw new EngineError(`GROUP_NOT_FOUND`)
      if (result.outcome === `changed`) {
        throw new Refusal(
          `group ${name}'s pause changed since it was read: it is now ` +
            (result.current === null ? `not paused` : `paused: ${result.current}`) +
            `; nothing was saved`,
        )
      }
      return result.change
    },
  },
}

/** A refusal of the command line alone, which the API has no code for. */
class Refusal extends Error {}

/** Why a command is refused. */
export const BAD_COMMAND = `write a command of 1 to ${ACCOUNT_COMMAND_MAX} characters with no ` +
  `control character, such as "claude-as personal", using the same account name, or off to clear it; nothing was saved`

/** Why a command is refused for an account of another coding agent. */
const NOT_CLAUDE = `the command is only for Claude Code accounts, where the usage ping ` +
  `runs it; nothing was saved`

/** Why an account's pause is refused. */
const BAD_ACCOUNT_PAUSE = `give a reason of 1 to ${PAUSE_REASON_MAX} characters, and an --until ` +
  `with a time zone, ahead of now and within ${PAUSE_UNTIL_MAX_DAYS} days, or none; off takes no ` +
  `--until; nothing was saved`

/** Why a group's pause is refused. */
const BAD_GROUP_PAUSE = BAD_ACCOUNT_PAUSE

/** The live group of `state` called `name` (or with that id), or why there is none to pick. */
function findGroup(state: EngineSettings, name: string): GroupSettings | string {
  const found = state.groups.filter((group) => group.name === name || group.id === name)
  if (found.length === 1) return found[0]
  if (found.length > 1) return `${found.length} groups are called "${name}"; give its id instead`
  const known = state.groups.map((group) => group.name).join(`, `)
  return `unknown group "${name}"; one of: ${known}`
}

/** `group create <name>`: the group made, or the live one of that name, unchanged. */
async function create(deps: SettingsCliDeps, text: string): Promise<SettingsCliOutcome> {
  let name: string
  try {
    name = parseGroupName(text)
  } catch (error) {
    return fail(`group create: ${(error as Error).message}`)
  }
  const userId = await deps.store.owner()
  if (userId === null) return fail(NO_OWNER)
  const result = await deps.store.createGroup(name, userId, uuidV7())
  return { code: 0, body: { success: true, output: result } }
}

/** `group move-account <account> <group>`: moves only the account into the group. */
async function move(
  deps: SettingsCliDeps,
  account: string,
  name: string,
  now: Date,
): Promise<SettingsCliOutcome> {
  const userId = await deps.store.owner()
  if (userId === null) return fail(NO_OWNER)
  const group = findGroup(await deps.store.read(now), name)
  if (typeof group === `string`) return fail(group)
  const result = await deps.store.moveAccount(account, group.id, { userId, requestId: uuidV7() })
  if (result.outcome === `not_found`) {
    return fail(`unknown account "${account}": it is neither signed in nor in a group`)
  }
  if (result.outcome === `group_not_found`) return fail(new EngineError(`GROUP_NOT_FOUND`).message)
  return { code: 0, body: { success: true, output: result } }
}

/** `group move-project <project> <group>`: moves only the project into the group. */
async function moveProject(
  deps: SettingsCliDeps,
  project: string,
  name: string,
  now: Date,
): Promise<SettingsCliOutcome> {
  const userId = await deps.store.owner()
  if (userId === null) return fail(NO_OWNER)
  const state = await deps.store.read(now)
  const group = findGroup(state, name)
  if (typeof group === `string`) return fail(group)
  const found = state.projects.find((one) => one.name === project || one.repo === project)
  if (!found) {
    const known = state.projects.map((one) => one.name).join(`, `)
    return fail(`unknown project "${project}"; one of: ${known}`)
  }
  const alias = await aliasRefusal(deps, state.projects, found)
  if (alias !== null) return fail(alias)
  const result = await deps.store.moveProject(found.name, group.id, found.group?.id ?? null, {
    userId,
    requestId: uuidV7(),
  })
  switch (result.outcome) {
    case `set`:
    case `unchanged`:
      return { code: 0, body: { success: true, output: result } }
    case `not_found`:
      return fail(new EngineError(`PROJECT_NOT_FOUND`).message, `PROJECT_NOT_FOUND`)
    case `group_not_found`:
      return fail(new EngineError(`GROUP_NOT_FOUND`).message, `GROUP_NOT_FOUND`)
    case `changed`:
      return fail(new EngineError(`GROUP_CHANGED`, result.current).message, `GROUP_CHANGED`)
  }
}

const NO_OWNER = `no live administrator to act as: make one with operator:create`

const fail = (error: string, code?: string): SettingsCliOutcome => ({
  code: 1,
  body: code ? { success: false, error, code } : { success: false, error },
})

/**
 * Runs the command on `args`: a read prints the settings, a set the change its setter answers.
 * An unknown setting or project, a flag the setting does not take, a value its body refuses and
 * a value that changed since the read each exit 1 with nothing written.
 */
export async function main(
  args: readonly string[],
  deps: SettingsCliDeps,
): Promise<SettingsCliOutcome> {
  const action = settingsAction(args)
  if (`refused` in action) return fail(action.refused)
  const now = deps.now()
  if (`read` in action) {
    return { code: 0, body: { success: true, output: await deps.store.read(now) } }
  }
  if (`create` in action) return await create(deps, action.create)
  if (`move` in action) return await move(deps, action.move.account, action.move.group, now)
  if (`moveProject` in action) {
    return await moveProject(deps, action.moveProject.project, action.moveProject.group, now)
  }
  const { name, value, project, group, account, until } = action.set
  if (name === `budget`) return fail(NO_BUDGET)
  const setting = Object.hasOwn(SETTINGS, name) ? SETTINGS[name] : undefined
  if (!setting) {
    return fail(`unknown setting "${name}"; one of: ${Object.keys(SETTINGS).join(`, `)}`)
  }
  if (setting.perProject && project === null) return fail(`${name} needs --project <name>`)
  if (!setting.perProject && project !== null) return fail(`${name} takes no --project`)
  if (setting.perGroup && group === null) return fail(`${name} needs --group <name>`)
  if (!setting.perGroup && group !== null) return fail(`${name} takes no --group`)
  if (setting.perAccount && account === null) return fail(`${name} needs --account <name>`)
  if (!setting.perAccount && account !== null) return fail(`${name} takes no --account`)
  if (until !== null && name !== `pause` && name !== `account-pause` && name !== `group-pause`) {
    return fail(`only pause, account-pause and group-pause take --until`)
  }
  const userId = await deps.store.owner()
  if (userId === null) return fail(NO_OWNER)
  const state = await deps.store.read(now)
  const chosen = group === null ? null : findGroup(state, group)
  if (typeof chosen === `string`) return fail(chosen)
  const found = project === null
    ? undefined
    : state.projects.find((one) => one.name === project || one.repo === project)
  if (project !== null && !found) {
    const known = state.projects.map((one) => one.name).join(`, `)
    return fail(`unknown project "${project}"; one of: ${known}`)
  }
  const alias = found ? await aliasRefusal(deps, state.projects, found) : null
  if (alias !== null) return fail(alias)
  try {
    const change = await setting.set({
      store: deps.store,
      state,
      value,
      project: found?.name ?? ``,
      group: chosen,
      account: account ?? ``,
      until,
      actor: { userId, requestId: uuidV7() },
      now,
    })
    return { code: 0, body: { success: true, output: change } }
  } catch (error) {
    if (error instanceof EngineError) return fail(`${name}: ${error.message}`, error.code)
    if (error instanceof Refusal) return fail(`${name}: ${error.message}`)
    throw error
  }
}

/**
 * Why a set on `project` must be refused: GitHub knows its repository by the id a live project is
 * stored under, so the set would change nothing that runs; or GitHub could not say. `null` when
 * the set may go ahead. A live project, or one with no live project beside it, reads nothing.
 */
async function aliasRefusal(
  { store, github }: SettingsCliDeps,
  projects: readonly ProjectSettings[],
  project: ProjectSettings,
): Promise<string | null> {
  const { repo, live } = project
  if (live || repo === null || !projects.some((one) => one.live)) return null
  let id: number
  try {
    id = (await github.repoIdentity(repo)).id
  } catch (error) {
    return `GitHub could not be asked whether ${repo} is another name of a live project: ` +
      `${(error as Error).message}; nothing was saved`
  }
  const twin = await store.liveProjectOfRepo(id)
  return twin === null
    ? null
    : `${repo} runs as "${twin}"; use --project ${twin}; nothing was saved`
}

/** The settings of every project with a page, in name order. */
async function readProjects(sql: postgres.Sql): Promise<ProjectSettings[]> {
  const names = await readProjectNames(sql)
  const repos = new Map((await readOwnProjects(sql)).map((row) => [row.name, row.repo]))
  const groups = await readProjectGroups(sql)
  const projects: ProjectSettings[] = []
  for (const name of [...names].sort()) {
    projects.push({
      name,
      repo: repos.get(name) ?? null,
      live: await readProjectLive(sql, name),
      cloud: await readProjectCloud(sql, name),
      review: await readProjectReview(sql, name),
      checks: await readProjectChecks(sql, name),
      stop: await readProjectStop(sql, name),
      leadLimit: await readLeadLimit(sql, name),
      group: groups.get(name)?.group ?? null,
    })
  }
  return projects
}

/** Every account's last usage reading at `now`, by account. */
async function readUsage(sql: postgres.Sql, now: Date): Promise<UsageReading[]> {
  const rows = await sql<
    {
      account: string
      session: number
      weekly: number
      read_at: Date
      session_resets_at: Date | null
      weekly_resets_at: Date | null
    }[]
  >`
    SELECT account, session, weekly, read_at, session_resets_at, weekly_resets_at
      FROM engine_usage ORDER BY account`
  return rows.map((row) => ({
    account: row.account,
    session: row.session,
    weekly: row.weekly,
    readAt: row.read_at.toISOString(),
    ageMinutes: Math.floor((now.getTime() - row.read_at.getTime()) / 60_000),
    trusted: ownUsage(row, now) !== null,
  }))
}

/**
 * The store on Postgres: the readers the pages use and the setters in this folder. The owner is
 * the oldest live administrator, the person `operator:create` made first (docs/homelab.md, "The
 * operator"), since a set must come from someone the API would let steer the engine.
 */
export function sqlSettingsStore(sql: postgres.Sql): SettingsStore {
  return {
    owner: async () => {
      const [row] = await sql<{ id: number }[]>`
        SELECT id FROM users
         WHERE role >= ${UserRole.ADMIN} AND deleted_at IS NULL AND blocked_at IS NULL
         ORDER BY id LIMIT 1`
      return row ? Number(row.id) : null
    },
    liveProjectOfRepo: async (id) => {
      const [row] = await sql<{ project: string }[]>`
        SELECT project FROM queue_projects
         WHERE repo_id = ${id} AND NOT shadow ORDER BY project LIMIT 1`
      return row?.project ?? null
    },
    read: async (now) => {
      const pause = await readActivePause(sql, now)
      const { settings, configured } = await readWorkstationCpu(sql)
      const cpu = await readWorkstationCpuStatus(sql)
      return {
        pause: { reason: pause?.reason ?? null, until: pause?.until?.toISOString() ?? null },
        ceiling: await readCeiling(sql),
        loadLimits: await readLoadLimits(sql),
        priorities: await readPriorities(sql),
        signedIn: await readOfferedAccounts(sql),
        providers: Object.fromEntries(await readAccountProviders(sql)),
        commands: [...await readAccountCommands(sql)].map(([account, command]) => ({
          account,
          command,
        })),
        accountPauses: [...await readAccountPauses(sql, now)].map(([account, pause]) => ({
          account,
          reason: pause.reason,
          until: pause.until?.toISOString() ?? null,
        })),
        usage: await readUsage(sql, now),
        projects: await readProjects(sql),
        groups: (await readGroupSummaries(sql, now)).map(({ todayMicros, ...group }) => ({
          ...group,
          todayUsd: todayMicros / MICROS_PER_USD,
        })),
        workstationCpu: {
          settings,
          configured,
          status: cpu && { ...cpu, checkedAt: cpu.checkedAt.toISOString() },
        },
      }
    },
    setPause: (value, expected, actor, until, now) =>
      setPause(sql, value, expected, actor, until, now),
    setCeiling: (value, expected, actor) => setCeiling(sql, value, expected, actor),
    setLoadLimits: (value, expected, actor) => setLoadLimits(sql, value, expected, actor),
    // The host's command line sees every group.
    setPriorities: (value, expected, actor) => setPriorities(sql, value, expected, actor, null),
    setProjectLive: (project, live, actor) => setProjectLive(sql, project, live, actor),
    setProjectCloud: (project, cloud, actor) => setProjectCloud(sql, project, cloud, actor),
    setProjectReview: (project, on, actor) => setProjectReview(sql, { name: project, on }, actor),
    setProjectChecks: (project, rule, actor) => setProjectChecks(sql, project, rule, actor),
    setProjectStop: (project, value, expected, actor) =>
      setProjectStop(sql, project, value, expected, actor),
    setLeadLimit: (project, value, expected, actor) =>
      setLeadLimit(sql, project, value, expected, actor),
    setAccountCommand: (account, value, actor) => setAccountCommand(sql, account, value, actor),
    setAccountPause: (account, value, expected, actor, until, now) =>
      setAccountPause(sql, account, value, expected, actor, until, now),
    setGroupLimit: (group, value, expected, actor, now) =>
      setGroupLimit(sql, group, value, expected, actor, null, now),
    setGroupPause: (group, value, expected, actor, until, now) =>
      setGroupPause(sql, group, value, expected, actor, until, now),
    createGroup: (name, ownerId, requestId) => createGroup(sql, name, ownerId, requestId),
    moveAccount: (account, group, actor) => moveAccount(sql, account, group, actor),
    moveProject: (project, group, expected, actor) =>
      setProjectGroup(sql, project, group, expected, actor, null),
  }
}
