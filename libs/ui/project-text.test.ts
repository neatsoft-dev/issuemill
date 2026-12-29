/** The words a project's page builds from numbers: the queue's order and the two toasts. */
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { EngineQueueItem } from "@domain/engine"
import { ENGLISH, PSEUDO } from "./shell/i18n-testing.ts"
import { leadLimitNote, queueOrder, stopAllMessage } from "./project-text.ts"

const item = (issue: string, status: string): EngineQueueItem => ({
  issue,
  title: issue,
  status,
  source: `backlog`,
  reason: null,
  skipped: null,
  attempts: 0,
  prs: [],
  waitsOn: [],
  blockers: [],
})

/** The plain English words of `text` outside the pseudo-language's `⟦ ⟧` marks. */
function englishWords(text: string): string[] {
  let rest = text
  for (let before = ``; before !== rest;) {
    before = rest
    rest = rest.replaceAll(/⟦[^⟦⟧]*⟧/g, ``)
  }
  return rest.match(/(?<!\p{L})[A-Za-z]{2,}(?!\p{L})/gu) ?? []
}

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
    expect(leadLimitNote({ from: 3, to: 1, running: 2 }, ENGLISH)).toBe(
      `Runs already going finish. No new one starts until fewer than 1 run.`,
    )
    expect(leadLimitNote({ from: 5, to: 2, running: 4 }, ENGLISH)).toBe(
      `Runs already going finish. No new one starts until fewer than 2 runs.`,
    )
  })

  it(`reminds that shared limits still apply when the project cap is removed`, () => {
    expect(leadLimitNote({ from: 3, to: 0, running: 1 }, ENGLISH)).toBe(
      `Shared limits still apply.`,
    )
  })

  it(`treats a cap set from unlimited as a reduction`, () => {
    expect(leadLimitNote({ from: 0, to: 1, running: 2 }, ENGLISH)).toBe(
      `Runs already going finish. No new one starts until fewer than 1 run.`,
    )
  })

  it(`says nothing more when the lowered limit still covers what runs`, () => {
    expect(leadLimitNote({ from: 3, to: 2, running: 2 }, ENGLISH)).toBe(``)
  })

  it(`reminds of the group's daily limit when the limit rises`, () => {
    expect(leadLimitNote({ from: 2, to: 3, running: 0 }, ENGLISH)).toBe(
      `Its group's daily limit still applies.`,
    )
  })

  it(`says nothing more when the limit did not move`, () => {
    expect(leadLimitNote({ from: 2, to: 2, running: 5 }, ENGLISH)).toBe(``)
  })
})

describe(`stopAllMessage`, () => {
  it(`counts the runs asked to stop, one and many`, () => {
    expect(stopAllMessage({ asked: 1, ended: 0, failed: [] }, ENGLISH)).toEqual({
      tone: `success`,
      text: `Asked 1 run to wrap up and stop.`,
    })
    expect(stopAllMessage({ asked: 3, ended: 1, failed: [] }, ENGLISH)).toEqual({
      tone: `success`,
      text: `Asked 3 runs to wrap up and stop.`,
    })
  })

  it(`says nothing was stopped when every run had already ended`, () => {
    expect(stopAllMessage({ asked: 0, ended: 2, failed: [] }, ENGLISH)).toEqual({
      tone: `success`,
      text: `Every run had already ended. Nothing was stopped.`,
    })
  })

  it(`names one failure and why, the runs still asked, and how to try again`, () => {
    expect(stopAllMessage({ asked: 1, ended: 0, failed: [`No such run`] }, ENGLISH)).toEqual({
      tone: `error`,
      text:
        `Couldn't stop 1 of 2 runs: No such run. 1 run was asked to wrap up and stop. That run keeps going. To try again, open More actions and choose Stop all runs.`,
    })
    expect(stopAllMessage({ asked: 2, ended: 0, failed: [`No such run`] }, ENGLISH)).toEqual({
      tone: `error`,
      text:
        `Couldn't stop 1 of 3 runs: No such run. 2 runs were asked to wrap up and stop. That run keeps going. To try again, open More actions and choose Stop all runs.`,
    })
  })

  it(`names many failures with the API's first reason, kept with its own full stop`, () => {
    expect(stopAllMessage({ asked: 0, ended: 0, failed: [`Server down.`, `Gone`] }, ENGLISH))
      .toEqual({
        tone: `error`,
        text:
          `Couldn't stop 2 of 2 runs: Server down. Those runs keep going. To try again, open More actions and choose Stop all runs.`,
      })
  })

  it(`shows no English word outside the catalog in either toast`, () => {
    const texts = [
      leadLimitNote({ from: 3, to: 1, running: 2 }, PSEUDO),
      leadLimitNote({ from: 3, to: 0, running: 1 }, PSEUDO),
      leadLimitNote({ from: 2, to: 3, running: 0 }, PSEUDO),
      stopAllMessage({ asked: 1, ended: 0, failed: [] }, PSEUDO).text,
      stopAllMessage({ asked: 0, ended: 2, failed: [] }, PSEUDO).text,
      stopAllMessage({ asked: 2, ended: 1, failed: [`x`, `y`] }, PSEUDO).text,
    ]
    for (const text of texts) expect(text).toMatch(/⟦/)
    expect(texts.flatMap(englishWords)).toEqual([])
  })
})
