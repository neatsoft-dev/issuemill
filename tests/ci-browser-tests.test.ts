/**
 * Holds which browser tests CI runs. On a pull request CI is two workflows that run at the same
 * time: `.woodpecker/ci.yml` (`check`, `secrets`, the stack's steps and the images) and
 * `.woodpecker/ci-browser.yml` (`browser`, `lighthouse`, `e2e-smoke`). A merge is
 * allowed on their pull-request checks alone, so ci-browser must run the smoke set (`SMOKE_SPECS`
 * of `infra/scripts/e2e-local-plan.ts`). The set must cover sign-in, answering a question,
 * stopping a run and changing a project limit. There are two exceptions. A pull request that
 * changes only Markdown outside the product (`markdown_only` in ci.yml) skips the steps that
 * start the stack. One that changes only such Markdown, engine server files, engine scripts,
 * integration tests or unit tests skips `browser` and `e2e-smoke` (`browser_skip` and
 * `smoke_skip` in ci-browser.yml), while ci.yml's steps still run for the code.
 * `browser` runs for a published guide. In both cases
 * ci-browser still runs its `ready` step, so the status the merge rule waits for arrives. A push
 * to `main` runs only `check`, `secrets` and the deployed images, and creates no ci-browser workflow. The
 * whole suite runs in the nightly cron run on `main`, where a red run is seen but blocks no pull
 * request by its checks and no push cancels it: `.woodpecker/e2e-nightly.yml` (`e2e-full`), in
 * shards, after ci-browser has ended.
 * `docs/browser-tests.md` and `docs/woodpecker-ci-setup.md` name the specs of the set. Lighthouse
 * measures in a stage of its own, with no other step of its workflow beside it. A pull request runs
 * it only when it changes a file the website is built from; the nightly run and a tag always
 * run it, and the e2e steps run whether it ran or not. A pull request measures only the quick pages
 * (spy4x/seed#876). A pull request builds images whose Dockerfile or shared inputs change.
 * Main builds the deployed images, the nightly run builds Node and Bun, and tags build both.
 * A pull request titled
 * `[WIP]` runs only `check` and `secrets` (`.woodpecker/wip.yml`), and removing
 * `[WIP]` from the title (`pull_request_metadata`) runs the same steps as a pull request, in
 * both workflows. A release waits for both (`.woodpecker/release.yml`).
 */

import { expect } from "@std/expect"
import { fromFileUrl, globToRegExp } from "@std/path"
import { parse } from "@std/yaml"
import { SMOKE_FLAG, SMOKE_SPECS } from "../infra/scripts/e2e-local-plan.ts"

const ROOT = new URL("../", import.meta.url)
const read = (path: string) => Deno.readTextFile(fromFileUrl(new URL(path, ROOT)))
// Each attempt has its own deadline: a stalled download never exits, so without one the retries
// never run and the step hangs until the pipeline's limit.
const threeAttempts = (command: string) => {
  const attempt = `timeout 300 ${command}`
  return `${attempt} || { sleep 10; ${attempt}; } || { sleep 30; ${attempt}; }`
}

const CI = ".woodpecker/ci.yml"
const BROWSER = ".woodpecker/ci-browser.yml"
const NIGHTLY = ".woodpecker/e2e-nightly.yml"
// Both stop after a few failed tests: with sign-in broken every test fails slowly, and a red
// check must not take the step's whole limit.
const SUITE = "deno task e2e:local --max-failures=10"
// The nightly run's form: Woodpecker writes each matrix value into `${SHARD}`.
const SHARDED_SUITE = `${SUITE} --shard=\${SHARD}`
const MANUAL_SHARDED_SUITE = `${SUITE} --retries=1 --shard=\${SHARD}`
const HOURLY_SHARDED_SUITE =
  `if [ "$\${CI_PIPELINE_EVENT}" = manual ]; then ${MANUAL_SHARDED_SUITE}; else ${SHARDED_SUITE}; fi`
const manualOnly = (command: string, retried: string) =>
  `if [ "$\${CI_PIPELINE_EVENT}" = manual ]; then ${retried}; else ${command}; fi`
const SMOKE = `deno task e2e:local ${SMOKE_FLAG} --max-failures=3`

/** A `path` condition: the list form holds include patterns only. */
type PathCondition = string | string[] | {
  include?: string | string[]
  exclude?: string | string[]
}

/** One condition of a Woodpecker `when`. */
interface Condition {
  event?: string | string[]
  branch?: string | string[]
  path?: PathCondition
  evaluate?: string
  status?: string | string[]
}

/** A `depends_on` entry: a step's name, or an object that may mark the dependency optional. */
type Dependency = string | { name: string; optional?: boolean }

/** The parts of a Woodpecker step, or of the workflow itself, that these tests read. */
export interface Step {
  when?: Condition | Condition[]
  commands?: string[]
  environment?: Record<string, string>
  failure?: string
  depends_on?: Dependency | Dependency[]
}

const list = <T>(value: T | T[] | undefined): T[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value]

/**
 * Whether a `path` condition holds for the `changed` files, as Woodpecker 3's `Path.Match` decides:
 * no changed file (`on_empty` defaults to true) holds; it fails when every changed file matches an
 * exclude pattern, or when include patterns are given and no changed file matches one. `**`
 * crosses folders and `*` does not.
 */
function pathHolds(path: PathCondition | undefined, changed: string[]): boolean {
  if (changed.length === 0) return true
  const form = typeof path === `object` && !Array.isArray(path) ? path : { include: path }
  const matcher = (patterns: string[]) => {
    const globs = patterns.map((pattern) => globToRegExp(pattern, { globstar: true }))
    return (file: string) => globs.some((glob) => glob.test(file))
  }
  const exclude = list(form.exclude)
  if (exclude.length > 0 && changed.every(matcher(exclude))) return false
  const include = list(form.include)
  return include.length === 0 || changed.some(matcher(include))
}

/**
 * Whether `step` runs for `event` on `branch` when the commit or pull request changes the files
 * `changed`. A step without `when` runs for every event, and a condition without `branch` holds on
 * every branch. Branch patterns are compared as plain names: this pipeline uses no glob. As in
 * Woodpecker, `path` counts on a pull request (with its title edits) and a push only, never on a
 * tag or a cron run. Separate tests cover the workflow-level `evaluate` filters.
 */
