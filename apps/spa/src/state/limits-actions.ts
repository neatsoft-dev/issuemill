/**
 * What the Limits page changes (spy4x/ringmaster#288): the daily budget through Spend's saver
 * (`createBudget` in `budget-actions.ts`) and each project's lead limit through the project
 * page's own write path ({@link createLeadLimit}), with what landed shown in the Limits page's
 * reads; and the engine's pause, lead ceiling and each project's live switch
 * (spy4x/ringmaster-next#274) and the load limits (spy4x/ringmaster-next#337), through their own
 * commands.
 *
 * @module
 */
import { type Signal, signal } from "@preact/signals"
import { type } from "arktype"
import {
  type AccountGroupChange,
  type CeilingChange,
  type LoadLimits,
  type LoadLimitsChange,
  type PauseChange,
  projectLabel,
  type ProjectLiveChange,
} from "@domain/engine"
import { RealtimeRequestError } from "@spy4x/realtime"
import { usd } from "@ui/engine-overview-text.ts"
import type { LoadLimitsRefusal } from "@ui/limits-screen.tsx"
import { LIMITS_TEXT } from "@ui/limits-text.ts"
import { leadLimitNote } from "@ui/project-text.ts"
import { callCommand } from "../modules.ts"
import { type BudgetDependencies, budgetHttp } from "./budget-actions.ts"
import { engineOverviewStore, needsYouStore } from "./engine-overview.ts"
import { engineProjectsStore, type EngineSettings } from "./engine-projects.ts"
import {
  createLeadLimit,
  type LeadLimit,
  type ProjectActionsDependencies,
  projectActionsHttp,
  refusal,
} from "./project-actions.ts"

/** Sets `budgetUsd` in a store's read of all projects, if it holds one. */
function applyBudget(store: typeof engineOverviewStore, budgetUsd: number): void {
  const overview = store.overview.peek()
  if (store.scope.peek() === null && overview) {
    store.overview.value = { ...overview, banner: { ...overview.banner, budgetUsd } }
  }
}

/**
 * The budget saver's ports on the Limits page: Spend's, with what landed (or the budget a 409
 * names) put into the Limits page's read.
 */
export const limitsBudgetHttp: BudgetDependencies = {
  ...budgetHttp,
  applied: (budgetUsd) => {
    // The page's read, and the rail's, whose badge counts a spent budget.
    applyBudget(engineOverviewStore, budgetUsd)
    applyBudget(needsYouStore, budgetUsd)
  },
}

/**
 * The lead limit write path of the Limits page: the project page's, with what landed (or the limit
 * a 409 names) put into that project's row of the projects read.
 */
export const limitsLeadLimitHttp: ProjectActionsDependencies = {
  ...projectActionsHttp,
  applied: (project, leadLimit) => {
    const rows = engineProjectsStore.projects.peek()
    if (!rows?.some((row) => row.name === project)) return
    engineProjectsStore.projects.value = rows.map((row) =>
      row.name === project ? { ...row, leadLimit } : row
    )
  },
}

/** The engine-wide writes of the Limits page, and where what landed goes. */
export interface LimitsEngineDependencies {
  /** The command `engine.pause.set`; a refusal rejects with `RealtimeRequestError`. */
  setPause: (body: { value: string | null; expected: string | null }) => Promise<PauseChange>
  /** The command `engine.ceiling.set`; a refusal rejects with `RealtimeRequestError`. */
  setCeiling: (body: { value: number; expected: number }) => Promise<CeilingChange>
  /** The command `engine.project.live`; a refusal rejects with `RealtimeRequestError`. */
  setLive: (body: { name: string; live: boolean }) => Promise<ProjectLiveChange>
  /** The command `engine.load_limits.set`; a refusal rejects with `RealtimeRequestError`. */
  setLoadLimits: (body: { value: LoadLimits; expected: LoadLimits }) => Promise<LoadLimitsChange>
  /**
   * A pause, ceiling, load limits or live switch the API confirmed or a 409 named, for the read to
   * show.
   */
  applied: (change: Partial<EngineSettings> | { name: string; live: boolean }) => void
}

/** Puts `change` into the projects read, if it holds one. */
function applyEngine(change: Partial<EngineSettings> | { name: string; live: boolean }): void {
  const store = engineProjectsStore
  if (`name` in change) {
    const rows = store.projects.peek()
    if (rows?.some((row) => row.name === change.name)) {
      store.projects.value = rows.map((row) =>
        row.name === change.name ? { ...row, live: change.live } : row
      )
    }
    return
  }
  const engine = store.engine.peek()
  if (engine) store.engine.value = { ...engine, ...change }
}

