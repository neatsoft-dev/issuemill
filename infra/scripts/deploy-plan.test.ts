/// <reference lib="deno.ns" />
/**
 * The deploy's staging: files go to `<PATH_ON_SERVER>.next`, the images are built, the migration
 * history is checked and the database is migrated from there, and only then does the switch copy
 * them into the live folder.
 */
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { fromFileUrl, join } from "@std/path"
import { walk } from "@std/fs/walk"
import { shellQuote } from "@spy4x/platform/universal/shell"
import { type DeployStep, parseDeployArgs, planDeploy, runSteps } from "./deploy.ts"
import {
  DID_NOT_FINISH,
  DISPATCHER,
  hold,
  holdState,
  linkDispatcher,
  NO_DATABASE,
  NOT_COPIED,
  UPGRADE,
} from "./deploy-hold-testing.ts"

const ROOT = fromFileUrl(new URL(`../../`, import.meta.url))
const ENV_FILE = `infra/envs/.env.home`
const COMMIT = `0123456789abcdef0123456789abcdef01234567`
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
    expect(step(steps, `Starting the app`).args[2]).toBe(
      `(cd '${live}' && ${DENO} task compose up -d) && ` +
        `cd '${live}.next' && sh infra/scripts/deploy-hold.sh started`,
    )
  }
})

Deno.test("a refused rollback stops after the staged migration check, before switching or starting", async () => {
  const steps = planDeploy({ SSH_TO_SERVER: "h", PATH_ON_SERVER: "~/it's here" }, ENV_FILE)
  const ran: string[] = []
  const code = await runSteps(steps, ({ label }) => {
    ran.push(label)
    return Promise.resolve(label === "Checking migrations" ? 3 : 0)
  })
  expect(code).toBe(3)
  expect(ran.slice(2)).toEqual(["Building the app", "Checking migrations"])
  const check = step(steps, "Checking migrations").args[2]
  expect(check).toContain(shellQuote("it's here/.volumes/postgres19"))
  expect(check).toContain(shellQuote("it's here/.volumes/postgres18"))
  expect(check).toContain("--existing-data")
  expect(check).toContain(
    `cd ${shellQuote("it's here.next")} && ${DENO} task compose check-migrations`,
  )
})

Deno.test("only an explicit reviewed rollback approves both the check and the start", () => {
  const flag = "--allow-missing-migrations"
  expect(() => parseDeployArgs([flag + "=true"])).toThrow("Unknown option")
  expect(parseDeployArgs([flag, ENV_FILE])).toMatchObject({ allowMissing: true })
  const values = { SSH_TO_SERVER: "h", PATH_ON_SERVER: "/srv/app", MIGRATION_ROLLBACK: "reviewed" }
  const approved = planDeploy(values, ENV_FILE, COMMIT, true)
  const normal = planDeploy(values, ENV_FILE)
  for (const label of ["Checking migrations", "Migrating the database", "Starting the app"]) {
    expect(step(approved, label).args[2]).toContain(flag)
    expect(step(normal, label).args[2]).not.toContain(flag)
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
    `rsync -a --checksum --delete ${staged.join(` `)} '/srv/it'\\''s.next/' '/srv/it'\\''s/' && ` +
    `cp -p '/srv/it'\\''s.next/infra/envs/.env' '/srv/it'\\''s/infra/envs/.env' && ` +
    `cd '/srv/it'\\''s.next' && sh infra/scripts/deploy-hold.sh switched`,
  ])
})

/** Runs `command` as the server would: in the user's home, whose Deno is the fake below. */
const FAKE_SSH = `#!/bin/sh
while [ "$1" != h ]; do shift; done
shift
case "$*" in *"\${FAIL_SSH:-nothing fails}"*) exit 3 ;; esac
case "$*" in *"deploy-hold.sh end"*)
  if [ -f "$SERVER/group" ]; then
    read -r group <"$SERVER/group"
    kill -TERM "-$group" || exit 4
    echo "Signalled the deploy group during cleanup"
  fi
esac
unset XDG_CONFIG_HOME
cd "$SERVER" && HOME="$SERVER" exec sh -c "$*"
`