export function runsFor(
  step: Step,
  event: string,
  branch: string,
  changed: string[] = [],
): boolean {
  const conditions = list(step.when)
  if (conditions.length === 0) return true
  return conditions.some((condition) => {
    const events = list(condition.event)
    const branches = list(condition.branch)
    const pathCounts = [`pull_request`, `pull_request_metadata`, `push`].includes(event)
    return (events.length === 0 || events.includes(event)) &&
      (branches.length === 0 || branches.includes(branch)) &&
      (!pathCounts || pathHolds(condition.path, changed))
  })
}

/** Whether one of the step's commands is exactly `command`. A command in a comment is none. */
export function runs(step: Step, command: string): boolean {
  return list(step.commands).some((line) => line.trim() === command)
}

/** The names of the steps that run `command` for `event` on `branch` and fail the pipeline. */
export function blockingSteps(
  workflow: Step & { steps?: Record<string, Step> },
  command: string,
  event: string,
  branch: string,
  changed: string[] = [],
): string[] {
  if (!runsFor(workflow, event, branch, changed)) return []
  return Object.entries(workflow.steps ?? {})
    .filter(([, step]) =>
      runs(step, command) && runsFor(step, event, branch, changed) && step.failure !== "ignore"
    )
    .map(([name]) => name)
}

/**
 * The stages Woodpecker runs for `event` on `branch` when `changed` files changed, as lists of step
 * names. A step's stage is one past the latest stage of the steps it depends on, and a stage starts
 * only when the one before it has ended (the top of `.woodpecker/ci.yml`). As in Woodpecker 3, a
 * dependency on a step that does not run is dropped when it is optional, and fails the whole
 * pipeline otherwise: this throws then.
 */
export function stages(
  workflow: Step & { steps?: Record<string, Step> },
  event: string,
  branch: string,
  changed: string[] = [],
): string[][] {
  const steps = Object.entries(workflow.steps ?? {}).filter(([, step]) =>
    runsFor(step, event, branch, changed)
  )
  const names = new Set(steps.map(([name]) => name))
  const levels = new Map<string, number>()
  const level = (name: string): number => {
    const known = levels.get(name)
    if (known !== undefined) return known
    const deps = list(workflow.steps?.[name]?.depends_on).flatMap((dep) => {
      const { name: on, optional = false } = typeof dep === `string` ? { name: dep } : dep
      if (names.has(on)) return [on]
      if (optional) return []
      throw new Error(`${name} depends on ${on}, which does not run`)
    })
    const value = deps.length === 0 ? 0 : 1 + Math.max(...deps.map(level))
    levels.set(name, value)
    return value
  }
  const result: string[][] = []
  for (const [name] of steps) (result[level(name)] ??= []).push(name)
  return result.filter(Boolean)
}

/** A workflow: its own `when` and `depends_on`, and its steps. */
type Workflow = Step & { steps?: Record<string, Step> }

const workflow = async (path = CI) => parse(await read(path)) as Workflow
const browserWorkflow = () => workflow(BROWSER)
const nightlyWorkflow = () => workflow(NIGHTLY)

/**
 * The steps the CI workflows run for `event` on `main` when `changed` files changed, as one list.
 * A workflow whose own `when` does not hold for the event is not created and runs nothing.
 */
async function ranInCi(event: string, changed: string[] = []): Promise<string[]> {
  const ran: string[] = []
  for (const ci of [await workflow(), await browserWorkflow(), await nightlyWorkflow()]) {
    if (runsFor(ci, event, `main`, changed)) ran.push(...stages(ci, event, `main`, changed).flat())
  }
  return ran
}

Deno.test("a step runs for an event when it has no condition or one condition names the event and the branch", () => {
  expect(runsFor({}, "pull_request", "main")).toBe(true)
  expect(runsFor({ when: { event: "push", branch: "main" } }, "push", "main")).toBe(true)
  expect(runsFor({ when: { event: "push", branch: "main" } }, "push", "feature")).toBe(false)
  expect(runsFor({ when: { event: "push", branch: "main" } }, "pull_request", "main")).toBe(false)
  expect(runsFor({ when: [{ event: ["pull_request", "tag"] }] }, "tag", "main")).toBe(true)
  expect(runsFor({ when: [{ event: "tag" }, { event: "pull_request" }] }, "pull_request", "x"))
    .toBe(true)
  expect(runsFor({ when: [{ event: "tag" }] }, "pull_request", "main")).toBe(false)
})

Deno.test("a command counts only as a whole line, and a step that ignores its failure blocks nothing", () => {
  expect(runs({ commands: [`  ${SMOKE}  `] }, SMOKE)).toBe(true)
  expect(runs({ commands: [`# ${SMOKE}`] }, SMOKE)).toBe(false)
  expect(runs({ commands: [`${SUITE} ${SMOKE_FLAG}`] }, SUITE)).toBe(false)
  expect(runs({ commands: [`${SMOKE} || true`] }, SMOKE)).toBe(false)
  const steps = { smoke: { commands: [SMOKE], failure: "ignore" } }
  expect(blockingSteps({ steps }, SMOKE, "pull_request", "main")).toEqual([])
  const off = { when: { event: "push" }, steps: { smoke: { commands: [SMOKE] } } }
  expect(blockingSteps(off, SMOKE, "pull_request", "main")).toEqual([])
})

Deno.test("a step's stage comes after the latest stage of its dependencies, and a step that does not run has none", () => {
  const steps = {
    a: {},
    b: { depends_on: [`a`] },
    c: { depends_on: [`a`] },
    d: { depends_on: [`b`, `c`] },
    off: { when: { event: `push` }, depends_on: [`a`] },
  }
  expect(stages({ steps }, `pull_request`, `main`)).toEqual([[`a`], [`b`, `c`], [`d`]])
})

Deno.test("a dependency on a step that does not run is dropped when optional and fails the pipeline otherwise", () => {
  const off = { when: { event: `push` } }
  const optional = {
    steps: { a: {}, off, e: { depends_on: [`a`, { name: `off`, optional: true }] } },
  }
  expect(stages(optional, `pull_request`, `main`)).toEqual([[`a`], [`e`]])
  const required = { steps: { a: {}, off, e: { depends_on: [`a`, `off`] } } }
  expect(() => stages(required, `pull_request`, `main`)).toThrow(`e depends on off`)
})

