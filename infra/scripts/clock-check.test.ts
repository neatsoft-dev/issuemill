import { expect } from "@std/expect"
import { fromFileUrl } from "@std/path"
import { clockBoundLines } from "./clock-check.ts"

// Built from parts, so this file never holds a bound the check would count.
const PERF_NOW = [`performance`, `now()`].join(`.`)
const DATE_NOW = [`Date`, `now()`].join(`.`)

/** The 1-based lines `clockBoundLines` reports for `lines` joined into one source. */
const hits = (...lines: string[]) => clockBoundLines(lines.join(`\n`))

Deno.test(`an upper bound on performance.now() minus a start is a hit`, () => {
  expect(hits(`expect(${PERF_NOW} - started).toBeLessThan(1_000)`)).toEqual([1])
})

Deno.test(`an inclusive upper bound on Date.now() minus a start is a hit`, () => {
  expect(hits(`expect(${DATE_NOW} - started).toBeLessThanOrEqual(8_000)`)).toEqual([1])
})

Deno.test(`a bound on a variable measured from the clock is a hit on the assertion line`, () => {
  expect(hits(`const ms = ${DATE_NOW} - started`, `run()`, `expect(ms).toBeLessThan(2_500)`))
    .toEqual([3])
})

Deno.test(`a bound on a measured duration converted to seconds is a hit`, () => {
  expect(hits(
    `const seconds = (${PERF_NOW} - started) / 1000`,
    `expect(seconds).toBeLessThan(30)`,
  )).toEqual([2])
})

Deno.test(`assert with a less-than on a measured variable is a hit`, () => {
  expect(hits(`const elapsed = ${PERF_NOW} - t0`, `assert(elapsed < 1000)`)).toEqual([2])
})

Deno.test(`assertLess and assertLessOrEqual on a measured duration are hits`, () => {
  expect(hits(
    `assertLess(${PERF_NOW} - t0, 500)`,
    `const elapsed = ${PERF_NOW} - t0`,
    `assertLessOrEqual(elapsed, 500)`,
  )).toEqual([1, 3])
})

Deno.test(`a fixture dated in the past is no hit`, () => {
  expect(hits(
    `const old = new Date(${DATE_NOW} - 60_000)`,
    `expect(old).toBeLessThan(new Date())`,
  )).toEqual([])
})

Deno.test(`a deadline in the past is no hit`, () => {
  expect(hits(`undo.value = { id: "n1", until: ${DATE_NOW} - 1 }`)).toEqual([])
})

Deno.test(`a timestamp bounded by the current time is no hit`, () => {
  expect(hits(`expect(post.publishAt.getTime()).toBeLessThanOrEqual(Date.now())`)).toEqual([])
})

Deno.test(`a duration setting that is not measured from the clock is no hit`, () => {
  expect(hits(`expect(toast.duration).toBeLessThanOrEqual(10_000)`)).toEqual([])
})

Deno.test(`a bound on a variable from a fake clock is no hit`, () => {
  expect(hits(`const ms = clock.now() - started`, `expect(ms).toBeLessThan(100)`)).toEqual([])
})

Deno.test(`a lower bound on a measured duration is no hit`, () => {
  expect(hits(`const ms = ${DATE_NOW} - started`, `expect(ms).toBeGreaterThan(900)`)).toEqual([])
})

const SCRIPT = fromFileUrl(new URL(`./clock-check.ts`, import.meta.url))
const ALLOW = `infra/scripts/clock-check.allow`
const BOUND = `expect(${PERF_NOW} - started).toBeLessThan(1_000)`

/**
 * Runs the check as `deno task clock:check` does, in a temp git repo tracking `files` and holding
 * `allow` as its allowance file; `untracked` files are written but never added.
 */
async function runCheck(
  files: Record<string, string>,
  allow: string,
  untracked: Record<string, string> = {},
) {
  const dir = await Deno.makeTempDir()
  try {
    const git = (...args: string[]) => new Deno.Command(`git`, { args, cwd: dir }).output()
    await git(`init`, `-q`)
    for (const [path, text] of Object.entries(files)) {
      await Deno.writeTextFile(`${dir}/${path}`, text)
    }
    await git(`add`, `.`)
    for (const [path, text] of Object.entries(untracked)) {
      await Deno.writeTextFile(`${dir}/${path}`, text)
    }
    await Deno.mkdir(`${dir}/infra/scripts`, { recursive: true })
    await Deno.writeTextFile(`${dir}/${ALLOW}`, allow)
    const { code, stdout, stderr } = await new Deno.Command(Deno.execPath(), {
      args: [`run`, `--no-config`, `--allow-read`, `--allow-run=git`, SCRIPT],
      cwd: dir,
    }).output()
    const decoder = new TextDecoder()
    return { code, output: decoder.decode(stdout) + decoder.decode(stderr) }
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

Deno.test(`the check passes when each file stays within its allowance`, async () => {
  const { code, output } = await runCheck(
    { "a.test.ts": [BOUND, BOUND].join(`\n`), "b.test.ts": `expect(1).toBe(1)` },
    `# today's bounds\n2 a.test.ts\n`,
  )
  expect(output).toBe(``)
  expect(code).toBe(0)
})

Deno.test(`the check fails and names the file and line of a bound over the allowance`, async () => {
  const { code, output } = await runCheck(
    { "a.test.ts": [BOUND, BOUND].join(`\n`), "b.test.tsx": [`run()`, BOUND].join(`\n`) },
    `2 a.test.ts\n`,
  )
  expect(output).toContain(`  b.test.tsx:2`)
  expect(output).not.toContain(`a.test.ts:`)
  expect(output).toContain(`Count the work, not the clock`)
  expect(code).toBe(1)
})

Deno.test(`the check passes with a note to lower an allowance above the count`, async () => {
  const { code, output } = await runCheck(
    { "a.test.ts": BOUND },
    `3 a.test.ts\n1 gone.test.ts\n`,
  )
  expect(output).toContain(`a.test.ts: 1 found, 3 allowed`)
  expect(output).toContain(`gone.test.ts: 0 found, 1 allowed`)
  expect(code).toBe(0)
})

Deno.test(`the check fails on a malformed allowance line`, async () => {
  const { code, output } = await runCheck({ "a.test.ts": BOUND }, `1 a.test.ts\ntwo b.test.ts\n`)
  expect(output).toContain(`${ALLOW}:2`)
  expect(code).toBe(1)
})

Deno.test(`the check ignores an untracked test file`, async () => {
  const { code, output } = await runCheck({ "a.test.ts": `run()` }, ``, { "new.test.ts": BOUND })
  expect(output).toBe(``)
  expect(code).toBe(0)
})
