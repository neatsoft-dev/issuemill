import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type { Exec } from "@server/engine-queue/+lib.ts"
import {
  ATTEMPTS,
  type ExperimentDeps,
  experimentRow,
  LOG_FILE,
  LOG_HEADER,
  main,
  TITLE,
} from "./experiment.ts"

const MEMORY = `/home/u/sync/code/memory`
const URL = `https://github.com/acme/memory/pull/7`
const NOW = new Date(2026, 10, 19, 0, 16)
const PR_IS_MINE = `/home/u/sync/code/dotfiles/tools/pr-is-mine.sh`

interface World {
  deps: ExperimentDeps
  calls: string[][]
  /** Every file the fake holds, by path. */
  files: Map<string, string>
  /** Temporary folders made, and those removed. */
  made: string[]
  removed: string[]
  /** Every text the fake secret scan saw; it passes them all. */
  scanned: string[]
}

/**
 * A fake `git` and `gh`: every call is recorded and succeeds, except the ones `fail` answers a
 * stderr for. `worktree add` fills the worktree with `origin/main`'s log, when `log` is set, and
 * `gh pr view` answers `state`. A folder's removal is recorded among the calls, to hold its order.
 */
function world(
  fail: (argv: string[], call: number) => string | null = () => null,
  log: string | null = `${LOG_HEADER}- old row\n`,
  state = `CLOSED`,
): World {
  const calls: string[][] = []
  const files = new Map<string, string>()
  const made: string[] = []
  const removed: string[] = []
  const scanned: string[] = []
  let ids = 0
  const exec: Exec = (argv) => {
    calls.push(argv)
    const stderr = fail(argv, calls.length)
    if (stderr !== null) return Promise.resolve({ success: false, code: 1, stdout: ``, stderr })
    if (argv[3] === `worktree` && argv[4] === `add` && log !== null) {
      files.set(`${argv.at(-2)}/${LOG_FILE}`, log)
    }
    const answers: Record<string, string> = { create: URL, view: state }
    const stdout = argv[0] === `gh` ? `${answers[argv[2]] ?? ``}\n` : ``
    return Promise.resolve({ success: true, code: 0, stdout, stderr: `` })
  }
  return {
    calls,
    files,
    made,
    removed,
    scanned,
    deps: {
      exec,
      scan: (text) => {
        scanned.push(text)
        return Promise.resolve(true)
      },
      files: {
        makeTempDir: (parent) => {
          made.push(`${parent}/tmp-${made.length + 1}`)
          return Promise.resolve(made.at(-1)!)
        },
        removeTree: (path) => {
          removed.push(path)
          calls.push([`removeTree`, path])
          return Promise.resolve()
        },
        exists: (path) => Promise.resolve(files.has(path)),
        mkdirp: () => Promise.resolve(),
        writeText: (path, content) => {
          files.set(path, content)
          return Promise.resolve()
        },
        appendText: (path, content) => {
          files.set(path, (files.get(path) ?? ``) + content)
          return Promise.resolve()
        },
      },
      memory: MEMORY,
      tmp: `/tmp`,
      prIsMine: PR_IS_MINE,
      runId: `run-1`,
      now: () => NOW,
      id: () => `id-${++ids}`,
    },
  }
}

/** The calls of one attempt that lands, in order. */
function landing(tree: string, id: string): string[][] {
  const branch = `experiment/${id}`
  return [
    [`git`, `-C`, MEMORY, `fetch`, `-q`, `origin`, `main`],
    [`git`, `-C`, MEMORY, `worktree`, `add`, `-q`, `-b`, branch, tree, `origin/main`],
    [`git`, `-C`, tree, `add`, `--`, LOG_FILE],
    [`git`, `-C`, tree, `commit`, `-q`, `-m`, TITLE],
    [`git`, `-C`, tree, `push`, `-q`, `origin`, `HEAD:refs/heads/${branch}`],
    [
      `gh`,
      `pr`,
      `create`,
      `--base`,
      `main`,
      `--head`,
      branch,
      `--title`,
      TITLE,
      `--body`,
      `<!-- agent -->\nOne row for \`${LOG_FILE}\`, from \`engine:experiment\`.`,
      `--repo`,
      `acme/memory`,
    ],
    [PR_IS_MINE, `acme/memory`, `7`, tree],
    [`gh`, `pr`, `merge`, URL, `--squash`, `--delete-branch`, `--repo`, `acme/memory`],
    [`git`, `-C`, MEMORY, `worktree`, `remove`, `--force`, tree],
    [`removeTree`, tree.slice(0, tree.lastIndexOf(`/`))],
    [`git`, `-C`, MEMORY, `worktree`, `prune`],
    [`git`, `-C`, MEMORY, `branch`, `-D`, branch],
  ]
}

