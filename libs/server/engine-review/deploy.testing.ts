import { expect } from "@std/expect"
import { FakeTime } from "@std/testing/time"
import type { FileSystemPort } from "@spy4x/platform/server/ports"
import { deployRefusalAt } from "@server/engine-queue/+lib.ts"
import type { CommandAnswer, ReviewDeps } from "./review.ts"

const MIN = 60_000

/** Start a deployment during preparation and let the test change eligibility before it clears. */
export function deployBeforeLaunch(deps: Pick<ReviewDeps, `deployRefusal`>, work: unknown[]) {
  const clears = Date.now() + MIN
  deps.deployRefusal = (onRunning) => {
    if (!work.length || Date.now() >= clears) return Promise.resolve(null)
    onRunning()
    return Promise.resolve(`deploying`)
  }
}

/** Run both scheduled jobs against the marker reader, with one eligible checkout each. */
export function reviewDeployTests(
  job: string,
  setup: () => {
    deps: Pick<ReviewDeps, `oldEngineState` | `deployRefusal` | `ownPause`>
    run(): Promise<CommandAnswer>
    starts: unknown[]
    work: unknown[]
  },
) {
  Deno.test(`${job} review starts immediately with a missing or stale marker`, async () => {
    using time = new FakeTime()
    for (const marker of [null, JSON.stringify({ since: Date.now() - 135 * MIN })]) {
      const { deps, run, starts } = setup()
      const fs = {
        readText: (path: string) => Promise.resolve(path === `/deploying` ? marker : null),
      } as FileSystemPort
      deps.deployRefusal = (onRunning) =>
        deployRefusalAt(fs, `/deploying`, Date.now(), () => {}, onRunning)
      const result = run()
      await time.tickAsync(0)
      expect(starts).toHaveLength(1)
      expect((await result).code).toBe(0)
    }
  })

  const outcomes = [`clear`, `held`, `unreadable`, `old engine`, `paused`, `still deploying`]
  const cases = outcomes.flatMap((after) => [
    { launch: false, after },
    { launch: true, after },
  ])
  for (const { launch, after } of cases) {
    const phase = launch ? `before launch (#2732)` : `(#2293)`
    Deno.test(`${job} review waits out a deploy ${phase}, then checks again: ${after}`, async () => {
      using time = new FakeTime()
      const { deps, run, starts, work } = setup()
      let running = true
      const fs = {
        readText(path: string) {
          if (launch && !work.length && Date.now() >= cleared) return Promise.resolve(null)
          if (running) return Promise.resolve(JSON.stringify({ since: Date.now() }))
          if (after === `unreadable`) throw new Error(`permission denied`)
          return Promise.resolve(
            after === `held` && path.endsWith(`/deploy-held`) ? `migration failed` : null,
          )
        },
      } as FileSystemPort
      deps.deployRefusal = (onRunning) =>
        deployRefusalAt(fs, `/deploying`, Date.now(), () => {}, onRunning)
      // At launch a second deploy starts during preparation after one minute spent waiting.
      const cleared = Date.now() + MIN
      let finished = false
      const result = run().finally(() => finished = true)
      await time.tickAsync(MIN - 1)
      expect(work).toEqual([])
      if (launch) {
        await time.tickAsync(1)
        await time.tickAsync(MIN - 1)
        expect(work.length).toBeGreaterThan(0)
        expect(starts).toEqual([])
      }
      expect(finished).toBe(false)
      running = after === `still deploying`
      if (after === `old engine`) deps.oldEngineState = () => Promise.resolve(`active`)
      if (after === `paused`) deps.ownPause = () => Promise.resolve(`owner`)
      if (running) {
        for (let minute = launch ? 2 : 1; minute < 135; minute++) await time.tickAsync(MIN)
        expect(finished).toBe(false)
      }
      await time.tickAsync(1)
      await time.tickAsync(0)
      expect(finished).toBe(true)
      expect((await result).code).toBe(0)
      expect(starts).toHaveLength(after === `clear` ? 1 : 0)
      if (!launch && after !== `clear`) expect(work).toEqual([])
    })
  }
}
