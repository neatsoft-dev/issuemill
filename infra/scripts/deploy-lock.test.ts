/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { fromFileUrl, join } from "@std/path"
import { stub } from "@std/testing/mock"
import { deployLockPath, withDeployLock } from "./deploy-lock.ts"
import { readDeployTarget } from "./deploy.ts"

const ROOT = fromFileUrl(new URL("../../", import.meta.url))
const WAITING = "Another deploy of this app is running"
const SHORT = { waitMs: 100, intervalMs: 10 }

/** Runs `body` with a fresh folder under `tests/`, the one directory this test block may write. */
async function inScratch(body: (dir: string) => Promise<void>): Promise<void> {
  const dir = await Deno.realPath(
    await Deno.makeTempDir({ dir: join(ROOT, "tests"), prefix: ".scratch-deploy-lock-" }),
  )
  try {
    await body(dir)
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

/** Waits until `ready` says so, and fails with `what` after 60 s. */
async function waitFor(what: string, ready: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 60_000
  while (!await ready()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

/** The permissions `deno task deploy` runs the script with, `$HOME` expanded. */
async function taskPermissions(home: string): Promise<string[]> {
  const config = parse(await Deno.readTextFile(join(ROOT, "deno.jsonc"))) as {
    tasks: { deploy: { command: string } }
  }
  const flags = config.tasks.deploy.command.match(/deno run (.*) \.\/infra\/scripts\/deploy\.ts/)!
  return flags[1].split(" ").map((flag) => flag.replaceAll(/\\?"/g, "").replace("$HOME", home))
}

/** A clean git checkout to deploy, fake `ssh` and `rsync` that log their runs, and a home. */
interface Sandbox {
  server: string
  resultPath: string
  sessions: () => Promise<string[]>
  repo: string
  git: (...args: string[]) => Promise<void>
  retarget: (variable: string) => Promise<void>
  log: () => Promise<string[]>
  cmds: () => Promise<string[]>
  /** Lets the deploys started with `hold` finish their first step. */
  release: () => Promise<void>
  /** A file in the checkout, which makes its tree dirty. */
  dirty: () => Promise<void>
  /** Starts the real deploy.ts; `hold` makes its fake commands wait for {@link release}. */
  deploy: (run: string, options?: DeployOptions) => Running
}

interface DeployOptions {
  remote?: boolean
  hold?: boolean
  /** Variables over the deploy's own; `FAIL` is the exit code of every fake command. */
  env?: Record<string, string>
  args?: string[]
}

interface Running {
  child: Deno.ChildProcess
  output: () => string
  done: Promise<number>
}

async function inSandbox(body: (sandbox: Sandbox) => Promise<void>): Promise<void> {
  await inScratch(async (dir) => {
    const [repo, bin, home] = ["repo", "bin", "home"].map((name) => join(dir, name))
    const logFile = join(dir, "log")
    const releaseFile = join(dir, "release")
    await Deno.mkdir(join(repo, "infra/envs"), { recursive: true })
    await Deno.mkdir(bin)
    await Deno.mkdir(home)
    const server = join(dir, "server")
    await Deno.mkdir(server)
    await Deno.writeTextFile(join(server, "sessions"), "")
    await Deno.mkdir(join(dir, "other"))
    await Deno.writeTextFile(logFile, "")
    await Deno.writeTextFile(join(repo, ".gitignore"), "infra/envs/.env.prod\n")
    await Deno.writeTextFile(join(repo, "infra/envs/.env.example"), "ENV=dev\n")
    for (const [name, path] of [["prod", "~/app"], ["other", "Joe's app; touch unexpected"]]) {
      await Deno.writeTextFile(
        join(repo, "infra/envs/.env." + name),
        `ENV=prod\nPROJECT=test\nSSH_TO_SERVER=deploy@home.example.net\nPATH_ON_SERVER="${path}"\n` +
          "PROXY_HTTPS_HOST_PORT=443\nPROXY_HTTP_HOST_PORT=80\n",
      )
    }
    // The loop ends by itself after 60 s, so a failed test leaves no process behind for long.
    await Deno.writeTextFile(
      join(bin, "step"),
      `#!/bin/sh
echo "start $RUN $TOOL" >>"${logFile}"
if [ -n "$LOSE" ]; then
  kill -KILL "$(cat holder)"
  # A sent signal is not proof of exit. Wait for the kernel to release the session lock.
  flock -w 5 app.deploy.lock true || exit 98
fi
i=0
while [ -n "$HOLD" ] && [ ! -e "${releaseFile}" ] && [ $i -lt 3000 ]; do sleep 0.02; i=$((i+1)); done
echo "end $RUN $TOOL" >>"${logFile}"
exit \${FAIL:-0}
`,
      { mode: 0o755 },
    )
    // Run the lock protocol and remote guards under real sh and flock. Replace only the payload.
    const fake = `#!/bin/sh
[ -z "$IN_FAKE" ] || exit 99
export IN_FAKE=1 TOOL=\${0##*/}
cd "${server}" || exit 1
case "$TOOL" in
  ssh)
    for cmd do :; done
    case "$cmd" in
      *'flock -w '*)
        echo "$RUN" >> sessions
        [ -z "$NO_LOCK" ] || exit 127
        if [ -n "$TIMEOUT" ]; then cmd=$(printf %s "$cmd" | sed 's/flock -w 1800/flock -w 0.05/g'); fi
        echo "$$" > holder
        exec sh -c "$cmd";;
      *'.deploy.live'*) HOME="$PWD" exec sh -c "$cmd";;
      *' task compose build'*)
        printf '%s: %s\n' "$RUN" "$cmd" >> cmds
        TOOL=build exec sh -c "\${cmd%% && sh -c *} && step";;
      *' && sh -c '*)
        printf '%s: %s\n' "$RUN" "$cmd" >> cmds
        exec sh -c "\${cmd%% && sh -c *} && step";;
    esac;;
  rsync)
    case "$*" in
      *--chmod=F600*)
        mkdir -p app/infra/envs && cp "${repo}/infra/envs/.env.prod" app/infra/envs/.env || exit 1;;
    esac
    for arg do
      case "$arg" in --rsync-path=*) cmd=\${arg#*=}; exec sh -c "\${cmd%rsync}step";; esac
    done;;
esac
exec step
`
    for (const name of ["ssh", "rsync"]) {
      await Deno.writeTextFile(join(bin, name), fake, { mode: 0o755 })
    }
    const git = async (...args: string[]) => {
      const { success } = await new Deno.Command("git", { args, cwd: repo }).output()
      expect(success, `git ${args.join(" ")}`).toBe(true)
    }
    await Deno.writeTextFile(
      join(bin, "docker"),
      `#!/bin/sh
[ "$1" = inspect ] && [ -z "$PROBE_FAIL" ] || exit 1
for service do
  case "$service" in
    test-worker) printf '%064d running \\n' 2;;
    test-db) printf '%064d %s healthy\\n' 3 "\${DB_STATE:-running}";;
    test-*) printf '%064d running %s\\n' "\${INSTANCE:-1}" "\${HEALTH:-healthy}";;
  esac
done
`,
      { mode: 0o755 },
    )
    await Deno.writeTextFile(
      join(bin, "deno"),
      `#!/bin/sh
if [ "$1" = "task" ] && [ "$2" = "changelog" ]; then
  echo "start $RUN changelog" >> "${logFile}"
  echo "end $RUN changelog" >> "${logFile}"
  exit 0
fi
exec "${Deno.execPath()}" "$@"
`,
      { mode: 0o755 },
    )
    await git("init", "-q", "-b", "main")
    await git("config", "user.name", "t")
    await git("config", "user.email", "t@example.com")
    await git("add", "-A")
    await git("commit", "-qm", "app")

    const info = await new Deno.Command(Deno.execPath(), { args: ["info", "--json"] }).output()
    const { denoDir } = JSON.parse(new TextDecoder().decode(info.stdout))
    const permissions = await taskPermissions(home)
    const started: Running[] = []
    const release = () => Deno.writeTextFile(releaseFile, "")
    const log = async () => (await Deno.readTextFile(logFile)).split("\n").filter(Boolean)
    try {
      await body({
        server,
        resultPath: lockOf(home, "deploy@home.example.net", "~/app") + ".json",
        sessions: async () =>
          (await Deno.readTextFile(join(server, "sessions"))).trim().split("\n"),
        repo,
        git,
        retarget: async (variable) => {
          const file = join(repo, "infra/envs/.env.prod")
          const original = await Deno.readTextFile(file)
          const value = variable === "SSH_TO_SERVER" ? "other.example.net" : "other"
          const changed = original.replace(new RegExp(variable + "=.*"), variable + "=" + value)
          await Deno.writeTextFile(file, changed)
        },
        log,
        cmds: async () =>
          (await Deno.readTextFile(join(server, "cmds")).catch(() => "")).split("\n").filter(
            Boolean,
          ),
        release,
        dirty: () => Deno.writeTextFile(join(repo, "untracked"), ""),
        deploy: (run, { remote, hold, env, args = [] } = {}) => {
          const client = remote ? join(dir, "other") : home
          const child = new Deno.Command(Deno.execPath(), {
            args: [
              "run",
              "--no-prompt",
              `--config=${join(ROOT, "deno.jsonc")}`,
              ...permissions.map((flag) => flag.replace(home, client)),
              join(ROOT, "infra/scripts/deploy.ts"),
              ...args,
            ],
            cwd: repo,
            env: {
              HOME: client,
              DENO_DIR: denoDir,
              PATH: `${bin}:${Deno.env.get("PATH")}`,
              RUN: run,
              HOLD: hold ? "1" : "",
              ...env,
            },
            stdout: "piped",
            stderr: "piped",
          }).spawn()
          let output = ""
          const read = async (stream: ReadableStream<Uint8Array>) => {
            const decoder = new TextDecoder()
            for await (const chunk of stream) output += decoder.decode(chunk, { stream: true })
          }
          const streams = Promise.all([read(child.stdout), read(child.stderr)])
          const done = child.status.then(async ({ code }) => {
            await streams
            return code
          })
          const running = { child, output: () => output, done }
          started.push(running)
          return running
        },
      })
    } finally {
      // Lets every fake command end, the ones a killed deploy left behind too.
      await release()
      // A passing test has seen its deploys end; a failed one may leave one waiting on the lock.
      for (const { child } of started) {
        try {
          child.kill("SIGKILL")
        } catch {
          // It ended already.
        }
      }
      await Promise.all(started.map((running) => running.done))
      await waitFor("every fake command to end", async () => {
        const lines = await log()
        return lines.filter((line) => line.startsWith("start")).length ===
          lines.filter((line) => line.startsWith("end")).length
      })
    }
  })
}

/** Run the shipped upgrade task against a fake engine in the sandbox's server directory. */
async function prepareUpgrade(server: string, name = "app") {
  const app = join(server, name)
  await Deno.mkdir(join(app, "infra/envs"), { recursive: true })
  await Deno.mkdir(join(app, ".volumes/postgres18"), { recursive: true })
  await Deno.writeTextFile(
    join(app, "infra/envs/.env"),
    "PROJECT=test\nDB_NAME=db\nDB_USER=user\nENV=prod\n",
  )
  const config = parse(await Deno.readTextFile(join(ROOT, "deno.jsonc"))) as {
    tasks: Record<string, { command: string }>
  }
  const command = config.tasks["db:upgrade"].command.replace(
    "deno run ",
    `deno run --config="${ROOT}deno.jsonc" `,
  ).replaceAll("./infra/scripts/", `"${ROOT}infra/scripts/"`)
  await Deno.writeTextFile(
    join(app, "deno.json"),
    JSON.stringify({ tasks: { "db:upgrade": command } }),
  )
  await Deno.writeTextFile(
    join(app, "docker"),
    `#!/bin/sh
set -eu
touch engine
for lock in deploy step; do
  if flock -n "$PWD.$lock.lock" true; then echo "$lock $*" >> unlocked; fi
done
case "$FAIL:$*" in
  *server_version_num) if test -e new; then echo 190000; else echo 180000; fi;;
  *pg_dumpall*) if test "$FAIL" = ""; then echo '-- PostgreSQL database cluster dump complete'; fi;;
  *"up -d --no-deps db") touch new;;
  # The restore feeds the dump: a psql that quits before reading it makes the upgrade fail.
  *"psql"*" -q") cat > /dev/null;;
  *"start api worker"|:*"stop api worker")
    touch paused
    timeout 30 sh -c 'until test -e resume; do sleep 0.05; done'
    if test "$FAIL" = restart; then exit 7; fi;;
esac
`,
    { mode: 0o755 },
  )
  // The upgrade holds this machine's engine units; this one has none, on an engine host too.
  await Deno.writeTextFile(join(app, "systemctl"), "#!/bin/sh\nexit 1\n", { mode: 0o755 })
  return (fail = "", ...args: string[]) =>
    new Deno.Command(Deno.execPath(), {
      args: ["task", "db:upgrade", ...args],
      cwd: app,
      env: { PATH: `${app}:${Deno.env.get("PATH")}`, FAIL: fail },
    }).output()
}

for (
  const [fail, phase] of [
    ["", "after build"],
    ["dump", "during recovery"],
    ["restart", "during failed recovery"],
  ]
) {
  Deno.test(`deploy waits for upgrade ${phase} then proceeds`, async () => {
    await inSandbox(async (sandbox) => {
      const upgrade = await prepareUpgrade(sandbox.server)
      const app = join(sandbox.server, "app")
      const running = upgrade(fail)
      try {
        let exited = false
        running.then(() => exited = true)
        await waitFor(
          "upgrade to pause",
          () => exited || Deno.stat(join(app, "paused")).then(() => true, () => false),
        )
        if (exited) throw new Error(new TextDecoder().decode((await running).stderr))
        const next = sandbox.deploy("next", { env: { TIMEOUT: "1" } })
        expect(await next.done, next.output()).toBe(1)
        expect(next.output()).toContain("Waiting for the server")
        expect(await sandbox.log()).toEqual([])
        const duplicate = await upgrade()
        expect(new TextDecoder().decode(duplicate.stderr)).toContain("Cannot lock this app")
        expect(duplicate.success).toBe(false)
      } finally {
        await Deno.writeTextFile(join(app, "resume"), "")
        await running
      }
      const result = await running
      await expect(Deno.stat(join(app, "unlocked"))).rejects.toBeInstanceOf(Deno.errors.NotFound)
      const output = new TextDecoder().decode(result.stderr)
      expect(result.code, output).toBe(fail ? 1 : 0)
      if (fail) {
        expect(output).toContain(
          fail === "restart" ? "could not be started again" : "were started again",
        )
      }
      expect(await sandbox.deploy("after", { env: { TIMEOUT: "1" } }).done).toBe(0)
    })
  })
}

for (const lock of ["deploy", "step", "unwritable"]) {
  Deno.test(`upgrade refuses before engine access when ${lock} lock is unavailable`, async () => {
    await inScratch(async (dir) => {
      const name = "Joe's app"
      const upgrade = await prepareUpgrade(dir, name)
      const app = join(dir, name)
      if (lock === "unwritable") await Deno.mkdir(app + ".step.lock")
      using file = lock === "unwritable"
        ? undefined
        : await Deno.open(app + "." + lock + ".lock", { create: true, write: true })
      await file?.lock(true)
      await Deno.writeTextFile(join(app, "resume"), "")
      const result = await upgrade()
      expect(result.success, new TextDecoder().decode(result.stderr)).toBe(false)
      await expect(Deno.stat(join(app, "engine"))).rejects.toBeInstanceOf(Deno.errors.NotFound)
    })
  })
}

Deno.test("upgrade --release runs while a deploy holds the lock", async () => {
  await inScratch(async (dir) => {
    const upgrade = await prepareUpgrade(dir)
    using file = await Deno.open(join(dir, "app.deploy.lock"), { create: true, write: true })
    await file.lock(true)
    const result = await upgrade("", "--release")
    expect(result.success, new TextDecoder().decode(result.stderr)).toBe(true)
  })
})

/** A deploy that holds the lock: its fake first step runs until the release. */
async function startHolding(sandbox: Sandbox, options: DeployOptions = {}): Promise<Running> {
  const first = sandbox.deploy("first", { ...options, hold: true })
  let exited = false
  first.done.then(() => exited = true)
  await waitFor(
    "its first step",
    async () => exited || (await sandbox.log()).includes("start first rsync"),
  )
  expect(exited, first.output()).toBe(false)
  return first
}

/** Start a local waiter and observe real contention before releasing the leader. */
async function queue(sandbox: Sandbox, name: string, args: string[] = []): Promise<Running> {
  const second = sandbox.deploy(name, { args })
  let exited = false
  second.done.then(() => exited = true)
  await waitFor("the second deploy", () => exited || second.output().includes(WAITING))
  expect(second.output()).toContain(WAITING)
  expect((await sandbox.log()).filter((line) => line.includes(name))).toEqual([])
  return second
}

for (
  const [outcome, env, code] of [
    ["success", {}, 0],
    ["step failure", { FAIL: "7" }, 7],
    ["lost lock", { LOSE: "1" }, 1],
  ] as const
) {
  Deno.test(`queued deploys share one server session on ${outcome}`, async () => {
    await inSandbox(async (sandbox) => {
      const first = await startHolding(sandbox, { env })
      const second = await queue(sandbox, "second")
      const third = await queue(sandbox, "third")
      await sandbox.release()
      expect(await Promise.all([first.done, second.done, third.done])).toEqual([code, code, code])
      expect(await sandbox.sessions()).toEqual(["first"])
      const runs = await sandbox.log()
      expect(runs.every((line) => line.includes(" first "))).toBe(true)
      if (!code) expect(runs.filter((line) => line === "start first build")).toHaveLength(1)
      expect(await sandbox.deploy("later").done).toBe(0)
      expect(await sandbox.sessions()).toEqual(["first", "later"])
      expect((await sandbox.log()).includes("start later build")).toBe(code !== 0)
    })
  })
}

for (
  const change of [
    "env",
    "commit",
    "newer main",
    "--force",
    "--allow-dirty",
    "--allow-missing-migrations",
  ]
) {
  Deno.test(`queued deploy checks coverage for ${change}`, async () => {
    await inSandbox(async (sandbox) => {
      const { git, repo } = sandbox
      if (change === "newer main") {
        await git("commit", "--allow-empty", "-qm", "next")
        await git("update-ref", "refs/remotes/origin/main", "HEAD")
      }
      const first = await startHolding(sandbox)
      const second = await queue(sandbox, "second", change.startsWith("--") ? [change] : [])
      if (change === "env") {
        await Deno.writeTextFile(join(repo, "infra/envs/.env.prod"), "# changed\n", {
          append: true,
        })
      }
      if (change === "commit") await git("commit", "--allow-empty", "-qm", "next")
      if (change === "newer main") await git("checkout", "-q", "HEAD^")
      await sandbox.release()
      expect([await first.done, await second.done]).toEqual([0, 0])
      expect(await sandbox.sessions()).toEqual(
        change === "newer main" ? ["first"] : ["first", "second"],
      )
    })
  })
}

for (const independent of ["--force", "changed env"]) {
  Deno.test(`queued deploy keeps the first failure across ${independent}`, async () => {
    await inSandbox(async (sandbox) => {
      const file = join(sandbox.repo, "infra/envs/.env.prod")
      const original = await Deno.readTextFile(file)
      const first = await startHolding(sandbox, { env: { FAIL: "7" } })
      const second = await queue(sandbox, "second", independent === "--force" ? ["--force"] : [])
      const third = await queue(sandbox, "third")
      // Force the independent waiter to acquire the lock next, regardless of retry timing.
      third.child.kill("SIGSTOP")
      try {
        if (independent === "changed env") await Deno.writeTextFile(file, original + "# changed\n")
        await sandbox.release()
        expect([await first.done, await second.done]).toEqual([7, 0])
        await Deno.writeTextFile(file, original)
      } finally {
        third.child.kill("SIGCONT")
      }
      expect(await third.done).toBe(7)
      expect(await sandbox.sessions()).toEqual(["first", "second"])
    })
  })
}

Deno.test("queued deploy history drops expired results on publication", async () => {
  await inSandbox(async (sandbox) => {
    expect(await sandbox.deploy("first").done).toBe(0)
    const history = JSON.parse(await Deno.readTextFile(sandbox.resultPath))
    expect(history).toHaveLength(1)
    history[0].completedAt = 0
    await Deno.writeTextFile(sandbox.resultPath, JSON.stringify(history))
    expect(await sandbox.deploy("later").done).toBe(0)
    const remaining = JSON.parse(await Deno.readTextFile(sandbox.resultPath))
    expect(remaining).toHaveLength(1)
    expect(remaining[0].id).not.toBe(history[0].id)
  })
})

Deno.test("queued deploy rejects a changed target", async () => {
  await inSandbox(async (sandbox) => {
    const first = await startHolding(sandbox)
    const second = await queue(sandbox, "second")
    await sandbox.retarget("PATH_ON_SERVER")
    await sandbox.release()
    expect([await first.done, await second.done]).toEqual([0, 1])
    expect(second.output()).toContain("The deploy target changed")
    expect(await sandbox.sessions()).toEqual(["first"])
  })
})

Deno.test("queued deploy ignores a partial result left by an interrupted writer", async () => {
  await inSandbox(async (sandbox) => {
    const first = await startHolding(sandbox)
    const second = await queue(sandbox, "second")
    await Deno.writeTextFile(sandbox.resultPath, '{"code":0')
    first.child.kill("SIGKILL")
    await first.child.status
    await sandbox.release()
    expect(await second.done).toBe(0)
    expect(await sandbox.log()).toContain("start second build")
  })
})

Deno.test("queued deploy retries after a killed leader despite a previous success", async () => {
  await inSandbox(async (sandbox) => {
    expect(await sandbox.deploy("old").done).toBe(0)
    await Deno.remove(join(sandbox.server, "app.deploy.live"))
    const first = await startHolding(sandbox)
    const second = await queue(sandbox, "second")
    first.child.kill("SIGKILL")
    await first.child.status
    await sandbox.release()
    expect(await second.done).toBe(0)
    expect(await sandbox.sessions()).toEqual(["old", "first", "second"])
    expect(await sandbox.log()).toContain("start second build")
  })
})

for (
  const state of [
    "new commit",
    "newer main",
    "newer side branch",
    "unrelated",
    "changed env",
    "edited live env",
    "missing",
    "malformed",
    "unknown",
    "held",
    "unhealthy",
    "stopped database",
    "replaced",
    "probe failure",
    "--force",
    "--allow-dirty",
    "--allow-missing-migrations",
    "failed deploy",
  ]
) {
  Deno.test(`live deploy: ${state} ${state === "newer main" ? "skips" : "builds"}`, async () => {
    await inSandbox(async ({ deploy, git, repo, server, log }) => {
      const commit = () => git("commit", "--allow-empty", "-qm", "next")
      if (state.startsWith("newer")) await commit()
      expect(await deploy("first").done).toBe(0)
      const env: Record<string, string> = {}
      const receipt = join(server, "app.deploy.live")
      expect((await Deno.stat(receipt)).mode! & 0o777).toBe(0o600)
      switch (state) {
        case "new commit":
          await commit()
          break
        case "newer main":
        case "newer side branch":
          if (state === "newer main") await git("update-ref", "refs/remotes/origin/main", "HEAD")
          await git("checkout", "-q", "HEAD^")
          break
        case "unrelated":
          await git("update-ref", "refs/remotes/origin/main", "HEAD")
          await git("checkout", "--orphan", "other")
          await commit()
          break
        case "changed env":
        case "edited live env":
          await Deno.writeTextFile(
            state === "changed env"
              ? join(repo, "infra/envs/.env.prod")
              : join(server, "app/infra/envs/.env"),
            "# new setting\n",
            { append: true },
          )
          break
        case "missing":
          await Deno.remove(receipt)
          break
        case "malformed":
          await Deno.writeTextFile(receipt, "bad\n", { append: true })
          break
        case "unknown":
          await Deno.writeTextFile(
            receipt,
            (await Deno.readTextFile(receipt)).replace(/^[a-f0-9]{40}/, "a".repeat(40)),
          )
          break
        case "held":
          await Deno.mkdir(join(server, ".local/state/issuemill"), { recursive: true })
          await Deno.writeTextFile(join(server, ".local/state/issuemill/deploy-held"), "held")
          break
        case "unhealthy":
          env.HEALTH = "unhealthy"
          break
        case "stopped database":
          env.DB_STATE = "exited"
          break
        case "replaced":
          env.INSTANCE = "2"
          break
        case "probe failure":
          env.PROBE_FAIL = "1"
          break
        case "failed deploy":
          expect(await deploy("failed", { args: ["--force"], env: { FAIL: "7" } }).done).toBe(7)
          break
      }
      const next = deploy("next", { args: state.startsWith("--") ? [state] : [], env })
      expect(await next.done, next.output()).toBe(0)
      expect((await log()).includes("start next build")).toBe(state !== "newer main")
      if (state === "--allow-dirty") {
        expect(await deploy("clean").done).toBe(0)
        expect(await log()).toContain("start clean build")
      }
      if (state === "--force") {
        expect(await deploy("again").done).toBe(0)
        expect(await log()).not.toContain("start again build")
      }
    })
  })
}

async function headOf(repo: string): Promise<string> {
  const out = await new Deno.Command("git", { args: ["rev-parse", "HEAD"], cwd: repo }).output()
  return new TextDecoder().decode(out.stdout).trim()
}

async function commitFile(
  repo: string,
  git: (...args: string[]) => Promise<void>,
  path: string,
  content = "changed\n",
): Promise<void> {
  const full = join(repo, path)
  await Deno.mkdir(join(full, ".."), { recursive: true })
  await Deno.writeTextFile(full, content)
  await git("add", path)
  await git("commit", "-qm", `change ${path}`)
}

Deno.test("selective deploy: host-only change skips build, compose up and changelog", async () => {
  await inSandbox(async ({ deploy, git, repo, server, log, cmds }) => {
    expect(await deploy("first").done).toBe(0)
    const base = await headOf(repo)
    await commitFile(repo, git, "infra/scripts/engine-tick.ts")
    const nextCommit = await headOf(repo)

    const next = deploy("next", { args: ["--since", base] })
    expect(await next.done, next.output()).toBe(0)
    expect(next.output()).toContain("Deploying host files only")
    const events = await log()
    expect(events).not.toContain("start next build")
    expect(events).not.toContain("start next changelog")
    const nextCmds = (await cmds()).filter((line) => line.startsWith("next: "))
    expect(nextCmds.some((line) => line.includes("task compose"))).toBe(false)
    expect(nextCmds.some((line) => line.includes("deploy-units.sh"))).toBe(true)
    const receipt = await Deno.readTextFile(join(server, "app.deploy.live"))
    expect(receipt.startsWith(nextCommit)).toBe(true)
  })
})

Deno.test("selective deploy: SPA-only change builds only spa and sourcemaps without migrations", async () => {
  await inSandbox(async ({ deploy, git, repo, log, cmds }) => {
    expect(await deploy("first").done).toBe(0)
    const base = await headOf(repo)
    await commitFile(repo, git, "apps/spa/src/main.tsx")

    const next = deploy("next", { args: ["--since", base] })
    expect(await next.done, next.output()).toBe(0)
    expect(next.output()).toContain("Deploying affected images (spa, sourcemaps)")
    expect(await log()).not.toContain("start next changelog")
    const nextCmds = (await cmds()).filter((line) => line.startsWith("next: "))
    expect(nextCmds.some((line) => line.includes("task compose build spa sourcemaps"))).toBe(true)
    expect(nextCmds.some((line) => line.includes("check-migrations"))).toBe(false)
    expect(nextCmds.some((line) => line.includes("deploy:migrate"))).toBe(false)
    expect(nextCmds.some((line) => line.includes("task compose up -d"))).toBe(true)
  })
})

Deno.test("selective deploy: migration change builds api worker migrate and runs migrations", async () => {
  await inSandbox(async ({ deploy, git, repo, cmds }) => {
    expect(await deploy("first").done).toBe(0)
    const base = await headOf(repo)
    await commitFile(repo, git, "libs/server/db/migrations/0001_test.sql", "SELECT 1;\n")

    const next = deploy("next", { args: ["--since", base] })
    expect(await next.done, next.output()).toBe(0)
    expect(next.output()).toContain("Deploying affected images (api, worker, migrate)")
    const nextCmds = (await cmds()).filter((line) => line.startsWith("next: "))
    expect(nextCmds.some((line) => line.includes("task compose build api worker migrate"))).toBe(
      true,
    )
    expect(nextCmds.some((line) => line.includes("check-migrations"))).toBe(true)
    expect(nextCmds.some((line) => line.includes("deploy:migrate"))).toBe(true)
    expect(nextCmds.some((line) => line.includes("task compose up -d"))).toBe(true)
  })
})

Deno.test("selective deploy: MPA change runs changelog and builds mpa only when mpa profile is on", async () => {
  await inSandbox(async ({ deploy, git, repo, log, cmds }) => {
    // Profile off -> host-only, no changelog.
    expect(await deploy("first").done).toBe(0)
    const baseOff = await headOf(repo)
    await commitFile(repo, git, "apps/mpa/routes/index.tsx")
    const off = deploy("off", { args: ["--since", baseOff] })
    expect(await off.done, off.output()).toBe(0)
    expect(off.output()).toContain("Deploying host files only")
    expect(await log()).not.toContain("start off changelog")

    // Profile on -> changelog runs and builds mpa.
    const envPath = join(repo, "infra/envs/.env.prod")
    const originalEnv = await Deno.readTextFile(envPath)
    await Deno.writeTextFile(
      envPath,
      `${originalEnv}\nCOMPOSE_PROFILES=mpa\nMPA_DOMAIN=example.com\n`,
    )
    expect(await deploy("on-base").done).toBe(0)
    const baseOn = await headOf(repo)
    await commitFile(repo, git, "apps/mpa/routes/about.tsx")
    const on = deploy("on", { args: ["--since", baseOn] })
    expect(await on.done, on.output()).toBe(0)
    expect(on.output()).toContain("Deploying affected images (mpa)")
    expect(await log()).toContain("start on changelog")
    const onCmds = (await cmds()).filter((line) => line.startsWith("on: "))
    expect(onCmds.some((line) => line.includes("task compose build mpa"))).toBe(true)
  })
})

for (
  const [reason, setup] of [
    ["missing receipt", async ({ server }: { server: string }) => {
      await Deno.remove(join(server, "app.deploy.live"))
    }],
    ["different receipt commit", async ({ server }: { server: string }) => {
      const receipt = join(server, "app.deploy.live")
      await Deno.writeTextFile(
        receipt,
        (await Deno.readTextFile(receipt)).replace(/^[a-f0-9]{40}/, "a".repeat(40)),
      )
    }],
    ["changed local .env", async ({ repo }: { repo: string }) => {
      await Deno.writeTextFile(join(repo, "infra/envs/.env.prod"), "# extra\n", { append: true })
    }],
    ["edited live .env", async ({ server }: { server: string }) => {
      await Deno.writeTextFile(join(server, "app/infra/envs/.env"), "# live edit\n", {
        append: true,
      })
    }],
    ["held engine", async ({ server }: { server: string }) => {
      await Deno.mkdir(join(server, ".local/state/issuemill"), { recursive: true })
      await Deno.writeTextFile(join(server, ".local/state/issuemill/deploy-held"), "held")
    }],
  ] as const
) {
  Deno.test(`selective deploy falls back to full build on ${reason}`, async () => {
    await inSandbox(async ({ deploy, git, repo, server, cmds }) => {
      expect(await deploy("first").done).toBe(0)
      const base = await headOf(repo)
      await commitFile(repo, git, "infra/scripts/engine-tick.ts")
      await setup({ server, repo })

      const next = deploy("next", { args: ["--since", base] })
      expect(await next.done, next.output()).toBe(0)
      expect(next.output()).toContain("Deploying everything:")
      const nextCmds = (await cmds()).filter((line) => line.startsWith("next: "))
      expect(nextCmds.some((line) => line.includes("task compose build'"))).toBe(true)
    })
  })
}

for (
  const flag of ["--force", "--allow-dirty", "--allow-missing-migrations"] as const
) {
  Deno.test(`selective deploy falls back to full build when ${flag} is given`, async () => {
    await inSandbox(async ({ deploy, git, repo, cmds }) => {
      expect(await deploy("first").done).toBe(0)
      const base = await headOf(repo)
      await commitFile(repo, git, "infra/scripts/engine-tick.ts")

      const next = deploy("next", { args: [flag, "--since", base] })
      expect(await next.done, next.output()).toBe(0)
      expect(next.output()).toContain(`Deploying everything: ${flag} was given.`)
      const nextCmds = (await cmds()).filter((line) => line.startsWith("next: "))
      expect(nextCmds.some((line) => line.includes("task compose build'"))).toBe(true)
    })
  })
}

Deno.test("selective deploy falls back to full build on unknown path, unresolvable --since and rollback", async () => {
  await inSandbox(async ({ deploy, git, repo, cmds }) => {
    expect(await deploy("first").done).toBe(0)
    const base = await headOf(repo)

    // Unknown path
    await commitFile(repo, git, "mystery/file.txt")
    const unknown = deploy("unknown", { args: ["--since", base] })
    expect(await unknown.done, unknown.output()).toBe(0)
    expect(unknown.output()).toContain("Deploying everything:")
    expect(
      (await cmds()).some((line) =>
        line.startsWith("unknown: ") && line.includes("task compose build'")
      ),
    ).toBe(true)

    // Unresolvable --since
    const missing = await headOf(repo)
    await commitFile(repo, git, "infra/scripts/engine-tick.ts", "v2\n")
    const bad = deploy("bad", { args: ["--since", "0".repeat(40)] })
    expect(await bad.done, bad.output()).toBe(0)
    expect(bad.output()).toContain("was not found")
    expect(
      (await cmds()).some((line) =>
        line.startsWith("bad: ") && line.includes("task compose build'")
      ),
    ).toBe(true)

    // Rollback (non-ancestor)
    const tip = await headOf(repo)
    await git("checkout", "-q", missing)
    const rollback = deploy("rollback", { args: ["--since", tip] })
    expect(await rollback.done, rollback.output()).toBe(0)
    expect(rollback.output()).toContain("is not an ancestor")
    expect(
      (await cmds()).some((line) =>
        line.startsWith("rollback: ") && line.includes("task compose build'")
      ),
    ).toBe(true)
  })
})

/** Observe real contention, failing early if the second client started writing or exited. */
async function startRemote(sandbox: Sandbox, args: string[] = []): Promise<Running> {
  const next = sandbox.deploy("next", { remote: true, args })
  let exited = false
  next.done.then(() => exited = true)
  await waitFor(
    "server contention",
    async () =>
      exited || next.output().includes("Waiting for the server") ||
      (await sandbox.log()).length > 1,
  )
  expect(await sandbox.log()).toEqual(["start first rsync"])
  expect(next.output()).toContain("Waiting for the server")
  return next
}

Deno.test("deploys from separate homes wait on the server through cleanup", async () => {
  await inSandbox(async (sandbox) => {
    const first = await startHolding(sandbox)
    const next = await startRemote(sandbox, ["--force"])
    await sandbox.release()
    expect([await first.done, await next.done]).toEqual([0, 0])
    const log = await sandbox.log()
    const nextCopy = log.indexOf("start next rsync")
    expect(nextCopy).toBeGreaterThan(0)
    expect(log[nextCopy - 1]).toBe("end first ssh")
    expect(log.slice(nextCopy).every((line) => line.includes(" next "))).toBe(true)
  })
})

Deno.test("the server lock times out without starting a copy", async () => {
  await inSandbox(async (sandbox) => {
    const first = await startHolding(sandbox)
    const next = sandbox.deploy("next", { remote: true, env: { TIMEOUT: "1" } })
    expect(await next.done).toBe(1)
    expect(next.output()).toContain("Waiting for the server")
    expect(next.output()).toContain("flock")
    expect(await sandbox.log()).toEqual(["start first rsync"])
    await sandbox.release()
    expect(await first.done).toBe(0)
  })
})

Deno.test("a checkout dirtied during the server wait is refused before staging", async () => {
  await inSandbox(async (sandbox) => {
    const first = await startHolding(sandbox)
    const next = await startRemote(sandbox)
    await sandbox.dirty()
    await sandbox.release()
    expect([await first.done, await next.done]).toEqual([0, 1])
    expect(next.output()).toContain("The working tree has uncommitted changes")
    expect((await sandbox.log()).some((line) => line.includes("next"))).toBe(false)
  })
})

for (const variable of ["SSH_TO_SERVER", "PATH_ON_SERVER"]) {
  Deno.test(`a change to ${variable} during the server wait stops the deploy`, async () => {
    await inSandbox(async (sandbox) => {
      const first = await startHolding(sandbox)
      const next = await startRemote(sandbox)
      await sandbox.retarget(variable)
      await sandbox.release()
      expect([await first.done, await next.done]).toEqual([0, 1])
      expect(next.output()).toContain("The deploy target changed")
      expect((await sandbox.log()).some((line) => line.includes("next"))).toBe(false)
    })
  })
}

Deno.test("another app runs independently with a literal shell path", async () => {
  await inSandbox(async (sandbox) => {
    const first = await startHolding(sandbox)
    const other = sandbox.deploy("other", { args: ["infra/envs/.env.other"] })
    expect(await other.done, other.output()).toBe(0)
    const lock = join(sandbox.server, "Joe's app; touch unexpected.deploy.lock")
    expect((await Deno.stat(lock)).isFile).toBe(true)
    await sandbox.release()
    expect(await first.done).toBe(0)
  })
})

Deno.test("a failed server lock stops before staging", async () => {
  await inSandbox(async (sandbox) => {
    const failed = sandbox.deploy("failed", { env: { NO_LOCK: "1" } })
    expect(await failed.done).toBe(1)
    expect(failed.output()).toContain("flock")
    expect(await sandbox.log()).toEqual([])
  })
})

Deno.test("losing the lock session stops after the active copy", async () => {
  await inSandbox(async (sandbox) => {
    const failed = sandbox.deploy("failed", { env: { LOSE: "1" } })
    expect(await failed.done).toBe(1)
    expect(await sandbox.log()).toEqual(["start failed rsync", "end failed rsync"])
  })
})

Deno.test("a killed deploy frees the server after its surviving step ends", async () => {
  await inSandbox(async (sandbox) => {
    const first = await startHolding(sandbox)
    first.child.kill("SIGKILL")
    await first.child.status
    const next = await startRemote(sandbox)
    await sandbox.release()
    let exited = false
    next.done.then(() => exited = true)
    await waitFor("the next deploy to end", () => exited)
    expect(await next.done, next.output()).toBe(0)
    expect(next.output()).not.toContain(WAITING)
  })
})

Deno.test("a deploy that waited checks the tree as it is after the wait", async () => {
  await inSandbox(async (sandbox) => {
    const first = await startHolding(sandbox)
    const second = await queue(sandbox, "second")
    await sandbox.dirty()
    await sandbox.release()
    expect([await first.done, await second.done]).toEqual([0, 1])
    expect(second.output()).toContain("The working tree has uncommitted changes")
    expect((await sandbox.log()).filter((line) => line.includes("second"))).toEqual([])
  })
})

Deno.test("a failed step ends the deploy with its exit code", async () => {
  await inSandbox(async (sandbox) => {
    const failed = sandbox.deploy("failed", { env: { FAIL: "7" } })
    expect(await failed.done, failed.output()).toBe(7)
    expect(await sandbox.log()).toEqual(["start failed rsync", "end failed rsync"])
    expect(await sandbox.deploy("next", { remote: true }).done).toBe(0)
  })
})

Deno.test("a deploy that cannot place its lock says why and runs no step", async () => {
  await inSandbox(async (sandbox) => {
    const noServer = sandbox.deploy("a", { args: ["infra/envs/.env.example"] })
    expect(await noServer.done).toBe(1)
    expect(noServer.output()).toContain("SSH_TO_SERVER")
    expect(noServer.output()).toContain("in infra/envs/.env.example")
    const noHome = sandbox.deploy("b", { env: { HOME: "" } })
    expect(await noHome.done).toBe(1)
    expect(noHome.output()).toContain("HOME is not set")
    expect(await sandbox.log()).toEqual([])
  })
})

/** The lock file of the app an env file with these two values deploys. */
function lockOf(home: string, server: string, path: string): string {
  return deployLockPath(home, readDeployTarget({ SSH_TO_SERVER: server, PATH_ON_SERVER: path }))
}

Deno.test("every way of writing one app directory gives one lock file", () => {
  const [first, ...rest] = ["app", "~/app/", "app/", "./app", "~/./app", "x/..//app"]
    .map((path) => lockOf("/home/a", "h", path))
  expect(rest).toEqual(rest.map(() => first))
  expect(first.startsWith("/home/a/.local/state/issuemill/deploy-lock/")).toBe(true)
})

Deno.test("a deploy to another server or directory is not blocked", async () => {
  await inScratch(async (home) => {
    const held = lockOf(home, "prod", "/srv/app")
    await withDeployLock(held, async () => {
      for (const other of [lockOf(home, "staging", "/srv/app"), lockOf(home, "prod", "/srv/b")]) {
        expect(await withDeployLock(other, () => Promise.resolve("ran"), SHORT)).toBe("ran")
      }
    })
  })
})

Deno.test("a deploy that waited too long names the lock file and what to check", async () => {
  await inScratch(async (home) => {
    const path = lockOf(home, "h", "app")
    await withDeployLock(path, async () => {
      const waited = withDeployLock(path, () => Promise.resolve(), SHORT)
      const message = await waited.then(() => "ran", (err: Error) => err.message)
      expect(message).toContain(path)
      expect(message).toContain("Check for a hung `deno task deploy` process")
    })
  })
})

Deno.test("a deploy whose wait ran out while its timers were late does not run", async () => {
  await inScratch(async (home) => {
    const path = lockOf(home, "h", "app")
    using logged = stub(console, "log")
    let waited: Promise<string> | undefined
    await withDeployLock(path, async () => {
      waited = withDeployLock(path, () => Promise.resolve("ran"), SHORT)
        .catch((err: Error) => err.message)
      await waitFor("the first refusal", () => logged.calls.length > 0)
      // Blocks the event loop past the deadline, as a loaded machine can.
      const late = performance.now() + 2 * SHORT.waitMs
      while (performance.now() < late);
    })
    expect(await waited).toContain("Another deploy has held")
    expect(await withDeployLock(path, () => Promise.resolve("ran"), SHORT)).toBe("ran")
  })
})

Deno.test("a deploy that throws or fails frees the lock", async () => {
  await inScratch(async (home) => {
    const path = lockOf(home, "h", "app")
    await expect(withDeployLock(path, () => Promise.reject(new Error("broke")))).rejects.toThrow(
      "broke",
    )
    expect(await withDeployLock(path, () => Promise.resolve(3), SHORT)).toBe(3)
    expect(await withDeployLock(path, () => Promise.resolve(0), SHORT)).toBe(0)
  })
})

Deno.test("a lock folder that cannot be made fails at once with its own error", async () => {
  await inScratch(async (dir) => {
    // A file where the folder belongs, which also stops a root user.
    await Deno.writeTextFile(join(dir, ".local"), "")
    const path = lockOf(dir, "h", "app")
    const failed = withDeployLock(path, () => Promise.resolve(), SHORT)
    const error = await failed.then(() => undefined, (err: Error) => err)
    expect(error?.message).not.toContain("Another deploy")
    expect(["AlreadyExists", "NotADirectory"]).toContain(error?.name)
  })
})
