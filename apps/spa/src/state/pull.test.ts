import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { signal } from "@preact/signals"
import { ENGINE_CHANGE_GROUP_ID } from "@domain/engine"
import { userChangeGroupId } from "@domain/identity"
import { createChangeCheck, createPull } from "./pull.ts"
import { stub } from "@std/testing/mock"
import { weeklyHttp, weeklyListStore, weeklyStore } from "./engine-weekly.ts"
import { digestsHttp, digestsStore, digestStore } from "./engine-digests.ts"
import { engineDayStore } from "./engine-days.ts"
import { engineReads } from "./engine-reads.ts"
import { engineOverviewStore, needsYouStore } from "./engine-overview.ts"
import { engineRunStore } from "./engine-run.ts"
import { engineChatStore } from "./engine-chat.ts"
import { engineRunsStore } from "./engine-runs.ts"
import { allGroupsStore, engineProjectsStore } from "./engine-projects.ts"
import { enginePushesStore } from "./engine-pushes.ts"
import { engineSpendStore } from "./engine-spend.ts"
import { localReads } from "../modules.ts"

const USER = 7

/**
 * A pull over fakes. `groupsAfterRead` is the list the server answers when the groups are read;
 * `calls` records every read in order, so a read of a group that is gone shows up.
 */
function harness(
  options: {
    open: string | null
    groupsAfterRead: string[]
    settings?: string | null
    engine?: typeof engineReads
    importing?: string | null
    tags?: string | null
    /** The selected group the server answers; left out, "home". */
    selected?: string
    /** The copy pull of a group that is not open; omitted, the pull has no `copies`. */
    copy?: (groupId: string) => Promise<void>
  },
) {
  const calls: string[] = []
  const inbox: string[] = []
  const onboarding: string[] = []
  const engine: string[] = []
  const groups = signal<readonly { id: string; changeSequence?: string }[]>([{ id: "home" }, {
    id: "team",
  }])
  const advanced: [string, number][] = []
  const open = signal(options.open)
  const selected = signal<string | null>("home")
  const pull = createPull({
    advance: (id, sequence) => advanced.push([id, sequence]),
    userId: USER,
    flushOutbox: () => Promise.resolve(void calls.push("flush")),
    profile: { refresh: () => Promise.resolve(void calls.push("profile")) },
    selection: {
      groupId: selected,
      refresh: () => {
        calls.push("selection")
        selected.value = options.selected ?? "home"
        return Promise.resolve()
      },
    },
    groups: {
      groups,
      refresh: () => {
        calls.push("groups")
        groups.value = options.groupsAfterRead.map((id) => ({ id, changeSequence: "7" }))
        return Promise.resolve()
      },
    },
    notes: {
      groupId: open,
      refresh: () => Promise.resolve(void calls.push("notes")),
    },
    members: {
      groupId: signal(options.settings ?? null),
      refresh: () => Promise.resolve(void calls.push("members")),
    },
    imports: {
      groupId: signal(options.importing ?? null),
      refresh: () => Promise.resolve(void calls.push("imports")),
    },
    notifications: { refresh: () => Promise.resolve(void inbox.push("notifications")) },
    onboarding: { hint: () => Promise.resolve(void onboarding.push("onboarding")) },
    engine: options.engine ?? { refresh: () => Promise.resolve(void engine.push("engine")) },
    ...(options.tags === undefined ? {} : {
      tags: {
        groupId: signal(options.tags),
        refresh: () => Promise.resolve(void calls.push("tags")),
      },
    }),
    ...(options.copy ? { copies: { pull: options.copy } } : {}),
  })
  return { pull, calls, inbox, onboarding, advanced, open, engine }
}

/** Lets every queued microtask and the copy queue's chain run, with no fixed sleep. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

/** A copy pull that records its groups and the most that ran at once; `fail` groups reject. */
function copyRecorder(fail: string[] = []) {
  const pulled: string[] = []
  let running = 0
  let most = 0
  const gates: (() => void)[] = []
  const copy = async (groupId: string) => {
    pulled.push(groupId)
    running++
    most = Math.max(most, running)
    await new Promise<void>((resolve) => gates.push(resolve))
    running--
    if (fail.includes(groupId)) throw new Error(`down`)
  }
  /** Finishes the pull that runs now and lets the next one start. */
  const finish = async () => {
    await settle()
    gates.shift()?.()
    await settle()
  }
  return { copy, pulled, finish, most: () => most }
}

