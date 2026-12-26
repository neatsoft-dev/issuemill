/**
 * `deno task engine:chat`: the chat starter (docs/engine-runs.md, "Chat questions"). Every 5
 * seconds a pass starts a read run for each unanswered chat turn, at most two at once, through the
 * run lifecycle `engine:run` uses, which launches the run's unit with `systemd-run` and writes its
 * brief, and a question's image, under `~/.local/state/issuemill/runs`. `--once` runs one pass and exits, 1 when it
 * failed. It starts nothing while a deploy runs or the engine is held (deploy-marker.ts), and
 * logs why when that changes. SIGINT or SIGTERM ends the loop after the pass in hand. It reaches
 * only Postgres and may run `systemctl` and `systemd-run`, nothing else.
 *
 * @module
 */
import { delay } from "@std/async/delay"
import { fromFileUrl } from "@std/path"
import {
  type EnvReader,
  exitProcess,
  processArgs,
  processEnv,
} from "@spy4x/platform/server/process"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { shutdownSignal } from "@spy4x/platform/server/shutdown-signal"
import {
  CHAT_FOLLOW_UP_TEMPLATE,
  CHAT_GENERAL_TEMPLATE,
  CHAT_TEMPLATE,
  chatLoop,
  chatPass,
  chatReads,
} from "../../libs/server/engine-runs/chat-starter.ts"
import { deployMarkerPath, deployRefusalAt } from "../../libs/server/engine-queue/deploy-marker.ts"
import { runTarget, start } from "../../libs/server/engine-runs/lifecycle.ts"
import { INSTALL_DIR } from "../../libs/server/engine-runs/harness.ts"
import { createHostSql } from "../../apps/api/services/db-direct.ts"
import { hostEngineDeps } from "./engine-run.ts"
import { RUNS_DIR } from "../../libs/domain/engine/machine-names.ts"
import { RunMode } from "../../libs/domain/engine/run-mode.ts"

/** The `engine:chat` task's permissions; `tests` in this folder hold the task to them. */
export const PERMISSIONS = [
  `--no-prompt`,
  `-E`,
  `-N=$DB_HOST:$DB_PORT`,
  `-R`,
  `-W=$HOME/${RUNS_DIR}`,
  `--allow-run=systemctl,systemd-run`,
] as const

/** The folder of the chat briefs' templates. */
const BRIEFS = new URL(`../../libs/server/engine-runs/`, import.meta.url)

/** A template's text; throws when it is missing. */
async function template(name: string): Promise<string> {
  const path = fromFileUrl(new URL(name, BRIEFS))
  const text = await runtimeFileSystem.readText(path)
  if (text === null) throw new Error(`no chat template at ${path}`)
  return text
}

/** `pass`, skipped while `refusal` answers why nothing may start; answers why when that changes. */
export function heldPass(refusal: () => Promise<string | null>, pass: () => Promise<string[]>) {
  let said: string | null = null
  return async (): Promise<string[]> => {
    const why = await refusal()
    const changed = why !== said
    said = why
    if (why === null) return await pass()
    return changed ? [`chat: starts nothing: ${why}`] : []
  }
}

/** Runs the starter until `signal` aborts, or one pass with `--once`; answers the exit code. */
export async function main(
  args: string[],
  signal: AbortSignal,
  env: EnvReader = processEnv,
): Promise<number> {
  const once = args.includes(`--once`)
  if (args.some((arg) => arg !== `--once`)) {
    console.error(`usage: engine:chat [--once]`)
    return 2
  }
  const sql = createHostSql(env)
  if (!sql) {
    console.error(`chat: Missing environment variable: DB_HOST`)
    return 1
  }
  try {
    const engine = hostEngineDeps(sql, env)
    const home = env.get(`HOME`)
    if (!home) throw new Error(`Missing environment variable: HOME`)
    const marker = deployMarkerPath(home)
    const refusal = () => deployRefusalAt(runtimeFileSystem, marker, Date.now(), console.error)
    const deps = {
      ...chatReads(sql, () => new Date()),
      start: (input: Parameters<typeof start>[1]) => start(engine, input),
      // Where `start` would place a chat run now: a read run in `cwd`.
      target: async () =>
        (await runTarget(sql, { mode: RunMode.Read, cwd: INSTALL_DIR }, new Date())).target,
      templates: {
        first: await template(CHAT_TEMPLATE),
        followUp: await template(CHAT_FOLLOW_UP_TEMPLATE),
        general: await template(CHAT_GENERAL_TEMPLATE),
      },
      cwd: INSTALL_DIR,
      runsDir: engine.runsDir,
    }
    return await chatLoop(
      {
        pass: heldPass(refusal, () => chatPass(deps)),
        // An abort ends the wait early; the loop then sees the signal and stops.
        sleep: (ms) => delay(ms, { signal }).catch(() => {}),
        log: (line) => console.error(line),
      },
      signal,
      once,
    )
  } catch (error) {
    console.error(`chat: could not run: ${(error as Error).message}`)
    return 1
  } finally {
    await sql.end({ timeout: 5 })
  }
}

if (import.meta.main) exitProcess(await main(processArgs(), shutdownSignal()))
