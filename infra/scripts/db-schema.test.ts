import { expect } from "@std/expect"
import { fromFileUrl } from "@std/path"
import { parse } from "@std/yaml"
import { checksumOf } from "@spy4x/server/db"

const ROOT = fromFileUrl(new URL(`../../`, import.meta.url))
const MIGRATIONS = `libs/server/db/migrations`

interface Step {
  uses?: string
  name?: string
  run?: string
  with?: Record<string, unknown>
  env?: Record<string, string>
}
interface Workflow {
  on: unknown
  permissions: unknown
  concurrency: unknown
  jobs: Record<string, {
    permissions?: unknown
    container?: { image: string }
    env?: Record<string, string>
    services?: Record<string, { image: string }>
    steps: Step[]
  }>
}
const readWorkflow = async (path: string) =>
  parse(await Deno.readTextFile(`${ROOT}${path}`)) as Workflow
const workflow = await readWorkflow(`.github/workflows/db-schema.yml`)
const { render, publish } = workflow.jobs

interface Options {
  cwd: string
  env?: Record<string, string>
}

async function start(command: string, args: string[], options: Options) {
  const result = await new Deno.Command(command, { args, ...options }).output()
  const [stdout, stderr] = [result.stdout, result.stderr].map((b) => new TextDecoder().decode(b))
  return { code: result.code, stdout, stderr }
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const identity = [`-c`, `user.name=test`, `-c`, `user.email=test@example.com`]
  const { code, stdout, stderr } = await start(`git`, [...identity, ...args], { cwd })
  if (code) throw new Error(`git ${args.join(` `)}: ${stderr}`)
  return stdout.trim()
}

