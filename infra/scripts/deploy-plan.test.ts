/// <reference lib="deno.ns" />
/**
 * The deploy's staging: files go to `<PATH_ON_SERVER>.next`, the images are built and the database
 * is migrated from there, and only then does the switch copy them into the live folder.
 */
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { fromFileUrl, join } from "@std/path"
import { walk } from "@std/fs/walk"
import { shellQuote } from "@spy4x/platform/universal/shell"
import { type DeployStep, planDeploy } from "./deploy.ts"

const ROOT = fromFileUrl(new URL(`../../`, import.meta.url))
const ENV_FILE = `infra/envs/.env.home`
const DENO = `PATH="$HOME/.deno/bin:$PATH" deno`

/** The planned step with `label`. */
function step(steps: DeployStep[], label: string): DeployStep {
  const found = steps.find((candidate) => candidate.label === label)
  if (!found) throw new Error(`No step named ${label}`)
  return found
}

Deno.test(`every way to write the app's directory gives one live folder and a staging folder beside it`, () => {
  const cases = [
    [`/srv/app`, `/srv/app`],
    [`/srv/app//`, `/srv/app`],
    [`/srv/app/.`, `/srv/app`],
    [`~/app/`, `app`],
    [`./app`, `app`],
  ]
  for (const [given, live] of cases) {
    const steps = planDeploy({ SSH_TO_SERVER: `h`, PATH_ON_SERVER: given }, ENV_FILE)
    const [files, envFile] = steps
    expect({ given, files: files.args.at(-1), env: envFile.args.at(-1) }).toEqual({
      given,
      files: `h:${live}.next`,
      env: `h:${live}.next/infra/envs/.env`,
    })
    expect(step(steps, `Starting the app`).args[2])
      .toBe(`cd '${live}' && ${DENO} task compose up -d`)
  }
})

Deno.test(`a path that names the home or root directory, or one above, is refused`, () => {
  for (
    const path of [`~`, `~/`, `~//`, `~/.`, `.`, `./`, `x/..`, `..`, `../..`, `/`, `//`, `/..`]
  ) {
    expect(() => planDeploy({ SSH_TO_SERVER: `h`, PATH_ON_SERVER: path }, ENV_FILE))
      .toThrow(`PATH_ON_SERVER must name the app's own directory, not "${path}"`)
  }
})

Deno.test(`the build and the migration run in the staging folder with the configured Deno`, () => {
  const steps = planDeploy(
    { SSH_TO_SERVER: `h`, PATH_ON_SERVER: `/srv/my app`, DENO_ON_SERVER: `/opt/deno` },
    ENV_FILE,
  )
  const run = `cd '/srv/my app.next' && PATH="$HOME/.deno/bin:$PATH" /opt/deno task`
  expect(step(steps, `Building the app`).args).toEqual([`-tt`, `h`, `${run} compose build`])
  expect(step(steps, `Migrating the database`).args)
    .toEqual([`-tt`, `h`, `${run} deploy:migrate '../my app'`])
})

Deno.test(`the switch filters the staged tree as the copy filters this checkout`, () => {
  const steps = planDeploy({ SSH_TO_SERVER: `h`, PATH_ON_SERVER: `/srv/it's` }, ENV_FILE)
  const copied = steps[0].args
  const filters = copied.slice(copied.indexOf(`--exclude-from=infra/deploy/exclude.txt`), -2)
  expect(filters.length).toBeGreaterThan(5)
  const staged = filters.map((arg) => shellQuote(arg.replace(`-from=`, `-from=/srv/it's.next/`)))
  expect(step(steps, `Switching to the new files`).args).toEqual([
    `-tt`,
    `h`,
    `rsync -a --delete ${staged.join(` `)} '/srv/it'\\''s.next/' '/srv/it'\\''s/' && ` +
    `cp -p '/srv/it'\\''s.next/infra/envs/.env' '/srv/it'\\''s/infra/envs/.env'`,
  ])
})

