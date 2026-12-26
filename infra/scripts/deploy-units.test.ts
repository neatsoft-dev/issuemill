/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { join } from "@std/path"
import { planDeploy, UNITS_SCRIPT } from "./deploy.ts"
import { engineUnit } from "../../libs/domain/engine/machine-names.ts"

// The script names the two units itself; taking them from engineUnit fails these tests on a rename.
const DISPATCHER = engineUnit(`dispatcher`)
const CHAT = engineUnit(`chat`)

/**
 * A fake `systemctl` first on PATH. It appends each call's arguments to FAKE_CALLS. `link` makes
 * the symlink the real one makes, unless FAKE_LINK_EXIT is set; `daemon-reload` exits with
 * FAKE_RELOAD_EXIT; `is-active` reads the state from FAKE_STATE/<unit> (none: inactive);
 * `try-restart` exits with FAKE_RESTART_EXIT, else writes FAKE_AFTER (`active` when unset) as the
 * state of each unit that was active. `is-enabled` succeeds unless FAKE_STATE/<unit>.disabled
 * exists; `reset-failed` exits with FAKE_RESET_EXIT, else makes a failed unit inactive; `start`
 * exits with FAKE_START_EXIT, else writes FAKE_AFTER as the unit's state.
 */
const FAKE_SYSTEMCTL = `#!/bin/sh
printf '%s\\n' "$*" >>"$FAKE_CALLS"
[ "$1" = --user ] && shift
cmd=$1
shift
case $cmd in
  link)
    [ -z "\${FAKE_LINK_EXIT:-}" ] || exit "$FAKE_LINK_EXIT"
    ln -s "$1" "$HOME/.config/systemd/user/\${1##*/}" ;;
  daemon-reload) exit "\${FAKE_RELOAD_EXIT:-0}" ;;
  is-active)
    quiet=""
    if [ "$1" = --quiet ]; then quiet=1; shift; fi
    state=$(cat "$FAKE_STATE/$1" 2>/dev/null || echo inactive)
    [ -n "$quiet" ] || echo "$state"
    [ "$state" = active ] ;;
  try-restart)
    [ "\${FAKE_RESTART_EXIT:-0}" = 0 ] || exit "$FAKE_RESTART_EXIT"
    for unit; do
      if [ "$(cat "$FAKE_STATE/$unit" 2>/dev/null)" = active ]; then
        echo "\${FAKE_AFTER-active}" >"$FAKE_STATE/$unit"
      fi
    done ;;
  is-enabled)
    [ "$1" != --quiet ] || shift
    [ ! -e "$FAKE_STATE/$1.disabled" ] ;;
  reset-failed)
    [ "\${FAKE_RESET_EXIT:-0}" = 0 ] || exit "$FAKE_RESET_EXIT"
    echo inactive >"$FAKE_STATE/$1" ;;
  start)
    [ "\${FAKE_START_EXIT:-0}" = 0 ] || exit "$FAKE_START_EXIT"
    echo "\${FAKE_AFTER-active}" >"$FAKE_STATE/$1" ;;
  *) exit 64 ;;
esac
`

/**
 * A fake `timeout` that records its call and runs the command, unless FAKE_TIMEOUT_EXIT is set:
 * then it answers that code at once, as 124 when the limit passed.
 */
const FAKE_TIMEOUT = `#!/bin/sh
printf 'timeout %s\\n' "$*" >>"$FAKE_CALLS"
[ -z "\${FAKE_TIMEOUT_EXIT:-}" ] || exit "$FAKE_TIMEOUT_EXIT"
shift
exec "$@"
`

/** A fake `sleep` that returns at once and records the wait. */
const FAKE_SLEEP = `#!/bin/sh
printf 'sleep %s\\n' "$*" >>"$FAKE_CALLS"
`

/**
 * A fake `deno` in the temporary home, so no test can send a push. It appends the database address
 * and each argument to FAKE_PUSHES and exits with FAKE_PUSH_EXIT.
 */
const FAKE_DENO = `#!/bin/sh
printf 'deno %s %s\\n' "$1" "$2" >>"$FAKE_CALLS"
printf '%s\\0' "$DB_HOST:$DB_PORT" "$@" >>"$FAKE_PUSHES"
printf '\\036' >>"$FAKE_PUSHES"
exit "\${FAKE_PUSH_EXIT:-0}"
`