/** A GitHub stand-in with a `main`, and a checkout of it with the migrations `first` and `second`. */
async function withRepo(
  body: (repo: {
    origin: string
    checkout: string
    /** Runs the workflow's own push step on these schema files. */
    push(files: Record<string, string>): Promise<void>
    /** `deno task db:schema` in the checkout. */
    schema(...args: string[]): ReturnType<typeof start>
  }) => Promise<void>,
): Promise<void> {
  const dir = await Deno.makeTempDir()
  try {
    const [origin, checkout] = [`${dir}/owner/app.git`, `${dir}/checkout`]
    await Deno.mkdir(origin, { recursive: true })
    await git(origin, `init`, `--quiet`, `--bare`, `--initial-branch=main`)
    await git(dir, `clone`, `--quiet`, origin, checkout)
    await Deno.mkdir(`${checkout}/${MIGRATIONS}`, { recursive: true })
    await Deno.writeTextFile(`${checkout}/${MIGRATIONS}/first.sql`, `SELECT 1;`)
    await Deno.writeTextFile(`${checkout}/${MIGRATIONS}/second.no_transaction.sql`, `SELECT 2;`)
    await git(checkout, `add`, `.`)
    await git(checkout, `commit`, `--quiet`, `--message=main`)
    await git(checkout, `push`, `--quiet`, `origin`, `HEAD:main`)
    await body({
      origin,
      checkout,
      async push(files) {
        const run = await Deno.makeTempDir({ dir })
        for (const [path, text] of Object.entries(files)) {
          const file = `${run}/db-schema/${path}`
          await Deno.mkdir(file.slice(0, file.lastIndexOf(`/`)), { recursive: true })
          await Deno.writeTextFile(file, text)
        }
        const step = publish.steps.at(-1)!.run!
        const env = {
          GITHUB_SERVER_URL: `file://${dir}`,
          GITHUB_REPOSITORY: `owner/app`,
          TOKEN: `fake`,
        }
        const { code, stderr } = await start(`bash`, [`-e`, `-c`, step], { cwd: run, env })
        if (code) throw new Error(stderr)
      },
      schema: (...args) =>
        start(Deno.execPath(), [
          `run`,
          `--no-prompt`,
          `--allow-all`,
          `--config=${ROOT}deno.jsonc`,
          `${ROOT}infra/scripts/db-schema.ts`,
          ...args,
        ], { cwd: checkout }),
    })
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

/** What the workflow publishes for both of the checkout's migrations. */
const FILES = {
  "INDEX.md": `# Index\n`,
  "migrations.txt": `${await checksumOf(`SELECT 1;`)} first\n${await checksumOf(
    `SELECT 2;`,
  )} second\n`,
  "tables/runs.sql": `CREATE TABLE runs (id uuid);\n`,
  "views/v_runs.sql": `CREATE VIEW v_runs AS SELECT 1;\n`,
}

Deno.test(`db:schema prints the index, a table or a view from the published branch`, async () => {
  await withRepo(async ({ push, schema }) => {
    await push(FILES)
    expect(await schema()).toEqual({ code: 0, stdout: `# Index\n`, stderr: `` })
    expect(await schema(`runs`)).toEqual({
      code: 0,
      stdout: `CREATE TABLE runs (id uuid);\n`,
      stderr: ``,
    })
    expect((await schema(`v_runs`)).stdout).toBe(`CREATE VIEW v_runs AS SELECT 1;\n`)

    const missing = await schema(`run`)
    expect(missing.code).toBe(1)
    expect(missing.stdout).toBe(``)
    expect(missing.stderr).toContain(`The schema has no run.`)
  })
})

Deno.test(`db:schema names each local migration the published schema lacks or has changed`, async () => {
  await withRepo(async ({ checkout, push, schema }) => {
    await push(FILES)
    // Sorts before a published one: the last published name alone would not show it is missing.
    await Deno.writeTextFile(`${checkout}/${MIGRATIONS}/a_new.sql`, `SELECT 3;`)
    await Deno.writeTextFile(`${checkout}/${MIGRATIONS}/first.sql`, `SELECT 10;`)
    const { code, stdout, stderr } = await schema(`runs`)
    expect(code).toBe(0)
    expect(stdout).toBe(FILES[`tables/runs.sql`])
    expect(stderr.trim().split(`\n`)).toEqual([
      `⚠️ Not in this schema yet: a_new.sql`,
      `⚠️ This schema has another version of: first.sql`,
    ])
  })
})

Deno.test(`db:schema shows the last fetched schema, and says so, when it cannot fetch`, async () => {
  await withRepo(async ({ origin, push, schema }) => {
    const before = await schema()
    expect(before.code).toBe(1)
    expect(before.stderr).toContain(`No published schema`)

    await push(FILES)
    expect((await schema()).code).toBe(0)
    await Deno.rename(origin, `${origin}.gone`)
    const { code, stdout, stderr } = await schema()
    expect({ code, stdout }).toEqual({ code: 0, stdout: `# Index\n` })
    expect(stderr).toContain(`Showing the last fetched schema`)
  })
})

Deno.test(`db:schema refuses options it does not know`, async () => {
  await withRepo(async ({ schema }) => {
    for (const args of [[`--lvie`], [`runs`, `chats`], [`--out=x`], [`--live`, `--out=`]]) {
      const { code, stderr } = await schema(...args)
      expect({ args, code }).toEqual({ args, code: 1 })
      expect(stderr).toContain(`Usage: deno task db:schema`)
    }
  })
})

Deno.test(`the workflow replaces the branch's single commit and leaves main alone`, async () => {
  await withRepo(async ({ origin, push }) => {
    const main = await git(origin, `rev-parse`, `main`)
    await push(FILES)
    await push({ "INDEX.md": `# Newer\n` })
    expect(await git(origin, `rev-list`, `--count`, `db-schema`)).toBe(`1`)
    expect(await git(origin, `ls-tree`, `-r`, `--name-only`, `db-schema`)).toBe(`INDEX.md`)
    expect(await git(origin, `show`, `db-schema:INDEX.md`)).toBe(`# Newer`)
    expect(await git(origin, `rev-parse`, `main`)).toBe(main)
  })
})

Deno.test(`the push step refuses an artifact that brings its own git settings`, async () => {
  await withRepo(async ({ origin, push }) => {
    // Git would run this command, with the token in its environment.
    const config = `[core]\n\tfsmonitor = "touch ${origin}/ran; false"\n`
    const planted = push({ ...FILES, ".git/config": config })
    await expect(planted).rejects.toThrow(`The artifact holds a hidden file`)
    expect((await Array.fromAsync(Deno.readDir(origin))).map(({ name }) => name))
      .not.toContain(`ran`)
  })
})

Deno.test(`the workflow runs on main's migrations or manual dispatch, and a newer run cancels an older one`, () => {
  expect(workflow.on).toEqual({
    workflow_dispatch: {},
    push: {
      branches: [`main`],
      paths: [
        `${MIGRATIONS}/**`,
        `infra/scripts/db-schema.ts`,
        `.github/workflows/db-schema.yml`,
      ],
    },
  })
  expect(workflow.concurrency).toEqual({ group: `db-schema`, "cancel-in-progress": true })
})

Deno.test(`the workflow is skipped, not red, while the repository is private`, () => {
  expect(render, `a private repository pays for runner minutes, as ci.yml says`)
    .toHaveProperty(`if`, "${{ !github.event.repository.private }}")
  // A skipped job skips the ones that need it, unless they have a condition of their own.
  expect(publish).toHaveProperty(`needs`, `render`)
  expect(publish).not.toHaveProperty(`if`)
})

Deno.test(`only the publish job may write, contents only, and it runs no repository code`, () => {
  expect(workflow.permissions).toEqual({ contents: `read` })
  expect(Object.keys(workflow.jobs)).toEqual([`render`, `publish`])
  expect(render, `render runs packages and migrations, so it must stay read-only`)
    .not.toHaveProperty(`permissions`)
  expect(render.steps[0].with).toEqual({ ref: `main`, "persist-credentials": false })
  expect(JSON.stringify(render)).not.toMatch(/token|secrets|include-hidden-files/i)

  expect(publish.permissions).toEqual({ contents: `write` })
  expect(publish, `publish needs a runner nothing else ran on`).not.toHaveProperty(`container`)
  const [download, push, ...rest] = publish.steps
  expect(rest).toEqual([])
  expect(download.uses).toMatch(/^actions\/download-artifact@[0-9a-f]{40}$/)
  expect(push.env).toEqual({ TOKEN: "${{ github.token }}" })
  expect(push.run).not.toMatch(/deno|npm|infra\//)
})

Deno.test(`the workflow renders with the tools and the Postgres of ci.yml`, async () => {
  const { "integration-1": integration } = (await readWorkflow(`.github/workflows/ci.yml`)).jobs
  expect(render.container?.image).toBe(integration.container?.image)
  expect(render.services?.postgres).toEqual(integration.services?.postgres)
})