/** Runs `command` as the server would: in the user's home, whose Deno is the fake below. */
const FAKE_SSH = `#!/bin/sh
while [ "$1" != h ]; do shift; done
shift
cd "$SERVER" && HOME="$SERVER" exec sh -c "$*"
`

/** Stands in for \`deno task\` on the server; \`$FAIL\` names the task that fails with 3. */
const FAKE_DENO = `#!/bin/sh
echo "\${PWD##*/}: $*" >>"$SERVER/tasks"
[ "$2 $3" = "vapid-key:create " ] && echo new-key >infra/configs/vapid.json
case "$*" in *"$FAIL"*) exit 3 ;; esac
exit 0
`

/** Every file under `dir` with its content, mode and modification time. */
async function snapshot(dir: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {}
  for await (const { path, isFile } of walk(dir)) {
    const { mode, mtime } = await Deno.stat(path)
    files[path.slice(dir.length)] = isFile
      ? `${mode} ${mtime?.toISOString()} ${await Deno.readTextFile(path)}`
      : `${mode}`
  }
  return files
}

interface Deployed {
  code: number
  output: string
  /** The tasks the server ran, each with the folder it ran in. */
  tasks: string[]
  live: string
  before: Record<string, string>
}

/**
 * Deploys a small checkout with the real deploy.ts, rsync and shell onto a live folder that already
 * runs an older version. Only ssh and the server's Deno are fakes.
 *
 * @param fail Part of the server task that fails.
 */
