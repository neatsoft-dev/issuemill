/**
 * What the Limits page changes (spy4x/ringmaster#288): the daily budget through Spend's saver
 * (`createBudget` in `budget-actions.ts`) and each project's lead limit through the project
 * page's own write path ({@link createLeadLimit}), with what landed shown in the Limits page's
 * reads.
 *
 * @module
 */
import { type BudgetChange, projectLabel } from "@domain/engine"
import { usd } from "@ui/engine-overview-text.ts"
import { LIMITS_TEXT } from "@ui/limits-text.ts"
import { leadLimitNote } from "@ui/project-text.ts"
import { apiFetch } from "./api.ts"
import { type BudgetDependencies, budgetHttp } from "./budget-actions.ts"
import { engineOverviewStore, needsYouStore } from "./engine-overview.ts"
import { engineProjectsStore } from "./engine-projects.ts"
import {
  type Answer,
  createLeadLimit,
  json,
  type LeadLimit,
  type ProjectActionsDependencies,
  projectActionsHttp,
} from "./project-actions.ts"

/** Sets `budgetUsd` in a store's read of all projects, if it holds one. */
function applyBudget(store: typeof engineOverviewStore, budgetUsd: number): void {
  const overview = store.overview.peek()
  if (store.scope.peek() === null && overview) {
    store.overview.value = { ...overview, banner: { ...overview.banner, budgetUsd } }
  }
}

/**
 * `answer`, with `details.current` read again through `reread` when it is a 409 that names no
 * current number. The platform's `apiFetch` keeps an error's message, code, reason and fields but
 * drops its `details`, so the number a conflict names never reaches the page; a fresh read of the
 * page's own store gives it, and puts it on screen at the same time.
 */
export async function withCurrent<T>(
  answer: Answer<T>,
  reread: () => Promise<number | null>,
): Promise<Answer<T>> {
  if (answer.ok || answer.status !== 409) return answer
  const details = answer.error.details as { current?: unknown } | undefined
  if (typeof details?.current === `number`) return answer
  const current = await reread()
  if (current === null) return answer
  return { ...answer, error: { ...answer.error, details: { ...details, current } } }
}

/** The budget in the page's read of all projects after reading it again, or `null`. */
async function rereadBudget(): Promise<number | null> {
  await engineOverviewStore.refresh()
  return engineOverviewStore.scope.peek() === null
    ? engineOverviewStore.overview.peek()?.banner.budgetUsd ?? null
    : null
}

/** `project`'s lead limit in the page's read of the projects after reading it again, or `null`. */
async function rereadLeadLimit(project: string): Promise<number | null> {
  await engineProjectsStore.refresh()
  return engineProjectsStore.projects.peek()?.find((row) => row.name === project)?.leadLimit ??
    null
}

/**
 * The budget saver's ports on the Limits page: Spend's, with the budget a 409 names read again when
 * the answer lost it ({@link withCurrent}), and what landed put into the Limits page's read.
 */
export const limitsBudgetHttp: BudgetDependencies = {
  ...budgetHttp,
  putBudget: async (body) =>
    withCurrent(
      await apiFetch<BudgetChange>(`/api/engine/budget`, json(`PUT`, body)),
      rereadBudget,
    ),
  applied: (budgetUsd) => {
    // The page's read, and the rail's, whose badge counts a spent budget.
    applyBudget(engineOverviewStore, budgetUsd)
    applyBudget(needsYouStore, budgetUsd)
  },
}

/**
 * The lead limit write path of the Limits page: the project page's, with what landed (or the limit
 * a 409 names, read again when the answer lost it: {@link withCurrent}) put into that project's
 * row of the projects read.
 */
export const limitsLeadLimitHttp: ProjectActionsDependencies = {
  ...projectActionsHttp,
  putLeadLimit: async (project, body) =>
    withCurrent(
      await projectActionsHttp.putLeadLimit(project, body),
      () => rereadLeadLimit(project),
    ),
  applied: (project, leadLimit) => {
    const rows = engineProjectsStore.projects.peek()
    if (!rows?.some((row) => row.name === project)) return
    engineProjectsStore.projects.value = rows.map((row) =>
      row.name === project ? { ...row, leadLimit } : row
    )
  },
}

/** The toast after a lead limit change, any project's; a later change replaces it. */
export const LIMITS_LEAD_TOAST = `limits-lead-limit`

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
  /** Raises a success toast; a toast with the same `id` replaces the one shown. */
  toast: (toast: LimitsToast) => void
  /** Focuses `name`'s lead limit stepper. */
  focusLeadLimit: (name: string) => void
  /** The daily budget the page shows now, which a raised lead limit's toast names. */
  budgetUsd: () => number
}

/**
 * One open Limits page's lead limits: one saver per project, made on demand, all disposed together
 * when the page closes, so a save started here never reports on another page. Each landed change
 * raises a toast with Undo, which focuses the stepper that changed and saves the old number back
 * the same way, with the two numbers swapped. A change that found the number set elsewhere already
 * gets no Undo: undoing would put back a number this page never confirmed. The budget has its own
 * saver (`createBudget` in `budget-actions.ts`).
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

  /** Closes the page: saves still on their way report nothing. */
  function dispose(): void {
    for (const limit of limits.values()) limit.dispose()
  }

  return { leadLimit, changeLeadLimit, dispose }
}

export type LimitsPage = ReturnType<typeof createLimitsPage>
