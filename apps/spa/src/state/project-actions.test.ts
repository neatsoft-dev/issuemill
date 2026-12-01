/** A project's lead limit and "Stop all runs", against fake API answers. */
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { RealtimeRequestError } from "@spy4x/realtime"
import type { LeadLimitChange, RunningRun } from "@domain/engine"
import {
  createLeadLimit,
  type ProjectActionsDependencies,
  refusal,
  stopProjectRuns,
} from "./project-actions.ts"

describe(`A refused change's message`, () => {
  const SERVER_FAILED = `The server couldn't save this change. Try again in a minute.`

  it(`says the server failed on an internal error, not the API's generic words`, () => {
    expect(refusal(new RealtimeRequestError(`internal`, `internal error`), `fallback`)).toEqual({
      message: SERVER_FAILED,
    })
  })

  it(`says the server failed on a timeout`, () => {
    expect(refusal(new RealtimeRequestError(`timeout`, `timed out`), `fallback`)).toEqual({
      message: SERVER_FAILED,
    })
  })

  it(`keeps the API's words and the number now on a conflict`, () => {
    const cause = new RealtimeRequestError(`conflict`, `Changed elsewhere.`, { current: 5 })
    expect(refusal(cause, `fallback`)).toEqual({ message: `Changed elsewhere.`, current: 5 })
  })

  it(`keeps the API's words on any other refusal`, () => {
    const cause = new RealtimeRequestError(`forbidden`, `Only an administrator can change it.`)
    expect(refusal(cause, `fallback`)).toEqual({ message: `Only an administrator can change it.` })
  })

  it(`gives the fallback when the request never reached the API`, () => {
    expect(refusal(new TypeError(`Failed to fetch`), `fallback`)).toEqual({ message: `fallback` })
  })
})

type Put = { value: number; expected: number }

/** A promise with its resolve outside, to answer a request when the test says so. */
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => (resolve = done))
  return { promise, resolve }
}

const landed = (put: Put, running = 0): LeadLimitChange => ({
  name: `pursekin`,
  leadLimit: put.value,
  previous: put.expected,
  running,
})

/** A fake API that keeps every call and answers each from `answer`, and records what was applied. */
function fake(answer: (put: Put) => Promise<LeadLimitChange>) {
  const puts: Put[] = []
  const applied: number[] = []
  const dependencies: ProjectActionsDependencies = {
    setLeadLimit: (_project, body) => {
      puts.push(body)
      return answer(body)
    },
    stopRun: () => Promise.reject(new Error(`not used`)),
    applied: (_project, value) => applied.push(value),
  }
  return { puts, applied, limit: createLeadLimit(`pursekin`, dependencies) }
}