/** The Limits page's engine-wide writes over the API, with what landed put into its read. */
export const limitsEngineHttp: LimitsEngineDependencies = {
  setPause: (body) => callCommand(`engine.pause.set`, body),
  setCeiling: (body) => callCommand(`engine.ceiling.set`, body),
  setLive: (body) => callCommand(`engine.project.live`, body),
  setLoadLimits: (body) => callCommand(`engine.load_limits.set`, body),
  applied: applyEngine,
}

/** The toast after a lead limit change, any project's; a later change replaces it. */
export const LIMITS_LEAD_TOAST = `limits-lead-limit`

/** The toast after a pause, ceiling or live change; a later change replaces it. */
export const LIMITS_ENGINE_TOAST = `limits-engine`

/** The words of a refusal: the API's own, or `fallback` when it gave none or never answered. */
const refusalWords = (cause: unknown, fallback: string): string =>
  cause instanceof RealtimeRequestError && cause.message ? cause.message : fallback

/** The pause a `PAUSE_CHANGED` refusal names (`details.current`), or `undefined` for any other. */
function pauseNow(cause: unknown): string | null | undefined {
  if (!(cause instanceof RealtimeRequestError) || cause.code !== `conflict`) return undefined
  const current = (cause.details as { current?: unknown } | undefined)?.current
  return typeof current === `string` || current === null ? current : undefined
}

/** Load limits as a 409 names them. */
const LoadLimitsNow = type({
  pressure: `number.integer`,
  ci: `number.integer`,
  pressureOther: `number.integer`,
  ciOther: `number.integer`,
  finishCap: `number.integer`,
})

/** The load limits a `LOAD_LIMITS_CHANGED` refusal names (`details.current`), else `undefined`. */
function loadLimitsNow(cause: unknown): LoadLimits | undefined {
  if (!(cause instanceof RealtimeRequestError) || cause.code !== `conflict`) return undefined
  const current = LoadLimitsNow((cause.details as { current?: unknown } | undefined)?.current)
  return current instanceof type.errors ? undefined : current
}

const LOAD_KEYS = [`pressure`, `ci`, `pressureOther`, `ciOther`, `finishCap`] as const

/** The keys whose limit differs between `a` and `b`, in the form's order. */
const loadChanges = (a: LoadLimits, b: LoadLimits) => LOAD_KEYS.filter((key) => a[key] !== b[key])

/** A toast the Limits page raises, as the app's toast store takes it. */
export interface LimitsToast {
  id: string
  title: string
  body: string
  dataE2E: string
  action?: { label: string; dataE2E: string; onAction: () => void }
}

/** What one Limits page reaches outside its savers. Injected so tests need no page. */
export interface LimitsPagePorts {
  leadLimit?: ProjectActionsDependencies
  engine?: LimitsEngineDependencies
  /** Focuses the lead ceiling's stepper. */
  focusCeiling?: () => void
  /** Focuses the load limits' Change button. */
  focusLoadLimits?: () => void
  /** Raises a success toast; a toast with the same `id` replaces the one shown. */
  toast: (toast: LimitsToast) => void
  /** Focuses `name`'s lead limit stepper. */
  focusLeadLimit: (name: string) => void
  /** The daily budget the page shows now, which a raised lead limit's toast names. */
  budgetUsd: () => number
  /**
   * The command `engine.account.group` (by default over the API, then reading the projects
   * again); a refusal rejects with `RealtimeRequestError`.
   */
  setAccountGroup?: (
    body: { account: string; group: string; expected: string | null },
  ) => Promise<AccountGroupChange>
}

/** Assigns an account to a group over the API, then reads the projects again to show it. */
async function setAccountGroupHttp(
  body: { account: string; group: string; expected: string | null },
): Promise<AccountGroupChange> {
  const change = await callCommand<AccountGroupChange>(`engine.account.group`, body)
  await engineProjectsStore.refresh()
  return change
}

/**
 * One open Limits page's lead limits: one saver per project, made on demand, all disposed together
 * when the page closes, so a save started here never reports on another page. Each landed change
 * raises a toast with Undo, which focuses the stepper that changed and saves the old number back
 * the same way, with the two numbers swapped. A change that found the number set elsewhere already
 * gets no Undo: undoing would put back a number this page never confirmed. The budget has its own
 * saver (`createBudget` in `budget-actions.ts`). The lead ceiling saves the same way as a lead
 * limit; the load limits save once from their dialog, with Undo; the pause and each live switch save once, after the screen's dialog confirmed them, with a
 * toast and no Undo.
 */
