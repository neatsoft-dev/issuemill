/**
 * Persisted post-merge cleanup recovery. When GraphQL quota runs out or a transient error interrupts
 * {@link closeOutIssues} or {@link closeNarrowedDetailed} right after a PR merges, the unfinished
 * issues are saved in `tick_push_marks` under {@link PENDING_CLEANUPS_KEY}. A later pass rechecks
 * the merged PR before retrying, skips completed writes, makes no requests before `nextRetryAt` or
 * the GraphQL reset time, and leaves outside-author PRs and issues untouched.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import { install } from "@server/engine-settings/install.ts"
import {
  type CheckoutPorts,
  cleanCheckout,
  type CleanupFailure,
  closeOutIssues,
} from "./close-out.ts"
import { failureCategory } from "./failure.ts"
import type { GitHub } from "./github.ts"
import { closeNarrowedDetailed } from "./narrowed.ts"
import { repoOf } from "./refs.ts"
import { type PushMarks, sqlMarks } from "./trouble-pushes.ts"

/** The `tick_push_marks` key storing unfinished post-merge cleanups. */
export const PENDING_CLEANUPS_KEY = `merge_cleanups`

/** Default delay before retrying a failed cleanup when no rate-limit reset is active. */
const DEFAULT_RETRY_DELAY_MS = 60_000

const NarrowedPendingSchema = type({
  issue: `string`,
  body: `string`,
})

const PendingCleanupSchema = type({
  pr: `string`,
  head: `string`,
  ordinary: `string[]`,
  narrowed: NarrowedPendingSchema.or(`null`),
  nextRetryAt: `number`,
  operation: `string`,
})

const PendingCleanupsSchema = PendingCleanupSchema.array()

type PendingCleanup = typeof PendingCleanupSchema.infer

/** The merged PR facts {@link MergeCleanups.finish} needs. */
export interface MergeCleanupInput {
  pr: string
  head: string
  branch: string
  issues: readonly string[]
  builtFor: string | null
  body: string | null | undefined
}

/** Persisted post-merge issue cleanup runner and retry scheduler. */
export interface MergeCleanups {
  /** Runs post-merge issue cleanup and independent checkout cleanup, saving unfinished work. */
  finish(input: MergeCleanupInput, checkouts: CheckoutPorts | null): Promise<string[]>
  /** Retries due unfinished cleanups. Never throws. */
  resume(): Promise<string[]>
  /** Earliest `nextRetryAt` in milliseconds across loaded pending entries, or `0` if none. */
  nextRetryAt(): number
  /** Loads pending cleanups from the store into memory so {@link nextRetryAt} survives restarts. */
  load(): Promise<void>
}

/** Dependencies of {@link mergeCleanups}. */
export interface MergeCleanupDeps {
  github: Pick<
    GitHub,
    | `mergeView`
    | `viewIssue`
    | `removeLabel`
    | `commentIssue`
    | `repoName`
    | `stepIssues`
    | `closeIssue`
  >
  marks: PushMarks
  /** Last confirmed GraphQL reset time in milliseconds, if known. */
  graphqlReset?(): number
  now(): Date
  retryDelayMs?: number
}

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)

function isNarrowedApplicable(
  pr: string,
  issue: string | null,
  body: string | null | undefined,
): body is string {
  return !!issue && !!body && issue !== pr && repoOf(issue) === repoOf(pr)
}

function pendingLine(pr: string, failure: CleanupFailure | null, nextRetryAt: number): string {
  const op = failure?.operation ?? `cleanup`
  const issueSuffix = failure?.issue ? ` on ${failure.issue}` : ``
  return `${pr} cleanup pending (${op} failed${issueSuffix}): ` +
    `retry at ${new Date(nextRetryAt).toISOString()}`
}

async function readPending(
  marks: PushMarks,
): Promise<{ entries: PendingCleanup[]; error: string | null }> {
  let raw: string | null
  try {
    raw = await marks.get(PENDING_CLEANUPS_KEY)
  } catch (error) {
    return { entries: [], error: `merge cleanups not read: ${failureCategory(error)}` }
  }
  if (!raw) return { entries: [], error: null }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    return { entries: [], error: `merge cleanups corrupt JSON: ${failureCategory(error)}` }
  }
  const checked = PendingCleanupsSchema(parsed)
  if (checked instanceof type.errors) {
    return { entries: [], error: `merge cleanups invalid shape: ${checked.summary}` }
  }
  return { entries: checked, error: null }
}

