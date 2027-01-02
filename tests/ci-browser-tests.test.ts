/**
 * PRs run ci, including the library release guard. The hourly updater starts ci-browser
 * on main. Nightly runs add the full suite and tags wait for both workflows.
 */

import { expect } from "@std/expect"
import { fromFileUrl, globToRegExp } from "@std/path"
import { parse } from "@std/yaml"
import { CI_STEPS } from "../infra/scripts/affected.ts"
import { SMOKE_FLAG, SMOKE_SPECS, TIERS } from "../infra/scripts/e2e-local-plan.ts"

const ROOT = new URL("../", import.meta.url)
const read = (path: string) => Deno.readTextFile(fromFileUrl(new URL(path, ROOT)))
// Each attempt has its own deadline: a stalled download never exits, so without one the retries
// never run and the step hangs until the pipeline's limit.
const threeAttempts = (command: string) => {
  const attempt = `timeout 300 ${command}`
  return `${attempt} || { sleep 10; ${attempt}; } || { sleep 30; ${attempt}; }`
}

const CI = ".woodpecker/ci.yml"
const WIP = `.woodpecker/wip.yml`
const BROWSER = ".woodpecker/ci-browser.yml"
const NIGHTLY = ".woodpecker/e2e-nightly.yml"
// Both stop after a few failed tests: with sign-in broken every test fails slowly, and a red
// check must not take the step's whole limit.
const SUITE = "deno task e2e:local --max-failures=10"
// The nightly run's form: Woodpecker writes each matrix value into `${SHARD}`.
const SHARDED_SUITE = `${SUITE} --shard=\${SHARD}`
const MANUAL_SHARDED_SUITE =
  `${SUITE} --retries=1 --shard=\${SHARD} $\${AFFECTED_TIERS:+--tier=$\${AFFECTED_TIERS}}`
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
  scopes = ``,
): boolean {
  const conditions = list(step.when)
  if (conditions.length === 0) return true
  return conditions.some((condition) => {
    const events = list(condition.event)
    const branches = list(condition.branch)
    const pathCounts = [`pull_request`, `pull_request_metadata`, `push`].includes(event)
    return (events.length === 0 || events.includes(event)) &&
      (branches.length === 0 || branches.includes(branch)) &&
      (!pathCounts || pathHolds(condition.path, changed)) &&
      // The other expressions are about pull requests, which their own test interprets.
      (!condition.evaluate?.startsWith(`AFFECTED_SCOPES`) ||
        evaluates(condition.evaluate, { AFFECTED_SCOPES: scopes }))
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
  scopes = ``,
): string[][] {
  const steps = Object.entries(workflow.steps ?? {}).filter(([, step]) =>
    runsFor(step, event, branch, changed, scopes)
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

Deno.test(`Lighthouse has a stage to itself on manual, nightly and tag runs`, async () => {
  const ci = await browserWorkflow()
  for (const event of [`manual`, `cron`, `tag`]) {
    expect(stages(ci, event, `main`).at(-1)).toEqual([`lighthouse`])
  }
})

Deno.test("browser and smoke share the first stage and use separate Valkey services", async () => {
  const ci = await browserWorkflow()
  const [first] = stages(ci, `tag`, `main`)
  expect(first).toContain(`browser`)
  expect(first).toContain(`e2e-smoke`)
  expect(ci.steps?.browser.environment?.KV_HOSTNAME).toBe(`valkey`)
  expect(ci.steps?.[`e2e-smoke`].environment?.KV_HOSTNAME).toBe(`valkey-smoke`)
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

Deno.test(`only manual runs measure the quick pages`, async () => {
  const commands = list((await browserWorkflow()).steps?.lighthouse?.commands).map((line) =>
    line.trim()
  )
  const at = commands.indexOf(`deno task lighthouse`)
  expect(commands.slice(at - 1, at)).toEqual([
    `case "$\${CI_PIPELINE_EVENT}" in manual) export LIGHTHOUSE_PAGES=quick ;; esac`,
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

Deno.test(`#2580 the light check still refuses unreleased links`, async () => {
  const ci = await workflow()
  for (const event of [`pull_request`, `pull_request_metadata`]) {
    for (const file of [`linked.txt`, `deno.jsonc`, `README.md`, `apps/api/x.ts`]) {
      expect(blockingSteps(ci, `sh infra/scripts/linked.sh gate`, event, `main`, [file]))
        .toEqual([`check`])
    }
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

Deno.test(`#2580 ready PRs run light checks and reserve integration for schema and test changes`, async () => {
  const light = [`check`, `secrets`]
  for (const event of [`pull_request`, `pull_request_metadata`]) {
    for (
      const file of [
        `apps/mpa/routes/index.tsx`,
        `infra/scripts/engine-update.ts`,
        `e2e/notes.e2e.ts`,
        `docs/readme.md`,
        `Dockerfile.base`,
        `infra/backup/backup.sh`,
        `infra/configs/alerts.yml`,
        ...Object.values(DEPLOYED),
        ...Object.values(PORTABLE),
      ]
    ) {
      expect({ file, ran: (await ranInCi(event, [file])).sort() }).toEqual({ file, ran: light })
    }
    expect({
      file: `media/demo/recipe/encode.ts`,
      ran: (await ranInCi(event, [`media/demo/recipe/encode.ts`])).sort(),
    }).toEqual({
      file: `media/demo/recipe/encode.ts`,
      ran: [...light, `video`].sort(),
    })
    expect({
      file: `.woodpecker/ci.yml`,
      ran: (await ranInCi(event, [`.woodpecker/ci.yml`])).sort(),
    }).toEqual({
      file: `.woodpecker/ci.yml`,
      ran: [...light, `integration`, `video`].sort(),
    })
    for (
      const file of [
        `deno.lock`,
        `deno.jsonc`,
        `libs/ui/deno.json`,
        `infra/scripts/db-schema.ts`,
        `infra/scripts/db-migrate.ts`,
        `infra/scripts/migration-run.ts`,
        `infra/scripts/rollback-newsletter.sh`,
        `libs/server/db/migrations/m.sql`,
        `libs/server/engine-lessons/retro-brief.md`,
        `infra/backup/end-access.sql`,
        `tests/integration/db.integration.test.ts`,
        `tests/integration/fixtures/setup.ts`,
      ]
    ) {
      expect({ file, ran: (await ranInCi(event, [`README.md`, file])).sort() }).toEqual({
        file,
        ran: [...light, `integration`].sort(),
      })
    }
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

Deno.test(`#3409 only a manual run that names tiers runs fewer specs than all`, async () => {
  const command = list((await nightlyWorkflow()).steps![`e2e-full`].commands).at(-1)!
  // As Woodpecker hands it to the shell: the matrix value written in, `$$` unescaped.
  const shell = command.replace(/(?<!\$)\$\{SHARD\}/g, `1/2`).replaceAll(`$$`, `$`)
  const asked = async (env: Record<string, string>) => {
    const { stdout } = await new Deno.Command(`bash`, {
      args: [`-c`, `deno() { printf '%s\n' "$@"; }\n${shell}`],
      env: { AFFECTED_TIERS: ``, ...env },
    }).output()
    return new TextDecoder().decode(stdout).trim().split(`\n`).slice(2)
  }
  const AFFECTED_TIERS = `issuemill,core`
  const hourly = [`--max-failures=10`, `--retries=1`, `--shard=1/2`]
  expect(await asked({ CI_PIPELINE_EVENT: `manual`, AFFECTED_TIERS }))
    .toEqual([...hourly, `--tier=issuemill,core`])
  expect(await asked({ CI_PIPELINE_EVENT: `manual` })).toEqual(hourly)
  for (const event of [`cron`, `tag`]) {
    expect(await asked({ CI_PIPELINE_EVENT: event, AFFECTED_TIERS }))
      .toEqual([`--max-failures=10`, `--shard=1/2`])
  }
})

Deno.test("the nightly shards run every spec on the built SPA", async () => {
  // On a busy CI host the dev server is too slow for the suite's limits.
  const { environment } = (await nightlyWorkflow()).steps![`e2e-full`]
  expect(environment?.E2E_SPA).toBe(`built`)
})

Deno.test("the nightly suite starts after ci-browser has ended, also when it is red", async () => {
  // Lighthouse in ci-browser measures with no suite beside it, and a red step there must not
  // cost the night its whole-suite result.
  const nightly = await nightlyWorkflow()
  expect(list(nightly.depends_on)).toEqual([`ci-browser`])
  // One condition for the cron run and one for a manual run.
  expect(list(nightly.when).map(({ status }) => [...list(status)].sort())).toEqual([
    [`failure`, `success`],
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

Deno.test("the browser steps run only on agents labelled fast (#3326)", async () => {
  for (const path of [BROWSER, NIGHTLY]) {
    const { labels } = parse(await read(path)) as { labels: Record<string, string> }
    expect({ path, speed: labels.speed }).toEqual({ path, speed: `fast` })
  }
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

Deno.test(`ci-browser runs only on manual, tag and nightly events`, async () => {
  const events = list((await browserWorkflow()).when).flatMap(({ event }) => list(event)).sort()
  expect(events).toEqual([`cron`, `manual`, `tag`])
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

Deno.test(`nightly and tag runs still cover the stack`, async () => {
  for (const event of [`cron`, `tag`]) {
    const ran = await ranInCi(event, [`README.md`])
    for (const step of STACK) {
      if (event !== `cron` || step !== `e2e-smoke`) expect(ran).toContain(step)
    }
  }
})

Deno.test(`a ready title edit runs the same steps as a pull request`, async () => {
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
  const ci = await workflow()
  for (const changed of cases) {
    expect(stages(ci, `pull_request_metadata`, `main`, changed))
      .toEqual(stages(ci, `pull_request`, `main`, changed))
  }
})

/** Interpret only the conjunctions, negations and comparisons used by the metadata filters. */
function evaluates(expression: string, env: Record<string, string>): boolean {
  const scoped = /^AFFECTED_SCOPES in \["", nil\] \|\| "([\w-]+)" in split\(AFFECTED_SCOPES, ","\)$/
    .exec(expression.trim())
  if (scoped) {
    return !env.AFFECTED_SCOPES || env.AFFECTED_SCOPES.split(`,`).includes(scoped[1])
  }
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
  const filters = list((await workflow()).when)
  const pull = filters.find(({ event }) => event === `pull_request`)?.evaluate
  const edit = filters.find(({ event }) => event === `pull_request_metadata`)?.evaluate
  if (!pull || !edit) throw new Error(`${CI} needs both PR filters`)
  expect(evaluates(pull, initial)).toBe(true)
  expect(evaluates(pull, wip)).toBe(false)
  expect(evaluates(pull, promote)).toBe(true)
  expect(evaluates(pull, retry)).toBe(true)
  expect(evaluates(edit, initial)).toBe(false)
  expect(evaluates(edit, retry)).toBe(true)
  expect(evaluates(edit, promote)).toBe(false)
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
      commands: [expect.any(String), ...ci.check.commands!.slice(0, -3), `deno task check`],
    },
    secrets: ci.secrets,
  })
})

Deno.test("ci.yml and wip.yml clone the whole history and the target branch with the trusted clone image", async () => {
  // In a private copy of this repository only Woodpecker's own clone image gets the login, so no
  // later step fetches: `secrets` needs the whole history, and `check` and `integration` diff a pull request
  // against `refs/remotes/origin/<target>`, which `fetch_target_branch` fetches on a pull request.
  // Either one missing fails its step with "could not read Username" or a bad revision.
  const clone = async (path: string) =>
    (parse(await read(path)) as { clone?: Record<string, unknown> }).clone
  const ci = await clone(CI)
  expect(ci).toEqual({
    git: {
      // A digest makes Woodpecker distrust the image, so a private copy's clone gets no login.
      image: expect.stringMatching(/^docker\.io\/woodpeckerci\/plugin-git:[\d.]+$/),
      settings: { depth: 0, partial: false, fetch_target_branch: true },
    },
  })
  expect(await clone(WIP)).toEqual(ci)
})

Deno.test(`ci-browser and ci use the same shared services`, async () => {
  const services = async (path: string) =>
    (parse(await read(path)) as { services: Record<string, unknown> }).services
  const { "valkey-smoke": smoke, ...shared } = await services(BROWSER)
  expect(shared).toEqual(await services(CI))
  expect(smoke).toBeDefined()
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

Deno.test("every spec in e2e/ is in exactly one tier, and every tier names files there", async () => {
  const specs: string[] = []
  for await (const entry of Deno.readDir(fromFileUrl(new URL(`e2e`, ROOT)))) {
    if (entry.isFile && entry.name.endsWith(`.e2e.ts`)) specs.push(entry.name)
  }
  const tiered = Object.values(TIERS).flat()
  const notInOne = specs.map((name) => ({ name, tiers: tiered.filter((t) => t === name).length }))
    .filter(({ tiers }) => tiers !== 1)
  expect({ notInOne }).toEqual({ notInOne: [] })
  expect({ noSuchFile: tiered.filter((name) => !specs.includes(name)) })
    .toEqual({ noSuchFile: [] })
})

/** The workflows of a run on main that the updater can limit. */
const HOURLY = [CI, BROWSER, NIGHTLY]
const FILTERED = [
  `runtimes`,
  `image-api`,
  `image-spa-prod`,
  `image-admin-prod`,
  `image-mpa-prod`,
  `ready`,
  `browser`,
  `lighthouse`,
  `e2e-full`,
]
/** What a manual run without scopes starts. */
const WHOLE = [`check`, `secrets`, `integration`, ...FILTERED].sort()

/** The steps a run of `event` on main starts when it carries `scopes`. */
async function startedSteps(event: string, scopes = ``) {
  const started: string[] = []
  for (const path of HOURLY) {
    const ci = await workflow(path)
    if (!runsFor(ci, event, `main`, [], scopes)) continue
    started.push(...stages(ci, event, `main`, [], scopes).flat())
  }
  return started.sort()
}

Deno.test(`the steps CI_STEPS names are the ones a manual run filters, each by its own name`, async () => {
  const filtered: string[] = []
  for (const path of HOURLY) {
    for (const [name, step] of Object.entries((await workflow(path)).steps ?? {})) {
      const conditions = list(step.when).filter(({ evaluate }) => evaluate?.includes(`AFFECTED`))
      if (!conditions.length) continue
      filtered.push(name)
      expect(conditions.map(({ event, evaluate }) => ({ event, evaluate }))).toEqual([{
        event: `manual`,
        evaluate: `AFFECTED_SCOPES in ["", nil] || "${name}" in split(AFFECTED_SCOPES, ",")`,
      }])
    }
  }
  const always = [`check`, `secrets`, `integration`]
  expect(filtered.sort()).toEqual(
    Object.keys(CI_STEPS).filter((name) => !always.includes(name)).sort(),
  )
  expect(filtered).toEqual([...FILTERED].sort())
})

Deno.test(`cron, tag and plain manual runs start every step they did before`, async () => {
  expect(await startedSteps(`manual`)).toEqual(WHOLE)
  for (const event of [`cron`, `tag`]) {
    expect(await startedSteps(event, `check`)).toEqual(await startedSteps(event))
  }
  expect(await startedSteps(`cron`)).toContain(`e2e-full`)
  expect(await startedSteps(`tag`)).toContain(`lighthouse`)
})

Deno.test(`a scoped manual run starts only the three unfiltered steps when nothing else is needed`, async () => {
  expect(await startedSteps(`manual`, `check,secrets,integration`)).toEqual(
    [`check`, `integration`, `secrets`],
  )
  for (const path of [BROWSER, NIGHTLY]) {
    const ci = await workflow(path)
    expect(runsFor(ci, `manual`, `main`, [], `check,secrets,integration`)).toBe(false)
  }
})

for (const step of FILTERED) {
  Deno.test(`a manual run's scopes decide whether ${step} starts, and nothing else`, async () => {
    // Every browser step needs `ready`, which the updater names whenever it names one of them.
    const out = step === `ready` ? [`ready`, `browser`, `lighthouse`, `e2e-full`] : [step]
    const without = WHOLE.filter((name) => !out.includes(name))
    expect(await startedSteps(`manual`, without.join(`,`))).toEqual(without)
    expect(await startedSteps(`manual`, WHOLE.join(`,`))).toEqual(WHOLE)
  })
}

Deno.test(`Lighthouse still runs after \`ready\` when the browser step is filtered out`, async () => {
  const ci = await browserWorkflow()
  expect(stages(ci, `manual`, `main`, [], `ready,lighthouse`)).toEqual([[`ready`], [`lighthouse`]])
})

Deno.test(`\`check\` refuses scopes that miss a needed step before it runs the tests`, async () => {
  const commands = list((await workflow()).steps?.check.commands).map((line) => line.trim())
  expect(commands.at(-2)).toBe(`deno task affected --check-scopes`)
})

Deno.test(`playwright.config.ts and e2e-local.sh match on navigation and spec timeouts`, async () => {
  const readTimeout = (source: string, pattern: RegExp, label: string) => {
    const match = pattern.exec(source)
    if (!match) throw new Error(`missing ${label}`)
    return Number(match[1].replaceAll(`_`, ``))
  }
  const files = [`playwright.config.ts`, `infra/scripts/e2e-local.sh`]
  const configs = await Promise.all(
    files.map(async (file) => {
      const source = await read(file)
      return {
        file,
        navigationTimeout: readTimeout(
          source,
          /\bnavigationTimeout:\s*([\d_]+)/,
          `${file} navigationTimeout`,
        ),
        timeout: readTimeout(source, /^ {2}timeout:\s*([\d_]+)/m, `${file} timeout`),
      }
    }),
  )
  for (const config of configs) {
    expect({ file: config.file, navigationTimeout: config.navigationTimeout }).toEqual({
      file: config.file,
      navigationTimeout: 90_000,
    })
    expect({ file: config.file, timeout: config.timeout }).toEqual({
      file: config.file,
      timeout: 120_000,
    })
    expect(config.timeout).toBeGreaterThan(config.navigationTimeout)
  }
  expect(configs[0].navigationTimeout).toBe(configs[1].navigationTimeout)
  expect(configs[0].timeout).toBe(configs[1].timeout)
})