describe("the device copies of the groups that are not open", () => {
  it("pulls the copy of a hinted group that is not open, once, and leaves the open notes alone", async () => {
    const { copy, pulled, finish } = copyRecorder()
    const { pull, calls } = harness({ open: "home", groupsAfterRead: ["home", "team"], copy })

    await pull({ groupId: "team" })
    await finish()

    expect(pulled).toEqual(["team"])
    expect(calls).not.toContain("notes")
  })

  it("refreshes the notes of the open group's hint and pulls no copy for it", async () => {
    const { copy, pulled } = copyRecorder()
    const { pull, calls } = harness({ open: "team", groupsAfterRead: ["home", "team"], copy })

    await pull({ groupId: "team" })
    await settle()

    expect(calls).toContain("notes")
    expect(pulled).toEqual([])
  })

  it("never pulls the copy of the group the tags hold", async () => {
    const { copy, pulled, finish } = copyRecorder()
    const { pull } = harness({ open: null, tags: "team", groupsAfterRead: ["home", "team"], copy })

    await pull()
    await finish()

    expect(pulled).toEqual(["home"])
  })

  it("pulls the copies of every other group one at a time, without waiting for them", async () => {
    const { copy, pulled, finish, most } = copyRecorder()
    const { pull } = harness({ open: "home", groupsAfterRead: ["home", "team", "work"], copy })

    await pull()
    await settle()
    expect(pulled).toEqual(["team"])
    await finish()
    expect(pulled).toEqual(["team", "work"])
    await finish()

    expect(most()).toBe(1)
  })

  it("pulls no copy for a hint of a group gone from the list", async () => {
    const { copy, pulled } = copyRecorder()
    const { pull } = harness({ open: "home", groupsAfterRead: ["home"], copy })

    await pull({ groupId: "team" })
    await settle()

    expect(pulled).toEqual([])
  })

  it("pulls no copy for this person's own hint", async () => {
    const { copy, pulled } = copyRecorder()
    const { pull } = harness({ open: "home", groupsAfterRead: ["home", "team"], copy })

    await pull({ groupId: userChangeGroupId(USER) })
    await settle()

    expect(pulled).toEqual([])
  })

  it("resolves and goes on to the next group when a copy pull fails", async () => {
    const warn = console.warn
    const warned: unknown[][] = []
    console.warn = (...args: unknown[]) => void warned.push(args)
    try {
      const { copy, pulled, finish } = copyRecorder(["team"])
      const { pull, advanced } = harness({
        open: "home",
        groupsAfterRead: ["home", "team", "work"],
        copy,
      })

      await pull()
      expect(advanced).toEqual([["home", 7]])
      await finish()
      await finish()

      expect(advanced.filter(([, sequence]) => sequence > 0)).toEqual([["home", 7], ["work", 7]])
      expect(pulled).toEqual(["team", "work"])
      expect(String(warned[0]?.[0])).toContain("team")
    } finally {
      console.warn = warn
    }
  })

  it("does not mark newly opened notes as read when a background copy finishes", async () => {
    const { copy, finish } = copyRecorder()
    const { pull, open, advanced } = harness({ open: null, groupsAfterRead: ["team"], copy })
    await pull({ groupId: "team" })
    open.value = "team"
    await finish()
    expect(advanced).toEqual([])
  })

  it("queues a group once while it waits, and never runs two pulls at once", async () => {
    const { copy, pulled, finish, most } = copyRecorder()
    const { pull } = harness({ open: "home", groupsAfterRead: ["home", "team", "work"], copy })

    await pull()
    await settle()
    await pull()
    await finish()
    await finish()
    await finish()

    expect(pulled).toEqual(["team", "work", "team"])
    expect(most()).toBe(1)
  })

  it("works as before with no copies dependency", async () => {
    const { pull, calls } = harness({ open: "team", groupsAfterRead: ["home", "team"] })

    await pull()

    expect(calls).toEqual(["flush", "selection", "groups", "notes"])
  })
})

