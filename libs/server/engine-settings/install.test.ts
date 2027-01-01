import { TEST_INSTALL } from "./testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import {
  checkoutOf,
  codeProject,
  engineTimeZone,
  isOwnRef,
  ownerRepo,
  publishTimeZone,
  readInstall,
  readTimeZone,
  setInstall,
  slugProject,
  startTimeZone,
} from "./install.ts"
import { ownerCasingWarning, warnOwnerCasing } from "./install.ts"

const env = (vars: Record<string, string>) => ({ get: (name: string) => vars[name] })
const BASE = { ENGINE_OWNER: `acme`, ENGINE_CODE_ROOT: `/home/u/sync/code` }

Deno.test(`a repository keeps its project name in a renamed checkout and worktree`, () => {
  setInstall(
    readInstall(env({ ...BASE, ENGINE_CHECKOUTS: `team/ShopApp=shop-app,org/Books=Books` })),
  )
  try {
    const root = BASE.ENGINE_CODE_ROOT
    expect(ownerRepo(`ShopApp`)).toBe(`team/ShopApp`)
    expect(checkoutOf(`team/ShopApp`)).toBe(`${root}/shop-app`)
    expect(checkoutOf(`ShopApp`)).toBe(`${root}/shop-app`)
    expect(ownerRepo(`Books`)).toBe(`org/Books`)
    expect(codeProject(null, `${root}/shop-app/src`)).toBe(`ShopApp`)
    expect(codeProject(null, `${root}/worktrees/shop-app/branch`)).toBe(`ShopApp`)
    expect(slugProject(`-home-u-sync-code-shop-app-src`, [`ShopApp`])).toBe(`ShopApp`)
    expect(isOwnRef(`team/ShopApp#1`)).toBe(true)
    expect(isOwnRef(`team/else#1`)).toBe(false)
    expect(isOwnRef(`acme/ShopApp#1`)).toBe(false)
    expect(isOwnRef(`acme/shop-app#1`)).toBe(false)
    expect(() => checkoutOf(`acme/ShopApp`)).toThrow()
    expect(() => checkoutOf(`acme/shop-app`)).toThrow()
  } finally {
    setInstall(TEST_INSTALL)
  }
})

Deno.test(`unsafe paths and ambiguous project or folder names stop the installation`, () => {
  for (
    const value of [
      `org/../repo=local`,
      `org/app=..`,
      `org/app=/tmp`,
      `org/app=a/b`,
      `org/app=-x`,
      `org/..=app`,
      `-org/app=app`,
      `org/app`,
      `org/app=a,other/App=b`,
      `org/app=a,other/b=a`,
      `org/app=local,other/local=b`,
      `org/app=worktrees`,
    ]
  ) {
    expect(() => readInstall(env({ ...BASE, ENGINE_CHECKOUTS: value })), value)
      .toThrow(`ENGINE_CHECKOUTS`)
  }
})

Deno.test(`reads the owner, the tooling repositories and the folders`, () => {
  expect(readInstall(env({
    ENGINE_OWNER: ` acme `,
    ENGINE_TOOLING_REPOS: `acme/dotfiles, acme/ringmaster,,acme/dotfiles`,
    ENGINE_CODE_ROOT: `/home/u/sync/code/`,
    ENGINE_MEMORY_DIR: `/srv/notes/`,
    ENGINE_TIME_ZONE: ` Europe/Berlin `,
    ENGINE_WOODPECKER_URL: ` https://ci.example.com `,
  }))).toEqual({
    owner: `acme`,
    checkouts: new Map(),
    projects: new Map(),
    toolingRepos: [`acme/dotfiles`, `acme/ringmaster`],
    codeRoot: `/home/u/sync/code`,
    memoryDir: `/srv/notes`,
    timeZone: `Europe/Berlin`,
    ciPendingRepoLimit: 6,
    woodpeckerUrl: `https://ci.example.com`,
    issuemillRepo: `spy4x/issuemill`,
    issuemillRepoSet: false,
  })
})

