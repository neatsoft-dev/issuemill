/**
 * A library's release recipe, ported from the old engine (`src/release.ts`): the file a repository
 * keeps at {@link RECIPE_PATH} on its default branch, which says how the tick cuts its release
 * (docs/queue-releases.md, "Merges that landed"). Pure: no I/O.
 *
 * @module
 */
import { type } from "arktype"
import { TEXT_MAX } from "./refs.ts"

/** The recipe's path in the repository, read from its default branch. */
export const RECIPE_PATH = `.ringmaster/release.json`

/**
 * The longest recipe text read, in characters. A real recipe is a few hundred; a longer file is
 * refused before `JSON.parse`, so a huge one costs no parse.
 */
export const RECIPE_MAX = TEXT_MAX

/** One command as an argv array: never a shell line. */
const Argv = type(`string > 0`).array().atLeastLength(1)

/** A path of `batch.ignore`: relative, with no `.` or `..` segment and no control character. */
const IgnorePath = type(`string > 0`).narrow((path, ctx) =>
  !path.startsWith(`/`) && !/\p{Cc}/u.test(path) &&
    !path.split(`/`).some((segment) => segment === `.` || segment === `..`) ||
  ctx.mustBe(`a relative path with no . or .. segment and no control character`)
)

/** Releases go out together, at most one each `everyHours` (`release-batch.ts`). */
const Batch = type({
  "+": `reject`,
  everyHours: `0 < number <= 168`,
  ignore: IgnorePath.array(),
})

/** An app repository slug: `owner/repo` without `.`, `..`, leading `-`, or control characters. */
const AppRepo = type(
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/,
)

/**
 * A release recipe. `bump` writes `{version}` into the packages. Optional `readiness` reports
 * `ready` or `pending` for `{commit}` before `checks` run on the merged bump
 * before the tag (`{privateNames}` names the owner's private-names file); `tag` names the tag and
 * contains `{version}`; `jsr` lists every package the tag build publishes. Optional `batch` releases
 * merged changes together: `ignore` lists the paths whose changes alone need no release. Optional
 * `apps` lists `owner/repo` apps whose routine library bump PRs the dispatcher opens on release.
 * Unknown keys are refused.
 */
const RecipeType = type({
  "+": `reject`,
  bump: Argv,
  "readiness?": Argv,
  checks: Argv.array(),
  tag: /^(?:[A-Za-z0-9][\w./-]*)?\{version\}[\w./-]*$/,
  jsr: type(/^@[a-z0-9][a-z0-9-]{0,39}\/[a-z0-9][a-z0-9-]{0,63}$/).array().atLeastLength(1),
  "batch?": Batch,
  "apps?": AppRepo.array(),
})
export type Recipe = typeof RecipeType.infer

/**
 * The recipe `text` of `repo` holds, or a string saying why there is none usable: missing
 * (`null`), too long, not JSON, or refused by {@link RecipeType}.
 */
export function parseRecipe(text: string | null, repo: string): Recipe | string {
  if (text === null) return `no release recipe in ${repo}`
  if (text.length > RECIPE_MAX) {
    return `the release recipe in ${repo} is longer than ${RECIPE_MAX} characters`
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return `the release recipe in ${repo} is not JSON`
  }
  const recipe = RecipeType(raw)
  if (recipe instanceof type.errors) {
    return `the release recipe in ${repo} is invalid: ${recipe.summary.slice(0, 300)}`
  }
  return recipe
}
