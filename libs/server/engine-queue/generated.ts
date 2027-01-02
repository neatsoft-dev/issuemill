/**
 * A repository's list of generated files: the file it keeps at {@link GENERATED_PATH} on its base
 * branch, which says which conflicting files the merge of the base branch (`merge-main.ts`) may
 * take from the base and write again, and with which `deno` or `bun run` commands
 * (docs/queue-conflicts.md, "A conflicting PR"). Pure: no I/O.
 *
 * @module
 */
import { type } from "arktype"
import { TEXT_MAX } from "./refs.ts"

/** The list's path in the repository, read from the base branch. */
export const GENERATED_PATH = `.ringmaster/generated.json`

/** The longest list text read, in characters: a longer file is refused before `JSON.parse`. */
export const GENERATED_MAX = TEXT_MAX

/** An exact path, or a folder ending in `/`, that stays inside the repository. */
const Path = type(`string`).narrow((path, ctx) =>
  (!path.includes(`\\`) &&
    path.replace(/\/$/, ``).split(`/`).every((part) => ![``, `.`, `..`].includes(part))) ||
  ctx.mustBe(`a relative path without ".", ".." or empty segments or backslashes`)
)

/** One `deno` or `bun run <script>` command as an argv array: never a shell line or other tool. */
const CommandArgv = type(`string > 0`).array().atLeastLength(1).narrow((argv, ctx) =>
  argv[0] === `deno` ||
  (argv[0] === `bun` && argv[1] === `run` && argv.length >= 3) ||
  ctx.mustBe(`a deno command or bun run <script>`)
)

/** `files` are what the commands of `run` write. Unknown keys are refused. */
const GeneratedType = type({
  "+": `reject`,
  files: Path.array().atLeastLength(1),
  run: CommandArgv.array().atLeastLength(1),
})
export type Generated = typeof GeneratedType.infer

/**
 * The list `text` of `repo` holds, or a string saying why there is none usable: too long, not
 * JSON, or refused by {@link GeneratedType}.
 */
export function parseGenerated(text: string, repo: string): Generated | string {
  if (text.length > GENERATED_MAX) {
    return `the generated files list in ${repo} is longer than ${GENERATED_MAX} characters`
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return `the generated files list in ${repo} is not JSON`
  }
  const list = GeneratedType(raw)
  if (list instanceof type.errors) {
    return `the generated files list in ${repo} is invalid: ${list.summary.slice(0, 300)}`
  }
  return list
}

/** Whether `path` is one of `list`'s files, or lies under one of its folders. */
export function isGenerated(list: Generated, path: string): boolean {
  return list.files.some((file) => file.endsWith(`/`) ? path.startsWith(file) : path === file)
}
