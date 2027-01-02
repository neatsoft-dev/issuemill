/**
 * What a killed `infra/scripts/e2e-local.sh` leaves behind: a free lock slot (the lock `heavy.sh`
 * holds), and containers the next run removes; and how a run starts its databases: their data in
 * bounded memory, removed when one never gets ready. Also which container tool a run picks, and that
 * it stops before starting anything where `app.localhost` does not resolve. The real script, copied into a temp folder, runs
 * with fake `deno`, `podman`, `curl`, `getent` and `openssl` first on PATH, so no container, server or port
 * is made. Every fake server, and the process a fake `podman run --detach` leaves (as `conmon`
 * does), inherits its descriptors, stays at most 60 s and is killed when its test ends.
 */
import { expect } from "@std/expect"

const REPO = new URL(`../`, import.meta.url)

// A process that stays records its pid and what it is in `holders`.
const FAKE_DENO = `#!/bin/sh
stay() { echo "$$ $1" >> "$FAKE_DIR/holders"; exec sleep 60; }
case "$*" in
  run*e2e-local-plan.ts*) echo "$FAKE_PLAN" ;;
  *npm:playwright@*" test"*)
    [ -n "$FAKE_PLAYWRIGHT_STAYS" ] || exit 0
    stay playwright ;;
  eval*" 4") echo "40001 40002 40003 40004" ;;
  eval*" 6") echo "40001 40002 40003 40004 40005 40006" ;;
  eval*|"install "*|"task db:migrate"|*tests/stack-database.ts" drop "*) ;;
  *tests/stack-database.ts" create "*) echo template_e2e_app_1 ;;
  *vapid-keys-create.ts*) echo '{}' > infra/configs/vapid.json ;;
  *apps/worker/+main.ts*) echo "Worker started"; stay worker ;;
  *e2e-local-files.ts*) stay files ;;
  *apps/api/+main.ts*) stay api ;;
  *e2e-local-proxy.ts*|*e2e/mpa/proxy.ts*) stay proxy ;;
  "task e2e "*) exit 0 ;;
  "task spa:dev "*) stay spa ;;
  "task admin:dev "*) stay admin ;;
  *) echo "unknown deno call: $*"; exit 98 ;;
esac
`

// \`running\` and \`stopped\` name the containers there before the run; \`ps\` shows the stopped ones
// only with \`--all\`, as the real one does.
const FAKE_PODMAN = `#!/bin/sh
echo "$*" >> "$FAKE_DIR/\${0##*/}.log"
case "$1" in
  build) if [ "$2" = --help ]; then echo "$FAKE_BUILD_HELP"; fi ;;
  ps)
    [ -z "$FAKE_PS_FAILS" ] || exit 1
    cat "$FAKE_DIR/running"
    case " $* " in *" --all "*) cat "$FAKE_DIR/stopped" ;; esac ;;
  rm) [ -z "$FAKE_RM_FAILS" ] || exit 1 ;;
  run)
    setsid sleep 60 >/dev/null 2>&1 &
    name=\${4%-*}
    echo "$! \${name%-*}" >> "$FAKE_DIR/holders" ;;
  port) echo "127.0.0.1:40010" ;;
  exec) [ -z "$FAKE_EXEC_FAILS" ] || exit 1 ;;
esac
`

const FAKES = {
  deno: FAKE_DENO,
  podman: FAKE_PODMAN,
  curl: `#!/bin/sh\n`,
  getent: `#!/bin/sh\n[ -z "$FAKE_NO_APP_HOST" ] || exit 2\n`,
  openssl: `#!/bin/sh\necho 0\n`,
}

async function sh(script: string, ...args: string[]): Promise<boolean> {
  const { success } = await new Deno.Command(`bash`, { args: [`-c`, script, `_`, ...args] })
    .output()
  return success
}

/** Whether another process can take the lock now. */
const lockFree = (lock: string) => sh(`flock -n "$1" true`, lock)

