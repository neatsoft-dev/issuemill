/**
 * What the Limits page changes (spy4x/ringmaster-prototype#288): each project's lead limit through the project
 * page's own write path ({@link createLeadLimit}), with what landed shown in the Limits page's
 * reads; and the engine's pause, lead ceiling and each project's live switch
 * (spy4x/ringmaster#274) and the CPU limit (spy4x/ringmaster#337), through their own
 * commands.
 *
 * @module
 */
import { type Signal, signal } from "@preact/signals"
import { type } from "arktype"
import {
  type AccountGroupChange,
  type AccountUsage,
  type CeilingChange,
  type LoadLimits,
  type LoadLimitsChange,
  type PauseChange,
  type ProjectLiveChange,
} from "@domain/engine"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { RealtimeRequestError } from "@spy4x/realtime"
import type { LoadLimitsRefusal } from "@ui/limits-screen.tsx"
import { LIMITS_TEXT } from "@ui/limits-text.ts"
import { leadLimitNote } from "@ui/project-text.ts"
import { languages } from "../i18n.ts"
import { callCommand } from "../modules.ts"
import { engineProjectsStore, type EngineSettings } from "./engine-projects.ts"
import {
  createLeadLimit,
  type LeadLimit,
  type ProjectActionsDependencies,
  projectActionsHttp,
  refusal,
} from "./project-actions.ts"

/**
 * The lead limit write path of the Limits page: the project page's, with what landed (or the limit
 * a 409 names) put into that project's row of the projects read.
 */