async function deploy(fail: string, check: (result: Deployed) => Promise<void> | void) {
  const dir = await Deno.realPath(
    await Deno.makeTempDir({ dir: join(ROOT, `tests`), prefix: `.scratch-deploy-plan-` }),
  )
  const write = async (path: string, text: string, mode = 0o644) => {
    await Deno.mkdir(join(dir, path, `..`), { recursive: true })
    await Deno.writeTextFile(join(dir, path), text, { mode })
  }
  try {
    await write(`bin/ssh`, FAKE_SSH, 0o755)
    await write(`server/.deno/bin/deno`, FAKE_DENO, 0o755)
    for (const list of [`include.txt`, `exclude.txt`]) {
      const path = `infra/deploy/${list}`
      await write(`repo/${path}`, await Deno.readTextFile(join(ROOT, path)))
    }
    await write(`repo/infra/envs/.env.example`, `ENV=dev\n`)
    await write(
      `repo/infra/envs/.env.prod`,
      `ENV=prod\nSSH_TO_SERVER=h\nPATH_ON_SERVER=~/my app\nNEW=1\n`,
    )
    await write(`repo/infra/scripts/deploy-units.sh`, `echo units >>"$SERVER/tasks"\n`)
    await write(`repo/apps/api/main.ts`, `new\n`)
    await write(`repo/deno.jsonc`, `{}\n`)

    const live = join(dir, `server/my app`)
    await write(`server/my app/apps/api/main.ts`, `old version\n`)
    await write(`server/my app/apps/api/gone.ts`, `old\n`)
    await write(`server/my app/infra/envs/.env`, `ENV=prod\nOLD=1\n`, 0o600)
    await write(`server/my app/infra/envs/.env.accounts`, `live only\n`)
    await write(`server/my app/infra/configs/vapid.json`, `live key\n`, 0o600)
    await write(`server/my app/.volumes/postgres19/PG_VERSION`, `19\n`)
    await write(`server/my app/.db-upgrade/held-writers.json`, `{}\n`)
    const before = await snapshot(live)

    const git = async (...args: string[]) => {
      const { success } = await new Deno.Command(`git`, { args, cwd: join(dir, `repo`) }).output()
      expect(success, `git ${args.join(` `)}`).toBe(true)
    }
    await git(`init`, `-q`)
    await git(`add`, `-A`)
    await git(`-c`, `user.name=t`, `-c`, `user.email=t@example.com`, `commit`, `-qm`, `app`)

    const info = await new Deno.Command(Deno.execPath(), { args: [`info`, `--json`] }).output()
    const { denoDir } = JSON.parse(new TextDecoder().decode(info.stdout))
    const config = parse(await Deno.readTextFile(join(ROOT, `deno.jsonc`))) as {
      tasks: { deploy: { command: string } }
    }
    const flags = config.tasks.deploy.command
      .match(/deno run (.*) \.\/infra\/scripts\/deploy\.ts/)![1]
    const { code, stdout, stderr } = await new Deno.Command(Deno.execPath(), {
      args: [
        `run`,
        `--no-prompt`,
        `--config=${join(ROOT, `deno.jsonc`)}`,
        ...flags.split(` `).map((flag) => flag.replaceAll(`"`, ``).replace(`$HOME`, dir)),
        join(ROOT, `infra/scripts/deploy.ts`),
      ],
      cwd: join(dir, `repo`),
      env: {
        HOME: dir,
        DENO_DIR: denoDir,
        PATH: `${join(dir, `bin`)}:${Deno.env.get(`PATH`)}`,
        SERVER: join(dir, `server`),
        FAIL: fail,
      },
    }).output()
    const decoder = new TextDecoder()
    const tasks = await Deno.readTextFile(join(dir, `server/tasks`)).catch(() => ``)
    await check({
      code,
      output: decoder.decode(stdout) + decoder.decode(stderr),
      tasks: tasks.split(`\n`).filter(Boolean),
      live,
      before,
    })
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

const BUILD = `my app.next: task compose build`
const MIGRATE = `my app.next: task deploy:migrate ../my app`
const START = `my app: task compose up -d`

Deno.test(`a deploy replaces the live code and env file, and keeps what only the server has`, async () => {
  await deploy(`nothing fails`, async ({ code, output, tasks, live, before }) => {
    expect(code, output).toBe(0)
    expect(tasks).toEqual([BUILD, MIGRATE, START, `units`])
    const after = await snapshot(live)
    const content = (path: string) => after[path]?.split(` `).slice(2).join(` `)
    expect(content(`/apps/api/main.ts`)).toBe(`new\n`)
    expect(after[`/apps/api/gone.ts`]).toBeUndefined()
    expect(content(`/infra/envs/.env`)).toContain(`NEW=1`)
    for (const envFile of [`${live}/infra/envs/.env`, `${live}.next/infra/envs/.env`]) {
      expect((await Deno.stat(envFile)).mode! & 0o777, envFile).toBe(0o600)
    }
    for (
      const path of [
        `/infra/envs/.env.accounts`,
        `/infra/configs/vapid.json`,
        `/.volumes/postgres19/PG_VERSION`,
        `/.db-upgrade/held-writers.json`,
      ]
    ) {
      expect(before[path], path).toBeDefined()
      expect({ path, is: after[path] }).toEqual({ path, is: before[path] })
    }
  })
})

Deno.test(`a failed build leaves the live folder as it was, and nothing after it runs`, async () => {
  await deploy(`compose build`, async ({ code, output, tasks, live, before }) => {
    expect(await snapshot(live)).toEqual(before)
    expect(tasks).toEqual([BUILD])
    expect(code, output).toBe(3)
    expect(output).toContain(`Building the app failed`)
    expect(await Deno.readTextFile(`${live}.next/apps/api/main.ts`)).toBe(`new\n`)
  })
})

Deno.test(`a failed migration leaves the live folder as it was, and nothing after it runs`, async () => {
  await deploy(`deploy:migrate`, async ({ code, output, tasks, live, before }) => {
    expect(await snapshot(live)).toEqual(before)
    expect(tasks).toEqual([BUILD, MIGRATE])
    expect(code, output).toBe(3)
    expect(output).toContain(`Migrating the database failed`)
  })
})