async function writePending(marks: PushMarks, entries: PendingCleanup[]): Promise<void> {
  if (entries.length === 0) await marks.clear(PENDING_CLEANUPS_KEY)
  else await marks.set(PENDING_CLEANUPS_KEY, JSON.stringify(entries))
}

type ResumeOutcome =
  | { kind: `drop` }
  | { kind: `update`; entry: PendingCleanup }

/** Creates a {@link MergeCleanups} backed by `deps.marks`. */
export function mergeCleanups(deps: MergeCleanupDeps): MergeCleanups {
  const retryDelayMs = deps.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS
  let cached: PendingCleanup[] = []
  let resuming = false
  let storeChain: Promise<void> = Promise.resolve()

  function mutateStore<T>(fn: () => Promise<T>): Promise<T> {
    const run = storeChain.then(fn, fn)
    storeChain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  const stopBefore = () => (deps.graphqlReset?.() ?? 0) > deps.now().getTime()
  const computeNextRetry = () => {
    const now = deps.now().getTime()
    const reset = deps.graphqlReset?.() ?? 0
    return reset > now ? reset : now + retryDelayMs
  }

  return {
    async load() {
      await mutateStore(async () => {
        const { entries, error } = await readPending(deps.marks)
        if (!error) cached = entries
      })
    },

    nextRetryAt() {
      let earliest = 0
      for (const entry of cached) {
        if (earliest === 0 || entry.nextRetryAt < earliest) earliest = entry.nextRetryAt
      }
      return earliest
    },

    async finish(input, checkouts) {
      const lines: string[] = []
      const ordinary = await closeOutIssues(deps.github, input.pr, input.issues, stopBefore)
      lines.push(...ordinary.lines)

      let narrowedDone = true
      let narrowedFailure: CleanupFailure | null = null
      const applicable = isNarrowedApplicable(input.pr, input.builtFor, input.body)
      if (applicable) {
        if (stopBefore()) {
          narrowedDone = false
          narrowedFailure = {
            issue: input.builtFor!,
            operation: `viewIssue`,
            error: `GitHub GraphQL rate limited`,
          }
        } else {
          const narrowed = await closeNarrowedDetailed(
            deps.github,
            input.pr,
            input.builtFor,
            input.body,
          )
          lines.push(...narrowed.lines)
          narrowedDone = narrowed.done
          narrowedFailure = narrowed.failure
        }
      }

      if (checkouts) {
        const cleaned = await cleanCheckout(checkouts, input.pr, input.branch, input.head).catch(
          (error) => [`no checkout cleaned: ${messageOf(error)}`],
        )
        lines.push(...cleaned)
      }

      let pending: PendingCleanup | null = null
      let pendingMsg: string | null = null
      if (ordinary.remaining.length > 0 || !narrowedDone) {
        const failure = ordinary.failure ?? narrowedFailure
        const nextRetryAt = computeNextRetry()
        pending = {
          pr: input.pr,
          head: input.head,
          ordinary: ordinary.remaining,
          narrowed: narrowedDone ? null : { issue: input.builtFor!, body: input.body! },
          nextRetryAt,
          operation: failure?.operation ?? `cleanup`,
        }
        pendingMsg = pendingLine(input.pr, failure, nextRetryAt)
      }

      await mutateStore(async () => {
        const loaded = await readPending(deps.marks)
        if (loaded.error) {
          lines.push(pending ? `merge cleanups not saved: ${loaded.error}` : loaded.error)
          return
        }
        const next = loaded.entries.filter((entry) => entry.pr !== input.pr)
        let changed = next.length !== loaded.entries.length
        if (pending) {
          next.push(pending)
          changed = true
        }
        if (!changed) {
          cached = next
          return
        }
        try {
          await writePending(deps.marks, next)
          cached = next
          if (pendingMsg) lines.push(pendingMsg)
        } catch (error) {
          lines.push(`merge cleanups not saved: ${failureCategory(error)}`)
        }
      })
      return lines
    },

    async resume() {
      if (resuming) return []
      resuming = true
      try {
        const loaded = await mutateStore(() => readPending(deps.marks))
        if (loaded.error) return [loaded.error]
        const lines: string[] = []
        const outcomes = new Map<string, ResumeOutcome>()
        const owner = install().owner

        for (const entry of loaded.entries) {
          const now = deps.now().getTime()
          const reset = deps.graphqlReset?.() ?? 0
          if (now < entry.nextRetryAt || now < reset) {
            if (reset > entry.nextRetryAt) {
              outcomes.set(entry.pr, { kind: `update`, entry: { ...entry, nextRetryAt: reset } })
            }
            continue
          }

          let view: Awaited<ReturnType<MergeCleanupDeps[`github`][`mergeView`]>>
          try {
            view = await deps.github.mergeView(entry.pr)
          } catch (error) {
            const nextRetryAt = computeNextRetry()
            outcomes.set(entry.pr, {
              kind: `update`,
              entry: { ...entry, operation: `mergeView`, nextRetryAt },
            })
            lines.push(
              `${entry.pr} cleanup held (mergeView failed): ${messageOf(error)}; ` +
                `retry at ${new Date(nextRetryAt).toISOString()}`,
            )
            continue
          }

          if (view.state !== `MERGED` || view.headRefOid !== entry.head) {
            outcomes.set(entry.pr, { kind: `drop` })
            lines.push(
              `${entry.pr} cleanup dropped: PR is ${view.state} at ${
                view.headRefOid.slice(0, 7)
              }, ` +
                `expected MERGED at ${entry.head.slice(0, 7)}`,
            )
            continue
          }

          if (view.author?.login !== owner) {
            outcomes.set(entry.pr, { kind: `drop` })
            lines.push(`${entry.pr} cleanup dropped: PR author is outside or unreadable`)
            continue
          }

          const ordinary = await closeOutIssues(deps.github, entry.pr, entry.ordinary, stopBefore)
          lines.push(...ordinary.lines)

          let narrowedDone = true
          let narrowedFailure: CleanupFailure | null = null
          if (entry.narrowed) {
            if (stopBefore()) {
              narrowedDone = false
              narrowedFailure = {
                issue: entry.narrowed.issue,
                operation: `viewIssue`,
                error: `GitHub GraphQL rate limited`,
              }
            } else {
              const narrowed = await closeNarrowedDetailed(
                deps.github,
                entry.pr,
                entry.narrowed.issue,
                view.body ?? entry.narrowed.body,
              )
              lines.push(...narrowed.lines)
              narrowedDone = narrowed.done
              narrowedFailure = narrowed.failure
            }
          }

          if (ordinary.remaining.length === 0 && narrowedDone) {
            outcomes.set(entry.pr, { kind: `drop` })
            continue
          }
          const failure = ordinary.failure ?? narrowedFailure
          const nextRetryAt = computeNextRetry()
          outcomes.set(entry.pr, {
            kind: `update`,
            entry: {
              ...entry,
              ordinary: ordinary.remaining,
              narrowed: narrowedDone ? null : entry.narrowed,
              nextRetryAt,
              operation: failure?.operation ?? `cleanup`,
            },
          })
          lines.push(pendingLine(entry.pr, failure, nextRetryAt))
        }

        if (outcomes.size > 0) {
          await mutateStore(async () => {
            const latest = await readPending(deps.marks)
            if (latest.error) {
              lines.push(`merge cleanups not saved: ${latest.error}`)
              return
            }
            const next: PendingCleanup[] = []
            for (const item of latest.entries) {
              const outcome = outcomes.get(item.pr)
              if (!outcome) {
                next.push(item)
                continue
              }
              if (outcome.kind === `update`) next.push(outcome.entry)
            }
            try {
              await writePending(deps.marks, next)
              cached = next
            } catch (error) {
              lines.push(`merge cleanups not saved: ${failureCategory(error)}`)
            }
          })
        }
        return lines
      } finally {
        resuming = false
      }
    },
  }
}

/** Creates a {@link MergeCleanups} backed by Postgres `tick_push_marks`. */
export function hostMergeCleanups(
  sql: postgres.Sql,
  deps: Omit<MergeCleanupDeps, `marks`>,
): MergeCleanups {
  return mergeCleanups({ ...deps, marks: sqlMarks(sql) })
}
