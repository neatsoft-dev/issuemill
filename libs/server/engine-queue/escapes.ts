/**
 * The check the engine runs before a `deno` command in a scratch worktree (`scratch-tree.ts`), so
 * no link or `lock` setting of the repository leads a write outside it. The pin bump
 * (`pin-bump.ts`) and the merge of main (`merge-main.ts`) both run {@link refuseEscapes}; it lives
 * apart from both because `merge-main.ts` imports `pin-bump.ts`.
 *
 * @module
 */
import { parse as parseJsonc } from "@std/jsonc"
import { join } from "@std/path"
import { type } from "arktype"
import { quote } from "./ci-flake.ts"
import {
  LOCK,
  REGULAR_MODES,
  type ScratchPorts,
  type Steps,
  StepStop,
  type Tree,
} from "./scratch-tree.ts"

/** The file names that hold an app's pins. */
export const MANIFESTS = [`deno.json`, `deno.jsonc`]
/** The most file names an answer lists. */
const NAMES_MAX = 10
/** The longest file name an answer quotes. */
const NAME_CHARS = 120

/** A character that can end a line, or hide, for one JSONC parser and not another. */
const UNSAFE_CHAR = /[^\P{C}\t\n]|[\u2028\u2029]/u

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

/**
 * Stops when a `deno` command run on the tree `staged` could write outside the worktree:
 * - through a symlink or submodule the PR added or changed, wherever it is, since `deno` also
 *   writes to folders such as `node_modules`;
 * - through one the base at `baseRef` holds itself, when it is one of `written`, the files and
 *   folders the commands write, or lies above or under one. The base's other links are trusted;
 * - to a lock that a root manifest puts elsewhere.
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
  const compare = [`diff-tree`, `-r`, `-z`, `--raw`, `--ignore-submodules=none`, `--diff-filter=d`]
  const changed = await steps.step(`comparing with the base`, git(...compare, baseRef, staged))
  const fields = entriesOf(changed)
  // Two entries a change: `:<old mode> <new mode> <old id> <new id> <status>`, then its path.
  for (let i = 0; i < fields.length; i += 2) refuseLink(fields[i].split(` `)[1], fields[i + 1])
  const roots = written.map((path) => path.endsWith(`/`) ? path : `${path}/`)
  const index = await steps.step(`reading the index`, git(`ls-files`, `-s`, `-z`))
  for (const entry of entriesOf(index)) {
    const path = entry.slice(entry.indexOf(`\t`) + 1)
    if (roots.some((root) => root.startsWith(`${path}/`) || `${path}/`.startsWith(root))) {
      refuseLink(entry.slice(0, entry.indexOf(` `)), path)
    }
  }
  for (const name of MANIFESTS) {
    const text = await ports.files.readText(join(dir, name))
    if (text !== null && !LockInPlace.allows(parseManifest(text))) {
      throw new StepStop(`${namesOf([name])} may keep its lock outside ${LOCK}`)
    }
  }
}