const woodpecker = (value: string) =>
  readInstall(env({ ...BASE, ENGINE_WOODPECKER_URL: value })).woodpeckerUrl

Deno.test(`an unset or blank Woodpecker address turns Woodpecker off`, () => {
  expect(readInstall(env(BASE)).woodpeckerUrl).toBe(null)
  expect(woodpecker(``)).toBe(null)
  expect(woodpecker(`   `)).toBe(null)
})

Deno.test(`a Woodpecker address loses its trailing slashes`, () => {
  expect(woodpecker(`https://ci.example.com/`)).toBe(`https://ci.example.com`)
  expect(woodpecker(`https://ci.example.com//`)).toBe(`https://ci.example.com`)
})

Deno.test(`a Woodpecker address keeps its port`, () => {
  expect(woodpecker(`https://ci.example.com:8443`)).toBe(`https://ci.example.com:8443`)
})

Deno.test(`a Woodpecker address that is no https origin stops the read, naming the variable`, () => {
  for (
    const value of [
      `http://ci.example.com`,
      `https://ci.example.com/woodpecker`,
      `https://ci.example.com?x=1`,
      `https://ci.example.com#top`,
      `https://user:secret@ci.example.com`,
      `https://user@ci.example.com`,
      `https://ci"x.example.com`,
      `ci.example.com`,
      `not a url`,
    ]
  ) {
    expect(() => woodpecker(value)).toThrow(`ENGINE_WOODPECKER_URL`)
  }
})

Deno.test(`no tooling repositories, the memory checkout in the code root and UTC days by default`, () => {
  expect(readInstall(env(BASE))).toEqual({
    owner: `acme`,
    checkouts: new Map(),
    projects: new Map(),
    toolingRepos: [],
    codeRoot: `/home/u/sync/code`,
    memoryDir: `/home/u/sync/code/memory`,
    timeZone: `UTC`,
    ciPendingRepoLimit: 6,
    woodpeckerUrl: null,
    issuemillRepo: `spy4x/issuemill`,
    issuemillRepoSet: false,
  })
  expect(readTimeZone(env({ ENGINE_TIME_ZONE: `  ` }))).toBe(`UTC`)
})

Deno.test(`a time zone the runtime does not know stops the read, naming the variable`, () => {
  for (const zone of [`Mars/Base`, `+07:00`, `UTC+7`, `Europe/Berlin\nX`]) {
    expect(() => readInstall(env({ ...BASE, ENGINE_TIME_ZONE: zone }))).toThrow(`ENGINE_TIME_ZONE`)
  }
})

Deno.test(`publishTimeZone refuses a zone that is no IANA name before it sends any SQL`, async () => {
  const sent: unknown[] = []
  const record = (...args: unknown[]) => {
    sent.push(args)
    return Promise.resolve([{ name: `issuemill` }])
  }
  const sql = Object.assign(record, { unsafe: record }) as unknown as postgres.Sql
  try {
    for (const zone of [`Europe/Berlin'; DROP TABLE runs; --`, `+07:00`, ``, ` UTC`, `Mars/Base`]) {
      setInstall({ ...TEST_INSTALL, timeZone: zone })
      await expect(publishTimeZone(sql)).rejects.toThrow(`ENGINE_TIME_ZONE`)
    }
  } finally {
    setInstall(TEST_INSTALL)
  }
  expect(sent).toEqual([])
})

/**
 * A fake `sql` that records each query's text and answers `current_database()` with a name, or
 * rejects the query whose text contains `failOn`.
 */
