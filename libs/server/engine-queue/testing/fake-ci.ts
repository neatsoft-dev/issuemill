/**
 * A fake Woodpecker and a fake red-head memory for merge on green's red pipelines: answers from
 * maps, and every call recorded, so a test never reaches the CI server or the database.
 *
 * @module
 */
import type { FollowUpCause } from "@domain/engine"
import { install } from "@server/engine-settings/+lib.ts"
import type { CiPipelines, Pipeline, PipelineRef } from "../ci-flake.ts"
import {
  type LeadRoom,
  leadRoom,
  type LeadStart,
  LeadState,
  RedAct,
  type RedHeads,
  type Restarts,
  type RoomState,
  type Tally,
} from "../merge-green.ts"
import type { BriefItem } from "../starter.ts"
import { inputs } from "./inputs.ts"

/** A pipeline address on the installation's Woodpecker server, for a check's `targetUrl`. */
export const pipelineUrl = (number: number, id = 3) =>
  `${install().woodpeckerUrl}/repos/${id}/pipeline/${number}`

/** A pipeline with one workflow whose steps are `steps`, each `[name, state, id?, type?]`. */
export function pipelineOf(
  steps: readonly [string, string, number?, string?][],
  status = `failure`,
): Pipeline {
  const children = steps.map(([name, state, id, type]) => ({
    name,
    state,
    ...(id === undefined ? {} : { id }),
    ...(type === undefined ? {} : { type }),
  }))
  return { status, workflows: [{ name: `ci`, state: status, children }] }
}

/** A Woodpecker that answers from maps and records each log read and restart. */
export interface FakeCi extends CiPipelines {
  /** Pipelines by `id/number`; a missing one cannot be read. */
  pipelines: Map<string, Pipeline>
  /** Step logs by `id/number/step`; a missing one cannot be read. */
  logs: Map<string, string[]>
  /** Pipelines, `id/number`, whose restart Woodpecker refuses. */
  refused: Set<string>
  /** Every pipeline read, `id/number`. */
  reads: string[]
  /** Every log read, `id/number/step`. */
  logReads: string[]
  /** Every restart asked for, `id/number`. */
  restarts: string[]
}

const key = ({ id, number }: PipelineRef) => `${id}/${number}`

/** An empty fake Woodpecker. */
export function fakeCi(): FakeCi {
  const fake: FakeCi = {
    pipelines: new Map(),
    logs: new Map(),
    refused: new Set(),
    reads: [],
    logReads: [],
    restarts: [],
    activeFull: () => Promise.resolve(false as const),
    cancelRedundantPipelines: () => Promise.resolve([]),
    hasPush: () => Promise.resolve(false),
    pipeline: (ref) => {
      fake.reads.push(key(ref))
      return Promise.resolve(fake.pipelines.get(key(ref)) ?? null)
    },
    stepLog: (ref, step) => {
      fake.logReads.push(`${key(ref)}/${step}`)
      return Promise.resolve(fake.logs.get(`${key(ref)}/${step}`) ?? null)
    },
    restart: (ref) => {
      fake.restarts.push(key(ref))
      return Promise.resolve(!fake.refused.has(key(ref)))
    },
  }
  return fake
}

/**
 * An in-memory {@link RedHeads} that mirrors the one `ci_red_heads` table: `rows` holds each row
 * under `pr@head:act`, with its count and the time `now()` it was first written. A tally makes
 * the row that `has` sees and that stops a later `claim`. A test sets `ended` when the lead run
 * since the lead row ended; a `claim` of a lead row that gives it back once makes it false again.
 * A test sets `lost` when the record is old and has no run row, so its run never began.
 * `ends` holds whether each restarted `pr@head` first ended green.
 */
