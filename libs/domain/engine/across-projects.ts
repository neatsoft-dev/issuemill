/**
 * The pure rules of the overview's cards across projects, as the old engine's dashboard had them.
 *
 * @module
 */

/** A lesson's detail is clipped to this many characters: agents write it, so it can be any size. */
export const MAX_DETAIL = 200

/** A tool's name is clipped to this many characters. */
export const MAX_TOOL = 100

/** A lesson kind as one category: `CI wait`, `ci_wait` and `ci-wait` are all `ci-wait`. */
export const lessonCategory = (kind: string): string =>
  kind.trim().toLowerCase().replace(/[\s_]+/g, `-`)

/** The category of the measured CI waits. */
export const CI_WAIT = `ci-wait`

const CATEGORY_NAMES: Record<string, string> = { [CI_WAIT]: `CI wait` }

/** A category as the card names it: `ci-wait` is "CI wait", `review-round` "Review round". */
export function categoryName(category: string): string {
  return Object.hasOwn(CATEGORY_NAMES, category)
    ? CATEGORY_NAMES[category]
    : category.charAt(0).toUpperCase() + category.slice(1).replaceAll(`-`, ` `)
}

/** `text` cut to `max` characters, with "…" when it was longer. */
export function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/**
 * The run a slow step belongs to: "run #12" for a run on an issue, "run " and the last six
 * characters of its id for one without, "own session" outside a run.
 */
export function stepRun(runId: string | null, runIssue: string | null): string {
  if (runId === null) return `own session`
  const issue = runIssue?.split(`#`)[1]
  return issue ? `run #${issue}` : `run ${runId.slice(-6)}`
}
