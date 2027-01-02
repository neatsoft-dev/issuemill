/// <reference lib="deno.ns" />
/**
 * Holds `.github/workflows/ci.yml` to `.woodpecker/ci.yml`'s images, services, path filters and
 * pull-request settings, enforces GitHub Actions security defaults (read-only permissions, SHA-
 * pinned actions, digest-pinned images, no secrets, no `pull_request_target`), and verifies the
 * summary `ci` job fails unless every upstream job passed or was explicitly not needed.
 */
import { expect } from "@std/expect"
import { fromFileUrl, globToRegExp } from "@std/path"
import { parse } from "@std/yaml"
import { RUN_ALL } from "../infra/scripts/test.ts"

const read = (path: string) =>
  Deno.readTextFile(fromFileUrl(new URL(`../${path}`, import.meta.url)))

interface Job {
  needs?: string | string[]
  if?: string
  "runs-on": string
  "timeout-minutes": number
  outputs?: Record<string, string>
  container?: { image: string; options?: string }
  env?: Record<string, string>
  services?: Record<string, { image: string; env?: Record<string, string>; options?: string }>
  steps: {
    uses?: string
    run?: string
    id?: string
    if?: string
    with?: Record<string, unknown>
    env?: Record<string, string>
  }[]
}

interface WoodpeckerStep {
  image: string
  environment?: Record<string, string>
  when?: { event: string | string[]; path?: string[] }[]
  commands?: string[]
}

interface WoodpeckerWorkflow {
  steps: Record<string, WoodpeckerStep>
  services: Record<string, { image: string; environment?: Record<string, string> }>
}

const source = await read(`.github/workflows/ci.yml`)
const github = parse(source) as {
  on: unknown
  permissions: unknown
  concurrency: unknown
  jobs: Record<string, Job>
}
const woodpecker = parse(await read(`.woodpecker/ci.yml`)) as WoodpeckerWorkflow

const REQUIRED_JOBS = [`changes`, `secrets`, `lint-fmt`, `ts-check`, `unit-tests`]
const INTEGRATION_SHARDS = [`integration-1`, `integration-2`, `integration-3`] as const
const PLANNED_JOBS = [
  ...INTEGRATION_SHARDS.map((job) => ({ job, output: `integration` })),
  { job: `video`, output: `video` },
] as const
/** Private repositories pay for runner minutes, and Woodpecker already tests their pull requests. */
const PUBLIC_ONLY = `!github.event.repository.private`
const UPSTREAM_JOBS = [...REQUIRED_JOBS, ...PLANNED_JOBS.map(({ job }) => job)]

/** Validate that integration shards cover 1..N exactly once with no duplicate or wrong total. */
function shardIssues(jobs: Record<string, Job>, expected: readonly string[]): string[] {
  const issues: string[] = []
  const seen = new Set<string>()
  const shardPattern = /--shard=(\d+)\/(\d+)\b/g
  for (const name of expected) {
    const job = jobs[name]
    if (!job) {
      issues.push(`missing job ${name}`)
      continue
    }
    const matches = job.steps.flatMap(({ run }) => [...(run ?? ``).matchAll(shardPattern)])
    if (matches.length !== 1) {
      issues.push(`${name} must specify exactly one --shard=<n>/${expected.length}`)
      continue
    }
    const [, index, total] = matches[0]
    if (Number(total) !== expected.length) {
      issues.push(`${name} shard total ${total} != ${expected.length}`)
    }
    const key = `${index}/${total}`
    if (seen.has(key)) issues.push(`duplicate shard ${key} in ${name}`)
    seen.add(key)
  }
  for (let i = 1; i <= expected.length; i++) {
    if (!seen.has(`${i}/${expected.length}`)) {
      issues.push(`missing shard ${i}/${expected.length}`)
    }
  }
  return issues
}

/** Directories in `RUN_ALL`, which need `/**` in Woodpecker `path:` conditions. */
const RUN_ALL_DIRS = new Set([
  `.woodpecker`,
  `libs/server/db/migrations`,
  `libs/server/blog/seed-posts`,
  `e2e/fixtures`,
  `apps/mpa/testdata`,
  `infra/bin`,
])