function fakeSql(failOn?: string) {
  const sent: string[] = []
  const failure = new Error(`connection lost`)
  const record = (query: TemplateStringsArray | string) => {
    const text = typeof query === `string` ? query : query.join(`?`)
    sent.push(text)
    if (failOn && text.includes(failOn)) return Promise.reject(failure)
    return Promise.resolve([{ name: `issuemill` }])
  }
  return {
    sent,
    failure,
    sql: Object.assign(record, { unsafe: record }) as unknown as postgres.Sql,
  }
}

Deno.test(`startTimeZone stops on a zone that is no IANA name before it sends any SQL`, async () => {
  const { sent, sql } = fakeSql()
  try {
    setInstall({ ...TEST_INSTALL, timeZone: `Mars/Base` })
    await expect(startTimeZone(sql)).rejects.toThrow(`ENGINE_TIME_ZONE`)
  } finally {
    setInstall(TEST_INSTALL)
  }
  expect(sent).toEqual([])
})

Deno.test(`startTimeZone stops when storing the zone fails, before it publishes it`, async () => {
  const { sent, failure, sql } = fakeSql(`INSERT INTO engine_time_zone`)
  await expect(startTimeZone(sql)).rejects.toBe(failure)
  expect(sent).toHaveLength(1)
})

Deno.test(`startTimeZone stops when reading the database name fails`, async () => {
  const { sent, failure, sql } = fakeSql(`current_database()`)
  await expect(startTimeZone(sql)).rejects.toBe(failure)
  expect(sent).toHaveLength(2)
})

Deno.test(`startTimeZone stops when making the zone the database default fails`, async () => {
  const { failure, sql } = fakeSql(`ALTER DATABASE`)
  await expect(startTimeZone(sql)).rejects.toBe(failure)
})

Deno.test(`startTimeZone stores the zone, then makes it the database default`, async () => {
  const { sent, sql } = fakeSql()
  await startTimeZone(sql)
  expect(sent).toHaveLength(3)
  expect(sent[0]).toContain(`INSERT INTO engine_time_zone`)
  expect(sent[1]).toContain(`current_database()`)
  expect(sent[2]).toBe(
    `ALTER DATABASE "issuemill" SET issuemill.time_zone TO '${TEST_INSTALL.timeZone}'`,
  )
})

Deno.test(`the engine's zone is the installation's, as the tests set it`, () => {
  expect(engineTimeZone()).toBe(TEST_INSTALL.timeZone)
})

Deno.test(`a missing or malformed setting stops the read, naming the variable`, () => {
  expect(() => readInstall(env({ ENGINE_CODE_ROOT: `/home/u/sync/code` }))).toThrow(`ENGINE_OWNER`)
  expect(() => readInstall(env({ ...BASE, ENGINE_OWNER: `ac me` }))).toThrow(`ENGINE_OWNER`)
  expect(() => readInstall(env({ ...BASE, ENGINE_OWNER: `-acme` }))).toThrow(`ENGINE_OWNER`)
  expect(() => readInstall(env({ ENGINE_OWNER: `acme` }))).toThrow(`ENGINE_CODE_ROOT`)
  expect(() => readInstall(env({ ...BASE, ENGINE_CODE_ROOT: `code` }))).toThrow(`ENGINE_CODE_ROOT`)
  expect(() => readInstall(env({ ...BASE, ENGINE_CODE_ROOT: `/srv/../etc` }))).toThrow(
    `ENGINE_CODE_ROOT`,
  )
  expect(() => readInstall(env({ ...BASE, ENGINE_TOOLING_REPOS: `dotfiles` }))).toThrow(
    `ENGINE_TOOLING_REPOS`,
  )
  expect(() => readInstall(env({ ...BASE, ENGINE_MEMORY_DIR: `memory` }))).toThrow(
    `ENGINE_MEMORY_DIR`,
  )
})

