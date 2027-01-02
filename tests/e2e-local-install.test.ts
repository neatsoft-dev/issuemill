/**
 * The dependency install of `infra/scripts/e2e-local.sh`: the real script and the `without-slot.sh`
 * it calls, copied into a temp folder with one spec, run with fake `deno`, `sleep`, `timeout`,
 * `curl`, `getent` and `openssl` first on PATH, so nothing is downloaded and no server starts. The fake
 * `deno install` does what the scenario names for that attempt: `ok`, `fail`, `stall` (stays until
 * its deadline kills it) or `term` (fails after sending the script SIGTERM). A fake server stays
 * until the script stops it.
 */
import { expect } from "@std/expect"

const SCRIPTS = new URL(`../infra/scripts/`, import.meta.url)

// Never calls the real deno; the depth variable stops it from running itself. A call it does not
// know exits 98.
const FAKE_DENO = `#!/bin/sh
[ -n "$FAKE_DENO_DEPTH" ] && exit 99
export FAKE_DENO_DEPTH=1
log() { echo "$*" >> "$FAKE_DIR/deno.log"; }
server() { exec "$REAL_SLEEP" 149.73; }
case "$*" in
  install*)
    log "$*"
    case $(echo "$FAKE_INSTALLS" | cut -d' ' -f"$(grep -c '^install' "$FAKE_DIR/deno.log")") in
      ok) exit 0 ;;
      stall) exec "$REAL_SLEEP" 60 ;;
      term)
        read -r _ _ _ script _ < "/proc/$PPID/stat"
        kill -TERM "$script"
        exit 1
        ;;
      *) exit 1 ;;
    esac
    ;;
  run*e2e-local-plan.ts*) log plan; echo "pass \${E2E_SPA:-dev} all" ;;
  *npm:playwright@*" test"*) log playwright; exit "$FAKE_PLAYWRIGHT_STATUS" ;;
  eval*" 6") log ports; echo "40001 40002 40003 40004 40005 40006" ;;
  eval*) log eval ;;
  *tests/stack-database.ts" create "*) log database; echo template_e2e_app_1 ;;
  *tests/stack-database.ts" drop "*) log dropped ;;
  *vapid-keys-create.ts*) log vapid; echo '{}' > infra/configs/vapid.json ;;
  "task db:migrate") log migrate ;;
  *apps/worker/+main.ts*) log server; echo "Worker started"; server ;;
  *e2e-local-files.ts*|*apps/api/+main.ts*|*e2e-local-proxy.ts*) log server; server ;;
  "task spa:dev "*|"task admin:dev "*) log server; server ;;
  *) log "unknown: $*"; exit 98 ;;
esac
`

// The waits between install attempts are logged and cost no time; the script's others are real.
const FAKE_SLEEP = `#!/bin/sh
case "$*" in
  10|30) echo "$*" >> "$FAKE_DIR/waits.log" ;;
  *) exec "$REAL_SLEEP" "$@" ;;
esac
`

// Logs an install attempt's deadline, and shortens it for an attempt that stalls, so the real
// timeout kills it soon. Every other call goes to the real timeout as it is.
const FAKE_TIMEOUT = `#!/bin/sh
if [ "$2 $3 $4" = "deno install --frozen" ]; then
  echo "$1" >> "$FAKE_DIR/deadlines.log"
  attempt=$(($(grep -c '^install' "$FAKE_DIR/deno.log") + 1))
  if [ "$(echo "$FAKE_INSTALLS" | cut -d' ' -f"$attempt")" = stall ]; then
    shift
    set -- 2 "$@"
  fi
fi
exec "$REAL_TIMEOUT" "$@"
`

const FAKES = {
  deno: FAKE_DENO,
  engine: `#!/bin/sh
if [ "$1" = build ] && [ "$2" != --help ]; then echo "$*" >> "$FAKE_DIR/builds.log"; fi
`,
  sleep: FAKE_SLEEP,
  timeout: FAKE_TIMEOUT,
  curl: `#!/bin/sh\n`,
  getent: `#!/bin/sh\n`,
  openssl: `#!/bin/sh\necho 0\n`,
}