Deno.test("a path condition needs one changed file to match on a pull request or a push, and counts on no tag", () => {
  const step = { when: { path: [`apps/mpa/**`, `docs/*.md`, `deno.lock`] } }
  expect(runsFor(step, `pull_request`, `x`, [`apps/mpa/routes/deep/index.tsx`])).toBe(true)
  expect(runsFor(step, `pull_request`, `x`, [`apps/api/x.ts`, `docs/billing.md`])).toBe(true)
  expect(runsFor(step, `push`, `main`, [`deno.lock`])).toBe(true)
  expect(runsFor(step, `pull_request`, `x`, [`apps/api/x.ts`])).toBe(false)
  expect(runsFor(step, `pull_request`, `x`, [`docs/screenshots/a.png`])).toBe(false)
  expect(runsFor(step, `push`, `main`, [`apps/mpa-other/x.ts`])).toBe(false)
  // No changed file listed: Woodpecker's `on_empty` defaults to running the step.
  expect(runsFor(step, `pull_request`, `x`, [])).toBe(true)
  expect(runsFor(step, `tag`, `x`, [`apps/api/x.ts`])).toBe(true)
})

Deno.test("an exclude condition fails only when every changed file matches it", () => {
  const step = { when: { path: { exclude: [`*.md`, `docs/**/*.md`] } } }
  expect(runsFor(step, `pull_request`, `x`, [`README.md`, `docs/a/b.md`])).toBe(false)
  expect(runsFor(step, `pull_request`, `x`, [`README.md`, `apps/api/x.ts`])).toBe(true)
  expect(runsFor(step, `pull_request`, `x`, [`apps/README.md`])).toBe(true)
  expect(runsFor(step, `pull_request`, `x`, [])).toBe(true)
  expect(runsFor(step, `tag`, `x`, [`README.md`])).toBe(true)
})

/** The stage of `name` in `list`, or -1 when it does not run. */
const stageOf = (list: string[][], name: string) => list.findIndex((names) => names.includes(name))

Deno.test("Lighthouse measures in a stage of its own on every event that runs it, with or without browser", async () => {
  // Lab performance falls when another step shares the CPU, and the budget then fails on noise.
  // A change to i18n/*.md skips `browser` and still runs Lighthouse, which must not then share
  // the first stage with `ready`.
  const ci = await browserWorkflow()
  const cases: [string, string[]][] = [
    [`pull_request`, [`apps/mpa/routes/index.tsx`]],
    [`pull_request`, [`i18n/TRANSLATING.md`]],
    [`cron`, []],
    [`tag`, []],
  ]
  for (const [event, changed] of cases) {
    const [step] = blockingSteps(ci, `deno task lighthouse`, event, `main`, changed)
    const stage = stages(ci, event, `main`, changed).find((names) => names.includes(step))
    expect({ event, changed, stage }).toEqual({ event, changed, stage: [`lighthouse`] })
  }
})

Deno.test("a pull request that changes only the API runs no Lighthouse and still runs the smoke set", async () => {
  const ci = await browserWorkflow()
  const changed = [`apps/api/x.ts`]
  expect(blockingSteps(ci, `deno task lighthouse`, `pull_request`, `main`, changed)).toEqual([])
  expect(blockingSteps(ci, SMOKE, `pull_request`, `main`, changed)).toEqual([`e2e-smoke`])
})

Deno.test("browser and smoke share the first stage and use separate Valkey services", async () => {
  const ci = await browserWorkflow()
  const cases: [string, string[]][] = [
    [`pull_request`, [`apps/api/x.ts`]],
    [`pull_request`, [`apps/mpa/routes/index.tsx`]],
    [`pull_request_metadata`, [BROWSER]],
    [`tag`, []],
  ]
  for (const [event, changed] of cases) {
    const [first] = stages(ci, event, `main`, changed)
    expect(first).toContain(`browser`)
    expect(first).toContain(`e2e-smoke`)
  }
  expect(ci.steps?.browser.environment?.KV_HOSTNAME).toBe(`valkey`)
  expect(ci.steps?.[`e2e-smoke`].environment?.KV_HOSTNAME).toBe(`valkey-smoke`)
})

Deno.test("a pull request that changes the website, its catalog, a published guide, the lockfile or ci-browser.yml runs Lighthouse", async () => {
  const ci = await browserWorkflow()
  const files = [
    `apps/mpa/routes/index.tsx`,
    `i18n/site/en.ts`,
    `docs/billing.md`,
    `deno.lock`,
    BROWSER,
  ]
  for (const file of files) {
    const steps = blockingSteps(ci, `deno task lighthouse`, `pull_request`, `main`, [file])
    expect({ file, steps }).toEqual({ file, steps: [`lighthouse`] })
  }
})

Deno.test("the nightly run and a tag run Lighthouse whatever they change, and a push to main never", async () => {
  const ci = await browserWorkflow()
  for (const event of [`cron`, `tag`]) {
    const steps = blockingSteps(ci, `deno task lighthouse`, event, `main`, [`apps/api/x.ts`])
    expect({ event, steps }).toEqual({ event, steps: [`lighthouse`] })
  }
  const website = [`apps/mpa/routes/index.tsx`]
  expect(blockingSteps(ci, `deno task lighthouse`, `push`, `main`, website)).toEqual([])
})

Deno.test("a pull request and its title edit measure the quick pages, and the nightly run and a tag every page", async () => {
  // run.sh measures every page unless LIGHTHOUSE_PAGES=quick; only a pull request and its title
  // edit may set it.
  const commands = list((await browserWorkflow()).steps?.lighthouse?.commands).map((line) =>
    line.trim()
  )
  const at = commands.indexOf(`deno task lighthouse`)
  expect(commands.slice(at - 1, at)).toEqual([
    `case "$\${CI_PIPELINE_EVENT}" in pull_request | pull_request_metadata | manual) export LIGHTHOUSE_PAGES=quick ;; esac`,
  ])
  expect(commands.filter((line) => line.includes(`LIGHTHOUSE_PAGES`))).toHaveLength(1)
})

const PORTABLE = {
  "image-node": `apps/api/dockerfile.node`,
  "image-bun": `apps/api/dockerfile.bun`,
  "image-mpa-node": `apps/mpa/dockerfile.node`,
  "image-mpa-bun": `apps/mpa/dockerfile.bun`,
}
const DEPLOYED = {
  "image-api": `apps/api/dockerfile`,
  "image-spa-prod": `apps/spa/dockerfile.prod`,
  "image-admin-prod": `apps/admin/dockerfile.prod`,
  "image-mpa-prod": `apps/mpa/dockerfile.prod`,
}
const IMAGES = Object.keys({ ...PORTABLE, ...DEPLOYED })

