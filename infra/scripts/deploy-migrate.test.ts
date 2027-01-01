/// <reference lib="deno.ns" />
/**
 * Runs the real script with the deploy task's own permissions, in a staging folder beside a live
 * one, against a fake `docker` that logs each call. No container engine is touched.
 */
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { fromFileUrl, join } from "@std/path"
import {
  DID_NOT_FINISH,
  hold,
  holdState,
  linkDispatcher,
  NO_DATABASE,
  NOT_COPIED,
  UPGRADE,
} from "./deploy-hold-testing.ts"

const ROOT = fromFileUrl(new URL(`../../`, import.meta.url))
const PASSWORD = `s3cret$with$$dollars`
const RUNNING = [`app-db running`, `app-api running`, `app-worker running`, `app-kv running`]

/** What `docker compose config --format json` prints; it writes each `$` of a value as `$$`. */
const CONFIG = {
  name: `app`,
  services: {
    db: { container_name: `app-db` },
    api: { container_name: `app-api` },
    worker: { container_name: `app-worker` },
    migrate: {
      command: [`deno`, `task`, `db:migrate`],
      user: `1000:1000`,
      environment: {
        DB_HOST: `db`,
        DB_PORT: `5432`,
        DB_PASS: PASSWORD.replaceAll(`$`, `$$$$`),
        HOME: `/home/deno`,
      },
    },
  },
}

/**
 * Stands in for the engine. `run` waits while `$HOLD` is set, until `rm` removes its container, as
 * a removed container ends the real `docker run`; it gives up by itself after 60 seconds.
 */
const FAKE_ENGINE = `#!/bin/sh
echo "$*" >>"$FAKE/calls"
case "$1" in
  compose) cat "$FAKE/config.json" ;;
  ps) cat "$FAKE/containers"; exit \${PS_CODE:-0} ;;
  stop) exit \${STOP_CODE:-0} ;;
  rm) touch "$FAKE/removed" ;;
  run)
    cat "$HOME/.local/state/issuemill/deploy-held" >"$FAKE/held-at-run" 2>/dev/null
    printf '%s %s %s' "$DB_HOST" "$DB_PASS" "$HOME" >"$FAKE/env"
    i=0
    while [ -n "$HOLD" ] && [ $i -lt 600 ]; do
      [ -e "$FAKE/removed" ] && exit 137
      sleep 0.1; i=$((i+1))
    done
    exit \${RUN_CODE:-0} ;;
esac
`

interface Options {
  /** The lines of `docker ps -a`; by default the whole app runs. */
  containers?: string[]
  /** Folders to create in the live folder. */
  live?: string[]
  /** Variables of the fake engine; `RUN_CODE` is the exit code of the migration. */
  env?: Record<string, string>
  /** Lines added to the staging folder's env file. */
  envFile?: string
  /** Sent to the script while the migration runs. */
  signal?: Deno.Signal
  /** Makes every write to stderr throw, as one to a terminal that hung up does. */
  brokenStderr?: boolean
  /** Passes the flag for a rollback the owner reviewed. */
  allowMissing?: boolean
  /** The hold an earlier deploy left. */
  held?: string
  /** Puts a file where the state folder belongs, so nothing can be written there. */
  unwritable?: boolean
}

interface Result {
  code: number
  output: string
  /** The engine's calls, without the read-only `compose config` and `ps`. */
  calls: string[]
  allCalls: string[]
  /** `DB_HOST`, `DB_PASS` and `HOME` as the engine's `run` saw them. */
  env: string
  home: string
  /** The hold as the migration started, and as the script left it. */
  heldAtRun: string
  held: string | null
}

/** The permissions `deno task deploy:migrate` runs the script with. */
async function taskPermissions(): Promise<string[]> {
  const config = parse(await Deno.readTextFile(join(ROOT, `deno.jsonc`))) as {
    tasks: Record<string, { command: string }>
  }
  return config.tasks[`deploy:migrate`].command
    .match(/^deno run (.*) \.\/infra\/scripts\/deploy-migrate\.ts$/)![1].split(` `)
}

