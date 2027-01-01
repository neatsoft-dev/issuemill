/**
 * Removes the networks and volumes of the Compose projects a run started, when the run ends
 * (docs/engine-runs.md). A project is one the docker shim wrote an override for in
 * `<run folder>/compose` (`docker-label.ts`). The same host holds the owner's live projects, so
 * whatever is in doubt stays.
 *
 * @module
 */
import { type } from "arktype"
import { PROJECT_NAME } from "./docker-label.ts"
import type { EngineDeps } from "./lifecycle.ts"
import { LEFTOVERS_MS, runFiles } from "./run.ts"

const OVERRIDE_BYTES = 1024 * 1024
const Override = type(`string.json.parse`).to({
  "x-kept": { volumes: `string[]`, networks: `string[]` },
})

/** The error event's text for a cleanup step that failed: the reason's first line, cut to 300. */
export function failedText(what: string, reason: string): string {
  return `removing ${what} failed: ${reason.trim().split(`\n`)[0]}`.slice(0, 300)
}

/**
 * For each project of run `id` with a record of what was there before the run (`x-kept`) and no
 * container left, removes its other networks and volumes. A failure goes on to the next step and
 * project; no docker call starts after {@link LEFTOVERS_MS}. Never throws: answers the first
 * failure's text, or nothing.
 */
export async function removeLeftovers(
  deps: Pick<EngineDeps, `docker` | `files` | `now` | `runsDir`>,
  id: string,
): Promise<string | undefined> {
  const started = deps.now().getTime()
  let failure: string | undefined
  const note = (reason: string) => failure ??= failedText(`networks and volumes`, reason)
  /** The lines docker printed, or `null` after noting why the call failed. */
  const docker = async (args: string[]): Promise<string[] | null> => {
    try {
      if (deps.now().getTime() - started > LEFTOVERS_MS) {
        throw new Error(`not finished within ${LEFTOVERS_MS / 1000} seconds`)
      }
      const result = await deps.docker(args)
      if (result.success) return result.stdout.split(`\n`).filter(Boolean)
      note(result.stderr || result.error || `exit ${result.code}`)
    } catch (error) {
      note((error as Error).message)
    }
    return null
  }
  const removeProject = async (project: string, path: string) => {
    const bytes = await deps.files.readFrom(path, 0, OVERRIDE_BYTES)
    const override = Override(new TextDecoder().decode(bytes ?? new Uint8Array()))
    if (override instanceof type.errors) return
    const filter = [`--filter`, `label=com.docker.compose.project=${project}`]
    // A container still there is somebody else's: `finish` has removed the run's own.
    if ((await docker([`ps`, `-aq`, ...filter]))?.length !== 0) return
    for (const kind of [`network`, `volume`] as const) {
      const names = await docker([kind, `ls`, ...filter, `--format`, `{{.Name}}`])
      const kept = new Set(override[`x-kept`][`${kind}s`])
      const gone = names?.filter((name) => !kept.has(name))
      if (gone?.length) await docker([kind, `rm`, ...gone])
    }
  }
  const dir = `${runFiles(deps.runsDir, id).dir}/compose`
  const names = await deps.files.list(dir).catch((error) => {
    note((error as Error).message)
    return []
  })
  for (const name of names) {
    const project = name.endsWith(`.json`) ? name.slice(0, -`.json`.length) : ``
    if (!PROJECT_NAME.test(project)) continue
    await removeProject(project, `${dir}/${name}`)
      .catch((error) => note((error as Error).message))
  }
  return failure
}