/** A fake `timeout` beside the fake `deno`: records the limit, then runs the command. */
const FAKE_PUSH_TIMEOUT = `#!/bin/sh
printf 'timeout %s %s %s\\n' "$1" "$2" "$3" >>"$FAKE_CALLS"
shift 3
exec "$@"
`

interface Server {
  /** The app's folder, as PATH_ON_SERVER names it. */
  app: string
  /** systemd's user unit folder in the temporary home. */
  units: string
  /** Links `name` from `folder`'s infra/systemd, as `systemctl --user link` would. */
  link(name: string, folder?: string): Promise<void>
  /** Sets a unit's state for `is-active`. */
  setState(unit: string, state: string): Promise<void>
  /** Runs planDeploy's last step in a shell, as ssh would, with `env` for the fakes. */
  deploy(env?: Record<string, string>): Promise<
    { code: number; out: string; calls: string[]; pushes: string[][] }
  >
}

/**
 * A temporary server: an app folder (under a name with a space and a quote, reached through a
 * symlink, as a renamed app's old path may be) holding the script and `files` in infra/systemd, a
 * home, and fake `systemctl` and `sleep`. Removed after `body`.
 */
async function withServer(
  files: string[],
  body: (server: Server) => Promise<void>,
): Promise<void> {
  const dir = await Deno.makeTempDir()
  try {
    const real = join(dir, `the app's folder`)
    await Deno.mkdir(join(real, `infra/scripts`), { recursive: true })
    await Deno.mkdir(join(real, `infra/systemd`))
    await Deno.copyFile(UNITS_SCRIPT, join(real, UNITS_SCRIPT))
    const dbEnv = `infra/scripts/engine-db-env.sh`
    await Deno.copyFile(dbEnv, join(real, dbEnv))
    await Deno.mkdir(join(real, `infra/envs`))
    await Deno.writeTextFile(join(real, `infra/envs/.env`), `DB_PORT=5999\n`)
    for (const name of files) {
      await Deno.writeTextFile(join(real, `infra/systemd`, name), `[Unit]\n`)
    }
    const app = join(dir, `app-link`)
    await Deno.symlink(real, app)
    const home = join(dir, `home`)
    const units = join(home, `.config/systemd/user`)
    await Deno.mkdir(units, { recursive: true })
    const bin = join(dir, `bin`)
    await Deno.mkdir(bin)
    await Deno.writeTextFile(join(bin, `systemctl`), FAKE_SYSTEMCTL, { mode: 0o755 })
    await Deno.writeTextFile(join(bin, `sleep`), FAKE_SLEEP, { mode: 0o755 })
    const denoBin = join(home, `.deno/bin`)
    await Deno.mkdir(denoBin, { recursive: true })
    await Deno.writeTextFile(join(denoBin, `deno`), FAKE_DENO, { mode: 0o755 })
    await Deno.writeTextFile(join(denoBin, `timeout`), FAKE_PUSH_TIMEOUT, { mode: 0o755 })
    await Deno.writeTextFile(join(bin, `timeout`), FAKE_TIMEOUT, { mode: 0o755 })
    const state = join(dir, `state`)
    await Deno.mkdir(state)
    const calls = join(dir, `calls`)
    const pushes = join(dir, `pushes`)
    await body({
      app,
      units,
      link: (name, folder = app) =>
        Deno.symlink(join(folder, `infra/systemd`, name), join(units, name)),
      setState: (unit, value) => Deno.writeTextFile(join(state, unit), value),
      async deploy(env = {}) {
        const step = planDeploy({ SSH_TO_SERVER: `h`, PATH_ON_SERVER: app }, `infra/envs/.env.x`)
          .at(-1)!
        const output = await new Deno.Command(`sh`, {
          args: [`-c`, step.args.at(-1)!],
          clearEnv: true,
          env: {
            HOME: home,
            PATH: `${bin}:/usr/bin:/bin`,
            FAKE_CALLS: calls,
            FAKE_STATE: state,
            FAKE_PUSHES: pushes,
            ...env,
          },
          stdout: `piped`,
          stderr: `piped`,
        }).output()
        const decoder = new TextDecoder()
        const text = await Deno.readTextFile(calls).catch(() => ``)
        return {
          code: output.code,
          out: decoder.decode(output.stdout) + decoder.decode(output.stderr),
          calls: text.split(`\n`).filter(Boolean),
          pushes: (await Deno.readTextFile(pushes).catch(() => ``))
            .split(`\x1e`).filter(Boolean).map((push) => push.split(`\0`).slice(0, -1)),
        }
      },
    })
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

/** A server whose engine is installed from the app folder, with both long-running units up. */
async function withEngine(
  files: string[],
  body: (server: Server) => Promise<void>,
): Promise<void> {
  await withServer([DISPATCHER, CHAT, ...files], async (server) => {
    await server.link(DISPATCHER)
    await server.link(CHAT)
    await server.setState(DISPATCHER, `active`)
    await server.setState(CHAT, `active`)
    await body(server)
  })
}

const RESTARTS = [
  `--user daemon-reload`,
  `--user is-active --quiet ${DISPATCHER}`,
  `--user is-active --quiet ${CHAT}`,
  `timeout 300 systemctl --user try-restart ${DISPATCHER} ${CHAT}`,
  `--user try-restart ${DISPATCHER} ${CHAT}`,
  `sleep 10`,
  `--user is-active ${DISPATCHER}`,
  `--user is-active ${CHAT}`,
]

Deno.test(`the units step leaves a server without the engine alone and does not fail`, async () => {
  await withServer([DISPATCHER, `issuemill-x.timer`], async (server) => {
    const { code, out, calls, pushes } = await server.deploy()
    expect(code).toBe(0)
    expect(out).toContain(`is not linked from`)
    expect(calls).toEqual([])
    expect(pushes).toEqual([])
  })
})

Deno.test(`the units step leaves the engine of another folder alone`, async () => {
  await withServer([DISPATCHER], async (server) => {
    const other = join(server.units, `..`, `other`)
    await Deno.mkdir(join(other, `infra/systemd`), { recursive: true })
    await Deno.writeTextFile(join(other, `infra/systemd`, DISPATCHER), `[Unit]\n`)
    await server.link(DISPATCHER, other)
    const { code, out, calls } = await server.deploy()
    expect(code).toBe(0)
    expect(out).toContain(`is not linked from`)
    expect(calls).toEqual([])
  })
})

Deno.test(`the units step reloads and restarts the running units, through a symlinked folder`, async () => {
  await withEngine([], async (server) => {
    const { code, out, calls } = await server.deploy()
    expect(code).toBe(0)
    expect(calls).toEqual(RESTARTS)
    expect(out).toContain(`Restarting ${DISPATCHER} ${CHAT}. The dispatcher finishes its current`)
    expect(out).not.toContain(`Warning`)
  })
})

Deno.test(`the units step links a unit file new in infra/systemd and names it`, async () => {
  await withEngine([`issuemill-x.service`, `issuemill-x.timer`], async (server) => {
    const { code, out, calls } = await server.deploy()
    expect(code).toBe(0)
    expect(await Deno.realPath(join(server.units, `issuemill-x.timer`)))
      .toBe(await Deno.realPath(join(server.app, `infra/systemd/issuemill-x.timer`)))
    expect(await Deno.realPath(join(server.units, `issuemill-x.service`)))
      .toBe(await Deno.realPath(join(server.app, `infra/systemd/issuemill-x.service`)))
    expect(out).toContain(`Linked the new issuemill-x.service.\n`)
    expect(out).toContain(
      `Linked the new issuemill-x.timer. Start it with: ` +
        `systemctl --user enable --now issuemill-x.timer`,
    )
    // Linked once each, the linked dispatcher and chat starter not again, and nothing enabled.
    expect(calls.filter((call) => call.includes(` link `)).map((call) => call.split(`/`).at(-1)))
      .toEqual([`issuemill-x.service`, `issuemill-x.timer`])
    expect(calls.some((call) => call.startsWith(`--user enable`))).toBe(false)
  })
})

/** The push for new timers `names`, as the fake `deno` records it. */
const timerPush = (...names: string[]) => [
  `127.0.0.1:5999`,
  `task`,
  `engine:push`,
  `--notice`,
  `--title`,
  `issuemill: new timer not enabled: ${names[0]}`,
  `The deploy linked ${names.join(` `)}. A linked timer does not run until it is enabled. ` +
  `Enable it on the server with: systemctl --user enable --now ${names.join(` `)}`,
]

Deno.test(`a new timer that is not enabled gets one notice push with the command to run`, async () => {
  await withEngine([`issuemill-x.timer`], async (server) => {
    await server.setState(`issuemill-x.timer.disabled`, ``)
    const { code, out, calls, pushes } = await server.deploy()
    expect(code).toBe(0)
    expect(pushes).toEqual([timerPush(`issuemill-x.timer`)])
    expect(calls).toContain(`timeout -k 5 60`)
    expect(calls.indexOf(`deno task engine:push`))
      .toBeGreaterThan(calls.indexOf(`--user daemon-reload`))
    expect(out).toContain(`Start it with: systemctl --user enable --now issuemill-x.timer`)
    expect(out).not.toContain(`Warning`)
  })
})

Deno.test(`two new timers get one push that names both`, async () => {
  await withEngine([`issuemill-x.timer`, `issuemill-y.timer`], async (server) => {
    await server.setState(`issuemill-x.timer.disabled`, ``)
    await server.setState(`issuemill-y.timer.disabled`, ``)
    const { pushes } = await server.deploy()
    expect(pushes).toEqual([timerPush(`issuemill-x.timer`, `issuemill-y.timer`)])
  })
})

Deno.test(`no push goes out unless a timer newly linked by this deploy is not enabled`, async () => {
  const cases: { files: string[]; linked?: string; env?: Record<string, string> }[] = [
    // Only a new service.
    { files: [`issuemill-x.service`] },
    // A timer linked before this deploy.
    { files: [`issuemill-x.timer`], linked: `issuemill-x.timer` },
    // The link failed.
    { files: [`issuemill-x.timer`], env: { FAKE_LINK_EXIT: `1` } },
  ]
  for (const { files, linked, env } of cases) {
    await withEngine(files, async (server) => {
      if (linked) await server.link(linked)
      for (const name of files) await server.setState(`${name}.disabled`, ``)
      const { code, pushes } = await server.deploy(env)
      expect(code).toBe(0)
      expect(pushes).toEqual([])
    })
  }
})

Deno.test(`a new timer that is already enabled gets no push`, async () => {
  await withEngine([`issuemill-x.timer`], async (server) => {
    const { code, out, pushes } = await server.deploy()
    expect(code).toBe(0)
    expect(out).toContain(`Linked the new issuemill-x.timer.`)
    expect(pushes).toEqual([])
  })
})

Deno.test(`a push that fails or times out prints one warning, and the restart still runs`, async () => {
  for (const exit of [`1`, `124`]) {
    await withEngine([`issuemill-x.timer`], async (server) => {
      await server.setState(`issuemill-x.timer.disabled`, ``)
      const { code, out, calls } = await server.deploy({ FAKE_PUSH_EXIT: exit })
      expect(code).toBe(0)
      expect(out.match(/Warning:.*/g)).toEqual([
        `Warning: the push about issuemill-x.timer did not go out. ` +
        `Enable it with: systemctl --user enable --now issuemill-x.timer`,
      ])
      expect(calls).toContain(`--user try-restart ${DISPATCHER} ${CHAT}`)
    })
  }
})

Deno.test(`the push about a new timer goes out though the deploy has no unit to restart`, async () => {
  await withEngine([`issuemill-x.timer`], async (server) => {
    await server.setState(`issuemill-x.timer.disabled`, ``)
    await server.setState(DISPATCHER, `inactive`)
    await server.setState(CHAT, `inactive`)
    const { calls, pushes } = await server.deploy()
    expect(calls).not.toContain(`sleep 10`)
    expect(pushes).toEqual([timerPush(`issuemill-x.timer`)])
  })
})

Deno.test(`the units step leaves a broken link of a unit's name as it is`, async () => {
  await withEngine([`issuemill-x.timer`], async (server) => {
    await Deno.symlink(`/nowhere/issuemill-x.timer`, join(server.units, `issuemill-x.timer`))
    const { code, out, calls } = await server.deploy()
    expect(code).toBe(0)
    expect(calls).toEqual(RESTARTS)
    expect(out).not.toContain(`Linked`)
  })
})

Deno.test(`a unit file the step cannot link is named in a warning, and the reload goes on`, async () => {
  await withEngine([`issuemill-x.timer`], async (server) => {
    const { code, out, calls } = await server.deploy({ FAKE_LINK_EXIT: `1` })
    expect(code).toBe(0)
    expect(out).toContain(`Warning: could not link the new issuemill-x.timer.`)
    expect(calls.slice(1)).toEqual(RESTARTS)
  })
})

Deno.test(`a failing daemon-reload prints a warning, and the restart still runs`, async () => {
  await withEngine([], async (server) => {
    const { code, out, calls } = await server.deploy({ FAKE_RELOAD_EXIT: `1` })
    expect(code).toBe(0)
    expect(out).toContain(`Warning: systemctl --user daemon-reload failed`)
    expect(calls).toEqual(RESTARTS)
  })
})

Deno.test(`a failing restart prints a warning`, async () => {
  await withEngine([], async (server) => {
    const { code, out } = await server.deploy({ FAKE_RESTART_EXIT: `1` })
    expect(code).toBe(0)
    expect(out).toContain(`Warning: systemctl --user try-restart ${DISPATCHER} ${CHAT} failed.`)
  })
})

Deno.test(`a restart still stopping after 5 minutes is said in one line, with no warning and no check`, async () => {
  await withEngine([], async (server) => {
    const { code, out, calls } = await server.deploy({ FAKE_TIMEOUT_EXIT: `124` })
    expect(code).toBe(0)
    expect(out).toContain(
      `The dispatcher is still finishing its work; systemd restarts it when it ends.\n`,
    )
    expect(out).not.toContain(`Warning`)
    expect(calls.at(-1)).toBe(`timeout 300 systemctl --user try-restart ${DISPATCHER} ${CHAT}`)
  })
})

Deno.test(`a restart still stopping after 5 minutes does not skip the check of a started unit`, async () => {
  await withEngine([], async (server) => {
    await server.setState(CHAT, `failed`)
    const { code, out, calls } = await server.deploy({
      FAKE_TIMEOUT_EXIT: `124`,
      FAKE_AFTER: `failed`,
    })
    expect(code).toBe(0)
    expect(out).toContain(`Warning: ${CHAT} is failed after its restart.`)
    expect(calls.slice(calls.indexOf(`sleep 10`))).toEqual([
      `sleep 10`,
      `--user is-active ${CHAT}`,
    ])
  })
})

Deno.test(`a unit that is not active after its restart is named in a warning`, async () => {
  await withEngine([], async (server) => {
    const { code, out } = await server.deploy({ FAKE_AFTER: `activating` })
    expect(code).toBe(0)
    expect(out).toContain(
      `Warning: ${DISPATCHER} is activating after its restart. ` +
        `Read why: journalctl --user -u ${DISPATCHER} -n 50 --no-pager`,
    )
    expect(out).toContain(`Warning: ${CHAT} is activating after its restart.`)
  })
})

Deno.test(`the units step restarts only the units that run, and nothing when none does`, async () => {
  await withEngine([], async (server) => {
    await server.setState(CHAT, `inactive`)
    const one = await server.deploy()
    expect(one.out).toContain(`The dispatcher finishes its current pass first`)
    expect(one.calls).toContain(`--user try-restart ${DISPATCHER}`)
    expect(one.calls).not.toContain(`--user start ${CHAT}`)
    await server.setState(DISPATCHER, `failed`)
    await server.setState(DISPATCHER, `inactive`)
    const none = await server.deploy()
    expect(none.code).toBe(0)
    expect(none.out).not.toContain(`Restarting`)
    expect(none.calls.slice(one.calls.length)).toEqual([
      `--user daemon-reload`,
      `--user is-active --quiet ${DISPATCHER}`,
      `--user is-active ${DISPATCHER}`,
      `--user is-active --quiet ${CHAT}`,
      `--user is-active ${CHAT}`,
    ])
  })
})

for (const unit of [DISPATCHER, CHAT]) {
  const other = unit === DISPATCHER ? CHAT : DISPATCHER

  Deno.test(`a failed, enabled ${unit} is reset, started and checked, beside the running one`, async () => {
    await withEngine([], async (server) => {
      await server.setState(unit, `failed`)
      const { code, out, calls } = await server.deploy()
      expect(code).toBe(0)
      const reset = calls.indexOf(`--user reset-failed ${unit}`)
      expect(calls.slice(reset, reset + 2)).toEqual([
        `--user reset-failed ${unit}`,
        `--user start ${unit}`,
      ])
      expect(calls).toContain(`--user try-restart ${other}`)
      expect(calls.slice(calls.indexOf(`sleep 10`))).toContain(`--user is-active ${unit}`)
      expect(out).toContain(`Started ${unit}, which had failed.`)
      expect(out).not.toContain(`Warning`)
    })
  })

  Deno.test(`a failed, disabled ${unit} is named and left alone`, async () => {
    await withEngine([], async (server) => {
      await server.setState(unit, `failed`)
      await server.setState(`${unit}.disabled`, ``)
      const { code, out, calls } = await server.deploy()
      expect(code).toBe(0)
      expect(out).toContain(`${unit} is failed, so the deploy leaves it alone`)
      expect(calls.some((call) => /(reset-failed|start) /.test(call) && call.endsWith(unit)))
        .toBe(false)
    })
  })

  Deno.test(`a stopped ${unit}, inactive though enabled, is named and left alone`, async () => {
    await withEngine([], async (server) => {
      await server.setState(unit, `inactive`)
      const { code, out, calls } = await server.deploy()
      expect(code).toBe(0)
      expect(out).toContain(`${unit} is inactive, so the deploy leaves it alone`)
      expect(calls.some((call) => / (reset-failed|start) /.test(call))).toBe(false)
    })
  })

  Deno.test(`a ${unit} started again but failed 10 seconds later is named in a warning`, async () => {
    await withEngine([], async (server) => {
      await server.setState(unit, `failed`)
      const { code, out } = await server.deploy({ FAKE_AFTER: `failed` })
      expect(code).toBe(0)
      expect(out).toContain(`Warning: ${unit} is failed after its restart.`)
    })
  })
}

Deno.test(`a reset or a start that fails prints a warning, and the deploy goes on`, async () => {
  await withEngine([], async (server) => {
    const failures: Record<string, string>[] = [{ FAKE_RESET_EXIT: `1` }, { FAKE_START_EXIT: `1` }]
    for (const env of failures) {
      await server.setState(CHAT, `failed`)
      const { code, out } = await server.deploy(env)
      expect(code).toBe(0)
      expect(out).toContain(`Warning: could not start the failed ${CHAT}.`)
    }
  })
})

Deno.test(`a failed starter alone is started when neither unit runs`, async () => {
  await withEngine([], async (server) => {
    await server.setState(DISPATCHER, `inactive`)
    await server.setState(CHAT, `failed`)
    const { out, calls } = await server.deploy()
    expect(calls).toContain(`--user start ${CHAT}`)
    expect(calls).toContain(`--user is-active ${CHAT}`)
    expect(calls.some((call) => call.includes(`try-restart`))).toBe(false)
    expect(out).not.toContain(`Restarting`)
  })
})

Deno.test(`a restart of the chat starter alone says nothing about the dispatcher`, async () => {
  await withEngine([], async (server) => {
    await server.setState(DISPATCHER, `inactive`)
    const { out, calls } = await server.deploy()
    expect(calls).toContain(`--user try-restart ${CHAT}`)
    expect(out).toContain(`Restarting ${CHAT}.\n`)
    expect(out).not.toContain(`dispatcher finishes`)
  })
})

Deno.test(`a unit whose state cannot be read after its restart is named in a warning`, async () => {
  await withEngine([], async (server) => {
    const { out } = await server.deploy({ FAKE_AFTER: `` })
    expect(out).toContain(`Warning: ${DISPATCHER} is unknown after its restart.`)
  })
})

Deno.test(`a server without the units script gets a warning, and the deploy goes on`, async () => {
  await withEngine([], async (server) => {
    await Deno.remove(join(server.app, UNITS_SCRIPT))
    const { code, out, calls } = await server.deploy()
    expect(code).toBe(0)
    expect(out).toContain(`Warning: ${UNITS_SCRIPT} did not run`)
    expect(calls).toEqual([])
  })
})