async function migrate(
  {
    containers = RUNNING,
    live = [],
    env = {},
    envFile = ``,
    signal,
    brokenStderr,
    allowMissing,
    held,
    unwritable,
  }: Options = {},
): Promise<Result> {
  const dir = await Deno.realPath(
    await Deno.makeTempDir({ dir: join(ROOT, `tests`), prefix: `.scratch-deploy-migrate-` }),
  )
  const read = (name: string) => Deno.readTextFile(join(dir, name)).catch(() => ``)
  let child: Deno.ChildProcess | undefined
  try {
    for (const folder of [`bin`, `home`, `app`, `app.next/infra/envs`]) {
      await Deno.mkdir(join(dir, folder), { recursive: true })
    }
    for (const folder of live) await Deno.mkdir(join(dir, `app`, folder), { recursive: true })
    await linkDispatcher(join(dir, `home`), join(dir, `app`))
    await Deno.mkdir(join(dir, `app.next/infra/scripts`))
    // A missing script fails the run itself, at `sh`.
    await Deno.copyFile(
      join(ROOT, `infra/scripts/deploy-hold.sh`),
      join(dir, `app.next/infra/scripts/deploy-hold.sh`),
    ).catch(() => {})
    if (held) await hold(join(dir, `home`), held)
    if (unwritable) {
      await Deno.mkdir(join(dir, `home/.local/state`), { recursive: true })
      await Deno.writeTextFile(join(dir, `home/.local/state/issuemill`), ``)
    }
    for (const engine of [`docker`, `podman`]) {
      const fake = FAKE_ENGINE.replace(`"$*"`, `"${engine} $*"`)
      await Deno.writeTextFile(join(dir, `bin`, engine), fake, { mode: 0o755 })
    }
    await Deno.writeTextFile(join(dir, `config.json`), JSON.stringify(CONFIG))
    await Deno.writeTextFile(join(dir, `containers`), containers.join(`\n`) + `\n`)
    await Deno.writeTextFile(join(dir, `app.next/infra/envs/.env`), `ENV=prod\n${envFile}`)
    const info = await new Deno.Command(Deno.execPath(), { args: [`info`, `--json`] }).output()
    const { denoDir } = JSON.parse(new TextDecoder().decode(info.stdout))
    child = new Deno.Command(`sh`, {
      args: [
        `-c`,
        `exec "$0" "$@"${brokenStderr ? ` 2>/dev/full` : ``}`,
        Deno.execPath(),
        `run`,
        `--config=${join(ROOT, `deno.jsonc`)}`,
        ...await taskPermissions(),
        join(ROOT, `infra/scripts/deploy-migrate.ts`),
        `../app`,
        ...allowMissing ? [`--allow-missing-migrations`] : [],
      ],
      cwd: join(dir, `app.next`),
      env: {
        PATH: `${join(dir, `bin`)}:${Deno.env.get(`PATH`)}`,
        HOME: join(dir, `home`),
        XDG_CONFIG_HOME: join(dir, `home/.config`),
        DENO_DIR: denoDir,
        FAKE: dir,
        HOLD: signal ? `1` : ``,
        ...env,
      },
      stdout: `piped`,
      stderr: `piped`,
    }).spawn()
    const done = child.output()
    if (signal) {
      const deadline = Date.now() + 60_000
      while (!await read(`env`)) {
        if (Date.now() > deadline) throw new Error(`The migration never started`)
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      child.kill(signal)
    }
    const { code, stdout, stderr } = await done
    const allCalls = (await read(`calls`)).split(`\n`).filter(Boolean)
    return {
      code,
      output: new TextDecoder().decode(stdout) + new TextDecoder().decode(stderr),
      calls: allCalls.filter((call) => !/^\w+ (compose|ps) /.test(call)),
      allCalls,
      env: await read(`env`),
      home: join(dir, `home`),
      heldAtRun: (await read(`held-at-run`)).trim(),
      held: (await holdState(join(dir, `home`))).held,
    }
  } finally {
    // Ends a fake migration that still waits when the test failed.
    await Deno.writeTextFile(join(dir, `removed`), ``)
    try {
      child?.kill(`SIGKILL`)
    } catch {
      // It ended already.
    }
    await Deno.remove(dir, { recursive: true })
  }
}

const RUN = `docker run --rm --pull=never --name=app-deploy-migrate --network=container:app-db ` +
  `--user=1000:1000 -e DB_HOST -e DB_PORT -e DB_PASS -e HOME=/home/deno app-migrate ` +
  `deno task db:migrate`

Deno.test(`a migration that passes runs from the new image and leaves the old app stopped`, async () => {
  const result = await migrate()
  expect(result.code, result.output).toBe(0)
  expect(result.calls).toEqual([`docker stop app-api app-worker`, RUN])
  expect(result.env).toBe(`127.0.0.1 ${PASSWORD} ${result.home}`)
})

Deno.test(`the rollback file is merged only with the flag for a reviewed rollback`, async () => {
  const rollback = `./infra/compose/compose.rollback.yml`
  const config = async (allowMissing: boolean) => {
    const result = await migrate({ allowMissing })
    expect(result.code, result.output).toBe(0)
    return result.allCalls.find((call) => call.startsWith(`docker compose `))
  }
  expect(await config(true)).toContain(rollback)
  expect(await config(false)).not.toContain(rollback)
})

Deno.test(`the database password is in no command line and no output`, async () => {
  const result = await migrate({ env: { RUN_CODE: `1` } })
  for (const text of [result.output, ...result.allCalls]) expect(text).not.toContain(`s3cret`)
})

Deno.test(`a migration that fails starts the old app again and fails the deploy with 1`, async () => {
  // 42 means "run db:upgrade" to the engine update, so a migration's own code never gets through.
  const result = await migrate({ env: { RUN_CODE: `42` } })
  expect(result.code, result.output).toBe(1)
  expect(result.calls)
    .toEqual([`docker stop app-api app-worker`, RUN, `docker start app-api app-worker`])
})

Deno.test(`only the containers that ran before are stopped and started again`, async () => {
  const containers = [`app-db running`, `app-api exited`, `app-worker running`]
  const result = await migrate({ containers, env: { RUN_CODE: `1` } })
  expect(result.code).toBe(1)
  expect(result.calls).toEqual([`docker stop app-worker`, RUN, `docker start app-worker`])
})

for (const signal of [`SIGHUP`, `SIGTERM`, `SIGINT`] as const) {
  Deno.test(`${signal} during the migration removes its container and starts the old app again`, async () => {
    const result = await migrate({ signal })
    expect(result.code, result.output).toBe(1)
    expect(result.calls).toEqual([
      `docker stop app-api app-worker`,
      RUN,
      `docker rm -f app-deploy-migrate`,
      `docker start app-api app-worker`,
    ])
  })
}

Deno.test(`a message that cannot be printed does not keep the old app stopped`, async () => {
  const result = await migrate({ env: { RUN_CODE: `1` }, brokenStderr: true })
  expect(result.calls.at(-1)).toBe(`docker start app-api app-worker`)
  expect(result.code).toBe(1)
})

Deno.test(`containers that cannot be stopped are started again, and nothing is migrated`, async () => {
  const result = await migrate({ env: { STOP_CODE: `1` } })
  expect(result.code).toBe(1)
  expect(result.calls).toEqual([
    `docker stop app-api app-worker`,
    `docker start app-api app-worker`,
  ])
})

for (
  const [state, containers] of [
    [`missing`, [`other-db running`, `app-api running`]],
    [`stopped`, [`app-db exited`, `app-api running`]],
  ] as const
) {
  Deno.test(`a ${state} database container skips the migration with a message`, async () => {
    const result = await migrate({ containers: [...containers] })
    expect(result.code, result.output).toBe(0)
    expect(result.output).toContain(`app-db is not running`)
    expect(result.calls).toEqual([])
  })
}

Deno.test(`an engine that cannot list its containers fails, and is not read as a missing database`, async () => {
  const result = await migrate({ containers: [], env: { PS_CODE: `1` } })
  expect(result.code).toBe(1)
  expect(result.output).toContain(`Could not list the containers`)
  expect(result.calls).toEqual([])
})

Deno.test(`live data that waits for a Postgres upgrade skips the migration and touches no container`, async () => {
  const result = await migrate({ live: [`.volumes/postgres18`] })
  expect(result.code, result.output).toBe(0)
  expect(result.output).toContain(`waits for a Postgres upgrade`)
  expect(result.allCalls).toEqual([])
})

Deno.test(`any other Postgres refusal of the live data fails and touches no container`, async () => {
  // Both directories and no marker: an upgrade that never finished.
  const result = await migrate({ live: [`.volumes/postgres18`, `.volumes/postgres19`] })
  expect(result.code).toBe(1)
  expect(result.output).toContain(`Refusing to start`)
  expect(result.allCalls).toEqual([])
})

Deno.test(`a migration container a killed deploy left behind is removed first`, async () => {
  const result = await migrate({ containers: [...RUNNING, `app-deploy-migrate running`] })
  expect(result.code, result.output).toBe(0)
  expect(result.calls[0]).toBe(`docker rm -f app-deploy-migrate`)
})

Deno.test(`the env file's engine and runtime choose the command and the Compose files`, async () => {
  const result = await migrate({ envFile: `CONTAINER_PROVIDER=podman\nAPP_RUNTIME=node\n` })
  expect(result.code, result.output).toBe(0)
  expect(result.allCalls[0]).toContain(`./infra/compose/compose.runtime-node.yml`)
  expect(result.allCalls.filter((call) => !call.startsWith(`podman `))).toEqual([])
})

Deno.test(`the engine is held before the migration runs, and after it passes until the switch`, async () => {
  const result = await migrate()
  expect(result.heldAtRun).toBe(DID_NOT_FINISH)
  expect(result.held).toBe(NOT_COPIED)
})

for (const held of [undefined, `an older reason`]) {
  Deno.test(`a migration that applied nothing leaves ${held ?? `no hold`} as before`, async () => {
    const result = await migrate({ held, env: { RUN_CODE: `3` } })
    expect(result.code, result.output).toBe(1)
    expect(result.heldAtRun).toBe(DID_NOT_FINISH)
    expect(result.held).toBe(held ?? null)
  })
}

for (const code of [`1`, `42`, `137`]) {
  Deno.test(`a migration that exits ${code} keeps the engine held`, async () => {
    const result = await migrate({ env: { RUN_CODE: code } })
    expect(result.held).toBe(DID_NOT_FINISH)
    expect(result.calls.at(-1)).toBe(`docker start app-api app-worker`)
  })
}

Deno.test(`an interrupted migration keeps the engine held`, async () => {
  expect((await migrate({ signal: `SIGTERM` })).held).toBe(DID_NOT_FINISH)
})

Deno.test(`a skipped migration for a Postgres upgrade holds the engine`, async () => {
  const result = await migrate({ live: [`.volumes/postgres18`] })
  expect(result.code, result.output).toBe(0)
  expect(result.held).toBe(UPGRADE)
})

Deno.test(`a skipped migration with no database running holds the engine`, async () => {
  const result = await migrate({ containers: [`app-api running`] })
  expect(result.code, result.output).toBe(0)
  expect(result.held).toBe(NO_DATABASE)
})

Deno.test(`a refusal of the live data leaves the hold as it was`, async () => {
  const result = await migrate({
    held: `an older reason`,
    live: [`.volumes/postgres18`, `.volumes/postgres19`],
  })
  expect(result.code).toBe(1)
  expect(result.held).toBe(`an older reason`)
})

Deno.test(`a hold that cannot be written stops the migration and starts the old app again`, async () => {
  const result = await migrate({ unwritable: true })
  expect(result.code, result.output).toBe(1)
  expect(result.calls)
    .toEqual([`docker stop app-api app-worker`, `docker start app-api app-worker`])
})