Deno.test(`only the owner's references are its own, whatever a look-alike login`, () => {
  expect(TEST_INSTALL.owner).toBe(`acme`)
  expect(isOwnRef(`acme/shop#12`)).toBe(true)
  expect(isOwnRef(`acme/shop`)).toBe(true)
  expect(isOwnRef(`acme/shop@v1.2.0`)).toBe(true)
  expect(isOwnRef(`acme-bot/shop#12`)).toBe(false)
  expect(isOwnRef(`xacme/shop#12`)).toBe(false)
  expect(isOwnRef(`other/acme#12`)).toBe(false)
  expect(ownerRepo(`shop`)).toBe(`acme/shop`)
  expect(checkoutOf(`acme/shop`)).toBe(`/home/u/sync/code/shop`)
  expect(checkoutOf(`shop`)).toBe(`/home/u/sync/code/shop`)
})

Deno.test(`an owner that differs from GitHub's login only by case gets a warning naming both`, () => {
  const warning = ownerCasingWarning(`Acme`, `acme`)
  expect(warning).toContain(`ENGINE_OWNER is Acme`)
  expect(warning).toContain(`GitHub spells it acme`)
  expect(ownerCasingWarning(`acme`, `acme`)).toBeNull()
  expect(ownerCasingWarning(`acme`, `acme-corp`)).toContain(`GitHub's login for acme is acme-corp`)
})

/** A fake `run` that answers `result` (or throws `Error` when it is one) and records its calls. */
function fakeRun(result: { success: boolean; stdout: string } | Error) {
  const calls: { argv: string[]; signal: AbortSignal }[] = []
  const run = (argv: string[], { signal }: { signal: AbortSignal }) => {
    calls.push({ argv, signal })
    return result instanceof Error ? Promise.reject(result) : Promise.resolve(result)
  }
  return { run, calls }
}

Deno.test(`the start-up owner check asks gh for the login, with a deadline, and warns once on a wrong case`, async () => {
  expect(TEST_INSTALL.owner).toBe(`acme`)
  const { run, calls } = fakeRun({ success: true, stdout: `Acme\n` })
  const logs: string[] = []
  await warnOwnerCasing(run, (line) => logs.push(line))
  expect(calls.map(({ argv }) => argv)).toEqual([[`gh`, `api`, `users/acme`, `--jq`, `.login`]])
  expect(calls[0].signal).toBeInstanceOf(AbortSignal)
  expect(logs).toEqual([expect.stringContaining(`GitHub spells it Acme`)])
})

Deno.test(`the start-up owner check logs nothing for the right case and never throws`, async () => {
  for (
    const result of [
      { success: true, stdout: `acme\n` },
      { success: false, stdout: `` },
      new Error(`gh is missing`),
    ]
  ) {
    const logs: string[] = []
    await warnOwnerCasing(fakeRun(result).run, (line) => logs.push(line))
    expect(logs).toEqual([])
  }
})

Deno.test(`an environment that still sets ENGINE_GROUP_POOLS is read as if it did not`, () => {
  for (const entry of [`{`, `[{"group":"01990000-0000-7000-8000-000000000001"}]`]) {
    expect(readInstall(env({ ...BASE, ENGINE_GROUP_POOLS: entry })))
      .toEqual(readInstall(env(BASE)))
  }
})

Deno.test(`the full CI limit defaults to six, accepts zero and refuses a malformed one`, () => {
  expect(readInstall(env(BASE)).ciPendingRepoLimit).toBe(6)
  const limit = (value: string) =>
    readInstall(env({ ...BASE, ENGINE_CI_PENDING_REPO_LIMIT: value })).ciPendingRepoLimit
  expect(limit(`0`)).toBe(0)
  expect(limit(`12`)).toBe(12)
  expect(limit(``)).toBe(6)
  expect(limit(`  `)).toBe(6)
  for (const bad of [`-1`, `abc`, `1.5`, `6x`]) {
    expect(() => limit(bad)).toThrow(`ENGINE_CI_PENDING_REPO_LIMIT`)
  }
})

