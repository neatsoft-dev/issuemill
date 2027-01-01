/**
 * The harness a write run gets (docs/engine-runs.md, "The harness"): the agents its lead may start
 * and its rules, which Claude Code appends to its system prompt and the other agents read in front
 * of the brief (docs/engine-providers.md). `ENGINE_HARNESS` picks it per installation: the
 * repository's `harness/` folder (`shipped`, the default), a folder of the installation's own with
 * the same layout (an absolute path), or nothing (`machine`), so Claude Code uses the machine's own
 * `~/.claude` alone.
 *
 * @module
 */
import { type } from "arktype"
import { extract } from "@std/front-matter/yaml"
import { basename, fromFileUrl, join } from "@std/path"
import type { FileSystemPort } from "@spy4x/platform/server"
import type { EnvReader } from "@spy4x/platform/server/process"
import { OLD_REPO, OTHER, PUBLIC_REPO, RunMode } from "@domain/engine"
import { codeProject, install, issuemillRepo, ownerRepo } from "@server/engine-settings/install.ts"

/** The installation's own folder: the checkout this code runs from. */
export const INSTALL_DIR = fromFileUrl(new URL(`../../..`, import.meta.url)).replace(/\/+$/, ``)

/** Scheduled jobs in the deployed checkout use the engine project's binding. */
export function runProject(issue: string | null, cwd: string): string {
  const project = codeProject(issue, cwd)
  const fallback = issuemillRepo().toLowerCase() === PUBLIC_REPO
    ? PUBLIC_REPO.split(`/`)[1]
    : OLD_REPO.split(`/`)[1]
  return project === OTHER && cwd === INSTALL_DIR ? fallback : project
}

/** The harness the repository ships, in {@link INSTALL_DIR}. */
export const SHIPPED_HARNESS_DIR = `${INSTALL_DIR}/harness`

/** The place in a brief that names {@link INSTALL_DIR}. */
export const INSTALL_PLACE = `{{install}}`

/** The place in a brief that names the trusted login, `ENGINE_OWNER`. */
export const OWNER_PLACE = `{{owner}}`

/** The place in a brief that names the owner's memory repository, `<owner>/<memory folder name>`. */
export const MEMORY_PLACE = `{{memory}}`

/**
 * The place in a brief that names the installation's Woodpecker, `ENGINE_WOODPECKER_URL`, or
 * {@link NO_WOODPECKER} without one.
 */
export const WOODPECKER_PLACE = `{{woodpecker}}`

/** What fills {@link WOODPECKER_PLACE} on an installation without a Woodpecker. */
export const NO_WOODPECKER = `https://<your Woodpecker>`

/** `ENGINE_HARNESS`: `shipped`, `machine`, or an absolute path on one line. */
export const HarnessSetting = type(`'shipped' | 'machine'`).or(/^\/[^\n\r\0]*$/)

/** One agent as `claude --agents` takes it. */
export interface AgentDefinition {
  description: string
  prompt: string
  model?: string
  tools?: string[]
  disallowedTools?: string[]
}

/** The harness of an installation, read once per run. */
export interface Harness {
  /** Each agent by its name, as `claude --agents` takes them; other agents take none. */
  agents: Record<string, AgentDefinition>
  /** The rules file, which `claude` appends to its system prompt (`--append-system-prompt-file`). */
  rulesFile: string
  /** The rules file's text, which other agents read in front of the brief ({@link rulesThenBrief}). */
  rules: string
}

/** A tool list in an agent file: a comma-separated line or a YAML list. */
const ToolList = type(`string | string[]`).pipe((value) =>
  (typeof value === `string` ? value.split(`,`) : value).map((tool) => tool.trim()).filter(Boolean)
)

/** The front matter of an agent file; other keys (`color`, `effort`) are Claude Code's own. */
const AgentFront = type({
  name: /^[a-z][a-z0-9-]{0,63}$/,
  description: `string > 0`,
  "model?": `string > 0`,
  "tools?": ToolList,
  "disallowedTools?": ToolList,
})

/**
 * The harness folder `ENGINE_HARNESS` names, or `null` for `machine`. Unset or empty is
 * `shipped`. Throws on any other value, so a wrong setting stops the engine at its start.
 */
