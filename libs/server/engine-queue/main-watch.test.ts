import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { readInstall, setInstall } from "@server/engine-settings/install.ts"
import type postgres from "postgres"
import { expect } from "@std/expect"
import {
  judgeMain,
  type MainPipeline,
  mainWatch,
  type MainWatchPorts,
  pollTips,
  watchedRepos,
} from "./main-watch.ts"

const NONE = { seen: null, done: null, tries: 0 }
const run = (status: string, number = 7): MainPipeline => ({ number, status })

Deno.test(`a failed read or a repository with no push pipeline changes nothing`, () => {
  const memory = { seen: 7, done: null, tries: 0 }
  expect(judgeMain(memory, null)).toEqual({ step: false, memory })
})

Deno.test(`a pipeline that has not finished queues nothing and keeps the queued one`, () => {
  for (const status of [`pending`, `running`]) {
    const memory = { seen: 7, done: 7, tries: 1 }
    expect(judgeMain(memory, run(status, 8))).toEqual({ step: false, memory })
  }
})

Deno.test(`a pipeline that did not pass queues nothing`, () => {
  for (const status of [`failure`, `error`, `killed`, `canceled`, `skipped`, `blocked`]) {
    const memory = { seen: 7, done: null, tries: 0 }
    expect(judgeMain(memory, run(status))).toEqual({ step: false, memory })
  }
})

Deno.test(`the first poll that sees main passed only remembers it`, () => {
  expect(judgeMain(NONE, run(`success`))).toEqual({
    step: false,
    memory: { seen: 7, done: null, tries: 0 },
  })
})

Deno.test(`the second poll that sees main passed queues one step`, () => {
  expect(judgeMain({ seen: 7, done: null, tries: 0 }, run(`success`)))
    .toEqual({ step: true, memory: { seen: 7, done: 7, tries: 1 } })
})

Deno.test(`a pipeline a step was queued for queues no other`, () => {
  const memory = { seen: 7, done: 7, tries: 1 }
  expect(judgeMain(memory, run(`success`))).toEqual({ step: false, memory })
})

/** A watch over fixed answers, with what it stepped and logged. */
function watching(over: Partial<MainWatchPorts> = {}) {
  const stepped: string[] = []
  const log: string[] = []
  const reads: string[] = []
  const watch = mainWatch({
    repos: () => Promise.resolve([`acme/a`, `acme/b`]),
    read: (repo) => {
      reads.push(repo)
      return Promise.resolve(run(repo === `acme/a` ? `success` : `running`))
    },
    step: (repo) => stepped.push(repo),
    log: (text) => log.push(text),
    ...over,
  })
  const poll = async () => {
    watch.poll()
    await watch.settled()
  }
  return { watch, poll, stepped, log, reads }
}

Deno.test(`the watch steps only the repository whose main passed, once`, async () => {
  const { poll, stepped } = watching()
  await poll()
  expect(stepped).toEqual([])
  await poll()
  await poll()
  expect(stepped).toEqual([`acme/a`])
})

Deno.test(`a poll that finds the last still reading starts no other read`, async () => {
  let release!: (answer: null) => void
  const gate = new Promise<null>((resolve) => release = resolve)
  let reads = 0
  const { watch } = watching({
    repos: () => Promise.resolve([`acme/a`]),
    read: () => {
      reads++
      return gate
    },
  })
  watch.poll()
  await new Promise((resolve) => setTimeout(resolve, 0))
  watch.poll()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(reads).toBe(1)
  release(null)
  await watch.settled()
})

Deno.test(`a slow repository does not hold back another's read`, async () => {
  let release!: (answer: null) => void
  const gate = new Promise<null>((resolve) => release = resolve)
  const seen: string[] = []
  const { watch } = watching({
    read: (repo) => {
      seen.push(repo)
      return repo === `acme/a` ? gate : Promise.resolve(null)
    },
  })
  watch.poll()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(seen).toEqual([`acme/a`, `acme/b`])
  release(null)
  await watch.settled()
})

Deno.test(`a failed read throws nowhere and is logged once per category`, async () => {
  let fail = true
  const { poll, log, stepped } = watching({
    repos: () => fail ? Promise.reject(new Error(`private`)) : Promise.resolve([`acme/a`]),
  })
  await poll()
  await poll()
  expect(log).toHaveLength(1)
  expect(log[0]).toMatch(/^dispatcher: main not watched: /)
  expect(log[0]).not.toContain(`private`)
  fail = false
  await poll()
  await poll()
  expect(stepped).toEqual([`acme/a`])
  fail = true
  await poll()
  expect(log).toHaveLength(2)
})

/** A watch of one repository whose newest pipeline is \`at\`, keeping each step's \`failed\`. */
function retrying() {
  let at = run(`success`)
  const failed: (() => void)[] = []
  let fails = false
  const { poll } = watching({
    repos: () => Promise.resolve([`acme/a`]),
    read: () => Promise.resolve(at),
    step: (_, fail) => {
      failed.push(fail)
      if (fails) fail()
    },
  })
  return {
    failed,
    steps: () => failed.length,
    fail: () => fails = true,
    pipeline: (status: string, number: number) => at = run(status, number),
    async polls(count: number) {
      for (let i = 0; i < count; i++) await poll()
    },
  }
}