/** The image steps that run for `event` on `main` when `changed` files changed. */
const imagesFor = async (event: string, changed: string[]) => {
  const steps = (await workflow()).steps ?? {}
  return IMAGES.filter((name) => steps[name] && runsFor(steps[name], event, `main`, changed))
}

Deno.test("a source-only pull request or title edit builds no images and a tag builds all eight", async () => {
  const files = [
    `docs/screenshots/a.png`,
    `docs/billing.md`,
    `media/demo/music.opus`,
    `e2e/notes.e2e.ts`,
    `README.md`,
    `tests/x.test.ts`,
    `.claude/x.md`,
    `apps/mpa/routes/index.tsx`,
    `apps/api/+main.ts`,
    `libs/server/db/x.ts`,
    `i18n/de.json`,
    `docs/deploy.md`,
    `media/demo/demo.webm`,
    `infra/compose/x.yml`,
  ]
  for (const file of files) {
    for (const event of [`pull_request`, `pull_request_metadata`]) {
      expect(await imagesFor(event, [file])).toEqual([])
    }
  }
  expect(await imagesFor(`tag`, [`apps/api/+main.ts`])).toEqual(IMAGES)
})

Deno.test("a pull request or title edit builds each image whose Dockerfile or shared inputs changed (#1559)", async () => {
  for (const event of [`pull_request`, `pull_request_metadata`]) {
    for (const [name, file] of Object.entries({ ...DEPLOYED, ...PORTABLE })) {
      expect({ event, file, images: await imagesFor(event, [file]) }).toEqual({
        event,
        file,
        images: [name],
      })
    }
    expect(await imagesFor(event, [`Dockerfile.base`])).toEqual(Object.keys(DEPLOYED))
    for (
      const file of [`.dockerignore`, `deno.jsonc`, `deno.lock`, `linked.txt`, `.woodpecker/ci.yml`]
    ) {
      expect(await imagesFor(event, [file])).toEqual(IMAGES)
    }
  }
})

Deno.test("linked PRs fetch before builds and block release only after browser checks", async () => {
  for (const event of [`pull_request`, `pull_request_metadata`]) {
    const files = [`linked.txt`]
    const ci = stages(await workflow(), event, `main`, files)
    expect(ci[0]).toContain(`fetch-linked`)
    for (const name of [`check`, ...IMAGES]) expect(ci[1]).toContain(name)
    const browser = await browserWorkflow()
    const steps = stages(browser, event, `main`, files)
    expect(steps.at(-1)).toEqual([`released-libraries`])
    expect(steps.at(-2)).toContain(`lighthouse`)
    expect(runs(browser.steps![`released-libraries`], `sh infra/scripts/linked.sh gate`)).toBe(true)
  }
})

Deno.test("the Lighthouse step tries the install and the esbuild fetch three times with a deadline each, before a build it never retries", async () => {
  const commands = list((await browserWorkflow()).steps?.lighthouse?.commands).map((line) =>
    line.trim()
  )
  const build = commands.indexOf(`test -f apps/mpa/dist/server.js || deno task mpa:build`)
  expect(build).toBeGreaterThanOrEqual(2)
  expect(commands.slice(build - 2, build)).toEqual([
    `if [ -f linked.txt ]; then
  sh infra/scripts/linked.sh install
else
  # There is no shared Deno cache because Woodpecker disables volumes here.
  ${threeAttempts(`deno install --frozen`)}
fi`,
    threeAttempts(`deno bundle --platform deno -o /tmp/esbuild-fetch.js apps/healthcheck.ts`),
  ])
})

Deno.test("kaniko builds each image without a push, secret or volume and joins only the deployed images to the base", async () => {
  const steps = (await workflow()).steps as Record<string, Step & { image: string }>
  for (const [name, file] of Object.entries({ ...DEPLOYED, ...PORTABLE })) {
    const step = steps[name]
    const dockerfile = name in DEPLOYED ? `/kaniko/app.dockerfile` : file
    const commands = [
      `executor --context "$$PWD" --dockerfile ${dockerfile} --no-push --registry-mirror mirror.gcr.io`,
    ]
    if (name in DEPLOYED) {
      commands.unshift(
        `sed "s/^FROM .*/& AS deno-base/" Dockerfile.base > ${dockerfile}`,
        `sed '/^FROM /,$$!{/^ARG /d}; s/^FROM [$$]{BASE_IMAGE}/FROM deno-base/' ${file} >> ${dockerfile}`,
      )
    }
    expect(step.commands).toEqual(commands)
    expect(step.image).toMatch(/^woodpeckerci\/plugin-kaniko:[\d.]+@sha256:[a-f0-9]{64}$/)
    expect(Object.keys(step).sort()).toEqual([`commands`, `depends_on`, `image`, `when`])
  }
})

Deno.test("the join names a single base stage and replaces only the deployed Dockerfiles' first FROM", async () => {
  const froms = async (file: string) => (await read(file)).match(/^[ \t]*from[ \t].*$/gim) ?? []
  expect(await froms(`Dockerfile.base`)).toEqual([expect.stringMatching(/^FROM \S+$/)])
  for (const file of Object.values(DEPLOYED)) {
    const stages = await froms(file)
    expect(stages[0]).toMatch(/^FROM \$\{BASE_IMAGE\}( AS build)?$/)
    expect(stages.slice(1).join(`\n`)).not.toContain(`BASE_IMAGE`)
  }
})

Deno.test("the smoke set holds the sign-in and the owner-action specs", () => {
  expect(SMOKE_SPECS).toContain("auth-profile-ws-push.e2e.ts")
  expect(SMOKE_SPECS).toContain("sign-in-next.e2e.ts")
  // What the owner does to a running agent: answer it, stop it, and change its project.
  expect(SMOKE_SPECS).toContain("engine-run-answer.e2e.ts")
  expect(SMOKE_SPECS).toContain("engine-run-stop.e2e.ts")
  expect(SMOKE_SPECS).toContain("project.e2e.ts")
})

Deno.test("every spec of the smoke set is a file in e2e/", async () => {
  // A name with no file would go to Playwright as a filter that matches nothing, and the run
  // would still pass on the other specs.
  for (const name of SMOKE_SPECS) {
    const info = await Deno.stat(fromFileUrl(new URL(`e2e/${name}`, ROOT))).catch(() => null)
    expect({ name, isFile: info?.isFile ?? false }).toEqual({ name, isFile: true })
  }
})

