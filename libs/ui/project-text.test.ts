/** The words a project's page builds from numbers: the queue's order and the two toasts. */
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { EngineQueueItem } from "@domain/engine"
import { leadLimitNote, queueOrder, stopAllMessage } from "./project-text.ts"

const item = (issue: string, status: string): EngineQueueItem => ({
  issue,
  title: issue,
  status,
  reason: null,
  attempts: 0,
  prs: [],
  waitsOn: [],
  blockers: [],
})

describe(`queueOrder`, () => {
  it(`puts blocked items first and keeps the API's order within each group`, () => {
    const order = queueOrder([
      item(`a#1`, `queued`),
      item(`a#2`, `blocked`),
      item(`a#3`, `waiting`),
      item(`a#4`, `blocked`),
    ])
    expect(order.map((i) => i.issue)).toEqual([`a#2`, `a#4`, `a#1`, `a#3`])
  })
})

describe(`leadLimitNote`, () => {
  it(`says runs already going finish when the limit drops below them`, () => {
    expect(leadLimitNote({ from: 3, to: 1, running: 2 }, `$200`)).toBe(
      `Runs already going finish. No new one starts until fewer than 1 run.`,
    )
    expect(leadLimitNote({ from: 3, to: 0, running: 1 }, `$200`)).toBe(
      `Runs already going finish. No new one starts while the limit is 0.`,
    )
  })

  it(`says nothing more when the lowered limit still covers what runs`, () => {
    expect(leadLimitNote({ from: 3, to: 2, running: 2 }, `$200`)).toBe(``)
  })

  it(`reminds of the daily budget, in the API's figure, when the limit rises`, () => {
    expect(leadLimitNote({ from: 2, to: 3, running: 0 }, `$150`)).toBe(
      `The $150 daily budget still applies.`,
    )
  })

  it(`says nothing more when the limit did not move`, () => {
    expect(leadLimitNote({ from: 2, to: 2, running: 5 }, `$200`)).toBe(``)
  })
})

describe(`stopAllMessage`, () => {
  it(`counts the runs asked to stop`, () => {
    expect(stopAllMessage({ asked: 1, ended: 0, failed: [] })).toEqual({
      tone: `success`,
      text: `Asked 1 run to wrap up and stop.`,
    })
    expect(stopAllMessage({ asked: 3, ended: 1, failed: [] })).toEqual({
      tone: `success`,
      text: `Asked 3 runs to wrap up and stop.`,
    })
  })

  it(`says nothing was stopped when every run had already ended`, () => {
    expect(stopAllMessage({ asked: 0, ended: 2, failed: [] })).toEqual({
      tone: `success`,
      text: `Every run had already ended. Nothing was stopped.`,
    })
  })

  it(`names how many failed and why, what still happened, and how to try again`, () => {
    expect(stopAllMessage({ asked: 2, ended: 0, failed: [`No such run`] })).toEqual({
      tone: `error`,
      text:
        `Couldn't stop 1 of 3 runs: No such run. 2 runs were asked to wrap up and stop. That run keeps going. To try again, open More actions and choose Stop all runs.`,
    })
    expect(stopAllMessage({ asked: 0, ended: 0, failed: [`Server down.`, `Gone`] })).toEqual({
      tone: `error`,
      text:
        `Couldn't stop 2 of 2 runs: Server down. Those runs keep going. To try again, open More actions and choose Stop all runs.`,
    })
  })
})
