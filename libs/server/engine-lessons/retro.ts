/**
 * `deno task engine:retro`, the old `agent-run retro` in shadow mode (docs/engine-lessons.md): it
 * expires lessons, applies the retro's pause rule and builds the retro's brief, then prints the
 * brief and starts nothing. Its deps hold no pusher and no way to run a program, so it can send no
 * push and write nothing to GitHub. The handover (spy4x/ringmaster#60) starts the run.
 *
 * @module
 */
import type { EnvReader } from "@spy4x/platform/server/process"
import { retroBrief } from "./brief.ts"
import type { LessonGroup } from "./lessons.ts"

/** The pause the old engine sets after two failed tick runs; it does not stop the retro. */
export const FAILURE_PAUSE = `two tick runs failed in a row`

/**
 * The retro template's file name, in the {@link briefsDir} folder: this folder's `retro-brief.md`,
 * which names only this engine's commands and tables.
 */
export const RETRO_TEMPLATE = `retro-brief.md`

/** What `{{database}}` names before the handover: the new engine has no run database to query. */
export const SHADOW_DATABASE =
  `<the new engine's database: not readable by a retro run before the handover, spy4x/ringmaster#60>`

/** The brief's `## Commands` line before the handover. */
export const SHADOW_COMMANDS =
  `agent-run is \`deno task engine:agent-run\`, with the commands note, link and lesson; ` +
  `lessons are also \`deno task engine:lesson\`; ` +
  `a decision row is \`deno task engine:experiment "<row>"\``

/** The line before the brief: nothing was started. */
export const SHADOW_LINE =
  `Shadow mode: no retro run is started before the handover (spy4x/ringmaster#60). Its brief:`

/** What the command needs: no pusher and no program runner, on purpose. */
export interface RetroDeps {
  env: EnvReader
  /** Closes the expired lessons; answers how many. */
  expire(): Promise<number>
  /** Why the old engine is paused (the mirror's `engine_meta`), or null. */
  paused(): Promise<string | null>
  /** Every open lesson kind, most minutes first. */
  kinds(): Promise<LessonGroup[]>
  /** A file's text, or null when it is missing. */
  readText(path: string): Promise<string | null>
  /** The engine's state folder, which `{{state}}` names. */
  state: string
}

/** The command's exit code and the text it prints. */
export interface RetroOutcome {
  code: number
  text: string
}

/** The folder of the brief templates: `ENGINE_BRIEFS_DIR`, an absolute path; throws without it. */
export function briefsDir(env: EnvReader): string {
  const dir = env.get(`ENGINE_BRIEFS_DIR`)?.trim()
  if (!dir) throw new Error(`Missing environment variable: ENGINE_BRIEFS_DIR`)
  if (!dir.startsWith(`/`)) throw new Error(`ENGINE_BRIEFS_DIR must be an absolute path`)
  return dir.replace(/\/+$/, ``)
}

/** Why the retro does not run now, or null: a pause, unless two failed tick runs set it. */
export function retroStop(paused: string | null): string | null {
  return paused && !paused.startsWith(FAILURE_PAUSE) ? `paused: ${paused}` : null
}

/**
 * Expires lessons first, as the old retro did, then stops on a pause, else prints the brief. A
 * missing `ENGINE_BRIEFS_DIR`, an unreadable template or a failed query answers exit code 1.
 */
export async function main(args: readonly string[], deps: RetroDeps): Promise<RetroOutcome> {
  if (args.length > 0) return { code: 2, text: `usage: engine:retro (it takes no arguments)` }
  try {
    // Checked first, so a unit without it fails on a paused day too.
    const path = `${briefsDir(deps.env)}/${RETRO_TEMPLATE}`
    const expired = `Expired ${await deps.expire()} lessons.`
    const stop = retroStop(await deps.paused())
    if (stop) return { code: 0, text: `${expired}\nretro: ${stop}` }
    const template = await deps.readText(path)
    if (template === null) throw new Error(`no retro template at ${path}`)
    const brief = retroBrief(template, {
      database: SHADOW_DATABASE,
      state: deps.state,
      commands: SHADOW_COMMANDS,
    }, await deps.kinds())
    return { code: 0, text: `${expired}\n${SHADOW_LINE}\n\n${brief}` }
  } catch (error) {
    return { code: 1, text: `the retro could not run: ${(error as Error).message}` }
  }
}