export function createLimitsPage(ports: LimitsPagePorts) {
  const limits = new Map<string, LeadLimit>()

  /** `name`'s lead limit saver, made the first time the page asks for it. */
  function leadLimit(name: string): LeadLimit {
    let limit = limits.get(name)
    if (!limit) limits.set(name, limit = createLeadLimit(name, ports.leadLimit))
    return limit
  }

  /** Saves `name`'s lead limit `next` over `known`, the limit its row shows. */
  async function changeLeadLimit(name: string, next: number, known: number): Promise<void> {
    const outcome = await leadLimit(name).set(next, known)
    if (!outcome) return
    const label = projectLabel(name)
    if (outcome.already) {
      ports.toast({
        id: LIMITS_LEAD_TOAST,
        title: LIMITS_TEXT.leadLimitIs(label, outcome.to),
        body: LIMITS_TEXT.leadLimitAlready,
        dataE2E: `limits-lead-toast`,
      })
      return
    }
    ports.toast({
      id: LIMITS_LEAD_TOAST,
      title: LIMITS_TEXT.leadLimitSet(label, outcome.to),
      body: leadLimitNote(outcome, usd(ports.budgetUsd())),
      dataE2E: `limits-lead-toast`,
      action: {
        label: LIMITS_TEXT.undo,
        dataE2E: `limits-lead-undo`,
        onAction: () => {
          ports.focusLeadLimit(name)
          void changeLeadLimit(name, outcome.from, outcome.to)
        },
      },
    })
  }

  const engine = ports.engine ?? limitsEngineHttp
  let disposed = false

  /**
   * The lead ceiling's saver: the lead limit's ({@link createLeadLimit}), so rapid steps queue the
   * same way, over `engine.ceiling.set`.
   */
  const ceiling = createLeadLimit(``, {
    ...projectActionsHttp,
    setLeadLimit: async (_, body) => {
      const change = await engine.setCeiling(body)
      return { name: ``, leadLimit: change.ceiling, previous: change.previous, running: 0 }
    },
    applied: (_, value) => engine.applied({ ceiling: value }),
  }, LIMITS_TEXT.ceilingFailed)

  /** Saves the lead ceiling `next` over `known`, the ceiling the page shows, with Undo. */
  async function changeCeiling(next: number, known: number): Promise<void> {
    const outcome = await ceiling.set(next, known)
    if (!outcome) return
    if (outcome.already) {
      ports.toast({
        id: LIMITS_ENGINE_TOAST,
        title: LIMITS_TEXT.ceilingIs(outcome.to),
        body: LIMITS_TEXT.leadLimitAlready,
        dataE2E: `limits-ceiling-toast`,
      })
      return
    }
    ports.toast({
      id: LIMITS_ENGINE_TOAST,
      title: LIMITS_TEXT.ceilingSet(outcome.to),
      body: LIMITS_TEXT.ceilingHelp,
      dataE2E: `limits-ceiling-toast`,
      action: {
        label: LIMITS_TEXT.undo,
        dataE2E: `limits-ceiling-undo`,
        onAction: () => {
          ports.focusCeiling?.()
          void changeCeiling(outcome.from, outcome.to)
        },
      },
    })
  }

  /** Why the last pause or resume was not saved, or `null`. */
  const pauseMessage = signal<string | null>(null)

  /**
   * Pauses the engine for `value`, or resumes it on `null`, over `expected`, the pause the page
   * last read. A 409 shows the pause now and the API's words; any other refusal only the words.
   */
  async function changePause(value: string | null, expected: string | null): Promise<void> {
    pauseMessage.value = null
    try {
      const change = await engine.setPause({ value, expected })
      engine.applied({ pause: change.reason })
      if (disposed) return
      ports.toast({
        id: LIMITS_ENGINE_TOAST,
        title: change.reason === null ? LIMITS_TEXT.resumed : LIMITS_TEXT.paused,
        body: change.reason ?? LIMITS_TEXT.resumeBody,
        dataE2E: `limits-pause-toast`,
      })
    } catch (cause) {
      const current = pauseNow(cause)
      if (current !== undefined) engine.applied({ pause: current })
      if (!disposed) pauseMessage.value = refusalWords(cause, LIMITS_TEXT.pauseFailed)
    }
  }

  const liveMessages = new Map<string, Signal<string | null>>()

  /** Why `name`'s last live switch was not saved, or `null`. */
  function liveMessage(name: string): Signal<string | null> {
    let message = liveMessages.get(name)
    if (!message) liveMessages.set(name, message = signal<string | null>(null))
    return message
  }

  /** Sets `name` live, or back in shadow mode; a refusal shows the API's words under its row. */
  async function changeLive(name: string, live: boolean): Promise<void> {
    const message = liveMessage(name)
    message.value = null
    try {
      const change = await engine.setLive({ name, live })
      engine.applied({ name, live: change.live })
      if (disposed) return
      const label = projectLabel(name)
      ports.toast({
        id: LIMITS_ENGINE_TOAST,
        title: change.live ? LIMITS_TEXT.isLive(label) : LIMITS_TEXT.isShadow(label),
        body: change.live ? LIMITS_TEXT.liveBody(label) : LIMITS_TEXT.shadowBody(label),
        dataE2E: `limits-live-toast`,
      })
    } catch (cause) {
      if (!disposed) message.value = refusal(cause, LIMITS_TEXT.liveFailed).message
    }
  }

  /** Why the last Undo of the load limits was not saved, or `null`; the dialog shows its own. */
  const loadLimitsMessage = signal<string | null>(null)

  /**
   * Saves the load limits `next` over `known`, the limits the page last read. Limits equal to
   * `known` send nothing. A save that landed is put into the read and toasted with what changed and
   * Undo, which focuses the Change button and saves `known` back over `next`; one the API found
   * set already gets no Undo. Resolves with `null`, or with the refusal's words and, after a 409,
   * the limits now (also put into the read), for the dialog to show.
   */
  async function changeLoadLimits(
    next: LoadLimits,
    known: LoadLimits,
  ): Promise<LoadLimitsRefusal | null> {
    loadLimitsMessage.value = null
    if (loadChanges(next, known).length === 0) return null
    try {
      const change = await engine.setLoadLimits({ value: next, expected: known })
      engine.applied({ loadLimits: change.limits })
      if (disposed) return null
      const changed = loadChanges(change.previous, change.limits)
      if (changed.length === 0) {
        ports.toast({
          id: LIMITS_ENGINE_TOAST,
          title: LIMITS_TEXT.loadAlready,
          body: LIMITS_TEXT.leadLimitAlready,
          dataE2E: `limits-load-toast`,
        })
        return null
      }
      const { limits, previous } = change
      ports.toast({
        id: LIMITS_ENGINE_TOAST,
        title: LIMITS_TEXT.loadSet,
        body: changed.map((key) => LIMITS_TEXT.loadChanged[key](previous[key], limits[key]))
          .join(` `),
        dataE2E: `limits-load-toast`,
        action: {
          label: LIMITS_TEXT.undo,
          dataE2E: `limits-load-undo`,
          onAction: () => {
            ports.focusLoadLimits?.()
            void changeLoadLimits(previous, limits).then((refused) => {
              if (refused && !disposed) loadLimitsMessage.value = refused.message
            })
          },
        },
      })
      return null
    } catch (cause) {
      const current = loadLimitsNow(cause)
      if (current) engine.applied({ loadLimits: current })
      return { message: refusalWords(cause, LIMITS_TEXT.loadFailed), current }
    }
  }

  /** Why the last assignment of an account to a group was refused, or `null`. */
  const assignMessage = signal<string | null>(null)

  /** Puts `account`, which belongs to no group, in `group` (named `label`), with a toast. */
  async function assignAccount(account: string, group: string, label: string): Promise<void> {
    assignMessage.value = null
    try {
      await (ports.setAccountGroup ?? setAccountGroupHttp)({ account, group, expected: null })
      if (disposed) return
      ports.toast({
        id: LIMITS_ENGINE_TOAST,
        title: LIMITS_TEXT.accountAssigned(account, label),
        body: LIMITS_TEXT.accountAssignedBody,
        dataE2E: `limits-account-toast`,
      })
    } catch (cause) {
      if (!disposed) assignMessage.value = refusalWords(cause, LIMITS_TEXT.assignFailed)
    }
  }

  /** Closes the page: saves still on their way report nothing. */
  function dispose(): void {
    disposed = true
    for (const limit of limits.values()) limit.dispose()
    ceiling.dispose()
  }

  return {
    leadLimit,
    changeLeadLimit,
    ceiling,
    changeCeiling,
    pauseMessage,
    changePause,
    liveMessage,
    changeLive,
    loadLimitsMessage,
    changeLoadLimits,
    assignMessage,
    assignAccount,
    dispose,
  }
}

export type LimitsPage = ReturnType<typeof createLimitsPage>