Deno.test("the smoke and whole-suite steps try the install three times before deno task needs it", async () => {
  // `deno task` installs node_modules itself, once, before the script's own retries start.
  const steps = [
    [await browserWorkflow(), `e2e-smoke`, SMOKE],
    [await nightlyWorkflow(), `e2e-full`, HOURLY_SHARDED_SUITE],
  ] as const
  for (const [parsed, name, suite] of steps) {
    const commands = list(parsed.steps?.[name]?.commands)
    const install = commands.findIndex((line) =>
      line.includes(threeAttempts(`deno install --frozen`))
    )
    const run = commands.indexOf(suite)
    expect([name, install >= 0 && install < run]).toEqual([name, true])
  }
})

Deno.test("a pull request runs the smoke set in a step that fails the pipeline", async () => {
  expect(blockingSteps(await browserWorkflow(), SMOKE, "pull_request", "main")).toEqual([
    "e2e-smoke",
  ])
  expect(blockingSteps(await workflow(), SMOKE, "pull_request", "main")).toEqual([])
})

Deno.test("nightly and hourly runs cover the whole suite instead of repeating smoke", async () => {
  const nightly = await nightlyWorkflow()
  expect(blockingSteps(nightly, HOURLY_SHARDED_SUITE, "cron", "main")).toEqual(["e2e-full"])
  // A push to main would be cancelled by the next merge before the suite ends, and a tag's images
  // must not wait for the whole suite.
  expect(list(nightly.when).flatMap(({ event }) => list(event))).toEqual([`cron`, `manual`])
  expect(blockingSteps(nightly, HOURLY_SHARDED_SUITE, `manual`, `main`)).toEqual([`e2e-full`])
  const ci = await browserWorkflow()
  expect(Object.keys(ci.steps ?? {})).not.toContain("e2e-full")
  for (const event of [`push`, `pull_request`, `tag`, `cron`]) {
    expect({ event, steps: blockingSteps(ci, SUITE, event, "main") }).toEqual({ event, steps: [] })
  }
  expect(blockingSteps(ci, SMOKE, "cron", "main")).toEqual([])
  // A release waits for ci-browser, so the smoke set stands between a tag and its images.
  expect(blockingSteps(ci, SMOKE, "tag", "main")).toEqual(["e2e-smoke"])
})

Deno.test("the nightly shards together run every test of the suite exactly once", async () => {
  const { matrix } = parse(await read(NIGHTLY)) as { matrix: Record<string, string[]> }
  // A second axis would run each shard more than once.
  expect(Object.keys(matrix)).toEqual([`SHARD`])
  const total = matrix.SHARD.length
  expect(total).toBeGreaterThan(1)
  expect([...matrix.SHARD].sort()).toEqual(
    Array.from({ length: total }, (_, i) => `${i + 1}/${total}`),
  )
  // The step that names no shard would run the whole suite in every workflow of the matrix.
  expect(runs((await nightlyWorkflow()).steps![`e2e-full`], HOURLY_SHARDED_SUITE)).toBe(true)
})

Deno.test("the nightly suite starts after ci-browser has ended, also when it is red", async () => {
  // Lighthouse in ci-browser measures with no suite beside it, and a red step there must not
  // cost the night its whole-suite result.
  const nightly = await nightlyWorkflow()
  expect(list(nightly.depends_on)).toEqual([`ci-browser`])
  expect(list(nightly.when).map(({ status }) => [...list(status)].sort())).toEqual([
    [`failure`, `success`],
  ])
})

Deno.test("e2e-nightly.yml runs the suite in ci-browser's image, services and agent lane", async () => {
  interface File {
    labels: unknown
    services: Record<string, unknown>
    steps: Record<string, { image: string }>
  }
  const file = async (path: string) => parse(await read(path)) as File
  const nightly = await file(NIGHTLY)
  const browser = await file(BROWSER)
  expect(nightly.steps[`e2e-full`].image).toBe(browser.steps[`e2e-smoke`].image)
  const { postgres, valkey } = browser.services
  expect(nightly.services).toEqual({ postgres, valkey })
  expect(nightly.labels).toEqual(browser.labels)
})

Deno.test("a push to main runs only check, secrets and the four deployed images, whatever it changes", async () => {
  // Its pull request already ran the rest; the slow steps would be cancelled by the next merge.
  expect(runsFor(await workflow(), `push`, `main`)).toBe(true)
  for (const changed of [[], [`apps/api/x.ts`], [`apps/mpa/routes/index.tsx`, `deno.lock`]]) {
    const ran = (await ranInCi(`push`, changed)).sort()
    expect({ changed, ran }).toEqual({
      changed,
      ran: [`check`, `secrets`, ...Object.keys(DEPLOYED)].sort(),
    })
  }
})

Deno.test("ci-browser runs on a pull request, its title edit, a tag and the nightly run, and never on a push", async () => {
  // A push to main runs no browser step, and deploy.yml.example waits for ci alone.
  const events = list((await browserWorkflow()).when).flatMap(({ event }) => list(event)).sort()
  expect(events).toEqual([`cron`, `manual`, `pull_request`, `pull_request_metadata`, `tag`])
})

Deno.test("the nightly run on main runs every check and test step and the Node and Bun images without the smoke set", async () => {
  expect(runsFor(await workflow(), `cron`, `main`)).toBe(true)
  expect(runsFor(await browserWorkflow(), `cron`, `main`)).toBe(true)
  expect(runsFor(await nightlyWorkflow(), `cron`, `main`)).toBe(true)
  expect((await ranInCi(`cron`)).sort()).toEqual([
    `alert-rules`,
    `backup-restore`,
    `browser`,
    `check`,
    `e2e-full`,
    ...Object.keys(PORTABLE).sort(),
    `integration`,
    `lighthouse`,
    `ready`,
    `runtimes`,
    `secrets`,
  ])
})

Deno.test("the browser-test guide and the CI guide name every spec of the smoke set", async () => {
  for (const path of ["docs/browser-tests.md", "docs/woodpecker-ci-setup.md"]) {
    const text = await read(path)
    const missing = SMOKE_SPECS.filter((name) => !text.includes(name))
    expect({ path, missing }).toEqual({ path, missing: [] })
  }
})