export function fakeRedHeads(
  now: () => Date = () => ROOM_NOW,
): RedHeads & {
  rows: Map<string, Tally>
  ends: Map<string, boolean>
  ended: boolean
  lost: boolean
} {
  const rows = new Map<string, Tally>()
  const ends = new Map<string, boolean>()
  const batches = new Map<string, Restarts | null>()
  const of = (pr: string, head: string, act: RedAct) => `${pr}@${head}:${act}`
  return {
    rows,
    ends,
    ended: false,
    lost: false,
    lead(pr, head, _item, act = RedAct.Lead) {
      if (this.lost || !rows.has(of(pr, head, act))) return Promise.resolve(LeadState.None)
      return Promise.resolve(this.ended ? LeadState.Ended : LeadState.Live)
    },
    tally(pr, head, act) {
      const key = of(pr, head, act)
      const was = rows.get(key)
      const next = was ? { ...was, count: was.count + 1 } : { count: 1, since: now() }
      rows.set(key, next)
      return Promise.resolve(next)
    },
    claim(pr, head, act, _item, batch) {
      const key = of(pr, head, act)
      const retaken = of(pr, head, RedAct.Retaken)
      if (act === RedAct.Lead && this.ended && rows.has(key) && !rows.has(retaken)) {
        rows.delete(key)
        rows.set(retaken, { count: 1, since: now() })
        this.ended = false
      }
      if (act === RedAct.Lead && this.lost) {
        rows.delete(key)
        this.lost = false
      }
      if (rows.has(key)) return Promise.resolve(false)
      rows.set(key, { count: 1, since: now() })
      if (act === RedAct.Restarted) batches.set(key, batch ?? null)
      return Promise.resolve(true)
    },
    restarts(pr, head) {
      if (ends.has(`${pr}@${head}`)) return Promise.resolve({})
      return Promise.resolve(batches.get(of(pr, head, RedAct.Restarted)))
    },
    restartRecord(pr, head) {
      const key = of(pr, head, RedAct.Restarted)
      const row = rows.get(key)
      if (!row) return Promise.resolve(null)
      return Promise.resolve({
        restarts: batches.get(key) ?? null,
        at: row.since,
        ended: ends.has(`${pr}@${head}`),
      })
    },
    advance(pr, head, pipeline, state) {
      const key = of(pr, head, RedAct.Restarted)
      const batch = batches.get(key)
      const before = state === `sending` ? `pending` : `sending`
      if (batch?.[pipeline] !== before || ends.has(`${pr}@${head}`)) return Promise.resolve(false)
      batches.set(key, { ...batch, [pipeline]: state })
      if (state === `refused`) {
        rows.set(of(pr, head, RedAct.Refused), { count: 1, since: now() })
      }
      return Promise.resolve(true)
    },
    release(pr, head, act) {
      rows.delete(of(pr, head, act))
      return Promise.resolve()
    },
    has: (pr, head, act) => Promise.resolve(rows.has(of(pr, head, act))),
    recordEnd(pr, head, green) {
      const key = `${pr}@${head}`
      if (rows.has(of(pr, head, RedAct.Restarted)) && !ends.has(key)) ends.set(key, green)
      return Promise.resolve()
    },
  }
}

/**
 * The lead room of a pass that stops nothing, with a lead limit of `limit` and no running run;
 * `over` changes any part.
 */
export function roomOf(limit = 9, over: Partial<RoomState> = {}): LeadRoom {
  return leadRoom({
    stop: null,
    items: [],
    inputs: inputs({ limits: new Map([[`rostok`, limit]]) }),
    started: [],
    overlap: () => Promise.resolve(null),
    ...over,
  })
}

/** When the tests' passes run. */
export const ROOM_NOW = new Date(`2026-11-12T05:00:00.000Z`)

/** A lead starter that records each item and its cause, and answers `answer`. */
export function fakeLeads(answer: LeadStart = { line: `started a lead run`, notStarted: false }) {
  const started: BriefItem[] = []
  const causes: FollowUpCause[] = []
  return {
    started,
    causes,
    startLead: (item: BriefItem, cause: FollowUpCause) => {
      started.push(item)
      causes.push(cause)
      return Promise.resolve(answer)
    },
  }
}