/**
 * Stands in for \`deno task\` on the server; \`$FAIL\` names the task that fails with \`$FAIL_CODE\`.
 * The migration runs the hold verbs in \`$VERBS\`, as deploy-migrate.ts would, and with \`$WAIT\` set
 * waits for the file \`release\`, 20 s at most.
 */
const FAKE_DENO = `#!/bin/sh
echo "\${PWD##*/}: $*" >>"$SERVER/tasks"
[ "$2 $3" = "vapid-key:create " ] && echo new-key >infra/configs/vapid.json
case "$2" in deploy:migrate)
  cat "$SERVER/.local/state/issuemill/deploying" >"$SERVER/marker" 2>/dev/null
  for verb in $VERBS; do sh infra/scripts/deploy-hold.sh "$verb"; done
  if [ -n "$WAIT" ]; then
    : >"$SERVER/waiting"
    i=0
    while [ ! -e "$SERVER/release" ] && [ $i -lt 200 ]; do sleep 0.1; i=$((i+1)); done
  fi
esac
case "$*" in *"$FAIL"*) exit "\${FAIL_CODE:-3}" ;; esac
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
  /** What the server's deploy marker and hold hold after the deploy. */
  state: { deploying: string | null; held: string | null }
  /** The marker as the migration ran. */
  marker: string
  commit: string
}

interface Options {
  env?: Record<string, string>
  /** The hold an earlier deploy left on the server. */
  held?: string
  /** Sent to deploy.ts while the migration runs. */
  signal?: Deno.Signal
  /** Forward the signal to the entire deploy group as the automatic update does. */
  group?: boolean
  /** Leaves the server without the engine's dispatcher. */
  noEngine?: boolean
  /** Puts a file where the server's state folder belongs. */
  unwritable?: boolean
}

/**
 * Deploys a small checkout with the real deploy.ts, rsync and shell onto a live folder that already
 * runs an older version. Only ssh and the server's Deno are fakes.
 *
 * @param fail Part of the server task that fails.
 */
async function deploy(
  fail: string,
  check: (result: Deployed) => Promise<void> | void,
  { env = {}, held, signal, group, noEngine, unwritable }: Options = {},
) {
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
      `ENV=prod\nSSH_TO_SERVER=h\nPATH_ON_SERVER=~/my app\nNEW=1\n` +
        `PROXY_HTTPS_HOST_PORT=443\nPROXY_HTTP_HOST_PORT=80\n`,
    )
    await write(`repo/infra/scripts/deploy-units.sh`, `echo units >>"$SERVER/tasks"\n`)
    await write(`repo/apps/api/main.ts`, `new\n`)
    await write(`repo/infra/systemd/${DISPATCHER}`, `[Unit]\n`)
    // Old code has no script: the deploy then fails or passes on its own, and the assertions tell.
    await write(
      `repo/infra/scripts/deploy-hold.sh`,
      await Deno.readTextFile(join(ROOT, `infra/scripts/deploy-hold.sh`)).catch(() => ``),
    )
    await write(`repo/deno.jsonc`, `{}\n`)

    const live = join(dir, `server/my app`)
    await write(`server/my app/apps/api/main.ts`, `old version\n`)
    await write(`server/my app/apps/api/gone.ts`, `old\n`)
    // The same size and modification time in the checkout, the staging folder and the live one.
    for (const folder of [`repo`, `server/my app.next`, `server/my app`]) {
      const path = `${folder}/apps/api/same-size.ts`
      await write(path, folder === `repo` ? `new\n` : `old\n`)
      await Deno.utime(join(dir, path), 1_700_000_000, 1_700_000_000)
    }
    await write(`server/my app/infra/envs/.env`, `ENV=prod\nOLD=1\n`, 0o600)
    await write(`server/my app/infra/envs/.env.accounts`, `live only\n`)
    await write(`server/my app/infra/configs/vapid.json`, `live key\n`, 0o600)
    await write(`server/my app/.volumes/postgres19/PG_VERSION`, `19\n`)
    await write(`server/my app/.db-upgrade/held-writers.json`, `{}\n`)
    const server = join(dir, `server`)
    if (!noEngine) await linkDispatcher(server, live)
    if (held) await hold(server, held)
    if (unwritable) await write(`server/.local/state/issuemill`, ``)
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
    const child = new Deno.Command(group ? `timeout` : Deno.execPath(), {
      args: [
        ...group ? [`--kill-after=10s`, `120s`, Deno.execPath()] : [],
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
        SERVER: server,
        FAIL: fail,
        WAIT: signal ? `1` : ``,
        ...env,
      },
      stdout: `piped`,
      stderr: `piped`,
    }).spawn()
    const output = child.output()
    if (signal) {
      for (let tries = 0; !(await Deno.stat(join(server, `waiting`)).catch(() => null)); tries++) {
        if (tries > 600) break
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      // Exercise a late group signal while the cleanup SSH is running, too. Only
      // timeout creates a process group of its own, with its PID as the group ID.
      if (group) await write(`server/group`, `${child.pid}\n`)
      child.kill(signal)
      await child.status
      // The fake ssh's child is not deploy.ts's to stop; let it end before its folder goes.
      await write(`server/release`, ``)
    }
    const { code, stdout, stderr } = await output
    const head = await new Deno.Command(`git`, {
      args: [`rev-parse`, `HEAD`],
      cwd: join(dir, `repo`),
    }).output()
    const decoder = new TextDecoder()
    const tasks = await Deno.readTextFile(join(dir, `server/tasks`)).catch(() => ``)
    await check({
      code,
      output: decoder.decode(stdout) + decoder.decode(stderr),
      tasks: tasks.split(`\n`).filter(Boolean),
      live,
      before,
      state: await holdState(server).catch(() => ({ deploying: null, held: null })),
      marker: await Deno.readTextFile(join(server, `marker`)).catch(() => ``),
      commit: decoder.decode(head.stdout).trim(),
    })
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

const BUILD = `my app.next: task compose build`
const CHECK = `my app.next: task compose check-migrations --existing-data`
const MIGRATE = `my app.next: task deploy:migrate ../my app`
const START = `my app: task compose up -d`

Deno.test(`a deploy replaces the live code and env file, and keeps what only the server has`, async () => {
  await deploy(`nothing fails`, async ({ code, output, tasks, live, before }) => {
    expect(code, output).toBe(0)
    expect(tasks).toEqual([BUILD, CHECK, MIGRATE, START, `units`])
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

Deno.test(`a deploy replaces a file whose new version has the same size and modification time`, async () => {
  await deploy(`nothing fails`, async ({ code, output, live }) => {
    expect(code, output).toBe(0)
    for (const folder of [`${live}.next`, live]) {
      expect(await Deno.readTextFile(`${folder}/apps/api/same-size.ts`), folder).toBe(`new\n`)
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
    expect(tasks).toEqual([BUILD, CHECK, MIGRATE])
    expect(code, output).toBe(3)
    expect(output).toContain(`Migrating the database failed`)
  })
})

const GONE = { deploying: null, held: null }
const heldOnly = (held: string | null) => ({ deploying: null, held })

Deno.test(`the plan passes the commit to the hold step, or none when git cannot say`, () => {
  for (const [commit, word] of [[`abc`, `'abc'`], [undefined, `''`]]) {
    const steps = planDeploy({ SSH_TO_SERVER: `h`, PATH_ON_SERVER: `app` }, ENV_FILE, commit)
    expect(step(steps, `Holding the engine`).args[2])
      .toBe(`cd 'app.next' && sh infra/scripts/deploy-hold.sh start ${word}`)
  }
})

Deno.test(`a deploy by hand marks the commit it deploys while it migrates`, async () => {
  await deploy(`nothing fails`, ({ code, output, marker, commit, state }) => {
    expect(code, output).toBe(0)
    expect(marker).toContain(`{"commit":"${commit}","since":`)
    expect(state).toEqual(GONE)
  })
})

Deno.test(`a deploy that passes lifts an earlier hold`, async () => {
  await deploy(`nothing fails`, ({ code, output, state }) => {
    expect(code, output).toBe(0)
    expect(state).toEqual(GONE)
  }, { held: `an older reason`, env: { VERBS: `migrating migrated` } })
})

for (const held of [undefined, `an older reason`]) {
  Deno.test(`a failed build leaves ${held ?? `no hold`} as it was and writes no marker`, async () => {
    await deploy(`compose build`, ({ code, output, state }) => {
      expect(code, output).toBe(3)
      expect(output).not.toContain(`Holding the engine`)
      expect(state).toEqual(heldOnly(held ?? null))
    }, { held })
  })

  Deno.test(`a migration that applied nothing ends the deploy with ${held ?? `no hold`}`, async () => {
    await deploy(`deploy:migrate`, ({ code, output, marker, state }) => {
      expect(code, output).toBe(3)
      expect(marker).not.toBe(``)
      expect(state).toEqual(heldOnly(held ?? null))
    }, { held, env: { VERBS: `migrating unchanged` } })
  })
}

Deno.test(`a half-applied migration leaves the engine held, and the deploy says so`, async () => {
  await deploy(`deploy:migrate`, ({ output, state }) => {
    expect(state).toEqual(heldOnly(DID_NOT_FINISH))
    expect(output).toContain(`starts nothing until a deploy succeeds: ${DID_NOT_FINISH}`)
  }, { env: { VERBS: `migrating` } })
})

Deno.test(`a switch cut short after the migration leaves the engine held`, async () => {
  await deploy(`nothing fails`, ({ code, output, state }) => {
    expect(code, output).toBe(3)
    expect(state).toEqual(heldOnly(NOT_COPIED))
  }, { env: { VERBS: `migrating migrated`, FAIL_SSH: `rsync -a --checksum --delete` } })
})

for (
  const [what, fail, env] of [
    [`web push key step`, `nothing fails`, { FAIL_SSH: `vapid-key:create` }],
    [`start`, `compose up`, {}],
  ] as const
) {
  Deno.test(`a failed ${what} after the switch leaves no hold`, async () => {
    await deploy(fail, ({ code, output, state }) => {
      expect(code, output).toBe(3)
      expect(state).toEqual(GONE)
    }, { env: { VERBS: `migrating migrated`, ...env } })
  })
}

Deno.test(`a needed Postgres upgrade keeps the engine held, and the deploy still exits 42`, async () => {
  await deploy(`compose up`, ({ code, output, state }) => {
    expect(code, output).toBe(42)
    expect(state).toEqual(heldOnly(UPGRADE))
  }, { env: { VERBS: `upgrade`, FAIL_CODE: `42` } })
})

Deno.test(`a start that fails with no database migrated keeps the engine held`, async () => {
  await deploy(`compose up`, ({ state }) => expect(state).toEqual(heldOnly(NO_DATABASE)), {
    env: { VERBS: `no-database` },
  })
})

Deno.test(`a server whose engine is not linked from the live folder gets no file`, async () => {
  await deploy(`deploy:migrate`, ({ code, output, marker, state }) => {
    expect(code, output).toBe(3)
    expect(marker).toBe(``)
    expect(state).toEqual(GONE)
  }, { noEngine: true, env: { VERBS: `migrating` } })
})

Deno.test(`a state folder that cannot be written stops the deploy before the migration`, async () => {
  await deploy(`nothing fails`, async ({ code, output, tasks, live, before }) => {
    expect(code, output).not.toBe(0)
    expect(tasks).toEqual([BUILD, CHECK])
    expect(await snapshot(live)).toEqual(before)
  }, { unwritable: true })
})

for (const group of [false, true]) {
  const target = group ? `deploy group` : `deploy`
  for (const signal of [`SIGTERM`, `SIGINT`, `SIGHUP`] as const) {
    Deno.test(`a ${target} stopped by ${signal} removes the marker, keeps the hold and goes no further`, async () => {
      await deploy(`nothing fails`, ({ code, output, tasks, state }) => {
        expect(state, output).toEqual(heldOnly(DID_NOT_FINISH))
        if (group) expect(output).toContain(`Signalled the deploy group during cleanup`)
        expect(code, output).not.toBe(0)
        expect(tasks).toEqual([BUILD, CHECK, MIGRATE])
      }, { group, signal, env: { VERBS: `migrating` } })
    })
  }
}

Deno.test(`a marker that cannot be removed only warns, and the deploy still passes`, async () => {
  await deploy(`nothing fails`, ({ code, output }) => {
    expect(code, output).toBe(0)
    expect(output).toContain(`Warning: Releasing the engine failed`)
  }, { env: { FAIL_SSH: `deploy-hold.sh end` } })
})
