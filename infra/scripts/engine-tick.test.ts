import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import type { runCommand } from "@spy4x/platform/server/run-command"
import { hostMainPipeline, PERMISSIONS, readPressure } from "./engine-tick.ts"

const PRESSURE = `some avg10=0.00 avg60=12.50 avg300=0.00 total=1\n`

/**
 * The permission flags in `command`, without its env files' flags, the inner one of the host
 * substitution's included. A `$(…)` inside a flag holds spaces, so a word runs on until the
 * substitution closes.
 */
const flagsOf = (command: string): string[] =>
  (command.replace(/--env-file=\$\(.*?\) /g, ``).match(/(?:\$\([^)]*\)|\S)+/g) ?? [])
    .filter((word) => word.startsWith(`-`))

Deno.test(`the engine:tick task may run gh, /usr/bin/cat and gitleaks and no other program, and read the accounts file the env file names`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const flags = flagsOf(config.tasks[`engine:tick`].command)
  expect(flags).toEqual(flagsOf(PERMISSIONS.join(` `)))
  expect(flags).toContain(
    `-N=$DB_HOST:$DB_PORT,jsr.io$(deno run --no-prompt -E=ENGINE_NTFY_URL,ENGINE_WOODPECKER_URL,ENGINE_ACCOUNTS_FILE -R ./infra/scripts/engine-net-hosts.ts)`,
  )
  // The accounts file comes from the env file too, so a hand run reads the one it names.
  expect(flags).toContain(
    `-R=./infra/envs/.env.accounts$(deno run --no-prompt -E=ENGINE_ACCOUNTS_FILE ./infra/scripts/engine-read-paths.ts)`,
  )
  expect(flags.filter((flag) => flag.startsWith(`--allow-run`) || flag.startsWith(`-A`))).toEqual([
    `--allow-run=gh,/usr/bin/cat,gitleaks`,
  ])
})

Deno.test(`the pressure is read by cat with fixed arguments and a deadline`, async () => {
  const calls: { argv: readonly string[]; signal?: AbortSignal }[] = []
  const run: typeof runCommand = (argv, options) => {
    calls.push({ argv, signal: options?.signal })
    return Promise.resolve({ success: true, code: 0, stdout: PRESSURE, stderr: `` })
  }
  expect(await readPressure(run)).toBe(PRESSURE)
  expect(calls.map((call) => call.argv)).toEqual([
    [`/usr/bin/cat`, `/proc/pressure/cpu`],
  ])
  expect(calls[0].signal).toBeInstanceOf(AbortSignal)
})

Deno.test(`a cat that exits non-zero reads as unreadable, whatever it printed`, async () => {
  const run: typeof runCommand = () =>
    Promise.resolve({ success: false, code: 1, stdout: PRESSURE, stderr: `denied` })
  expect(await readPressure(run)).toBe(null)
})

Deno.test(`a cat that cannot start or throws reads as unreadable`, async () => {
  const unstarted: typeof runCommand = () =>
    Promise.resolve({ success: false, code: -1, stdout: ``, stderr: `no`, error: `no` })
  expect(await readPressure(unstarted)).toBe(null)
  expect(await readPressure(() => Promise.reject(new Error(`spawn failed`)))).toBe(null)
})

Deno.test(`hostMainPipeline forwards requiredChecks to checkRequests`, async () => {
  const commit = `a`.repeat(40)
  const edit = {
    number: 40,
    event: `pull_request_metadata`,
    ref: `refs/pull/17/head`,
    commit,
    refspec: `now/change:main`,
    author: `acme`,
    status: `success`,
    workflows: [{ name: `ready` }],
  }
  const source = {
    number: 30,
    event: `pull_request`,
    ref: `refs/pull/17/head`,
    commit,
    refspec: `now/change:main`,
    author: `acme`,
    status: `success`,
    workflows: [{ name: `wip` }],
  }
  const posts: string[] = []
  const host = {
    accountsFile: `/dev/null`,
    readText: () => Promise.resolve(`WOODPECKER_CI_TOKEN=tok\n`),
    fetch: (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (init?.method === `POST`) posts.push(url)
      if (url.includes(`/api/repos/lookup/`)) {
        return Promise.resolve(Response.json({ id: 7, full_name: `acme/issuemill` }))
      }
      if (url.includes(`event=push`)) {
        return Promise.resolve(
          Response.json([{
            number: 5,
            event: `push`,
            ref: `refs/heads/main`,
            commit,
            status: `success`,
          }]),
        )
      }
      if (url.includes(`event=pull_request_metadata`)) return Promise.resolve(Response.json([edit]))
      if (url.includes(`ref=refs%2Fpull%2F17%2Fhead`)) {
        return Promise.resolve(Response.json([edit, source]))
      }
      if (url.endsWith(`/pipelines/40`)) return Promise.resolve(Response.json(edit))
      if (url.endsWith(`/pipelines/30`)) return Promise.resolve(Response.json(source))
      return Promise.resolve(Response.json({}))
    },
  }
  const checked: string[] = []
  const read = hostMainPipeline(
    {
      mergeView: () =>
        Promise.resolve({
          title: `Ready`,
          author: { login: `acme` },
          state: `OPEN` as const,
          isDraft: false,
          headRefOid: commit,
          headRefName: `now/change`,
          baseRefName: `main`,
          isCrossRepository: false,
          statusCheckRollup: [{ context: `ci`, name: `ci` }],
          mergeable: `MERGEABLE` as const,
          mergeStateStatus: `CLEAN` as const,
          comments: [],
          closingIssuesReferences: [],
        }),
    },
    () => Promise.resolve(undefined),
    (repo) => {
      checked.push(repo)
      return Promise.resolve([`ci`])
    },
    host,
  )
  await read(`acme/issuemill`)
  expect(checked).toEqual([`acme/issuemill`])
  expect(posts).toEqual([])
})