/** Returns `RUN_ALL` entries not matched by Woodpecker's `path` globs (nested paths for dirs). */
function uncoveredRunAll(
  patterns: string[],
  entries: readonly string[],
  dirs: ReadonlySet<string> = RUN_ALL_DIRS,
): string[] {
  const globs = patterns.map((pattern) => globToRegExp(pattern, { globstar: true }))
  const matches = (file: string) => globs.some((glob) => glob.test(file))
  return entries.filter((entry) =>
    dirs.has(entry) ? !matches(`${entry}/a`) || !matches(`${entry}/sub/b`) : !matches(entry)
  )
}

/** Extracts the `path` list from the first pull_request `when` rule of a Woodpecker step. */
function woodpeckerPaths(step: WoodpeckerStep): string[] {
  const rule = step.when?.find((entry) =>
    Array.isArray(entry.event)
      ? entry.event.includes(`pull_request`)
      : entry.event === `pull_request`
  )
  return rule?.path ?? []
}

Deno.test(`pull_request trigger has no types filter, read-only permissions, pinned actions, and no secrets`, () => {
  expect(github.on, `avoid types on pull_request so title/body edits never cancel runs`).toEqual({
    pull_request: { branches: [`main`], paths: [`**`] },
  })
  const pathsComment = source.match(/((?:^ {4}#[^\n]*\n)+) {4}paths: \["\*\*"\]$/m)?.[1] ?? ``
  expect(
    pathsComment,
    `paths: ["**"] must have a comment above it explaining that it skips empty pull requests`,
  ).toMatch(/empty pull requests?/i)
  expect(github.permissions).toEqual({ contents: `read` })
  expect(github.concurrency).toEqual({
    group: "pr-${{ github.event.pull_request.number }}",
    "cancel-in-progress": true,
  })
  expect(source).not.toMatch(/\$\{\{[^}]*(?<![.\w])secrets\b/)
  expect(source).not.toContain(`pull_request_target`)
  expect(source, `GitHub Actions does not support YAML 1.1 merge keys (<<:)`).not.toMatch(
    /^\s*<<\s*:/m,
  )

  for (const [name, job] of Object.entries(github.jobs)) {
    expect(job, `${name} must not override permissions`).not.toHaveProperty(`permissions`)
    expect(job, `${name} must not ignore failures`).not.toHaveProperty(`continue-on-error`)
    if (job.container) {
      expect(job.container.image, `${name} container image must be digest-pinned`)
        .toMatch(/@sha256:[0-9a-f]{64}$/)
    }
    for (const service of Object.values(job.services ?? {})) {
      expect(service.image, `${name} service image must be digest-pinned`)
        .toMatch(/@sha256:[0-9a-f]{64}$/)
    }
    for (const step of job.steps) {
      expect(step, `${name} step must not ignore failures`).not.toHaveProperty(`continue-on-error`)
      if (!step.uses) continue
      expect(step.uses, `${name} action must be pinned to a 40-char commit SHA`)
        .toMatch(/@[0-9a-f]{40}$/)
      if (step.uses.startsWith(`actions/checkout@`)) {
        expect(step.with?.[`persist-credentials`], `${name} checkout must disable credentials`)
          .toBe(false)
      }
    }
  }
})

Deno.test(`container and service image digests match .woodpecker/ci.yml`, () => {
  const tools = woodpecker.steps.check.image
  const gitleaks = woodpecker.steps.secrets.image
  const postgres = woodpecker.services.postgres.image
  const valkey = woodpecker.services.valkey.image

  expect(github.jobs.secrets.container?.image).toBe(gitleaks)
  for (const job of [`lint-fmt`, `ts-check`, `unit-tests`, ...INTEGRATION_SHARDS, `video`]) {
    expect(github.jobs[job]?.container?.image, `${job} must use template-ci-tools from ci.yml`)
      .toBe(tools)
  }

  for (const name of INTEGRATION_SHARDS) {
    const integration = github.jobs[name]
    expect(integration, `${name} job must exist`).toBeDefined()
    expect(integration.services?.postgres.image).toBe(postgres)
    expect(integration.services?.postgres.options).toContain(`--tmpfs /var/lib/postgresql`)
    expect(integration.services?.postgres.options).toContain(`--health-cmd`)
    expect(integration.services?.postgres.env).toEqual(woodpecker.services.postgres.environment)

    expect(integration.services?.valkey.image).toBe(valkey)
    expect(integration.services?.valkey.options).toContain(`--health-cmd`)
    expect(integration.services?.valkey.env).toEqual({
      VALKEY_EXTRA_FLAGS: `--requirepass ${woodpecker.steps.integration.environment!.KV_PASSWORD}`,
    })
  }
})

Deno.test(`changes job path filters match .woodpecker/ci.yml and handle non-ASCII paths and git failures`, async () => {
  const changes = github.jobs.changes
  expect(changes.outputs).toEqual({
    integration: `\${{ steps.plan.outputs.integration }}`,
    video: `\${{ steps.plan.outputs.video }}`,
  })
  const planRun = changes.steps.find(({ id }) => id === `plan`)?.run ?? ``
  const integrationPaths = woodpeckerPaths(woodpecker.steps.integration)
  const videoPaths = woodpeckerPaths(woodpecker.steps.video)
  expect(integrationPaths.length).toBeGreaterThan(0)
  expect(videoPaths.length).toBeGreaterThan(0)

  // Woodpecker uses `/**` globs; shell `case` uses `/*`.
  for (const pattern of videoPaths) {
    const shellPattern = pattern.replace(/\/\*\*$/, `/*`)
    expect(planRun, `changes plan step must match ${pattern}`).toContain(shellPattern)
  }
  expect(planRun, `changes plan step must delegate RUN_ALL matching to test.ts`).toContain(
    `infra/scripts/test.ts --runs-all`,
  )
  expect(planRun, `changes plan step must still match tests/integration/*`).toContain(
    `tests/integration/*`,
  )
  expect(uncoveredRunAll(integrationPaths, RUN_ALL)).toEqual([])
  expect(
    uncoveredRunAll(integrationPaths, [...RUN_ALL, `infra/scripts/synthetic-unlisted.ts`]),
  ).toEqual([`infra/scripts/synthetic-unlisted.ts`])
  const integrationGlobs = integrationPaths.map((pattern) =>
    globToRegExp(pattern, { globstar: true })
  )
  const matchesIntegration = (file: string) => integrationGlobs.some((glob) => glob.test(file))
  for (
    const file of [
      `deno.json`,
      `deno.jsonc`,
      `apps/api/deno.json`,
      `libs/ui/deno.jsonc`,
      `tests/integration/a.test.ts`,
    ]
  ) {
    expect({ file, matched: matchesIntegration(file) }).toEqual({ file, matched: true })
  }
  expect(matchesIntegration(`docs/readme.md`)).toBe(false)
  expect(changes.steps.map(({ run }) => run ?? ``).join(`\n`)).toContain(
    `sh infra/scripts/linked.sh gate`,
  )

  expect(planRun, `changes plan step must use git diff -z and NUL-delimited read`).toContain(
    `git diff -z`,
  )
  expect(planRun, `changes plan step must read NUL-delimited paths`).toContain(`read -r -d ''`)
  expect(planRun, `changes plan step must use mktemp instead of a fixed /tmp path`).toContain(
    `mktemp`,
  )
  expect(planRun).not.toContain(`/tmp/changed.z`)

  const dir = await Deno.makeTempDir()
  try {
    const runPlan = async (output: string, gitExit = 0, denoExit = 0) => {
      const ghOut = `${dir}/github-output`
      await Deno.writeTextFile(ghOut, ``)
      const encoded = btoa(
        Array.from(new TextEncoder().encode(output), (b) => String.fromCharCode(b)).join(``),
      )
      const denoStub = denoExit !== 0 ? `deno() { return ${denoExit}; }\n` : ``
      const result = await new Deno.Command(`bash`, {
        args: [
          `-e`,
          `-c`,
          `git() { if [ "${gitExit}" -ne 0 ]; then return ${gitExit}; fi; printf '%s' '${encoded}' | base64 -d; }\n${denoStub}${planRun}`,
        ],
        env: { GITHUB_OUTPUT: ghOut, TMPDIR: dir, PATH: Deno.env.get(`PATH`) ?? `/usr/bin:/bin` },
      }).output()
      return {
        success: result.success,
        out: await Deno.readTextFile(ghOut),
      }
    }

    for (
      const [file, expected] of [
        [`deno.lock\0`, `integration=true\nvideo=false\n`],
        [`deno.jsonc\0`, `integration=true\nvideo=false\n`],
        [`libs/ui/deno.json\0`, `integration=true\nvideo=false\n`],
        [`infra/scripts/db-schema.ts\0`, `integration=true\nvideo=false\n`],
        [`infra/scripts/db-migrate.ts\0`, `integration=true\nvideo=false\n`],
        [`infra/scripts/migration-run.ts\0`, `integration=true\nvideo=false\n`],
        [`infra/scripts/rollback-newsletter.sh\0`, `integration=true\nvideo=false\n`],
        [`.woodpecker/ci.yml\0`, `integration=true\nvideo=true\n`],
        [`tests/integration/café.test.ts\0`, `integration=true\nvideo=false\n`],
        [`infra/scripts/video-cut-extra.ts\0`, `integration=false\nvideo=true\n`],
        [`docs/readme.md\0`, `integration=false\nvideo=false\n`],
        [``, `integration=false\nvideo=false\n`],
      ] as const
    ) {
      expect({ file, ...(await runPlan(file)) }).toEqual({ file, success: true, out: expected })
    }

    const failedGit = await runPlan(``, 128)
    expect(failedGit).toEqual({ success: false, out: `` })

    const failedDeno = await runPlan(`docs/readme.md\0`, 0, 1)
    expect(failedDeno).toEqual({ success: false, out: `` })

    const leftovers = Array.from(Deno.readDirSync(dir), (entry) => entry.name)
    expect(leftovers, `changes plan step must clean up its temp file`).toEqual([`github-output`])
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

Deno.test(`unit-tests sets PR env vars and fetches full history for related test selection`, () => {
  const unit = github.jobs[`unit-tests`]
  expect(
    unit.container?.options,
    `unit-tests container must set options: --init so PID 1 reaps zombie grandchildren`,
  ).toBe(`--init`)
  for (const name of INTEGRATION_SHARDS) {
    expect(
      github.jobs[name]?.container?.options,
      `${name} container must set options: --init so PID 1 reaps zombie grandchildren`,
    ).toBe(`--init`)
  }
  expect(unit.env).toEqual({
    CI_PIPELINE_EVENT: `pull_request`,
    CI_COMMIT_TARGET_BRANCH: `main`,
  })
  expect(unit.steps[0].with?.[`fetch-depth`]).toBe(0)
  expect(unit.steps.flatMap(({ run }) => run ? [run.trim()] : [])).toContain(
    `deno task test:runtime`,
  )
})

Deno.test(`integration shards set PR env vars, fetch full history, raise timeout to 60 minutes, and partition 1..3`, () => {
  expect(shardIssues(github.jobs, INTEGRATION_SHARDS)).toEqual([])
  for (const [index, name] of INTEGRATION_SHARDS.entries()) {
    const integration = github.jobs[name]
    expect(integration?.env?.CI_PIPELINE_EVENT).toBe(`pull_request`)
    expect(integration?.env?.CI_COMMIT_TARGET_BRANCH).toBe(`main`)
    expect(integration?.steps[0].with?.[`fetch-depth`]).toBe(0)
    expect(integration?.[`timeout-minutes`]).toBe(60)
    expect(integration?.steps.flatMap(({ run }) => run ? [run.trim()] : [])).toContain(
      `DENO_JOBS=4 deno task test:integration --parallel --no-check --shard=${index + 1}/3`,
    )
  }
})

Deno.test(`shardIssues rejects missing, duplicate, and wrong-total shards`, () => {
  const shardJob = (shard: string): Job => ({
    "runs-on": `ubuntu-latest`,
    "timeout-minutes": 60,
    steps: [{ run: `deno task test:integration --shard=${shard}` }],
  })
  expect(shardIssues({
    "integration-1": shardJob(`1/3`),
    "integration-2": shardJob(`2/3`),
  }, INTEGRATION_SHARDS)).toContain(`missing job integration-3`)
  expect(shardIssues({
    "integration-1": shardJob(`1/3`),
    "integration-2": shardJob(`1/3`),
    "integration-3": shardJob(`3/3`),
  }, INTEGRATION_SHARDS)).toContain(`duplicate shard 1/3 in integration-2`)
  expect(shardIssues({
    "integration-1": shardJob(`1/2`),
    "integration-2": shardJob(`2/3`),
    "integration-3": shardJob(`3/3`),
  }, INTEGRATION_SHARDS)).toContain(`integration-1 shard total 2 != 3`)
})

Deno.test(`lint-fmt, ts-check, secrets, integration, and video run the expected commands`, () => {
  const runs = (name: string) =>
    github.jobs[name]?.steps.flatMap(({ run }) => run ? [run.trim()] : []) ?? []
  expect(runs(`secrets`)).toContain(`gitleaks git --redact --verbose --no-banner .`)
  expect(github.jobs.secrets.steps[0].with?.[`fetch-depth`]).toBe(0)

  for (const task of [`lint:check`, `fmt:check`, `only:check`, `clock:check`]) {
    expect(runs(`lint-fmt`)).toContain(`deno task ${task}`)
  }

  expect(
    github.jobs[`ts-check`].env?.CHECK_WORKSPACE_TYPES,
    `ts-check must not set CHECK_WORKSPACE_TYPES, or type-check.ts exits 0 under CI=true without checking`,
  ).toBeUndefined()
  expect(runs(`ts-check`)).toContain(`deno task ts:check`)

  for (const [index, name] of INTEGRATION_SHARDS.entries()) {
    expect(runs(name)).toContain(
      `DENO_JOBS=4 deno task test:integration --parallel --no-check --shard=${index + 1}/3`,
    )
  }
  expect(runs(`video`)).toContain(`deno task video:test`)
})

Deno.test(`summary ci job needs every upstream job and gates skipped on needs.changes.outputs`, async () => {
  expect(Object.keys(github.jobs)).toEqual([...UPSTREAM_JOBS, `ci`])
  const ciJob = github.jobs.ci
  expect(ciJob.needs).toEqual(UPSTREAM_JOBS)
  expect(ciJob.if, `a private repository skips the summary; a public one always runs it`)
    .toBe(`\${{ always() && ${PUBLIC_ONLY} }}`)

  for (const job of REQUIRED_JOBS) {
    expect(github.jobs[job].if, `${job} must run on every pull request of a public repository`)
      .toBe(`\${{ ${PUBLIC_ONLY} }}`)
  }
  for (const { job, output } of PLANNED_JOBS) {
    expect(github.jobs[job].needs).toBe(`changes`)
    expect(github.jobs[job].if).toBe(`needs.changes.outputs.${output} == 'true'`)
  }

  const [step] = ciJob.steps
  const results = [`success`, `failure`, `cancelled`, `skipped`]
  const needed = [`true`, `false`, ``]
  const jobs = [
    ...REQUIRED_JOBS.filter((j) => j !== `changes`),
    ...PLANNED_JOBS.map(({ job }) => job),
  ]
  const all = <T>(value: T) => Object.fromEntries(jobs.map((job) => [job, value]))
  const isPlanned = (job: string) => PLANNED_JOBS.some((entry) => entry.job === job)
  const outputOf = (job: string) => PLANNED_JOBS.find((entry) => entry.job === job)?.output
  const outputs = [...new Set(PLANNED_JOBS.map(({ output }) => output))]
  const allOutputs = <T>(value: T) => Object.fromEntries(outputs.map((output) => [output, value]))

  const cases = [
    ...results.map((changes) => ({ changes, result: all(`success`), need: allOutputs(`true`) })),
    {
      changes: `success`,
      result: Object.fromEntries(jobs.map((j) => [j, isPlanned(j) ? `skipped` : `success`])),
      need: allOutputs(`false`),
    },
    ...jobs.flatMap((job) =>
      results.flatMap((result) =>
        needed.map((need) => {
          const output = outputOf(job)
          return {
            changes: `success`,
            result: { ...all(`success`), [job]: result },
            need: output ? { ...allOutputs(`true`), [output]: need } : allOutputs(`true`),
          }
        })
      )
    ),
  ]

  await Promise.all(cases.map(async (given) => {
    const values: Record<string, string> = { "needs.changes.result": given.changes }
    for (const job of jobs) values[`needs.${job}.result`] = given.result[job]
    for (const output of outputs) {
      values[`needs.changes.outputs.${output}`] = given.need[output]
    }
    const env = Object.fromEntries(
      Object.entries(step.env!).map(([name, expression]) => {
        const value = values[expression.slice(4, -3)]
        if (value === undefined) throw new Error(`unknown expression: ${expression}`)
        return [name, value]
      }),
    )
    const { success } = await new Deno.Command(`bash`, {
      args: [`-e`, `-c`, step.run!],
      env,
      stdout: `null`,
    }).output()
    const expected = given.changes === `success` &&
      jobs.every((job) => {
        const output = outputOf(job)
        return given.result[job] === `success` ||
          (output !== undefined && given.result[job] === `skipped` &&
            given.need[output] === `false`)
      })
    expect({ ...given, success }).toEqual({ ...given, success: expected })
  }))
})