describe(`The lead limit`, () => {
  it(`saves a step with the limit it replaces and reports what landed`, async () => {
    const { puts, applied, limit } = fake((put) => Promise.resolve(landed(put, 2)))
    const outcome = await limit.set(4, 3)
    expect(puts).toEqual([{ value: 4, expected: 3 }])
    expect(applied).toEqual([4])
    expect(outcome).toEqual({ from: 3, to: 4, running: 2, already: false })
    expect(limit.value.value).toBeNull()
    expect(limit.message.value).toBeNull()
  })

  it(`shows the new number while it is being saved`, async () => {
    const answer = deferred<LeadLimitChange>()
    const { limit } = fake(() => answer.promise)
    const done = limit.set(4, 3)
    expect(limit.value.value).toBe(4)
    answer.resolve(landed({ value: 4, expected: 3 }))
    await done
    expect(limit.value.value).toBeNull()
  })

  it(`sends rapid clicks one after another, each expecting the limit the last one set`, async () => {
    const answers: ReturnType<typeof deferred<LeadLimitChange>>[] = []
    const { puts, limit } = fake(() => {
      answers.push(deferred())
      return answers.at(-1)!.promise
    })
    const first = limit.set(4, 3)
    // Two more clicks while the first save is on its way: only the number shown moves.
    expect(await limit.set(5, 3)).toBeNull()
    expect(await limit.set(6, 3)).toBeNull()
    expect(puts).toEqual([{ value: 4, expected: 3 }])
    expect(limit.value.value).toBe(6)
    answers[0].resolve(landed({ value: 4, expected: 3 }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(puts).toEqual([{ value: 4, expected: 3 }, { value: 6, expected: 4 }])
    answers[1].resolve(landed({ value: 6, expected: 4 }, 1))
    expect(await first).toEqual({ from: 3, to: 6, running: 1, already: false })
  })

  it(`shows the limit now and the API's words on a conflict`, async () => {
    const { applied, limit } = fake(() =>
      Promise.reject(
        new RealtimeRequestError(
          `conflict`,
          `The lead limit changed to 5 elsewhere.`,
          { code: `LEAD_LIMIT_CHANGED`, current: 5 },
          { reason: `LEAD_LIMIT_CHANGED` },
        ),
      )
    )
    expect(await limit.set(4, 3)).toBeNull()
    expect(applied).toEqual([5])
    expect(limit.message.value).toBe(`The lead limit changed to 5 elsewhere.`)
    expect(limit.value.value).toBeNull()
  })

  it(`puts the old limit back with the API's words on any other refusal`, async () => {
    const { applied, limit } = fake(() =>
      Promise.reject(
        new RealtimeRequestError(
          `bad_request`,
          `The lead limit is a whole number from 0 to 10.`,
          { code: `LEAD_LIMIT_INVALID`, current: 5 },
          { reason: `LEAD_LIMIT_INVALID` },
        ),
      )
    )
    expect(await limit.set(11, 3)).toBeNull()
    expect(applied).toEqual([])
    expect(limit.message.value).toBe(`The lead limit is a whole number from 0 to 10.`)
    expect(limit.value.value).toBeNull()
  })

  it(`says the server failed, not the API's generic words, when the save hit a server fault`, async () => {
    const { applied, limit } = fake(() =>
      Promise.reject(new RealtimeRequestError(`internal`, `internal error`))
    )
    expect(await limit.set(4, 3)).toBeNull()
    expect(applied).toEqual([])
    expect(limit.message.value).toBe(
      `The server couldn't save this change. Try again in a minute.`,
    )
    expect(limit.value.value).toBeNull()
  })

  it(`says the change failed when the request never reached the API`, async () => {
    const { limit } = fake(() => Promise.reject(new TypeError(`Failed to fetch`)))
    expect(await limit.set(4, 3)).toBeNull()
    expect(limit.message.value).toBe(
      `Couldn't change the lead limit. Check your connection, then try again.`,
    )
    expect(limit.value.value).toBeNull()
  })

  it(`undoes with the numbers swapped`, async () => {
    const { puts, limit } = fake((put) => Promise.resolve(landed(put)))
    const outcome = (await limit.set(4, 3))!
    expect(await limit.set(outcome.from, outcome.to)).toEqual({
      from: 4,
      to: 3,
      running: 0,
      already: false,
    })
    expect(puts).toEqual([{ value: 4, expected: 3 }, { value: 3, expected: 4 }])
  })

  it(`reports nothing when the clicks came back to where they started`, async () => {
    const answer = deferred<LeadLimitChange>()
    const { puts, limit } = fake((put) =>
      put.value === 4 ? answer.promise : Promise.resolve(landed(put))
    )
    const first = limit.set(4, 3)
    void limit.set(3, 3)
    answer.resolve(landed({ value: 4, expected: 3 }))
    // The page shows 3 again, so the 4 that landed is set back to 3.
    expect(await first).toBeNull()
    expect(puts).toEqual([{ value: 4, expected: 3 }, { value: 3, expected: 4 }])
  })

  it(`says the limit was that number already when another tab had set it`, async () => {
    const { limit } = fake((put) =>
      Promise.resolve({ name: `pursekin`, leadLimit: put.value, previous: put.value, running: 0 })
    )
    expect(await limit.set(5, 3)).toEqual({ from: 3, to: 5, running: 0, already: true })
  })

  it(`saves a click on another project's page during a save there, to that project only`, async () => {
    const answers: ReturnType<typeof deferred<LeadLimitChange>>[] = []
    const puts: { project: string; body: Put }[] = []
    const dependencies: ProjectActionsDependencies = {
      setLeadLimit: (project, body) => {
        puts.push({ project, body })
        answers.push(deferred())
        return answers.at(-1)!.promise
      },
      stopRun: () => Promise.reject(new Error(`not used`)),
      applied: () => {},
    }
    // Alpha's page starts a save, then closes; beta's page opens and takes a click.
    const alpha = createLeadLimit(`alpha`, dependencies)
    const alphaDone = alpha.set(2, 1)
    alpha.dispose()
    const beta = createLeadLimit(`beta`, dependencies)
    const betaDone = beta.set(7, 0)
    expect(puts).toEqual([
      { project: `alpha`, body: { value: 2, expected: 1 } },
      { project: `beta`, body: { value: 7, expected: 0 } },
    ])
    answers[0].resolve(landed({ value: 2, expected: 1 }))
    answers[1].resolve(landed({ value: 7, expected: 0 }))
    // Alpha's late answer raises nothing on beta's page; beta reports its own change.
    expect(await alphaDone).toBeNull()
    expect(await betaDone).toEqual({ from: 0, to: 7, running: 0, already: false })
    expect(puts.length).toBe(2)
  })
})

const run = (id: string, project: string): RunningRun => ({
  id,
  name: `lead`,
  project,
  mode: 3,
  title: null,
  parent: null,
  parentIssue: null,
  issue: null,
  status: `running`,
  startedAt: `2026-11-12T10:00:00.000Z`,
  endedAt: null,
  costMicros: 0,
  reviewRounds: null,
  ciWaitSec: null,
  note: null,
})

/** A fake `engine.run.stop` that answers each run id from `answers`, and keeps the ids it was sent. */
function stops(answers: Record<string, unknown>) {
  const sent: { id: string; now: boolean }[] = []
  return {
    sent,
    stopRun: (id: string, body: { now: boolean }) => {
      sent.push({ id, ...body })
      const answer = answers[id]
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)
    },
  }
}

const accepted = {
  id: `a`,
  stop: { askedAt: `2026-11-12T10:00:00.000Z`, deadline: null, now: false },
}

describe(`Stop all runs`, () => {
  it(`asks only this project's runs to wrap up and stop`, async () => {
    const api = stops({ a: accepted, b: accepted, c: accepted })
    const result = await stopProjectRuns(
      `pursekin`,
      [run(`a`, `pursekin`), run(`b`, `ringmaster`), run(`c`, `pursekin`)],
      api,
    )
    expect(api.sent).toEqual([{ id: `a`, now: false }, { id: `c`, now: false }])
    expect(result).toEqual({ asked: 2, ended: 0, failed: [] })
  })

  it(`sends nothing when no run of this project is going`, async () => {
    const api = stops({})
    expect(await stopProjectRuns(`pursekin`, [run(`b`, `ringmaster`)], api)).toEqual({
      asked: 0,
      ended: 0,
      failed: [],
    })
    expect(api.sent).toEqual([])
  })

  it(`stops a single run`, async () => {
    const api = stops({ a: accepted })
    expect(await stopProjectRuns(`pursekin`, [run(`a`, `pursekin`)], api)).toEqual({
      asked: 1,
      ended: 0,
      failed: [],
    })
  })

  it(`counts runs that had ended and keeps going past the ones that failed`, async () => {
    const api = stops({
      a: accepted,
      b: new RealtimeRequestError(`conflict`, `Ended.`, undefined, { reason: `RUN_ENDED` }),
      // An unknown run is refused without a reason, as the run's page read is.
      c: new RealtimeRequestError(`not_found`, `No such run`, { code: `RUN_NOT_FOUND` }),
      d: new TypeError(`Failed to fetch`),
    })
    const result = await stopProjectRuns(
      `pursekin`,
      [run(`a`, `pursekin`), run(`b`, `pursekin`), run(`c`, `pursekin`), run(`d`, `pursekin`)],
      api,
    )
    expect(api.sent.map((s) => s.id)).toEqual([`a`, `b`, `c`, `d`])
    expect(result).toEqual({ asked: 1, ended: 1, failed: [`No such run`, `Failed to fetch`] })
  })
})
