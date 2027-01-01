/** A project's daily review switch on its page, against fake API answers. */
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { RealtimeRequestError } from "@spy4x/realtime"
import type { ProjectReviewChange } from "@domain/engine"
import { createProjectReview, type ProjectReviewDependencies } from "./project-review.ts"

/** A fake API that keeps every call and answers each from `answer`, and records what was applied. */
function fake(answer: (on: boolean) => Promise<ProjectReviewChange>) {
  const sent: boolean[] = []
  const applied: boolean[] = []
  const dependencies: ProjectReviewDependencies = {
    setReview: (_project, on) => {
      sent.push(on)
      return answer(on)
    },
    applied: (_project, on) => applied.push(on),
  }
  return { sent, applied, review: createProjectReview(`shop`, dependencies, `failed`) }
}

/** A promise and the function that settles it, for a change still on its way. */
function later() {
  let resolve!: (change: ProjectReviewChange) => void
  let reject!: (cause: unknown) => void
  const promise = new Promise<ProjectReviewChange>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

const refusal = (words: string) =>
  new RealtimeRequestError(`bad_request`, words, { code: `REVIEW_REFUSED` })

describe(`The daily review switch`, () => {
  it(`is pending while a change is on its way, then applies and reports what landed`, async () => {
    const answer = later()
    const { sent, applied, review } = fake(() => answer.promise)
    const outcome = review.set(true)
    expect(review.pending.value).toBe(true)
    answer.resolve({ name: `shop`, on: true, previous: false })
    expect(await outcome).toEqual({ name: `shop`, on: true, previous: false })
    expect(sent).toEqual([true])
    expect(applied).toEqual([true])
    expect(review.pending.value).toBe(false)
    expect(review.message.value).toBeNull()
  })

  it(`shows the API's words when it refuses the change`, async () => {
    const { applied, review } = fake(() => Promise.reject(refusal(`Nothing was saved.`)))
    expect(await review.set(true)).toBeNull()
    expect(review.message.value).toBe(`Nothing was saved.`)
    expect(review.pending.value).toBe(false)
    expect(applied).toEqual([])
  })

  it(`words a server fault as every setting does`, async () => {
    for (const code of [`internal`, `timeout`] as const) {
      const { review } = fake(() =>
        Promise.reject(new RealtimeRequestError(code, `internal error`))
      )
      expect(await review.set(true)).toBeNull()
      expect(review.message.value).toBe(
        `The server couldn't save this change. Try again in a minute.`,
      )
    }
  })

  it(`says the change failed when the refusal has no words`, async () => {
    for (const cause of [new Error(`socket closed`), refusal(``)]) {
      const { review } = fake(() => Promise.reject(cause))
      expect(await review.set(false)).toBeNull()
      expect(review.message.value).toBe(`failed`)
    }
  })

  it(`clears an earlier refusal when the next change is sent`, async () => {
    let refuse = true
    const { review } = fake((on) =>
      refuse
        ? Promise.reject(refusal(`Nothing was saved.`))
        : Promise.resolve({ name: `shop`, on, previous: !on })
    )
    await review.set(true)
    refuse = false
    const outcome = review.set(true)
    expect(review.message.value).toBeNull()
    await outcome
  })

  it(`refuses a second press while the first change is on its way`, async () => {
    const answer = later()
    const { sent, review } = fake(() => answer.promise)
    const first = review.set(true)
    const second = review.set(false)
    answer.resolve({ name: `shop`, on: true, previous: false })
    expect(await second).toBeNull()
    await first
    expect(sent).toEqual([true])
  })

  it(`reports nothing once the page is closed, whether the change lands or is refused`, async () => {
    const landing = later()
    const landed = fake(() => landing.promise)
    const first = landed.review.set(true)
    landed.review.dispose()
    landing.resolve({ name: `shop`, on: true, previous: false })
    expect(await first).toBeNull()

    const refusing = later()
    const refused = fake(() => refusing.promise)
    const second = refused.review.set(true)
    refused.review.dispose()
    refusing.reject(refusal(`Nothing was saved.`))
    expect(await second).toBeNull()
    expect(refused.review.message.value).toBeNull()
  })
})