/** Runs the script with the given install attempts, e.g. `fail ok`, and Playwright exit code. */
async function run(installs: string, playwrightStatus = 0, env: Record<string, string> = {}) {
  const dir = await Deno.makeTempDir({ prefix: `e2e-local-` })
  try {
    for (const sub of [`bin`, `infra/scripts`, `e2e/fixtures`, `apps/spa`, `tmp`]) {
      await Deno.mkdir(`${dir}/${sub}`, { recursive: true })
    }
    for (const [name, body] of Object.entries(FAKES)) {
      await Deno.writeTextFile(`${dir}/bin/${name}`, body, { mode: 0o755 })
    }
    for (const script of [`e2e-local.sh`, `without-slot.sh`]) {
      await Deno.copyFile(new URL(script, SCRIPTS), `${dir}/infra/scripts/${script}`)
    }
    await Deno.writeTextFile(`${dir}/e2e/fixtures/one.ts`, ``)
    await Deno.writeTextFile(`${dir}/e2e/x.e2e.ts`, ``)
    await Deno.writeTextFile(`${dir}/apps/spa/public-env.allow`, ``)
    await Deno.writeTextFile(`${dir}/apps/spa/runtime-config.sh`, ``)
    for (const log of [`deno`, `waits`, `deadlines`, `builds`]) {
      await Deno.writeTextFile(`${dir}/${log}.log`, ``)
    }
    // The real tools are resolved before the fakes go on PATH. The outer deadline ends a script
    // that hangs.
    const output = await new Deno.Command(`bash`, {
      args: [
        `-c`,
        `export REAL_SLEEP="$(command -v sleep)" REAL_TIMEOUT="$(command -v timeout)"
        PATH="$FAKE_DIR/bin:$PATH" exec "$REAL_TIMEOUT" --kill-after=10 120 \
          bash "$FAKE_DIR/infra/scripts/e2e-local.sh"`,
      ],
      clearEnv: true,
      env: {
        PATH: Deno.env.get(`PATH`)!,
        TMPDIR: `${dir}/tmp`,
        FAKE_DIR: dir,
        FAKE_INSTALLS: installs,
        FAKE_PLAYWRIGHT_STATUS: String(playwrightStatus),
        E2E_SERVICES: `environment`,
        DB_HOST: `127.0.0.1`,
        DB_PORT: `1`,
        DB_USER: `user`,
        DB_PASS: `pass`,
        DB_NAME: `name`,
        KV_HOSTNAME: `127.0.0.1`,
        KV_PORT: `1`,
        KV_PASSWORD: `pass`,
        CONTAINER_PROVIDER: `engine`,
        ...env,
      },
    }).output()
    const lines = async (log: string) =>
      (await Deno.readTextFile(`${dir}/${log}.log`)).split(`\n`).filter(Boolean)
    const calls = await lines(`deno`)
    return {
      code: output.code,
      builds: await lines(`builds`),
      /** The fake deno's calls, one word each, except an install's arguments. */
      calls,
      installs: calls.filter((call) => call.startsWith(`install`)),
      playwrightRuns: calls.filter((call) => call === `playwright`).length,
      deadlines: await lines(`deadlines`),
      waits: await lines(`waits`),
    }
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

/** What `attempts` install attempts, each under CI's five-minute deadline, look like. */
const attempted = (attempts: number) => ({
  installs: Array(attempts).fill(`install --frozen`),
  deadlines: Array(attempts).fill(`300`),
})

Deno.test(`e2e:local builds both images on the host network, so no pasta helper outlives them`, async () => {
  const { builds, code } = await run(`ok`, 0, { E2E_SPA: `built` })
  expect(code).toBe(0)
  expect(builds).toHaveLength(2)
  for (const build of builds) expect(build).toContain(`--network=host`)
})

Deno.test(`e2e:local installs once and runs the specs when the install passes`, async () => {
  expect(await run(`ok`)).toMatchObject({
    ...attempted(1),
    waits: [],
    playwrightRuns: 1,
    code: 0,
  })
})

Deno.test(`e2e:local tries the install again after 10 s when it fails once`, async () => {
  expect(await run(`fail ok`)).toMatchObject({
    ...attempted(2),
    waits: [`10`],
    playwrightRuns: 1,
    code: 0,
  })
})

Deno.test(`e2e:local tries the install a third time after 30 s more`, async () => {
  expect(await run(`fail fail ok`)).toMatchObject({
    ...attempted(3),
    waits: [`10`, `30`],
    playwrightRuns: 1,
    code: 0,
  })
})

Deno.test(`e2e:local kills a stalled install at its deadline and tries again`, async () => {
  expect(await run(`stall ok`)).toMatchObject({
    ...attempted(2),
    waits: [`10`],
    playwrightRuns: 1,
    code: 0,
  })
})

Deno.test(`e2e:local stops after three failed installs and runs nothing else`, async () => {
  const result = await run(`fail fail fail`)
  expect(result).toMatchObject({ ...attempted(3), waits: [`10`, `30`] })
  expect(result.calls).toEqual([`plan`, ...attempted(3).installs])
  expect(result.code).not.toBe(0)
})

Deno.test(`e2e:local runs failing specs once and exits with Playwright's code`, async () => {
  expect(await run(`ok`, 1)).toMatchObject({ ...attempted(1), playwrightRuns: 1, code: 1 })
})

Deno.test(`e2e:local starts no other install attempt after SIGTERM`, async () => {
  const result = await run(`term ok`)
  expect(result).toMatchObject({ ...attempted(1), waits: [], code: 143 })
  expect(result.calls).toEqual([`plan`, `install --frozen`])
})