export function harnessDir(env: EnvReader, shipped = SHIPPED_HARNESS_DIR): string | null {
  const setting = HarnessSetting(env.get(`ENGINE_HARNESS`)?.trim() || `shipped`)
  if (setting instanceof type.errors) {
    throw new Error(`ENGINE_HARNESS must be shipped, machine or an absolute path`)
  }
  if (setting === `machine`) return null
  return setting === `shipped` ? shipped : setting.replace(/(.)\/+$/, `$1`)
}

/** The name and the definition of one agent file's text; throws when its front matter is wrong. */
export function agentOf(file: string, text: string): [string, AgentDefinition] {
  let parsed
  try {
    parsed = extract<Record<string, unknown>>(text)
  } catch {
    throw new Error(`the agent file ${file} has no front matter`)
  }
  const front = AgentFront(parsed.attrs)
  if (front instanceof type.errors) throw new Error(`the agent file ${file}: ${front.summary}`)
  const prompt = parsed.body.trim()
  if (!prompt) throw new Error(`the agent file ${file} has no prompt`)
  const { name, ...rest } = front
  return [name, { ...rest, prompt }]
}

/**
 * Reads the harness in `dir`: every `agents/*.md` and `rules.md`. Throws when the folder or a
 * non-empty `rules.md` is missing, the `agents` folder is unreadable or holds no `.md` file, an
 * agent file is not a regular file (a symbolic link) or is wrong, or two files name one agent, so a
 * run never starts on half a harness.
 */
export async function readHarness(
  dir: string,
  fs: Pick<FileSystemPort, `readDir` | `readText`>,
): Promise<Harness> {
  const rulesFile = join(dir, `rules.md`)
  const rules = await fs.readText(rulesFile).catch(() => null)
  if (!rules?.trim()) throw new Error(`the harness in ${dir} has no rules.md`)
  const agentsDir = join(dir, `agents`)
  const entries = await fs.readDir(agentsDir).catch(() => {
    throw new Error(`the harness in ${dir} has no agents folder`)
  })
  const md = entries.filter((entry) => entry.name.endsWith(`.md`))
  const notFile = md.find((entry) => !entry.isFile)
  if (notFile) {
    throw new Error(`the agent file ${notFile.name} in ${agentsDir} is not a regular file`)
  }
  if (md.length === 0) throw new Error(`the harness in ${dir} has no agent files`)
  const names = md.map((entry) => entry.name).sort()
  const agents: Record<string, AgentDefinition> = {}
  for (const file of names) {
    const text = await fs.readText(join(agentsDir, file))
    if (text === null) throw new Error(`the agent file ${file} disappeared while reading`)
    const [name, agent] = agentOf(file, text)
    if (agents[name]) throw new Error(`two agent files in ${agentsDir} name ${name}`)
    agents[name] = agent
  }
  return { agents, rulesFile, rules }
}

/**
 * The prompt of an agent that takes no rules file on its command line, such as Codex or
 * Antigravity: the harness's `rules`, a line that ends them, then the `brief`.
 */
export function rulesThenBrief(rules: string, brief: string): string {
  return `${rules.trimEnd()}\n\n---\n\nThe rules end here. Your brief follows.\n\n${brief}`
}

/**
 * The `claude` arguments that hand `harness` to a run of `mode`: none for `machine` (`null`) and
 * for a read or planning run, which starts no agent and follows its brief alone.
 */
export function harnessArgs(mode: RunMode, harness: Harness | null): string[] {
  if (harness === null || mode === RunMode.Read || mode === RunMode.Plan) return []
  return [
    `--agents`,
    JSON.stringify(harness.agents),
    `--append-system-prompt-file`,
    harness.rulesFile,
  ]
}

/**
 * `brief` with every {@link INSTALL_PLACE} filled with the installation's folder `dir`, every
 * {@link OWNER_PLACE} with the trusted login, every {@link MEMORY_PLACE} with the memory
 * repository and every {@link WOODPECKER_PLACE} with the Woodpecker's address, all from the
 * installation's settings (`install.ts`).
 */
export function fillInstall(brief: string, dir = INSTALL_DIR): string {
  const { owner, memoryDir, woodpeckerUrl } = install()
  return brief
    .replaceAll(INSTALL_PLACE, dir)
    .replaceAll(OWNER_PLACE, owner)
    .replaceAll(MEMORY_PLACE, ownerRepo(basename(memoryDir)))
    .replaceAll(WOODPECKER_PLACE, woodpeckerUrl ?? NO_WOODPECKER)
}
