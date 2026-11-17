/**
 * Sample mirror inputs, runs and queue rows for the queue's unit tests.
 *
 * @module
 */
import { RunMode } from "@domain/engine"
import type { Inputs, RunningRun } from "../mirror.ts"
import { type QueueItem, QueueStatus } from "../queue.ts"
import { projectOf } from "../refs.ts"

/** Inputs that stop nothing: one focus repository, spy4x/financy, with a lead limit of 1. */
export const inputs = (over: Partial<Inputs> = {}): Inputs => ({
  paused: null,
  budgetUsd: 300,
  spentMicros: 0,
  ceiling: null,
  usage: null,
  focus: [`spy4x/financy`],
  limits: new Map([[`financy`, 1]]),
  orders: new Map(),
  planInputs: new Map(),
  running: [],
  parked: [],
  claimed: [],
  taken: [],
  merging: [],
  blockedOrDone: [],
  held: new Map(),
  idleHolds: new Map(),
  endedRuns: new Map(),
  ...over,
})

/** A running lead run of spy4x/financy on no issue, in the workspace folder. */
export const running = (over: Partial<RunningRun> = {}): RunningRun => ({
  issue: null,
  project: `financy`,
  lead: true,
  mode: RunMode.Lead,
  cwd: `/home/me/sync/code`,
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
  ...over,
})