Deno.test(`a row lands from a worktree on its PR's branch, proven by pr-is-mine before the merge`, async () => {
  const w = world()
  expect(await main([`kept`, `#12:`, `0 reverts`], w.deps)).toEqual({
    code: 0,
    text: `logged: ${URL}`,
  })
  const tree = `/tmp/tmp-1/memory`
  expect(w.calls).toEqual(landing(tree, `id-1`))
  expect(w.files.get(`${tree}/${LOG_FILE}`)).toBe(
    `${LOG_HEADER}- old row\n- 2026-11-19 00:16, run run-1: kept #12: 0 reverts\n`,
  )
  expect(w.removed).toEqual([`/tmp/tmp-1`])
  // Nothing is written to the main checkout: every file is inside the temporary worktree.
  expect([...w.files.keys()].every((path) => path.startsWith(`${tree}/`))).toBe(true)
})

Deno.test(`a log that origin/main lacks starts with its header`, async () => {
  const w = world(() => null, null)
  expect((await main([`first`], w.deps)).code).toBe(0)
  expect(w.files.get(`/tmp/tmp-1/memory/${LOG_FILE}`)).toBe(
    `${LOG_HEADER}- 2026-11-19 00:16, run run-1: first\n`,
  )
})

Deno.test(`the row's text reaches no program's argument and stays on one line`, async () => {
  const text = [`--delete-branch`, `-m`, `x\n- 2026-01-01 00:00, run forged: row`, `$(rm -rf ~)`]
  const w = world()
  expect((await main(text, w.deps)).code).toBe(0)
  const argv = w.calls.flat().join(` `)
  for (const part of [`forged`, `rm -rf`, `x\n`]) expect(argv).not.toContain(part)
  expect(w.calls.flat().filter((arg) => arg === `--delete-branch`).length).toBe(1)
  const rows = w.files.get(`/tmp/tmp-1/memory/${LOG_FILE}`)!.split(`\n`).filter(Boolean)
  expect(rows.at(-1)).toBe(
    `- 2026-11-19 00:16, run run-1: --delete-branch -m x - 2026-01-01 00:00, run forged: row ` +
      `$(rm -rf ~)`,
  )
})

Deno.test(`a failed attempt starts again from a fresh origin/main and a fresh worktree`, async () => {
  let pushes = 0
  const w = world((argv) => argv[3] === `push` && ++pushes < 3 ? `rejected` : null)
  expect(await main([`row`], w.deps)).toEqual({ code: 0, text: `logged: ${URL}` })
  expect(w.calls.filter((argv) => argv[3] === `fetch`).length).toBe(3)
  expect(w.calls.filter((argv) => argv[3] === `worktree` && argv[4] === `remove`).length).toBe(3)
  expect(w.removed).toEqual([`/tmp/tmp-1`, `/tmp/tmp-2`, `/tmp/tmp-3`])
  expect(w.calls.slice(-12)).toEqual(landing(`/tmp/tmp-3/memory`, `id-3`))
})

Deno.test(`a pull request that does not merge is closed with its branch, then tried again`, async () => {
  let merges = 0
  const w = world((argv) => argv[2] === `merge` && ++merges === 1 ? `not mergeable` : null)
  expect((await main([`row`], w.deps)).code).toBe(0)
  expect(w.calls.filter((argv) => argv[2] === `close`)).toEqual([
    [`gh`, `pr`, `close`, URL, `--delete-branch`, `--repo`, `acme/memory`],
  ])
  expect(w.calls.filter((argv) => argv[2] === `create`).length).toBe(2)
  // The state is read after the close: a closed pull request can no longer merge.
  const verbs = w.calls.filter((argv) => argv[0] === `gh`).map((argv) => argv[2])
  expect(verbs.slice(0, 4)).toEqual([`create`, `merge`, `close`, `view`])
  expect(w.calls.find((argv) => argv[2] === `view`)).toEqual(
    [`gh`, `pr`, `view`, URL, `--json`, `state`, `--jq`, `.state`, `--repo`, `acme/memory`],
  )
})

const pushesAndCreates = (w: World) => [
  w.calls.filter((argv) => argv[3] === `push`).length,
  w.calls.filter((argv) => argv[2] === `create`).length,
]