Deno.test(`a step that fails once is queued again on the next poll`, async () => {
  const watch = retrying()
  await watch.polls(2)
  watch.failed[0]()
  await watch.polls(1)
  expect(watch.steps()).toBe(2)
  await watch.polls(3)
  expect(watch.steps()).toBe(2)
})

Deno.test(`a step that fails every time is queued 3 times in all`, async () => {
  const watch = retrying()
  watch.fail()
  await watch.polls(10)
  expect(watch.steps()).toBe(3)
})

Deno.test(`a step that succeeds is not queued again`, async () => {
  const watch = retrying()
  await watch.polls(10)
  expect(watch.steps()).toBe(1)
})

Deno.test(`a step that fails under a newer running pipeline waits for that one, with its own tries`, async () => {
  const watch = retrying()
  await watch.polls(2)
  watch.pipeline(`running`, 8)
  await watch.polls(1)
  watch.failed[0]()
  await watch.polls(3)
  expect(watch.steps()).toBe(1)
  watch.fail()
  watch.pipeline(`success`, 8)
  await watch.polls(10)
  expect(watch.steps()).toBe(4)
})

Deno.test(`a late failure of an older pipeline's step changes nothing for the newer one`, async () => {
  const watch = retrying()
  await watch.polls(2)
  watch.pipeline(`success`, 8)
  await watch.polls(2)
  watch.failed[0]()
  await watch.polls(3)
  expect(watch.steps()).toBe(2)
})

Deno.test(`one repository's failed read ends the watch of no other early`, async () => {
  const held = Promise.withResolvers<MainPipeline>()
  let reads = 0
  const { watch, stepped, poll } = watching({
    read: (repo) => {
      if (repo === `acme/a`) return Promise.reject(new Error(`private`))
      return ++reads === 1 ? Promise.resolve(run(`success`)) : held.promise
    },
  })
  await poll()
  let settled = false
  watch.poll()
  const done = watch.settled().then(() => settled = true)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(settled).toBe(false)
  held.resolve(run(`success`))
  await done
  expect(stepped).toEqual([`acme/b`])
})

Deno.test(`a repository that fails every poll logs once, while another still steps`, async () => {
  const { poll, stepped, log } = watching({
    read: (repo) =>
      repo === `acme/a` ? Promise.reject(new Error(`private`)) : Promise.resolve(run(`success`)),
  })
  for (let i = 0; i < 4; i++) await poll()
  expect(stepped).toEqual([`acme/b`])
  expect(log).toEqual([`dispatcher: main of acme/a not watched: unexpected error`])
})

/** A watch whose reads each take their repository's tip from one shared answer per poll. */
function watchingTips(answers: Record<string, string | Error>, needed = Object.keys(answers)) {
  const asked: string[][] = []
  const got: string[] = []
  const tips = pollTips(() => Promise.resolve(Object.keys(answers)), (repos) => {
    asked.push([...repos])
    return Promise.resolve(new Map(Object.entries(answers)))
  })
  const watch = watching({
    repos: tips.repos,
    read: async (repo) => {
      if (needed.includes(repo)) got.push(await tips.tip(repo))
      return null
    },
  })
  return { ...watch, asked, got }
}

Deno.test(`#2798 one poll asks GitHub once for the tips of every watched repository, and the next asks again`, async () => {
  const { asked, got, poll } = watchingTips({ "acme/a": `1`, "acme/b": `2`, "acme/c": `3` })
  await poll()
  expect(asked).toEqual([[`acme/a`, `acme/b`, `acme/c`]])
  expect(got.toSorted()).toEqual([`1`, `2`, `3`])
  await poll()
  expect(asked).toHaveLength(2)
})

Deno.test(`#2798 a poll in which no repository needs its tip asks GitHub nothing`, async () => {
  const { asked, poll } = watchingTips({ "acme/a": `1`, "acme/b": `2` }, [])
  await poll()
  expect(asked).toEqual([])
})

Deno.test(`#2798 a tip GitHub cannot read is logged for its own repository and hides no other`, async () => {
  const { got, log, poll } = watchingTips({ "acme/a": new Error(`gone`), "acme/b": `2` })
  await poll()
  expect(got).toEqual([`2`])
  expect(log).toHaveLength(1)
  expect(log[0]).toContain(`main of acme/a not watched`)
})

Deno.test(`watchedRepos resolves cross-owner repositories from ENGINE_CHECKOUTS`, async () => {
  setInstall(readInstall({
    get: (name: string) =>
      ({
        ENGINE_OWNER: `acme`,
        ENGINE_CODE_ROOT: `/c`,
        ENGINE_CHECKOUTS: `neatsoft-dev/issuemill=issuemill`,
      })[name],
  }))
  const fakeSql = ((strings: TemplateStringsArray) => {
    const query = strings.join(` `)
    if (query.includes(`FROM queue_projects`)) {
      return Promise.resolve([{ project: `issuemill` }, { project: `shop` }])
    }
    return Promise.resolve([])
  }) as unknown as postgres.Sql
  try {
    expect(await watchedRepos(fakeSql, `acme`)).toEqual([`neatsoft-dev/issuemill`, `acme/shop`])
  } finally {
    setInstall(TEST_INSTALL)
  }
})