describe("the pull after a hint", () => {
  it("never reads the notes of the open group once that group is deleted", async () => {
    const { pull, calls } = harness({ open: "team", groupsAfterRead: ["home"] })

    await pull({ groupId: "team" })

    expect(calls).toContain("groups")
    expect(calls).not.toContain("notes")
  })

  it("reads the notes of the open group after the groups, while the group is still there", async () => {
    const { pull, calls } = harness({ open: "team", groupsAfterRead: ["home", "team"] })

    await pull({ groupId: "team" })

    expect(calls).toEqual(["flush", "selection", "groups", "notes"])
  })

  it("leaves the notes alone for another group's hint, and reads them with no hint at all", async () => {
    const other = harness({ open: "team", groupsAfterRead: ["home", "team"] })
    await other.pull({ groupId: "home" })
    expect(other.calls).not.toContain("notes")

    const all = harness({ open: "team", groupsAfterRead: ["home", "team"] })
    await all.pull()
    expect(all.calls).toContain("notes")
  })

  it("reads no notes when none is open", async () => {
    const { pull, calls } = harness({ open: null, groupsAfterRead: ["home"] })

    await pull()

    expect(calls).toEqual(["flush", "selection", "groups"])
  })

  it("answers this person's own hint with the profile and the selection only", async () => {
    const { pull, calls } = harness({ open: "team", groupsAfterRead: ["home", "team"] })

    await pull({ groupId: userChangeGroupId(USER) })

    expect([...calls].sort()).toEqual(["profile", "selection"])
  })

  it("reads the groups for this person's own hint when the selected group is not in the list", async () => {
    const { pull, calls } = harness({
      open: null,
      selected: "sample",
      groupsAfterRead: ["home", "team", "sample"],
    })

    await pull({ groupId: userChangeGroupId(USER) })

    expect(calls.filter((call) => call === "groups")).toHaveLength(1)
    expect(calls.indexOf("groups")).toBeGreaterThan(calls.indexOf("selection"))
  })

  it("reads the first-steps checklist again for the person's own hint, and not for a group's", async () => {
    const own = harness({ open: null, groupsAfterRead: ["home"] })
    await own.pull({ groupId: userChangeGroupId(USER) })
    expect(own.onboarding).toEqual(["onboarding"])

    const group = harness({ open: "home", groupsAfterRead: ["home"] })
    await group.pull({ groupId: "home" })
    expect(group.onboarding).toEqual([])
  })

  it("reads the members of the open settings page for its group's hint, and never once the person was removed", async () => {
    const kept = harness({ open: null, settings: "team", groupsAfterRead: ["home", "team"] })
    await kept.pull({ groupId: "team" })
    expect(kept.calls).toEqual(["flush", "selection", "groups", "members"])

    const other = harness({ open: null, settings: "team", groupsAfterRead: ["home", "team"] })
    await other.pull({ groupId: "home" })
    expect(other.calls).not.toContain("members")

    const removed = harness({ open: null, settings: "team", groupsAfterRead: ["home"] })
    await removed.pull({ groupId: "team" })
    expect(removed.calls).not.toContain("members")
  })

  it("reads the open import again for its group's hint only", async () => {
    const own = harness({ open: null, importing: "team", groupsAfterRead: ["home", "team"] })
    await own.pull({ groupId: "team" })
    expect(own.calls).toEqual(["flush", "selection", "groups", "imports"])

    const other = harness({ open: null, importing: "team", groupsAfterRead: ["home", "team"] })
    await other.pull({ groupId: "home" })
    expect(other.calls).not.toContain("imports")
  })
  it("reads the unread count again for this person's own hint, for a start-up and a reconnect", async () => {
    const own = harness({ open: null, groupsAfterRead: ["home"] })
    await own.pull({ groupId: userChangeGroupId(USER) })
    expect(own.inbox).toEqual(["notifications"])

    const start = harness({ open: null, groupsAfterRead: ["home"] })
    await start.pull()
    expect(start.inbox).toEqual(["notifications"])
  })

  it("leaves the inbox alone for a group's hint", async () => {
    const { pull, inbox } = harness({ open: null, groupsAfterRead: ["home", "team"] })

    await pull({ groupId: "team" })

    expect(inbox).toEqual([])
  })

  it("refreshes only the open engine stores and rail badge as the operator navigates", async () => {
    using _offline = stub(localReads, "through", () => Promise.reject(new Error("offline")))
    using observers = new DisposableStack()
    const calls: string[] = []
    const stores = {
      needsYouStore,
      engineOverviewStore,
      engineProjectsStore,
      enginePushesStore,
      allGroupsStore,
      engineRunsStore,
      engineRunStore,
      engineChatStore,
      engineSpendStore,
      digestsStore,
      digestStore,
      engineDayStore,
      weeklyListStore,
      weeklyStore,
    }
    for (const [name, store] of Object.entries(stores)) {
      observers.use(stub(store, "refresh", () => {
        calls.push(name)
        return Promise.resolve()
      }))
    }
    const { pull } = harness({ open: null, groupsAfterRead: [], engine: engineReads })
    const hint = { groupId: ENGINE_CHANGE_GROUP_ID }
    const check = async (...expected: (keyof typeof stores)[]) => {
      await pull(hint)
      expect(calls.splice(0).sort()).toEqual(expected.sort())
    }
    const closeBadge = needsYouStore.open()
    try {
      await check("needsYouStore")
      const second = needsYouStore.open()
      second()
      second()
      await check("needsYouStore")
      for (
        const [open, expected] of [
          [() => [engineOverviewStore.open()], ["engineOverviewStore"]],
          [() => [engineOverviewStore.open("project")], ["engineOverviewStore"]],
          [() => [engineProjectsStore.open()], ["engineProjectsStore"]],
          [() => [engineProjectsStore.open(), enginePushesStore.open()], [
            "engineProjectsStore",
            "enginePushesStore",
          ]],
          [() => [allGroupsStore.open()], ["allGroupsStore"]],
          [() => [engineRunsStore.open()], ["engineRunsStore"]],
          [() => [engineRunStore.open("run")], ["engineRunStore"]],
          [() => [engineChatStore.open({ chat: "chat" })], ["engineChatStore"]],
          [
            () => [
              engineChatStore.open({ context: "run", run: "run" }),
              engineRunStore.open("run"),
            ],
            ["engineChatStore", "engineRunStore"],
          ],
          [() => [engineSpendStore.open(null)], ["engineSpendStore"]],
          [() => [engineDayStore.open("2026-12-16")], ["engineDayStore"]],
        ] as const
      ) {
        const closes = open()
        try {
          await check("needsYouStore", ...expected)
        } finally {
          for (const close of closes) close()
        }
      }
      await digestsStore.open()
      await check("needsYouStore", "digestsStore")
      digestsStore.reset()
      await digestStore.open("today")
      await check("needsYouStore", "digestStore")
      digestStore.reset()
      await weeklyListStore.open()
      await check("needsYouStore", "weeklyListStore")
      weeklyListStore.reset()
      await weeklyStore.open("week")
      await check("needsYouStore", "weeklyStore")
      weeklyStore.reset()
      await pull()
      expect(calls.splice(0)).toEqual(["needsYouStore"])
      closeBadge()
      await check()
    } finally {
      closeBadge()
      engineReads.reset()
    }
  })

  it("refreshes only open digest screens on the mirror hint", async () => {
    using list = stub(
      digestsHttp,
      "list",
      () => Promise.resolve({ ok: true, list: { digests: [], next: null } } as const),
    )
    using read = stub(
      digestsHttp,
      "read",
      () =>
        Promise.resolve({ ok: false, status: 404, code: `not_found`, error: `missing` } as const),
    )
    const { pull } = harness({ open: null, groupsAfterRead: [], engine: engineReads })
    const hint = { groupId: ENGINE_CHANGE_GROUP_ID }
    try {
      await digestsStore.open()
      await pull(hint)
      digestsStore.reset()
      await digestStore.open("today")
      await pull(hint)
      digestStore.reset()
      await pull(hint)
      expect(list.calls.map(({ args }) => args)).toEqual([[null], [null]])
      expect(read.calls.map(({ args }) => args)).toEqual([["today"], ["today"]])
    } finally {
      digestsStore.reset()
      digestStore.reset()
    }
  })

  it("clears the weekly messages when the engine reads are reset, as signing out does", async () => {
    const row = {
      id: "week",
      weekStart: "2026-12-21",
      weekEnd: "2026-12-27",
      shippedCount: 0,
      ideaCount: 0,
      openCount: 0,
    }
    const page = {
      ...row,
      shipped: [],
      checkTimes: [],
      ideas: [],
      previousId: null,
      previousWeekStart: null,
      nextId: null,
      nextWeekStart: null,
    }
    using _list = stub(
      weeklyHttp,
      "list",
      () => Promise.resolve({ ok: true, list: { messages: [row], next: null } } as const),
    )
    using _read = stub(weeklyHttp, "read", () => Promise.resolve({ ok: true, page } as const))
    await weeklyListStore.open()
    await weeklyStore.open("week")
    expect([weeklyListStore.rows.value, weeklyStore.page.value]).toEqual([[row], page])
    engineReads.reset()
    expect([weeklyListStore.rows.value, weeklyStore.page.value]).toEqual([null, null])
  })

  it("reads once more for several engine hints that arrive during a slow read", async () => {
    using _offline = stub(localReads, "through", () => Promise.reject(new Error("offline")))
    const reads: PromiseWithResolvers<void>[] = []
    using _slow = stub(needsYouStore, "refresh", () => {
      reads.push(Promise.withResolvers<void>())
      return reads.at(-1)!.promise
    })
    const close = needsYouStore.open()
    const { pull } = harness({ open: null, groupsAfterRead: [], engine: engineReads })
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
    // As the transport does it: each hint's pull starts when the one before has ended.
    let transport = Promise.resolve()
    for (let hint = 0; hint < 3; hint++) {
      transport = transport.then(() => pull({ groupId: ENGINE_CHANGE_GROUP_ID }))
    }
    try {
      await settle()
      expect(reads).toHaveLength(1)
      for (let index = 0; index < reads.length; index++) {
        reads[index].resolve()
        await settle()
      }
      expect(reads).toHaveLength(2)
    } finally {
      close()
      engineReads.reset()
    }
  })

  it("refreshes only engine reads for the engine's hint, and includes them at start-up", async () => {
    const hint = harness({ open: "home", groupsAfterRead: ["home"] })
    await hint.pull({ groupId: ENGINE_CHANGE_GROUP_ID })
    expect(hint.engine).toEqual(["engine"])
    expect(hint.calls).toEqual([])
    expect(hint.inbox).toEqual([])

    const start = harness({ open: null, groupsAfterRead: ["home"] })
    await start.pull()
    expect(start.engine).toEqual(["engine"])

    const group = harness({ open: null, groupsAfterRead: ["home"] })
    await group.pull({ groupId: "home" })
    expect(group.engine).toEqual([])
  })
})