/** Runs `body` with this repository's installation: owner `acme`, code root `/c`. */
function withIssuemillInstall(body: () => void) {
  setInstall(readInstall(env({ ENGINE_OWNER: `acme`, ENGINE_CODE_ROOT: `/c` })))
  try {
    body()
  } finally {
    setInstall(TEST_INSTALL)
  }
}

for (
  const [repo, folder] of [
    [`spy4x/ringmaster`, `/c/issuemill`],
    [`spy4x/issuemill`, `/c/issuemill`],
    [`Spy4x/RingMaster`, `/c/issuemill`],
    [`ringmaster`, `/c/issuemill`],
    [`issuemill`, `/c/issuemill`],
    [`other/ringmaster`, `/c/ringmaster`],
    [`acme/shop`, `/c/shop`],
  ]
) {
  Deno.test(`checkoutOf(${repo}) is ${folder}`, () => {
    withIssuemillInstall(() => expect(checkoutOf(repo)).toBe(folder))
  })
}

for (
  const [issue, cwd, project] of [
    [null, `/c/issuemill`, `ringmaster`],
    [null, `/c/worktrees/issuemill/feat/x`, `ringmaster`],
    [null, `/c/shop`, `shop`],
    [`spy4x/issuemill#5`, `/c/issuemill`, `issuemill`],
  ] as const
) {
  Deno.test(`codeProject(${issue}, ${cwd}) is ${project}`, () => {
    withIssuemillInstall(() => expect(codeProject(issue, cwd)).toBe(project))
  })
}

for (
  const slug of [`-c-issuemill`, `-c-worktrees-issuemill-feat-x`]
) {
  Deno.test(`slugProject(${slug}) is the registered project ringmaster`, () => {
    withIssuemillInstall(() => expect(slugProject(slug, [])).toBe(`ringmaster`))
  })
}

Deno.test(`both names of this repository stay the owner's own references`, () => {
  withIssuemillInstall(() => {
    expect(isOwnRef(`acme/issuemill#5`)).toBe(true)
    expect(isOwnRef(`acme/ringmaster#5`)).toBe(true)
  })
})

Deno.test(`ENGINE_ISSUEMILL_REPO defaults to spy4x/issuemill and rejects malformed slugs`, () => {
  expect(readInstall(env(BASE)).issuemillRepo).toBe(`spy4x/issuemill`)
  expect(
    readInstall(env({ ...BASE, ENGINE_ISSUEMILL_REPO: `neatsoft-dev/issuemill` })).issuemillRepo,
  )
    .toBe(`neatsoft-dev/issuemill`)
  for (const bad of [`not-a-slug`, `a/b/c`, `-org/repo`]) {
    expect(() => readInstall(env({ ...BASE, ENGINE_ISSUEMILL_REPO: bad })))
      .toThrow(`ENGINE_ISSUEMILL_REPO`)
  }
})

Deno.test(`issuemill and paused ringmaster coexist without folderProjects collisions`, () => {
  setInstall(
    readInstall(env({
      ENGINE_OWNER: `acme`,
      ENGINE_CODE_ROOT: `/c`,
      ENGINE_ISSUEMILL_REPO: `neatsoft-dev/issuemill`,
      ENGINE_CHECKOUTS: `neatsoft-dev/issuemill=issuemill,spy4x/ringmaster=issuemill-private`,
    })),
  )
  try {
    expect(checkoutOf(`neatsoft-dev/issuemill`)).toBe(`/c/issuemill`)
    expect(checkoutOf(`issuemill`)).toBe(`/c/issuemill`)
    expect(checkoutOf(`spy4x/ringmaster`)).toBe(`/c/issuemill-private`)
    expect(checkoutOf(`ringmaster`)).toBe(`/c/issuemill-private`)
    expect(() => checkoutOf(`spy4x/issuemill`)).toThrow(`No checkout for spy4x/issuemill`)
    expect(codeProject(null, `/c/issuemill`)).toBe(`issuemill`)
    expect(codeProject(null, `/c/worktrees/issuemill/feat/x`)).toBe(`issuemill`)
    expect(codeProject(null, `/c/issuemill-private`)).toBe(`ringmaster`)
    expect(slugProject(`-c-issuemill`, [])).toBe(`issuemill`)
    expect(slugProject(`-c-issuemill-private`, [])).toBe(`ringmaster`)
  } finally {
    setInstall(TEST_INSTALL)
  }
})