/** Polls until `check` passes, and fails with `what` after `seconds`. */
async function until(what: string, seconds: number, check: () => Promise<boolean>) {
  const end = performance.now() + seconds * 1000
  while (!await check()) {
    if (performance.now() > end) throw new Error(`not within ${seconds} s: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

/** A temp checkout with the two scripts, the fakes, and the processes a run of it left. */
async function checkout() {
  const dir = await Deno.makeTempDir({ prefix: `e2e-slot-` })
  for (const sub of [`bin`, `infra/scripts`, `e2e/fixtures`, `e2e/mpa`, `tmp`]) {
    await Deno.mkdir(`${dir}/${sub}`, { recursive: true })
  }
  for (const [name, body] of Object.entries(FAKES)) {
    await Deno.writeTextFile(`${dir}/bin/${name}`, body, { mode: 0o755 })
  }
  for (const script of [`e2e-local.sh`, `without-slot.sh`]) {
    await Deno.copyFile(
      new URL(`infra/scripts/${script}`, REPO),
      `${dir}/infra/scripts/${script}`,
    )
  }
  await Deno.writeTextFile(
    `${dir}/e2e/mpa/run.sh`,
    `echo "$$ website" >> "$FAKE_DIR/holders"; exec sleep 60\n`,
  )
  await Deno.writeTextFile(`${dir}/e2e/x.e2e.ts`, ``)
  await Deno.writeTextFile(`${dir}/e2e/fixtures/one.ts`, ``)
  await Deno.mkdir(`${dir}/apps/spa`, { recursive: true })
  const empty = [
    `apps/spa/public-env.allow`,
    `apps/spa/runtime-config.sh`,
    `holders`,
    `podman.log`,
    `running`,
    `stopped`,
    `out.log`,
  ]
  for (const file of empty) {
    await Deno.writeTextFile(`${dir}/${file}`, ``)
  }
  const read = async (file: string) =>
    (await Deno.readTextFile(`${dir}/${file}`)).split(`\n`).filter(Boolean)
  const holders = async () =>
    (await read(`holders`)).map((line) => {
      const [pid, name] = line.split(` `)
      return { pid: pid!, name: name! }
    })
  return {
    dir,
    read,
    holders,
    /**
     * Starts the script holding the lock `${dir}/lock` the way `heavy.sh` does. Its output goes to
     * `out.log`: a pipe would stay open for as long as anything the script started.
     */
    start(env: Record<string, string>, script = `infra/scripts/e2e-local.sh`) {
      return new Deno.Command(`bash`, {
        cwd: dir,
        args: [
          `-c`,
          `exec {fd}>>"$FAKE_DIR/lock"; flock -n "$fd" || exit 97
          PATH="$FAKE_DIR/bin:\${TOOLS:-$PATH}" exec timeout --foreground --kill-after=10 60 \
            bash "$1" >"$FAKE_DIR/out.log" 2>&1`,
          `_`,
          script,
        ],
        clearEnv: true,
        env: {
          PATH: Deno.env.get(`PATH`)!,
          TMPDIR: `${dir}/tmp`,
          FAKE_DIR: dir,
          FAKE_PLAN: `pass dev all`,
          E2E_LOCAL_TIMEOUT: `60`,
          ...env,
        },
        stdin: `null`,
        stdout: `null`,
        stderr: `null`,
      }).spawn()
    },
    async remove() {
      for (const { pid } of await holders()) await sh(`kill -KILL "$1" 2>/dev/null`, pid)
      await Deno.remove(dir, { recursive: true })
    },
  }
}

const CONTAINERS = [`template-e2e-pg`, `template-e2e-kv`]
const SERVERS = [`files`, `api`, `worker`, `proxy`, `admin`, `proxy`]

/**
 * Kills a run with SIGKILL once everything in `started` runs, and checks that the lock is then free
 * while all of it still runs.
 */
async function killedRunFreesTheLock(env: Record<string, string>, started: string[]) {
  const repo = await checkout()
  try {
    // The signal has to reach the script itself, not the `timeout` around it.
    const script = await Deno.readTextFile(`${repo.dir}/infra/scripts/e2e-local.sh`)
    await Deno.writeTextFile(
      `${repo.dir}/infra/scripts/e2e-local.sh`,
      // A function, because `$$` in a replacement string stands for one `$`.
      script.replace(`set -euo pipefail\n`, (line) => `${line}echo $$ >"$FAKE_DIR/script.pid"\n`),
    )
    const child = repo.start(env)
    let exited = false
    const status = child.status.then(() => exited = true)
    try {
      await until(`all of ${started.join(`, `)} started`, 30, async () => {
        if (exited) throw new Error((await repo.read(`out.log`)).join(`\n`))
        return (await repo.holders()).length >= started.length
      })
      expect((await repo.holders()).map(({ name }) => name).sort()).toEqual([...started].sort())
      const lock = `${repo.dir}/lock`
      expect(await lockFree(lock)).toBe(false)
      const [pid] = await repo.read(`script.pid`)
      expect(await sh(`kill -KILL "$1"`, pid!)).toBe(true)
      await status
      // A helper in the foreground may take a moment to end.
      await until(`the slot of the killed run is free`, 5, () => lockFree(lock))
      for (const { pid, name } of await repo.holders()) {
        expect({ name, alive: await sh(`kill -0 "$1"`, pid) }).toEqual({ name, alive: true })
      }
    } finally {
      if (!exited) child.kill(`SIGKILL`)
      await status
    }
  } finally {
    await repo.remove()
  }
}

Deno.test(`a killed e2e:local run frees its slot while its containers and servers run`, async () => {
  await killedRunFreesTheLock(
    { FAKE_PLAN: `pass built all`, FAKE_PLAYWRIGHT_STAYS: `1` },
    [...CONTAINERS, `template-e2e-spa`, ...SERVERS, `playwright`],
  )
})

// The website's specs use 127.0.0.1, so they run where `app.localhost` does not resolve.
Deno.test(`a killed e2e:local run of the website's specs, started without app.localhost, frees its slot`, async () => {
  await killedRunFreesTheLock({ FAKE_PLAN: `pass site all`, FAKE_NO_APP_HOST: `1` }, [
    ...CONTAINERS,
    `website`,
  ])
})

Deno.test(`a killed e2e:local run of an E2E_COMMAND frees its slot`, async () => {
  await killedRunFreesTheLock(
    { E2E_COMMAND: `echo "$$ command" >>"$FAKE_DIR/holders"; exec sleep 60` },
    [...CONTAINERS, `spa`, ...SERVERS, `command`],
  )
})

/** A process whose command line names `name`, or the pid of one that has ended. */
async function processNamed(name: string | null) {
  const child = new Deno.Command(`bash`, {
    args: name === null ? [`-c`, `true`] : [`-c`, `read -r -t 60`, name],
    stdin: name === null ? `null` : `piped`,
  }).spawn()
  if (name === null) await child.status
  return {
    pid: child.pid,
    async stop() {
      if (name === null) return
      child.kill(`SIGKILL`)
      await child.stdin.close()
      await child.status
    },
  }
}

/**
 * Runs the script to its end with `container` there before it, named for a process as `owner`
 * says, and returns the podman calls made on containers that were there, and the exit code.
 */
async function runBeside(options: {
  container?: (pid: number) => string
  owner?: string | null
  stopped?: boolean
  env?: Record<string, string>
}) {
  const repo = await checkout()
  const owner = await processNamed(options.owner ?? null)
  try {
    const name = options.container?.(owner.pid)
    if (name) {
      await Deno.writeTextFile(
        `${repo.dir}/${options.stopped ? `stopped` : `running`}`,
        name + `\n`,
      )
    }
    const { code } = await repo.start({ E2E_COMMAND: `true`, ...options.env }).status
    const calls = await repo.read(`podman.log`)
    return {
      name,
      code,
      calls,
      removed: calls.includes(`rm --force --volumes ${name}`),
      logged: (await repo.read(`out.log`)).some((line) => line.includes(`removing ${name}`)),
    }
  } finally {
    await owner.stop()
    await repo.remove()
  }
}

const pg = (pid: number) => `template-e2e-pg-${pid}-123`
const kv = (pid: number) => `template-e2e-kv-${pid}-123`
const spa = (pid: number) => `template-e2e-spa-${pid}-123`

const ROWS: (Parameters<typeof runBeside>[0] & { title: string; removed: boolean })[] = [
  { title: `removes the container of a run that is gone`, container: pg, removed: true },
  {
    title: `removes a stopped container of a run that is gone`,
    container: kv,
    stopped: true,
    removed: true,
  },
  {
    title: `keeps the container of a live run, whatever its command line`,
    container: spa,
    owner: `stack.sh`,
    removed: false,
  },
  {
    title: `keeps the SPA container of e2e/spa/run.sh`,
    container: (pid) => `template-e2e-spa-${pid}`,
    removed: false,
  },
  {
    title: `keeps a container of another name`,
    container: (pid) => `template-e2e-db-${pid}-123`,
    removed: false,
  },
]

for (const { title, removed, ...options } of ROWS) {
  Deno.test(`e2e:local ${title}`, async () => {
    const result = await runBeside(options)
    expect(result).toMatchObject({ code: 0, removed, logged: removed })
  })
}

/** Runs the script where only the container tools in `installed` exist. */
async function runWithTools(installed: string[], env: Record<string, string> = {}) {
  const repo = await checkout()
  try {
    // Every real tool but the two container tools, which this machine may have.
    await sh(
      `mkdir "$1/tools"; IFS=:; for d in $PATH; do ln -s "$d"/* "$1/tools/" 2>/dev/null; done
      find "$1/tools" "$1/bin" \\( -name podman -o -name docker \\) -delete`,
      repo.dir,
    )
    for (const tool of installed) {
      await Deno.writeTextFile(`${repo.dir}/bin/${tool}`, FAKE_PODMAN, { mode: 0o755 })
    }
    const { code } = await repo.start({
      E2E_COMMAND: `true`,
      TOOLS: `${repo.dir}/tools`,
      ...env,
    }).status
    const used = []
    for (const tool of installed) {
      if (await sh(`[ -s "$1" ]`, `${repo.dir}/${tool}.log`)) used.push(tool)
    }
    return { code, used, out: await repo.read(`out.log`) }
  } finally {
    await repo.remove()
  }
}

Deno.test(`e2e:local uses the container tool that is installed, and Podman when both are`, async () => {
  expect(await runWithTools([`docker`])).toMatchObject({ code: 0, used: [`docker`] })
  expect(await runWithTools([`podman`])).toMatchObject({ code: 0, used: [`podman`] })
  expect(await runWithTools([`docker`, `podman`])).toMatchObject({ code: 0, used: [`podman`] })
})

Deno.test(`e2e:local uses the container tool CONTAINER_PROVIDER names when both are installed`, async () => {
  expect(await runWithTools([`docker`, `podman`], { CONTAINER_PROVIDER: `docker` }))
    .toMatchObject({ code: 0, used: [`docker`] })
})

Deno.test(`e2e:local without a container tool names both it can use`, async () => {
  expect(await runWithTools([])).toMatchObject({
    code: 1,
    out: [`e2e:local needs podman or docker`],
  })
})

Deno.test(`e2e:local starts nothing and prints the hosts line when app.localhost does not resolve`, async () => {
  const { code, used, out } = await runWithTools([`podman`], { FAKE_NO_APP_HOST: `1` })
  expect({ code, used }).toEqual({ code: 1, used: [] })
  expect(out.at(-1)).toBe(`127.0.0.1 app.localhost`)
})

Deno.test(`e2e:local runs on when listing the containers fails`, async () => {
  const result = await runBeside({ container: pg, env: { FAKE_PS_FAILS: `1` } })
  expect(result).toMatchObject({ code: 0, removed: false })
})

Deno.test(`e2e:local runs on when removing a leftover fails`, async () => {
  const result = await runBeside({ container: pg, env: { FAKE_RM_FAILS: `1` } })
  expect(result).toMatchObject({ code: 0, removed: true })
})

Deno.test(`e2e:local keeps both databases in bounded memory and removes them when one is not ready`, async () => {
  const repo = await checkout()
  try {
    const { code } = await repo.start({
      // By its absolute path, so the real tool can never run instead.
      CONTAINER_PROVIDER: `${repo.dir}/bin/podman`,
      E2E_COMMAND: `true`,
      FAKE_EXEC_FAILS: `1`,
    }).status
    const calls = (await repo.read(`podman.log`)).map((line) => line.split(` `))
    const runs = calls.filter(([command]) => command === `run`)
    const valuesOf = (args: string[], flag: string) => args.filter((_, i) => args[i - 1] === flag)
    const [postgres = [], valkey = []] = runs

    expect(runs.length).toBe(2)
    expect(valuesOf(postgres, `--tmpfs`)).toEqual([`/var/lib/postgresql:size=1g`])
    expect(postgres).toEqual(expect.arrayContaining([`--memory=2g`, `--pids-limit=500`]))
    expect(valuesOf(postgres, `-p`)).toEqual([`127.0.0.1::5432`])
    expect(postgres.slice(-3)).toEqual([`postgres`, `-c`, `max_wal_size=256MB`])
    expect(valuesOf(valkey, `--tmpfs`)).toEqual([`/data:size=256m`])
    expect(valkey).toEqual(expect.arrayContaining([`--memory=1g`, `--pids-limit=500`]))
    expect(valuesOf(valkey, `-p`)).toEqual([`127.0.0.1::6379`])
    expect(valkey.slice(-3)).toEqual([`valkey-server`, `--requirepass`, `0`])

    expect(code).toBe(1)
    const names = runs.flatMap((args) => valuesOf(args, `--name`))
    expect(names).toEqual([
      expect.stringMatching(/^template-e2e-pg-/),
      expect.stringMatching(/^template-e2e-kv-/),
    ])
    expect(calls.filter(([command]) => command === `rm`)).toEqual(
      names.map((name) => [`rm`, `--force`, `--volumes`, name]),
    )
  } finally {
    await repo.remove()
  }
})

for (const script of [`infra/scripts/e2e-local.sh`, `e2e/spa/run.sh`]) {
  for (const layers of [true, false]) {
    const engine = layers ? `Podman` : `Docker`
    Deno.test(`#2619 ${script} uses host networking only for both ${engine} builds`, async () => {
      const repo = await checkout()
      try {
        if (script === `e2e/spa/run.sh`) {
          await Deno.mkdir(`${repo.dir}/e2e/spa`)
          await Deno.copyFile(new URL(script, REPO), `${repo.dir}/${script}`)
          await Deno.mkdir(`${repo.dir}/infra/configs`)
          await Deno.writeTextFile(`${repo.dir}/infra/configs/vapid.json`, `{}`)
        }
        const { code } = await repo.start({
          CONTAINER_PROVIDER: `${repo.dir}/bin/podman`,
          FAKE_PLAN: `pass built all`,
          FAKE_BUILD_HELP: layers ? `--layers` : ``,
          DB_NAME: `name`,
        }, script).status
        expect(code, (await repo.read(`out.log`)).join(`\n`)).toBe(0)
        const calls = (await repo.read(`podman.log`)).map((line) => line.split(` `))
        const builds = calls.filter(([cmd, arg]) => cmd === `build` && arg !== `--help`)
        expect(builds.map((args) => args.at(-2))).toEqual([
          `Dockerfile.base`,
          `apps/spa/dockerfile.prod`,
        ])
        for (const args of builds) {
          expect(args).toContain(`--network=host`)
          expect(args.includes(`--layers=false`)).toBe(layers)
        }
        const runs = calls.filter(([cmd]) => cmd === `run`)
        expect(runs.some((args) => args.at(-1)?.includes(`spa`))).toBe(true)
        for (const args of runs) expect(args).not.toContain(`--network=host`)
      } finally {
        await repo.remove()
      }
    })
  }
}

const SERVICES = {
  E2E_SERVICES: `environment`,
  DB_HOST: `127.0.0.1`,
  DB_PORT: `1`,
  DB_USER: `user`,
  DB_PASS: `pass`,
  DB_NAME: `name`,
  KV_HOSTNAME: `127.0.0.1`,
  KV_PORT: `1`,
  KV_PASSWORD: `pass`,
}

Deno.test(`e2e:local with services from the environment never calls the container tool`, async () => {
  const result = await runBeside({ container: pg, env: SERVICES })
  expect(result).toMatchObject({ code: 0, calls: [] })
})

Deno.test(`e2e:local removes leftovers when only its built pass uses the container tool`, async () => {
  const result = await runBeside({
    container: spa,
    env: { ...SERVICES, E2E_COMMAND: ``, FAKE_PLAN: `pass built all` },
  })
  expect(result).toMatchObject({ code: 0, removed: true })
})

Deno.test(`without-slot.sh closes the lock and passes arguments, streams and exit code`, async () => {
  const dir = await Deno.makeTempDir({ prefix: `without-slot-` })
  try {
    const script = new URL(`infra/scripts/without-slot.sh`, REPO).pathname
    const inner = `flock -n "$LOCK" true && echo free >&2; read -r line
      printf "[%s]" "$line" "$@"; exit 7`
    const child = new Deno.Command(`bash`, {
      args: [
        `-c`,
        `exec {fd}>>"$LOCK"; flock -n "$fd" || exit 97; exec bash "$@"`,
        `_`,
        script,
        `bash`,
        `-c`,
        inner,
        `_`,
        `two words`,
        ``,
        `*`,
      ],
      env: { LOCK: `${dir}/lock` },
      stdin: `piped`,
      stdout: `piped`,
      stderr: `piped`,
    }).spawn()
    const writer = child.stdin.getWriter()
    await writer.write(new TextEncoder().encode(`from stdin\n`))
    await writer.close()
    const { code, stdout, stderr } = await child.output()
    const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes)
    expect({ code, stdout: text(stdout), stderr: text(stderr) }).toEqual({
      code: 7,
      stdout: `[from stdin][two words][][*]`,
      stderr: `free\n`,
    })
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

/** Runs the script to its end with `plan` as the plan, and returns what it did. */
async function runPlan(plan: string) {
  const repo = await checkout()
  try {
    const { code } = await repo.start({ FAKE_PLAN: plan }).status
    return {
      code,
      out: await repo.read(`out.log`),
      podman: await repo.read(`podman.log`),
      started: await repo.holders(),
    }
  } finally {
    await repo.remove()
  }
}

Deno.test(`e2e:local exits 0 on an empty shard and starts nothing`, async () => {
  expect(await runPlan(`empty 21/21`)).toEqual({
    code: 0,
    out: [`[e2e:local] shard 21/21 got no spec of the chosen tiers: nothing to run`],
    podman: [],
    started: [],
  })
})

Deno.test(`e2e:local fails on a plan with no pass that names no empty shard`, async () => {
  expect(await runPlan(``)).toMatchObject({ code: 1, out: [`e2e-local-plan.ts gave no pass`] })
})