/** Markdown files that no app, image or test reads, apart from `check`. */
const MARKDOWN_ONLY = [
  `README.md`,
  `AGENTS.md`,
  `i18n/TRANSLATING.md`,
  `docs/decisions/a.md`,
  `libs/domain/README.md`,
  `.github/ISSUE_TEMPLATE/a.md`,
]
const STACK = [`integration`, `backup-restore`, `alert-rules`, `browser`, `runtimes`, `e2e-smoke`]

Deno.test("a pull request that changes only Markdown no app loads runs check and none of the stack's steps", async () => {
  for (const file of MARKDOWN_ONLY) {
    const ran = await ranInCi(`pull_request`, [file])
    expect({ file, ran: ran.filter((name) => STACK.includes(name)) }).toEqual({ file, ran: [] })
    expect({ file, check: ran.includes(`check`) }).toEqual({ file, check: true })
  }
  const ci = await browserWorkflow()
  expect(blockingSteps(ci, SMOKE, `pull_request`, `main`, MARKDOWN_ONLY)).toEqual([])
})

Deno.test("ci-browser runs its ready step on every event it runs on, whatever changed, so its status always arrives", async () => {
  // A workflow left with no step posts no status, and the merge rule in AGENTS.md waits for
  // ci/woodpecker/pr/ci-browser: a pull request that changes only Markdown could never merge.
  const ci = await browserWorkflow()
  expect(ci.steps?.ready?.when).toBeUndefined()
  for (const event of [`pull_request`, `pull_request_metadata`, `tag`, `cron`]) {
    for (const changed of [[], [`README.md`], MARKDOWN_ONLY, [`apps/api/x.ts`]]) {
      const ran = stages(ci, event, `main`, changed).flat()
      expect({ event, changed, ready: ran.includes(`ready`) }).toEqual({
        event,
        changed,
        ready: true,
      })
    }
  }
})

Deno.test("a pull request that changes Markdown and any other file, the nightly run and a tag run the stack", async () => {
  const cases: [string, string[]][] = [
    [`pull_request`, [`README.md`, `apps/api/x.ts`]],
    [`pull_request`, [`libs/server/blog/seed-posts/a.md`]],
    [`pull_request`, [`apps/mpa/lighthouse/posts/a.md`]],
    [`cron`, []],
    [`tag`, [`README.md`]],
  ]
  for (const [event, changed] of cases) {
    const ran = await ranInCi(event, changed)
    // The nightly run's e2e-full runs every spec of the smoke set.
    const stack = STACK.filter((name) =>
      (name !== `e2e-smoke` || event !== `cron`) &&
      (event !== `pull_request` || ![`backup-restore`, `alert-rules`].includes(name))
    )
    expect({ event, changed, missing: stack.filter((name) => !ran.includes(name)) })
      .toEqual({ event, changed, missing: [] })
  }
})

Deno.test("a pull request that changes only a published guide runs the browser tests and Lighthouse", async () => {
  const changed = [`docs/capacity.md`]
  const order = stages(await browserWorkflow(), `pull_request`, `main`, changed)
  expect(stageOf(order, `lighthouse`)).toBeGreaterThan(stageOf(order, `browser`))
  const ran = await ranInCi(`pull_request`, changed)
  expect(ran.filter((name) => STACK.includes(name))).toEqual([`browser`])
})

/** What ci-browser.yml's two browser steps skip on top of ci.yml's `markdown_only`. */
const ENGINE_SKIP = [
  `libs/server/engine-queue/**`,
  `libs/server/engine-runs/**`,
  `infra/scripts/engine-*`,
  `tests/integration/**`,
  `**/*.test.ts`,
  `**/*.test.tsx`,
]
/** One file per pattern of `ENGINE_SKIP`, and Markdown inside an engine folder. */
const ENGINE_FILES = [
  `libs/server/engine-queue/queue.ts`,
  `libs/server/engine-runs/harness.ts`,
  `infra/scripts/engine-dispatch.ts`,
  `tests/integration/engine-calls.ts`,
  `apps/api/routes/blog.test.ts`,
  `libs/ui/notes.test.tsx`,
  `libs/server/engine-queue/lead-brief.md`,
]

/** Which of the two browser steps run for `event` when `changed` files changed. */
const browserSteps = async (event: string, changed: string[]) =>
  (await ranInCi(event, changed)).filter((name) => [`browser`, `e2e-smoke`].includes(name)).sort()

Deno.test("a pull request or title edit that changes only engine files and tests skips both browser steps and still runs ci.yml's stack (#2407)", async () => {
  const cases = [
    ...ENGINE_FILES.map((file) => [file]),
    ENGINE_FILES,
    [`libs/server/engine-runs/harness.ts`, `README.md`],
  ]
  const watched = [`browser`, `e2e-smoke`, `integration`, `ready`, `runtimes`]
  for (const event of [`pull_request`, `pull_request_metadata`]) {
    for (const changed of cases) {
      const ran = (await ranInCi(event, changed)).filter((name) => watched.includes(name)).sort()
      expect({ event, changed, ran }).toEqual({
        event,
        changed,
        ran: [`integration`, `ready`, `runtimes`],
      })
    }
  }
})

Deno.test("an engine change runs the browser steps with any unlisted file, a published guide, the nightly run or a tag (#2407)", async () => {
  const engine = `libs/server/engine-runs/harness.ts`
  const unlisted = [
    `apps/spa/src/app.tsx`,
    `apps/api/index.ts`,
    `libs/server/engine-overview/runs.ts`,
    `infra/scripts/e2e-local.sh`,
    `tests/runtimes/smoke.sh`,
    `e2e/notes.e2e.ts`,
    BROWSER,
  ]
  const both = [`browser`, `e2e-smoke`]
  for (const event of [`pull_request`, `pull_request_metadata`]) {
    for (const file of unlisted) {
      for (const changed of [[file], [engine, file]]) {
        const ran = await browserSteps(event, changed)
        expect({ event, changed, ran }).toEqual({ event, changed, ran: both })
      }
    }
    expect(await browserSteps(event, [engine, `docs/capacity.md`])).toEqual([`browser`])
  }
  expect(await browserSteps(`cron`, [engine])).toEqual([`browser`])
  expect(await browserSteps(`tag`, [engine])).toEqual(both)
})

const WIP = `.woodpecker/wip.yml`

