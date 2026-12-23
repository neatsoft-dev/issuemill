/**
 * An in-memory {@link Runner}: records what it was asked and reports the states a test sets.
 *
 * @module
 */
import type { Runner, RunnerResult, UnitSpec, UnitState } from "../runner.ts"

/** The fake, with its state open to the test. */
export interface FakeRunner extends Runner {
  started: UnitSpec[]
  stopped: { id: string; wait: boolean }[]
  /** Each unit's state; an id that is not here reports a collected unit. */
  states: Map<string, UnitState | null>
  /** What the next `start` answers. */
  startResult: RunnerResult
  /** What the next `stop` answers; a failed one leaves the unit's state as it was. */
  stopResult: RunnerResult
}

/** A runner whose units are alive from `start` until `stop`. */
export function fakeRunner(): FakeRunner {
  const fake: FakeRunner = {
    started: [],
    stopped: [],
    states: new Map(),
    startResult: { success: true },
    stopResult: { success: true },
    start(spec) {
      fake.started.push(spec)
      if (fake.startResult.success) fake.states.set(spec.id, { alive: true, result: `success` })
      return Promise.resolve(fake.startResult)
    },
    stop(id, { wait }) {
      fake.stopped.push({ id, wait })
      if (fake.stopResult.success) fake.states.set(id, { alive: false, result: `success` })
      return Promise.resolve(fake.stopResult)
    },
    status(id) {
      const state = fake.states.get(id)
      return Promise.resolve(state === undefined ? { alive: false, result: `success` } : state)
    },
  }
  return fake
}