/** A change check over fakes; `sequences` is what the next read of the groups list answers. */
function checkHarness(
  open: string | null,
  settings: string | null = null,
  engine?: { refresh(): Promise<void> },
  importing: string | null = null,
  copy?: (groupId: string) => Promise<void>,
) {
  const calls: string[] = []
  /** The inbox checks, apart from the reads the tests list in order. */
  const inbox = { checks: 0 }
  const sequences: Record<string, string> = { home: "1", team: "5" }
  const groups = signal<readonly { id: string; changeSequence: string }[]>([])
  const check = createChangeCheck({
    advance: () => {},
    userId: USER,
    flushOutbox: () => Promise.resolve(void calls.push("flush")),
    profile: { refresh: () => Promise.resolve(void calls.push("profile")) },
    selection: {
      groupId: signal<string | null>(null),
      refresh: () => Promise.resolve(void calls.push("selection")),
    },
    groups: {
      groups,
      refresh: () => {
        calls.push("groups")
        groups.value = Object.entries(sequences).map(([id, changeSequence]) => ({
          id,
          changeSequence,
        }))
        return Promise.resolve()
      },
    },
    notes: { groupId: signal(open), refresh: () => Promise.resolve(void calls.push("notes")) },
    members: {
      groupId: signal(settings),
      refresh: () => Promise.resolve(void calls.push("members")),
    },
    imports: {
      groupId: signal(importing),
      refresh: () => Promise.resolve(void calls.push("imports")),
    },
    notifications: {
      refresh: () => Promise.resolve(void calls.push("notifications")),
      check: () => Promise.resolve(void inbox.checks++),
    },
    ...(copy ? { copies: { pull: copy } } : {}),
    engine,
  })
  /** Runs one check and returns only what that check read. */
  const run = async (full: boolean) => {
    calls.length = 0
    await check(full)
    return [...calls]
  }
  return { run, sequences, inbox }
}