Deno.test("a title edit that drops [WIP] runs the same steps as a pull request in both workflows, whatever it changes", async () => {
  // A step without the `pull_request_metadata` twin would be skipped, and the short run would
  // still report `ci/woodpecker/pr/ci` or `ci/woodpecker/pr/ci-browser` green, which the merge
  // rule waits for.
  const cases = [
    [],
    [`apps/api/x.ts`],
    [`apps/mpa/routes/index.tsx`],
    [`docs/capacity.md`],
    [`README.md`],
    [`apps/api/dockerfile.node`],
    [`tests/x.test.ts`],
    [`libs/server/engine-runs/harness.ts`],
  ]
  for (const path of [CI, BROWSER]) {
    const ci = await workflow(path)
    for (const changed of cases) {
      const edit = stages(ci, `pull_request_metadata`, `main`, changed)
      expect({ path, changed, edit }).toEqual({
        path,
        changed,
        edit: stages(ci, `pull_request`, `main`, changed),
      })
    }
  }
})

/** Interpret only the conjunctions, negations and comparisons used by the metadata filters. */
function evaluates(expression: string, env: Record<string, string>): boolean {
  let rest = expression.trim()
  function take(pattern: RegExp) {
    const match = rest.match(pattern)
    if (match) rest = rest.slice(match[0].length).trimStart()
    return match?.[0]
  }
  function variable() {
    const name = take(/^CI_[A-Z_]+/)
    if (!name || !Object.hasOwn(env, name)) throw new Error(`Unknown variable in ${expression}`)
    return env[name]
  }
  function condition(): boolean {
    if (take(/^not\s*\(/)) {
      const result = conjunction()
      if (!take(/^\)/)) throw new Error(`Missing ) in ${expression}`)
      return !result
    }
    const left = variable()
    if (take(/^==/)) return left === variable()
    if (take(/^in\b/)) {
      const values = take(/^\[\s*"[^"]*"(?:\s*,\s*"[^"]*")*\s*\]/)
      if (values) return JSON.parse(values).includes(left)
    } else {
      const op = take(/^(startsWith|contains)\b/)
      const value = take(/^"[^"]*"/)?.slice(1, -1)
      if (op && value !== undefined) {
        return op === `contains` ? left.includes(value) : left.startsWith(value)
      }
    }
    throw new Error(`Unsupported comparison in ${expression}`)
  }
  function conjunction(): boolean {
    let result = condition()
    while (take(/^&&/)) result = condition() && result
    return result
  }
  const result = conjunction()
  if (rest) throw new Error(`Unsupported syntax: ${rest}`)
  return result
}

Deno.test(`the metadata interpreter rejects unknown variables and unsupported syntax`, () => {
  const env = { CI_TITLE: `Ready` }
  for (
    const expression of [
      `CI_TITLE startsWith "x" && CI_MISSING == CI_TITLE`,
      `not (CI_TITLE contains "x"`,
      `CI_TITLE endsWith "x"`,
      `CI_TITLE in ["x",]`,
      `CI_TITLE == CI_TITLE || true`,
    ]
  ) {
    expect(() => evaluates(expression, env)).toThrow()
  }
})

Deno.test(`#2572 edits request checks but never start another full run themselves`, async () => {
  const initial = {
    CI_PIPELINE_PARENT: `0`,
    CI_COMMIT_MESSAGE: `Ready`,
    CI_PIPELINE_EVENT_REASON: `edited`,
  }
  const wip = { ...initial, CI_COMMIT_MESSAGE: `[WIP] Draft` }
  const retry = { ...initial, CI_PIPELINE_PARENT: `21` }
  const promote = { ...wip, CI_PIPELINE_PARENT: `21` }
  for (const path of [CI, BROWSER]) {
    const filters = list((await workflow(path)).when)
    const pull = filters.find(({ event }) => event === `pull_request`)?.evaluate
    const edit = filters.find(({ event }) => event === `pull_request_metadata`)?.evaluate
    if (!pull || !edit) throw new Error(`${path} needs both PR filters`)
    expect(evaluates(pull, initial)).toBe(true)
    expect(evaluates(pull, wip)).toBe(false)
    expect(evaluates(pull, promote)).toBe(true)
    expect(evaluates(pull, retry)).toBe(true)
    expect(evaluates(edit, initial)).toBe(false)
    expect(evaluates(edit, retry)).toBe(true)
    expect(evaluates(edit, promote)).toBe(false)
  }
  const light = list((await workflow(WIP)).when)
  expect(light.map(({ event }) => event)).toEqual([`pull_request`])
  expect(evaluates(light[0].evaluate!, wip)).toBe(true)
  expect(evaluates(light[0].evaluate!, promote)).toBe(false)
  const ready = list((await workflow(`.woodpecker/ready.yml`)).when)
  expect(ready.map(({ event }) => event)).toEqual([`pull_request_metadata`])
  const ask = (env: typeof initial) => evaluates(ready[0].evaluate!, env)
  expect(ask(initial)).toBe(true)
  expect(ask(wip)).toBe(false)
  expect(ask(retry)).toBe(false)
  expect(ask({ ...initial, CI_PIPELINE_EVENT_REASON: `labeled` })).toBe(false)
})

Deno.test(`wip.yml shares CI setup and secrets and checks directly after the claim guard`, async () => {
  const ci = (await workflow()).steps!
  const wip = (await workflow(WIP)).steps!
  expect(wip).toEqual({
    check: {
      ...ci.check,
      depends_on: undefined,
      commands: [expect.any(String), ...ci.check.commands!.slice(0, -1), `deno task check`],
    },
    secrets: ci.secrets,
  })
})

Deno.test("ci.yml and wip.yml clone the whole history and the target branch with the trusted clone image", async () => {
  // Only Woodpecker's own clone image gets the private repository's login, so no later step can
  // fetch: `secrets` needs the whole history, and `check` and `integration` diff a pull request
  // against `refs/remotes/origin/<target>`, which `fetch_target_branch` fetches on a pull request.
  // Either one missing fails its step with "could not read Username" or a bad revision.
  const clone = async (path: string) =>
    (parse(await read(path)) as { clone?: Record<string, unknown> }).clone
  const ci = await clone(CI)
  expect(ci).toEqual({
    git: {
      // A digest makes Woodpecker distrust the image, so it gets no login.
      image: expect.stringMatching(/^docker\.io\/woodpeckerci\/plugin-git:[\d.]+$/),
      settings: { depth: 0, partial: false, fetch_target_branch: true },
    },
  })
  expect(await clone(WIP)).toEqual(ci)
})

