/**
 * Sample mirror inputs, runs and queue rows for the queue's unit tests.
 *
 * @module
 */
import { RunMode } from "@domain/engine"
import type { LoadSignals } from "../load-hold.ts"
import type { Inputs, RunningRun } from "../mirror.ts"
import { type QueueItem, QueueStatus } from "../queue.ts"
import { projectOf } from "../refs.ts"
import type { PassFacts } from "../starter.ts"
import type { ConditionReads } from "../wakes.ts"

/** A pass with no load line and no open lessons, for a lead brief. */
export const NO_FACTS: PassFacts = { load: null, lessons: `None yet.` }

/** Inputs that stop nothing: one focus repository, acme/shop, with a lead limit of 1. */
export const inputs = (over: Partial<Inputs> = {}): Inputs => ({
  paused: null,
  ceiling: null,
  focus: [`acme/shop`],
  focusToday: [],
  limits: new Map([[`shop`, 1]]),
  orders: new Map(),
  planInputs: new Map(),
  running: [],
  parked: [],
  claimed: [],
  taken: [],
  merging: [],
  releasing: [],
  watching: [],
  waitingMerges: [],
  blockedOrDone: [],
  held: new Map(),
  idleHolds: new Map(),
  stops: new Map(),
  accounts: new Map(),
  repoAccounts: new Map(),
  accountHolds: new Map(),
  groupHolds: new Map(),
  endedRuns: new Map(),
  loadLimits: { pressure: 40, ci: 4, pressureOther: 20, ciOther: 2, finishCap: 2 },
  finishing: 0,
  handoffs: new Map(),
  mergeAfter: [],
  mergeStopped: [],
  redMains: [],
  pendingMerges: [],
  releases: [],
  releaseChain: [],
  ...over,
})

/** Load signals with these readings; by default a machine with no load. */
export const signals = (
  pressure: number | null = 0,
  ciPending: number | null = 0,
): LoadSignals => ({
  pressure: () => Promise.resolve(pressure),
  ciPending: () => Promise.resolve(ciPending),
})

/**
 * Condition reads with nothing published and every pipeline and pipelines hold unreadable, unless
 * `over` says so. Without a `jsrMet` in `over`, a wait is met by its own version alone, when
 * `jsrPublished` shows it.
 */
export const conditions = (over: Partial<ConditionReads> = {}): ConditionReads => {
  const published = over.jsrPublished ?? (() => Promise.resolve(false))
  return {
    jsrPublished: published,
    jsrMet: async (ref) => await published(ref) ? ref : null,
    pipelineStatus: () => Promise.resolve(null),
    pipelinesMet: () => Promise.resolve(null),
    ...over,
  }
}

/** A running lead run of acme/shop on no issue, in the workspace folder. */
export const running = (over: Partial<RunningRun> = {}): RunningRun => ({
  issue: null,
  project: `shop`,
  lead: true,
  mode: RunMode.Lead,
  cwd: `/home/u/sync/code`,
  ...over,
})

/** A queued `backlog` row of `ref` at rank 1, never written. */
export const item = (ref: string, over: Partial<QueueItem> = {}): QueueItem => ({
  id: ref,
  issue: ref,
  project: projectOf(ref),
  title: ref,
  source: `backlog`,
  rank: 1,
  status: QueueStatus.Queued,
  reason: null,
  waitsOn: [],
  exclusive: false,
  updatedAt: null,
  handoff: null,
  attempts: 0,
  merges: null,
  runId: null,
  ...over,
})