describe("the change check of a page with no socket", () => {
  it("runs the whole pull when it is a full one", async () => {
    const { run } = checkHarness("team")

    const read = await run(true)

    expect(read).toEqual(["flush", "notifications", "selection", "groups", "notes"])
  })

  it("reads only the groups list while the open group's sequence has not moved", async () => {
    const { run } = checkHarness("team", "team")
    await run(true)

    const read = await run(false)

    expect(read).toEqual(["flush", "groups"])
  })

  it("asks about the inbox on every check, though no group's sequence moved", async () => {
    const { run, inbox } = checkHarness("team")
    await run(true)

    await run(false)
    await run(false)

    expect(inbox.checks).toBe(2)
  })

  it("reads the open group's notes and members again once its sequence moved, and once only", async () => {
    const { run, sequences } = checkHarness("team", "team")
    await run(true)
    sequences.team = "6"

    const moved = await run(false)
    const settled = await run(false)

    expect(moved).toEqual(["flush", "groups", "notes", "members"])
    expect(settled).toEqual(["flush", "groups"])
  })

  it("reads the open import again once its group's sequence moved, without a socket", async () => {
    const { run, sequences } = checkHarness(null, null, undefined, "team")
    await run(true)
    expect(await run(false)).toEqual(["flush", "groups"])
    sequences.team = "6"

    expect(await run(false)).toEqual(["flush", "groups", "imports"])
  })

  it("leaves the notes alone when another group's sequence moved", async () => {
    const { run, sequences } = checkHarness("team")
    await run(true)
    sequences.home = "2"

    expect(await run(false)).toEqual(["flush", "groups"])
  })

  it("never asks for the notes of a group that is gone from the list", async () => {
    const { run, sequences } = checkHarness("team")
    await run(true)
    delete sequences.team

    expect(await run(false)).toEqual(["flush", "groups"])
  })

  it("reads the notes on the first check when no full pull came before it", async () => {
    const { run } = checkHarness("team")

    expect(await run(false)).toEqual(["flush", "groups", "notes"])
  })

  it("reads the open engine pages on every check, though no group's sequence moved", async () => {
    let reads = 0
    const { run } = checkHarness(null, null, { refresh: () => Promise.resolve(void reads++) })

    await run(false)
    await run(false)

    expect(reads).toBe(2)
  })

  it("ends only once the engine pages are read, so a slow read is never overtaken", async () => {
    const read = Promise.withResolvers<void>()
    const { run } = checkHarness(null, null, { refresh: () => read.promise })
    let ended = false

    const check = run(false).then(() => ended = true)
    await new Promise((resolve) => setTimeout(resolve, 0))
    const endedEarly = ended
    read.resolve()
    await check

    expect(endedEarly).toBe(false)
  })

  it("still reads the open group's notes when the engine pages cannot be read", async () => {
    const { run } = checkHarness("team", null, {
      refresh: () => Promise.reject(new Error(`unreachable`)),
    })

    expect(await run(false)).toEqual(["flush", "groups", "notes"])
  })

  it("pulls no copy for a group whose sequence has not moved since its copy was pulled", async () => {
    const { copy, pulled, finish } = copyRecorder()
    const { run } = checkHarness("team", null, undefined, null, copy)
    await run(true)
    await finish()

    await run(false)
    await settle()

    expect(pulled).toEqual(["home"])
  })

  it("pulls the copy of a group whose sequence moved, once", async () => {
    const { copy, pulled, finish } = copyRecorder()
    const { run, sequences } = checkHarness("team", null, undefined, null, copy)
    await run(true)
    await finish()
    sequences.home = "2"

    await run(false)
    await finish()
    await run(false)
    await settle()

    expect(pulled).toEqual(["home", "home"])
  })

  it("pulls the copy again on the next check when its pull failed", async () => {
    const warn = console.warn
    console.warn = () => {}
    try {
      const { copy, pulled, finish } = copyRecorder(["home"])
      const { run } = checkHarness("team", null, undefined, null, copy)
      await run(true)
      await finish()

      await run(false)
      await finish()

      expect(pulled).toEqual(["home", "home"])
    } finally {
      console.warn = warn
    }
  })

  it("forgets the sequence of a group gone from the list, so a return pulls its copy", async () => {
    const { copy, pulled, finish } = copyRecorder()
    const { run, sequences } = checkHarness("team", null, undefined, null, copy)
    await run(true)
    await finish()
    delete sequences.home
    await run(false)
    sequences.home = "1"

    await run(false)
    await finish()

    expect(pulled).toEqual(["home", "home"])
  })
})