Deno.test("ci-browser.yml's smoke_skip is ci.yml's Markdown list plus the engine files, and its services match ci.yml's", async () => {
  // YAML anchors do not cross files; a Markdown list that drifted would skip e2e-smoke on a
  // change ci.yml tests, and a Postgres that drifted would test another version.
  const services = async (path: string) =>
    (parse(await read(path)) as { services: Record<string, unknown> }).services
  const { "valkey-smoke": smoke, ...shared } = await services(BROWSER)
  expect(shared).toEqual(await services(CI))
  expect(smoke).toBeDefined()
  const firstList = async (path: string) =>
    (parse(await read(path)) as { variables: string[][] }).variables[0]
  expect(await firstList(BROWSER)).toEqual([...await firstList(CI), ...ENGINE_SKIP])
})

Deno.test(`release tags use the reserved agent lane (#2841)`, async () => {
  const { labels } = parse(await read(`.woodpecker/release.yml`)) as { labels: { lane: string } }
  expect(labels.lane).toEqual(`now/`)
})

Deno.test("a release waits for both CI workflows, and a deploy on a push for ci alone", async () => {
  // A tag runs both; a push to main runs no ci-browser, which a deploy must not wait for.
  const dependsOn = async (path: string) => list((await workflow(path)).depends_on)
  expect(await dependsOn(`.woodpecker/release.yml`)).toEqual([`ci`, `ci-browser`])
  expect(await dependsOn(`.woodpecker/deploy.yml.example`)).toEqual([`ci`])
})

Deno.test("every deno install in every workflow file gets three attempts of at most five minutes each", async () => {
  const installs: { file: string; line: string }[] = []
  for await (const { name } of Deno.readDir(fromFileUrl(new URL(`.woodpecker/`, ROOT)))) {
    for (const text of (await read(`.woodpecker/${name}`)).split(`\n`)) {
      const line = text.trim().replace(/^- /, ``)
      if (line.includes(`deno install`) && !line.startsWith(`#`)) {
        installs.push({ file: name, line })
      }
    }
  }
  const retried = threeAttempts(`deno install --frozen`)
  expect(installs.filter(({ line }) => line !== retried)).toEqual([])
  // Finding no install at all would pass the check above.
  expect(installs.map(({ file }) => file)).toEqual(
    expect.arrayContaining([`ci.yml`, `ci-browser.yml`, `wip.yml`]),
  )
})

Deno.test("backup and alert tests run only for their inputs on both PR events", async () => {
  for (const event of [`pull_request`, `pull_request_metadata`]) {
    for (
      const [file, expected] of [
        [`apps/api/x.ts`, []],
        [`infra/backup/backup.sh`, [`backup-restore`]],
        [`libs/server/db/schema.sql`, [`backup-restore`]],
        [`infra/configs/alerts.yml`, [`alert-rules`]],
        [`infra/configs/alerts.test.yml`, [`alert-rules`]],
        [`.woodpecker/ci.yml`, [`alert-rules`, `backup-restore`]],
      ] as const
    ) {
      const ran = await ranInCi(event, [`README.md`, file])
      expect(ran.filter((name) => [`backup-restore`, `alert-rules`].includes(name)).sort()).toEqual(
        expected,
      )
    }
  }
})

Deno.test("the nginx test builds the SPA once", async () => {
  const browser = (await browserWorkflow()).steps!.browser
  expect(runs(browser, `deno task build`)).toBe(false)
  expect(
    runs(
      browser,
      manualOnly(`SPA_SERVER=nginx e2e/spa/run.sh`, `SPA_SERVER=nginx e2e/spa/run.sh --retries=1`),
    ),
  ).toBe(true)
})

Deno.test(`only main pushes share PR slots, cron needs fast agents (#2570, #2828)`, async () => {
  const source = await read(CI)
  const { matrix } = parse(source) as { matrix?: { include: Record<string, string>[] } }
  // One axis leaves the required GitHub status unsuffixed. Expand before parsing as CI does.
  const axes = matrix?.include ?? [{}]
  expect(axes).toHaveLength(1)
  const labels = (event: string, branch = ``) => {
    let yaml = source.replaceAll(`\${CI_PIPELINE_EVENT}`, event)
      .replaceAll(`\${CI_COMMIT_SOURCE_BRANCH:0:4}`, branch.slice(0, 4))
    for (const [key, value] of Object.entries(axes[0])) {
      yaml = yaml.replaceAll(`\${${key}}`, value)
    }
    return (parse(yaml) as { labels: Record<string, string> }).labels
  }
  expect(labels(`push`)).toEqual({ lane: `now/`, main: `fast` })
  for (const event of [`pull_request`, `pull_request_metadata`, `pull_request_closed`]) {
    expect(labels(event, `now/urgent`)).toEqual({ lane: `now/` })
    expect(labels(event, `fix/routine`)).toEqual({ lane: `fix/` })
  }
  expect(labels(`cron`)).toEqual({ speed: `fast` })
  for (const event of [`tag`, `release`, `deployment`, `manual`]) {
    expect(labels(event)).toEqual({})
  }
})

Deno.test(`#2580 hourly candidate runs all browser checks even after engine-only merges`, async () => {
  const ci = await browserWorkflow()
  const changed = [`infra/scripts/engine-update.ts`]
  for (
    const command of [
      manualOnly(`e2e/mpa/run.sh`, `e2e/mpa/run.sh --retries=1`),
      manualOnly(`SPA_SERVER=nginx e2e/spa/run.sh`, `SPA_SERVER=nginx e2e/spa/run.sh --retries=1`),
      `deno task lighthouse`,
    ]
  ) {
    expect(blockingSteps(ci, command, `manual`, `main`, changed)).toHaveLength(1)
  }
  expect(blockingSteps(ci, SMOKE, `manual`, `main`)).toEqual([])
  expect(stages(ci, `manual`, `main`, changed).at(-1)).toEqual([`lighthouse`])
})

Deno.test(`a manual main run tests integration, runtimes and deployed images without path skips (#2580, #3076)`, async () => {
  const ci = await workflow()
  const rule = `In .woodpecker/ci.yml, run manual checks only on main and build deployed images.`
  expect(runsFor(ci, `manual`, `main`), rule).toBe(true)
  expect(runsFor(ci, `manual`, `feature`), rule).toBe(false)
  for (const changed of [[], [`README.md`], [`deno.lock`]]) {
    expect(stages(ci, `manual`, `main`, changed).flat().sort(), rule)
      .toEqual([`check`, `integration`, `runtimes`, `secrets`, ...Object.keys(DEPLOYED)].sort())
  }
})
