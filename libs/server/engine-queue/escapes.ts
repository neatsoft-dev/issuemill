/**
 * The check the engine runs before a `deno` or `bun` command in a scratch worktree
 * (`scratch-tree.ts`), so no link or `lock` setting of the repository leads a write outside it.
 * The pin bump (`pin-bump.ts`) and the merge of main (`merge-main.ts`) both run
 * {@link refuseEscapes}; it lives apart from both because `merge-main.ts` imports `pin-bump.ts`.
 *
 * @module
 */
import { parse as parseJsonc } from "@std/jsonc"
import { join } from "@std/path"
import { type } from "arktype"
import { quote } from "./ci-flake.ts"
import {
  BUN_LOCK,
  LOCK,
  REGULAR_MODES,
  type ScratchPorts,
  type Steps,
  StepStop,
  type Tree,
} from "./scratch-tree.ts"

/** The file names that hold an app's pins. */
export const MANIFESTS = [`deno.json`, `deno.jsonc`]
/** The config file names that can redirect or alter how `bun install` runs. */
export const BUN_CONFIGS = [`bunfig.toml`, `.npmrc`]
/** The most file names an answer lists. */
const NAMES_MAX = 10
/** The longest file name an answer quotes. */
const NAME_CHARS = 120

/** A character that can end a line, or hide, for one JSONC parser and not another. */
const UNSAFE_CHAR = /[^\P{C}\t\n]|[\u2028\u2029]/u

/** Each string of a JSONC text, or each comment, so a quote inside a comment starts no string. */
const STRING_OR_COMMENT = /"(?:[^"\\]|\\.)*"|\/\/.*|\/\*[^]*?\*\//g

/** Every string of the JSONC `text` as written, keys included, a line each. */
export const stringsIn = (text: string): string =>
  (text.match(STRING_OR_COMMENT) ?? []).filter((one) => one.startsWith(`"`)).join(`\n`)

/**
 * The object the manifest `text` holds, or null when it does not parse to one or `deno` could read
 * it differently.
 */
export function parseManifest(text: string): { [key: string]: unknown } | null {
  if (UNSAFE_CHAR.test(text)) return null
  try {
    const manifest = parseJsonc(text)
    return typeof manifest === `object` && !Array.isArray(manifest) ? manifest : null
  } catch {
    return null
  }
}

/** The names in `-z` output of git, JSON-quoted and cut, at most {@link NAMES_MAX} of them. */
export function namesOf(names: readonly string[]): string {
  const more = names.length > NAMES_MAX ? ` and ${names.length - NAMES_MAX} more` : ``
  return names.slice(0, NAMES_MAX).map((name) => quote(name, NAME_CHARS)).join(`, `) + more
}

/** The entries of git's `-z` output. */
export const entriesOf = (out: string) => out.split(`\0`).filter(Boolean)

/** Stops when `path`, whose git mode is `mode`, is a symlink or a submodule. */
export function refuseLink(mode: string, path: string): void {
  if (REGULAR_MODES.includes(mode)) return
  throw new StepStop(`${namesOf([path])} is no regular file`)
}

/** A root manifest whose `lock` setting names no path, so `deno` writes {@link LOCK} beside it. */
const LockInPlace = type({ "lock?": type(`boolean`).or({ "path?": `never` }) })

/** Whether a workspace glob pattern stays inside the repository. */
function safeWorkspace(pattern: unknown): boolean {
  if (typeof pattern !== `string` || !pattern.length || UNSAFE_CHAR.test(pattern)) return false
  if (pattern.includes(`\\`)) return false
  const clean = pattern.replace(/^!+/, ``)
  if (!clean.length || clean.startsWith(`/`) || clean.startsWith(`~`)) return false
  return !clean.split(`/`).includes(`..`)
}

