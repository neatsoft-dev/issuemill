import { expect } from "@std/expect"
import { afterEach, beforeEach, describe, it } from "@std/testing/bdd"
import { stub } from "@std/testing/mock"
import { localReads } from "../modules.ts"
import { needsYouStore } from "./engine-overview.ts"
import { engineReads } from "./engine-reads.ts"
import { engineRunsStore } from "./engine-runs.ts"

/** The reads sent and not yet ended, in order; `name` says whose store sent each. */
let reads: (PromiseWithResolvers<void> & { name: string })[] = []
let cleanup: DisposableStack

const sent = () => reads.map((read) => read.name)
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/** Ends the read at `index` as the server's answer would, or as a failure. */
async function end(index: number, failure?: Error): Promise<void> {
  if (failure) reads[index].reject(failure)
  else reads[index].resolve()
  await settle()
}

/** Shows or hides the tab, as far as `document.visibilityState` says. */
function tab(visibilityState: "visible" | "hidden"): void {
  Object.assign(globalThis, { document: { visibilityState } })
}

beforeEach(() => {
  reads = []
  cleanup = new DisposableStack()
  cleanup.use(stub(localReads, "through", () => Promise.reject(new Error("offline"))))
  const slow = [["needsYou", needsYouStore], ["runs", engineRunsStore]] as const
  for (const [name, store] of slow) {
    cleanup.use(stub(store, "refresh", () => {
      const read = { ...Promise.withResolvers<void>(), name }
      reads.push(read)
      return read.promise
    }))
  }
})

afterEach(async () => {
  tab("visible")
  // A read left running would hold the next test's reads back.
  for (let index = 0; index < reads.length; index++) await end(index)
  engineReads.reset()
  cleanup.dispose()
  delete (globalThis as { document?: unknown }).document
})

describe("the engine reads", () => {
  it("shares one more read among everyone who asks while a read runs", async () => {
    cleanup.defer(needsYouStore.open())
    const answered: string[] = []
    void engineReads.refresh().then(() => answered.push("first"))
    void engineReads.refresh().then(() => answered.push("second"))
    void engineReads.refresh().then(() => answered.push("third"))
    expect(sent()).toEqual(["needsYou"])

    await end(0)
    expect(sent()).toEqual(["needsYou", "needsYou"])
    expect(answered).toEqual(["first"])

    await end(1)
    expect(sent()).toEqual(["needsYou", "needsYou"])
    expect(answered).toEqual(["first", "second", "third"])
  })

  it("still reads once more, and frees the slot, after a read that failed", async () => {
    cleanup.defer(needsYouStore.open())
    const first = engineReads.refresh().catch((error: Error) => error.message)
    void engineReads.refresh()
    expect(sent()).toEqual(["needsYou"])

    await end(0, new Error("boom"))
    expect(await first).toBe("boom")
    expect(sent()).toEqual(["needsYou", "needsYou"])

    await end(1, undefined)
    void engineReads.refresh()
    expect(sent()).toEqual(["needsYou", "needsYou", "needsYou"])
  })

  it("never holds another page's read back behind a slow one", async () => {
    cleanup.defer(needsYouStore.open())
    void engineReads.refresh()
    cleanup.defer(engineRunsStore.open())
    void engineReads.refresh()

    expect(sent()).toEqual(["needsYou", "runs"])
  })

  it("skips the queued read of a page that closed meanwhile", async () => {
    const close = needsYouStore.open()
    void engineReads.refresh()
    void engineReads.refresh()
    close()

    await end(0)
    expect(sent()).toEqual(["needsYou"])
  })

  it("reads nothing while the tab is hidden, and once when it is shown", async () => {
    cleanup.defer(needsYouStore.open())
    tab("hidden")
    await Promise.race([engineReads.refresh(), settle()])
    await Promise.race([engineReads.refresh(), settle()])
    expect(sent()).toEqual([])

    tab("visible")
    void engineReads.shown()
    expect(sent()).toEqual(["needsYou"])
    await end(0)

    void engineReads.shown()
    expect(sent()).toEqual(["needsYou"])
  })

  it("owes nothing on show once a visible read was asked for", async () => {
    cleanup.defer(needsYouStore.open())
    tab("hidden")
    await Promise.race([engineReads.refresh(), settle()])
    expect(sent()).toEqual([])
    tab("visible")
    void engineReads.refresh()
    await end(0)

    void engineReads.shown()
    expect(sent()).toEqual(["needsYou"])
  })

  it("forgets the read a hidden tab owed when the person signs out", async () => {
    cleanup.defer(needsYouStore.open())
    tab("hidden")
    await Promise.race([engineReads.refresh(), settle()])
    expect(sent()).toEqual([])
    engineReads.reset()

    tab("visible")
    await Promise.race([engineReads.shown(), settle()])
    expect(sent()).toEqual([])
  })

  it("owes the next person nothing for a read queued before the sign-out", async () => {
    cleanup.defer(needsYouStore.open())
    void engineReads.refresh()
    void engineReads.refresh()
    engineReads.reset()
    tab("hidden")
    await end(0)

    tab("visible")
    await Promise.race([engineReads.shown(), settle()])
    expect(sent()).toEqual(["needsYou"])
  })

  it("holds the queued read back until show when the tab is hidden before it starts", async () => {
    cleanup.defer(needsYouStore.open())
    void engineReads.refresh()
    void engineReads.refresh()
    tab("hidden")
    await end(0)
    expect(sent()).toEqual(["needsYou"])

    tab("visible")
    void engineReads.shown()
    expect(sent()).toEqual(["needsYou", "needsYou"])
  })
})