for (
  const reason of [`manual merge required`, `no such project`, `could not verify merge permission`]
) {
  Deno.test(`the retro closes one PR and stops when Issuemill reports ${reason}`, async () => {
    const refusal = `gh: Issuemill ${reason}`
    const w = world((argv) => argv[2] === `merge` ? refusal : null)
    expect(await main([`row`], w.deps)).toEqual({
      code: 1,
      text: `not logged: gh pr merge failed: ${refusal}`,
    })
    expect(w.calls.filter(([cmd]) => cmd === `gh`).map((argv) => argv[2])).toEqual([
      `create`,
      `merge`,
      `close`,
      `view`,
    ])
    expect(w.removed).toHaveLength(1)
  })
}

Deno.test(`a merge that lands and then times out is logged, once`, async () => {
  const w = world(() => null, undefined, `MERGED`)
  const { exec } = w.deps
  w.deps.exec = (argv, options) =>
    argv[2] === `merge`
      ? Promise.reject(new DOMException(`Signal timed out.`, `TimeoutError`))
      : exec(argv, options)
  expect(await main([`row`], w.deps)).toEqual({ code: 0, text: `logged: ${URL}` })
  expect(pushesAndCreates(w)).toEqual([1, 1])
})

for (
  const [name, state, viewError] of [
    [`still open`, `OPEN`, null],
    [`empty`, ``, null],
    [`unreadable`, `CLOSED`, `HTTP 502`],
  ] as const
) {
  Deno.test(`a failed merge whose PR's state is ${name} is not tried again, naming the PR`, async () => {
    const w = world(
      (argv) => argv[2] === `merge` ? `timeout` : argv[2] === `view` ? viewError : null,
      undefined,
      state,
    )
    expect(await main([`row`], w.deps)).toEqual({
      code: 1,
      text: `not logged: gh pr merge failed: timeout; ${URL} may have merged, ` +
        `so it was not tried again`,
    })
    expect(pushesAndCreates(w)).toEqual([1, 1])
  })
}

Deno.test(`a pull request pr-is-mine refuses is closed with its branch, never merged`, async () => {
  const w = world((argv) =>
    argv[0] === PR_IS_MINE ? `pr-is-mine: the head is not the worktree's commit.` : null
  )
  expect(await main([`row`], w.deps)).toEqual({
    code: 1,
    text: `not logged: pr-is-mine.sh failed: pr-is-mine: the head is not the worktree's commit.`,
  })
  expect(w.calls.some((argv) => argv[2] === `merge`)).toBe(false)
  expect(w.calls.filter((argv) => argv[2] === `close`)).toEqual(
    Array(ATTEMPTS).fill([`gh`, `pr`, `close`, URL, `--delete-branch`, `--repo`, `acme/memory`]),
  )
})

Deno.test(`a merge the gh shim refuses after pr-is-mine passed closes the PR and is not logged`, async () => {
  const w = world((argv) =>
    argv[2] === `merge` ? `harness-rules: PR #7 has not passed tools/pr-is-mine.sh` : null
  )
  expect(await main([`row`], w.deps)).toEqual({
    code: 1,
    text: `not logged: gh pr merge failed: harness-rules: PR #7 has not passed tools/pr-is-mine.sh`,
  })
  expect(w.calls.filter((argv) => argv[0] === PR_IS_MINE).length).toBe(ATTEMPTS)
  expect(w.calls.filter((argv) => argv[2] === `close`).length).toBe(ATTEMPTS)
})

/** The clean-up of one attempt, in order: `branch -D` refuses while a stale entry is left. */
const cleanup = (n: number) => [
  [`git`, `-C`, MEMORY, `worktree`, `remove`, `--force`, `/tmp/tmp-${n}/memory`],
  [`removeTree`, `/tmp/tmp-${n}`],
  [`git`, `-C`, MEMORY, `worktree`, `prune`],
  [`git`, `-C`, MEMORY, `branch`, `-D`, `experiment/id-${n}`],
]

Deno.test(`a failed worktree removal is pruned after its folder goes, before the branch`, async () => {
  const w = world((argv) => argv[4] === `remove` ? `fatal: locked` : null)
  expect((await main([`row`], w.deps)).code).toBe(0)
  expect(w.calls.slice(-4)).toEqual(cleanup(1))
})