export const limitsLeadLimitHttp: ProjectActionsDependencies = {
  ...projectActionsHttp,
  applied: (project, leadLimit) => {
    engineProjectsStore.saved()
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
  setPause: (
    body: {
      value: string | null
      expected: string | null
      expectedUntil?: string | null
      until?: string | null
    },
  ) => Promise<PauseChange>
  /** The command `engine.account_pause.set`; a refusal rejects with `RealtimeRequestError`. */
  setAccountPause?: (
    body: {
      account: string
      value: string | null
      expected: string | null
      expectedUntil?: string | null
      until?: string | null
    },
  ) => Promise<PauseChange>
  /** The command `engine.ceiling.set`; a refusal rejects with `RealtimeRequestError`. */
  setCeiling: (body: { value: number; expected: number }) => Promise<CeilingChange>
  /** The command `engine.project.live`; a refusal rejects with `RealtimeRequestError`. */
  setLive: (body: { name: string; live: boolean }) => Promise<ProjectLiveChange>
  /** The command `engine.load_limits.set`; a refusal rejects with `RealtimeRequestError`. */
  setLoadLimits: (body: { value: LoadLimits; expected: LoadLimits }) => Promise<LoadLimitsChange>
  /**
   * A pause, account pause, ceiling, CPU limit or live switch the API confirmed, or the ceiling
   * or CPU limit a 409 named, for the read to show.
   */
  applied: (
    change:
      | Partial<EngineSettings>
      | { name: string; live: boolean }
      | { account: string; pause: { reason: string; until: string | null } | null },
  ) => void
  /** Reads the settings again, for a refusal that does not name all of what changed. */
  refresh: () => void
}

/** Puts `change` into the projects read, if it holds one. */
function applyEngine(
  change:
    | Partial<EngineSettings>
    | { name: string; live: boolean }
    | { account: string; pause: { reason: string; until: string | null } | null },
): void {
  const store = engineProjectsStore
  store.saved()
  if (`account` in change) {
    const list = store.accounts.peek()
    if (list.some((item) => item.name === change.account)) {
      store.accounts.value = list.map((item) =>
        item.name === change.account ? { ...item, pause: change.pause } : item
      )
    }
    return
  }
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

/** `name` as its row shows it: the current name of a renamed project. */
const shownName = (name: string): string =>
  engineProjectsStore.projects.peek()?.find((row) => row.name === name)?.displayName ?? name

/** The Limits page's engine-wide writes over the API, with what landed put into its read. */
export const limitsEngineHttp: LimitsEngineDependencies = {
  setPause: (body) => callCommand(`engine.pause.set`, body),
  setAccountPause: (body) => callCommand(`engine.account_pause.set`, body),
  setCeiling: (body) => callCommand(`engine.ceiling.set`, body),
  setLive: (body) => callCommand(`engine.project.live`, body),
  setLoadLimits: (body) => callCommand(`engine.load_limits.set`, body),
  applied: applyEngine,
  refresh: () => void engineProjectsStore.refresh(),
}

/** Informational engine updates share a toast, separate from settings with Undo. */
export const LIMITS_ENGINE_TOAST = `limits-engine`

/** The CPU limit as a 409 names it. */
const LoadLimitsNow = type({
  pressure: `number.integer`,
})

/** The CPU limit a `LOAD_LIMITS_CHANGED` refusal names (`details.current`), else `undefined`. */
function loadLimitsNow(cause: unknown): LoadLimits | undefined {
  if (!(cause instanceof RealtimeRequestError) || cause.code !== `conflict`) return undefined
  const current = LoadLimitsNow((cause.details as { current?: unknown } | undefined)?.current)
  return current instanceof type.errors ? undefined : current
}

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
  /** Focuses the CPU limit's Change button. */
  focusLoadLimits?: () => void
  /** Raises a success toast; a toast with the same `id` replaces the one shown. */
  toast: (toast: LimitsToast) => void
  removeToast: (id: string) => void
  /** Focuses `name`'s lead limit stepper. */
  focusLeadLimit?: (name: string) => void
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
 * gets no Undo: undoing would put back a number this page never confirmed. Each group's daily limit
 * has its own saver (`createGroupLimits` in `group-limit-actions.ts`). The lead ceiling saves the same way as a lead
 * limit; the CPU limit saves once from their dialog, with Undo; the pause and each live switch save once, after the screen's dialog confirmed them, with a
 * toast and no Undo.
 */
export function createLimitsPage(ports: LimitsPagePorts) {
  const limits = new Map<string, LeadLimit>()
  const confirmations = new Map<LeadLimit | `cpu`, string>()
  let pendingLoadSaves = 0

  function retire(setting: LeadLimit | `cpu`): void {
    const previous = confirmations.get(setting)
    if (!previous) return
    confirmations.delete(setting)
    ports.removeToast(previous)
  }

  /** Replace only this setting's confirmation. A fresh key gives it its own button and timer. */
  function confirm(setting: LeadLimit | `cpu`, toast: Omit<LimitsToast, `id`>): void {
    retire(setting)
    const id = uuidV7()
    confirmations.set(setting, id)
    if (toast.action) {
      const { onAction } = toast.action
      toast.action.onAction = () => {
        if (confirmations.get(setting) !== id) return
        if (setting === `cpu` && pendingLoadSaves > 0) return
        confirmations.delete(setting)
        onAction()
      }
    }
    ports.toast({ ...toast, id })
  }

  /** `name`'s lead limit saver, made the first time the page asks for it. */
  function leadLimit(name: string): LeadLimit {
    let limit = limits.get(name)
    if (!limit) limits.set(name, limit = createLeadLimit(name, ports.leadLimit))
    return limit
  }

  /** Saves `name`'s lead limit `next` over `known`, the limit its row shows. */
  async function changeLeadLimit(name: string, next: number, known: number): Promise<void> {
    const limit = leadLimit(name)
    // Queued steps can land and return to the original value without a new confirmation.
    if (next !== known) retire(limit)
    const outcome = await limit.set(next, known)
    if (!outcome) return
    const label = shownName(name)
    if (outcome.already) {
      confirm(limit, {
        title: LIMITS_TEXT.leadLimitIs(label, outcome.to),
        body: LIMITS_TEXT.leadLimitAlready,
        dataE2E: `limits-lead-toast`,
      })
      return
    }
    confirm(limit, {
      title: LIMITS_TEXT.leadLimitSet(label, outcome.to),
      body: leadLimitNote(outcome, languages.translator.peek()),
      dataE2E: `limits-lead-toast`,
      action: {
        label: LIMITS_TEXT.undo,
        dataE2E: `limits-lead-undo`,
        onAction: () => {
          ports.focusLeadLimit?.(name)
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
    if (next !== known) retire(ceiling)
    const outcome = await ceiling.set(next, known)
    if (!outcome) return
    if (outcome.already) {
      confirm(ceiling, {
        title: LIMITS_TEXT.ceilingIs(outcome.to),
        body: LIMITS_TEXT.leadLimitAlready,
        dataE2E: `limits-ceiling-toast`,
      })
      return
    }
    confirm(ceiling, {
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
   * Pauses the engine for `value` until `until` (an ISO time, `null` for no end), or resumes it on
   * `null`, over `seen`, the pause the person saw. A 409 names only the reason now, so the
   * settings are read again and the API's words shown; any other refusal shows only its words, or
   * that the server failed (see `refusal`).
   */
  async function changePause(
    value: string | null,
    seen: AccountUsage[`pause`],
    until: string | null = null,
  ): Promise<void> {
    pauseMessage.value = null
    try {
      const change = await engine.setPause({
        value,
        expected: seen?.reason ?? null,
        expectedUntil: seen?.until ?? null,
        until: value === null ? null : until,
      })
      engine.applied({ pause: change.reason, pauseUntil: change.until })
      if (disposed) return
      ports.toast({
        id: LIMITS_ENGINE_TOAST,
        title: change.reason === null ? LIMITS_TEXT.resumed : LIMITS_TEXT.paused,
        body: change.reason ?? LIMITS_TEXT.resumeBody,
        dataE2E: `limits-pause-toast`,
      })
    } catch (cause) {
      if (cause instanceof RealtimeRequestError && cause.code === `conflict`) engine.refresh()
      if (!disposed) pauseMessage.value = refusal(cause, LIMITS_TEXT.pauseFailed).message
    }
  }

  const liveMessages = new Map<string, Signal<string | null>>()

  /** Why `name`'s last live switch was not saved, or `null`. */
  function liveMessage(name: string): Signal<string | null> {
    let message = liveMessages.get(name)
    if (!message) liveMessages.set(name, message = signal<string | null>(null))
    return message
  }

  const accountPauseMessages = new Map<string, Signal<string | null>>()

  /** Why `account`'s last pause or resume was not saved, or `null`. */
  function accountPauseMessage(account: string): Signal<string | null> {
    let message = accountPauseMessages.get(account)
    if (!message) accountPauseMessages.set(account, message = signal<string | null>(null))
    return message
  }

  /**
   * Pauses `account` for `value` until `until` (`null`: no end), or resumes it on `null`, over
   * `seen`, the pause the person saw. A 409 refreshes the read so the new reason and end show
   * together.
   */
  async function changeAccountPause(
    account: string,
    value: string | null,
    seen: AccountUsage[`pause`],
    until: string | null = null,
  ): Promise<void> {
    const message = accountPauseMessage(account)
    message.value = null
    try {
      const change = await (engine.setAccountPause ?? limitsEngineHttp.setAccountPause!)({
        account,
        value,
        expected: seen?.reason ?? null,
        expectedUntil: seen?.until ?? null,
        until: value === null ? null : until,
      })
      engine.applied({
        account,
        pause: change.reason === null ? null : { reason: change.reason, until: change.until },
      })
      if (disposed) return
      ports.toast({
        id: LIMITS_ENGINE_TOAST,
        title: change.reason === null
          ? LIMITS_TEXT.accountResumed(account)
          : LIMITS_TEXT.accountPaused(account),
        body: change.reason ?? LIMITS_TEXT.accountResumeBody,
        dataE2E: `limits-account-pause-toast`,
      })
    } catch (cause) {
      if (cause instanceof RealtimeRequestError && cause.code === `conflict`) engine.refresh()
      if (!disposed) message.value = refusal(cause, LIMITS_TEXT.accountPauseFailed).message
    }
  }

  /**
   * Turns Live on or off for `name`. A refusal shows the API's words under its row, or
   * that the server failed (see `refusal`).
   */
  async function changeLive(name: string, live: boolean): Promise<void> {
    const message = liveMessage(name)
    message.value = null
    try {
      const change = await engine.setLive({ name, live })
      engine.applied({ name, live: change.live })
      if (disposed) return
      const label = shownName(name)
      ports.toast({
        id: LIMITS_ENGINE_TOAST,
        title: change.live ? LIMITS_TEXT.isLive(label) : LIMITS_TEXT.isLiveOff(label),
        body: change.live ? LIMITS_TEXT.liveBody : LIMITS_TEXT.liveOffBody,
        dataE2E: `limits-live-toast`,
      })
    } catch (cause) {
      if (!disposed) message.value = refusal(cause, LIMITS_TEXT.liveFailed).message
    }
  }

  /** Why the last Undo of the CPU limit was not saved, or `null`; the dialog shows its own. */
  const loadLimitsMessage = signal<string | null>(null)

  /**
   * Saves the CPU limit `next` over `known`, the one the page last read. A limit equal to
   * `known` sends nothing. A save that landed is put into the read and toasted with the change and
   * Undo, which focuses the Change button and saves `known` back over `next`; one the API found
   * set already gets no Undo. Resolves with `null`, or with the refusal's words and, after a 409,
   * the limit now (also put into the read), for the dialog to show.
   */
  async function changeLoadLimits(
    next: LoadLimits,
    known: LoadLimits,
  ): Promise<LoadLimitsRefusal | null> {
    loadLimitsMessage.value = null
    if (next.pressure === known.pressure) return null
    pendingLoadSaves++
    try {
      const change = await engine.setLoadLimits({ value: next, expected: known })
      engine.applied({ loadLimits: change.limits })
      if (disposed) return null
      const { limits, previous } = change
      if (limits.pressure === previous.pressure) {
        confirm(`cpu`, {
          title: LIMITS_TEXT.loadAlready,
          body: LIMITS_TEXT.leadLimitAlready,
          dataE2E: `limits-load-toast`,
        })
        return null
      }
      confirm(`cpu`, {
        title: LIMITS_TEXT.loadSet,
        body: LIMITS_TEXT.loadChanged(previous.pressure, limits.pressure),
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
      return { message: refusal(cause, LIMITS_TEXT.loadFailed).message, current }
    } finally {
      pendingLoadSaves--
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
      if (!disposed) assignMessage.value = refusal(cause, LIMITS_TEXT.assignFailed).message
    }
  }

  /** Closes the page: saves still on their way report nothing. */
  function dispose(): void {
    disposed = true
    for (const id of confirmations.values()) ports.removeToast(id)
    confirmations.clear()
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
    accountPauseMessage,
    changeAccountPause,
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