/** Stops when `package.json` cannot be read safely or names a workspace outside the repository. */
function refuseWorkspaces(text: string): void {
  if (UNSAFE_CHAR.test(text)) {
    throw new StepStop(`"package.json" cannot be read safely`)
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new StepStop(`"package.json" cannot be read safely`)
  }
  if (typeof raw !== `object` || raw === null || Array.isArray(raw)) {
    throw new StepStop(`"package.json" cannot be read safely`)
  }
  if (stringsIn(text) !== stringsIn(JSON.stringify(raw))) {
    throw new StepStop(`"package.json" cannot be read safely`)
  }
  const { workspaces } = raw as Record<string, unknown>
  if (workspaces === undefined) return
  let patterns: unknown[]
  if (Array.isArray(workspaces)) {
    patterns = workspaces
  } else if (typeof workspaces === `object` && workspaces !== null) {
    const { packages } = workspaces as Record<string, unknown>
    if (packages === undefined) return
    if (!Array.isArray(packages)) {
      throw new StepStop(`"package.json" has a workspace outside the repository`)
    }
    patterns = packages
  } else {
    throw new StepStop(`"package.json" has a workspace outside the repository`)
  }
  if (!patterns.every(safeWorkspace)) {
    throw new StepStop(`"package.json" has a workspace outside the repository`)
  }
}

/**
 * Stops when a `deno` or `bun` command run on the tree `staged` could write outside the worktree:
 * - through a symlink or submodule the PR added or changed, wherever it is, since installs also
 *   write to folders such as `node_modules`;
 * - through a `bunfig.toml` or `.npmrc` the PR added, changed or deleted, anywhere in the tree;
 * - through a link or submodule the base at `baseRef` holds itself, when it is one of `written`,
 *   the files and folders the commands write, or lies above or under one. The base's other links
 *   are trusted;
 * - to a lock that a root manifest puts elsewhere, or a `package.json` workspace outside the repo.
 */
export async function refuseEscapes(
  ports: ScratchPorts,
  steps: Steps,
  { dir, git }: Tree,
  baseRef: string,
  staged: string,
  written: readonly string[],
): Promise<void> {
  // Without `--ignore-submodules=none` the PR's `.gitmodules` could hide a submodule.
  // Without `--diff-filter=d` deleted `bunfig.toml` / `.npmrc` files are caught too.
  const compare = [`diff-tree`, `-r`, `-z`, `--raw`, `--ignore-submodules=none`]
  const changed = await steps.step(`comparing with the base`, git(...compare, baseRef, staged))
  const fields = entriesOf(changed)
  // Two entries a change: `:<old mode> <new mode> <old id> <new id> <status>`, then its path.
  for (let i = 0; i < fields.length; i += 2) {
    const parts = fields[i].split(` `)
    const path = fields[i + 1]
    if (parts[4] !== `D`) refuseLink(parts[1], path)
    if (BUN_CONFIGS.includes(path.slice(path.lastIndexOf(`/`) + 1))) {
      throw new StepStop(`${namesOf([path])} may change how bun installs`)
    }
  }
  const roots = written.map((path) => path.endsWith(`/`) ? path : `${path}/`)
  const checkNodeModules = written.includes(`node_modules`)
  const index = await steps.step(`reading the index`, git(`ls-files`, `-s`, `-z`))
  for (const entry of entriesOf(index)) {
    const path = entry.slice(entry.indexOf(`\t`) + 1)
    const isNodeModules = checkNodeModules && path.split(`/`).includes(`node_modules`)
    if (
      isNodeModules ||
      roots.some((root) => root.startsWith(`${path}/`) || `${path}/`.startsWith(root))
    ) {
      refuseLink(entry.slice(0, entry.indexOf(` `)), path)
    }
  }
  for (const name of MANIFESTS) {
    const text = await ports.files.readText(join(dir, name))
    if (text !== null && !LockInPlace.allows(parseManifest(text))) {
      throw new StepStop(`${namesOf([name])} may keep its lock outside ${LOCK}`)
    }
  }
  if (written.includes(BUN_LOCK)) {
    const text = await ports.files.readText(join(dir, `package.json`))
    if (text !== null) refuseWorkspaces(text)
  }
}