Deno.test(`ENGINE_ISSUEMILL_REPO maps the default issuemill folder to issuemill without ENGINE_CHECKOUTS`, () => {
  setInstall(
    readInstall(env({
      ENGINE_OWNER: `acme`,
      ENGINE_CODE_ROOT: `/c`,
      ENGINE_ISSUEMILL_REPO: `neatsoft-dev/issuemill`,
    })),
  )
  try {
    expect(checkoutOf(`neatsoft-dev/issuemill`)).toBe(`/c/issuemill`)
    expect(codeProject(null, `/c/issuemill`)).toBe(`issuemill`)
    expect(slugProject(`-c-issuemill`, [])).toBe(`issuemill`)
  } finally {
    setInstall(TEST_INSTALL)
  }
})

Deno.test(`checkoutOf matches ENGINE_CHECKOUTS case-insensitively when repos coexist`, () => {
  setInstall(
    readInstall(env({
      ENGINE_OWNER: `acme`,
      ENGINE_CODE_ROOT: `/c`,
      ENGINE_ISSUEMILL_REPO: `neatsoft-dev/issuemill`,
      ENGINE_CHECKOUTS: `neatsoft-dev/issuemill=issuemill,spy4x/ringmaster=issuemill-private`,
    })),
  )
  try {
    expect(checkoutOf(`Spy4x/RingMaster`)).toBe(`/c/issuemill-private`)
    expect(checkoutOf(`RingMaster`)).toBe(`/c/issuemill-private`)
    expect(checkoutOf(`NeatSoft-Dev/IssueMill`)).toBe(`/c/issuemill`)
    expect(() => checkoutOf(`Spy4x/IssueMill`)).toThrow(`No checkout for Spy4x/IssueMill`)
  } finally {
    setInstall(TEST_INSTALL)
  }
})

Deno.test(`checkoutOf keeps legacy issuemill folder when ENGINE_ISSUEMILL_REPO is unset`, () => {
  setInstall(
    readInstall(env({
      ENGINE_OWNER: `acme`,
      ENGINE_CODE_ROOT: `/c`,
      ENGINE_CHECKOUTS: `spy4x/ringmaster=private`,
    })),
  )
  try {
    expect(checkoutOf(`spy4x/ringmaster`)).toBe(`/c/issuemill`)
    expect(checkoutOf(`spy4x/issuemill`)).toBe(`/c/issuemill`)
    expect(checkoutOf(`ringmaster`)).toBe(`/c/issuemill`)
  } finally {
    setInstall(TEST_INSTALL)
  }
})

Deno.test(`checkoutOf honours ENGINE_CHECKOUTS when ENGINE_ISSUEMILL_REPO is explicitly set to default`, () => {
  setInstall(
    readInstall(env({
      ENGINE_OWNER: `acme`,
      ENGINE_CODE_ROOT: `/c`,
      ENGINE_ISSUEMILL_REPO: `spy4x/issuemill`,
      ENGINE_CHECKOUTS: `spy4x/ringmaster=private`,
    })),
  )
  try {
    expect(checkoutOf(`spy4x/ringmaster`)).toBe(`/c/private`)
    expect(checkoutOf(`ringmaster`)).toBe(`/c/private`)
    expect(checkoutOf(`spy4x/issuemill`)).toBe(`/c/issuemill`)
  } finally {
    setInstall(TEST_INSTALL)
  }
})