Deno.test(`the local branch is deleted after the worktree, on success and on failure`, async () => {
  const ok = world()
  expect((await main([`row`], ok.deps)).code).toBe(0)
  expect(ok.calls.slice(-4)).toEqual(cleanup(1))
  expect(ok.removed).toEqual([`/tmp/tmp-1`])
  const failed = world((argv) => argv[3] === `commit` ? `nothing to commit` : null)
  expect((await main([`row`], failed.deps)).code).toBe(1)
  expect(failed.calls.filter((argv) => argv[3] === `branch`)).toEqual(
    [1, 2, 3].map((n) => [`git`, `-C`, MEMORY, `branch`, `-D`, `experiment/id-${n}`]),
  )
  expect(failed.calls.filter((argv) => argv[4] === `remove`).length).toBe(ATTEMPTS)
  expect(failed.removed).toEqual([`/tmp/tmp-1`, `/tmp/tmp-2`, `/tmp/tmp-3`])
})

Deno.test(`after ${ATTEMPTS} failed attempts the row is not logged, with the last reason`, async () => {
  const w = world((argv) => argv[3] === `push` ? `remote:\n  rejected` : null)
  expect(await main([`row`], w.deps)).toEqual({
    code: 1,
    text: `not logged: git push failed: remote: rejected`,
  })
  expect(w.calls.filter((argv) => argv[3] === `push`).length).toBe(ATTEMPTS)
  expect(w.calls.filter((argv) => argv[3] === `worktree` && argv[4] === `remove`).length)
    .toBe(ATTEMPTS)
  expect(w.removed.length).toBe(ATTEMPTS)
})

Deno.test(`a worktree that could not be added is not removed, but its branch and folder are`, async () => {
  // A failed `worktree add -b` can still have made the branch, such as when the path exists.
  const w = world((argv) => argv[4] === `add` ? `fatal: no origin/main` : null)
  const outcome = await main([`row`], w.deps)
  expect(outcome).toEqual({
    code: 1,
    text: `not logged: git worktree failed: fatal: no origin/main`,
  })
  expect(w.calls.some((argv) => argv[4] === `remove`)).toBe(false)
  expect(w.calls.filter((argv) => argv[3] === `branch`).length).toBe(ATTEMPTS)
  expect(w.removed).toEqual([`/tmp/tmp-1`, `/tmp/tmp-2`, `/tmp/tmp-3`])
})

Deno.test(`an empty row exits 2 and runs nothing`, async () => {
  for (const args of [[], [``], [` `, `\n`]]) {
    const w = world()
    const outcome = await main(args, w.deps)
    expect(outcome.code).toBe(2)
    expect(outcome.text).toContain(`empty experiment row`)
    expect(w.calls).toEqual([])
    expect(w.scanned).toEqual([])
  }
})

Deno.test(`the secret scan sees the exact row once, before any program runs`, async () => {
  const w = world()
  const seen: number[] = []
  w.deps.scan = (text) => {
    w.scanned.push(text)
    seen.push(w.calls.length)
    return Promise.resolve(true)
  }
  expect((await main([`kept`, `#12:`, `0 reverts`], w.deps)).code).toBe(0)
  expect(w.scanned).toEqual([`- 2026-11-19 00:16, run run-1: kept #12: 0 reverts\n`])
  expect(seen).toEqual([0])
})

const TOKEN_ROW = [`token`, `ghp_aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY2zA4`] // gitleaks:allow

Deno.test(`a row the secret scan flags is not logged, runs no program and writes no file`, async () => {
  const w = world()
  w.deps.scan = (text) => {
    w.scanned.push(text)
    return Promise.resolve(false)
  }
  const outcome = await main(TOKEN_ROW, w.deps)
  expect(w.calls).toEqual([])
  expect(outcome).toEqual({ code: 1, text: `not logged: the row failed the secret scan` })
  expect(w.scanned.length).toBe(1)
  expect(w.files.size).toBe(0)
  expect(w.made).toEqual([])
  expect(outcome.text).not.toContain(TOKEN_ROW[1])
})

Deno.test(`a secret scan that throws refuses the row like a finding`, async () => {
  const w = world()
  w.deps.scan = () => Promise.reject(new Error(`gitleaks: ${TOKEN_ROW[1]}`))
  const outcome = await main(TOKEN_ROW, w.deps)
  expect(outcome).toEqual({ code: 1, text: `not logged: the row failed the secret scan` })
  expect(w.calls).toEqual([])
  expect(w.files.size).toBe(0)
})

Deno.test(`a row outside a run says run none`, () => {
  expect(experimentRow(` a  b `, null, NOW)).toBe(`- 2026-11-19 00:16, run none: a b\n`)
})
