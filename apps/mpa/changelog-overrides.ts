/**
 * Where the changelog (`/changelog`) starts: the full hash of a commit, or `null` for the whole
 * history. The changelog lists only the commits after it. This is the commit that copied Seed in
 * ("chore: start Ringmaster from Seed"), so the changelog never shows Seed's history.
 *
 * `deno task changelog` reads it, so a change here needs a new run.
 */
export const CHANGELOG_START: string | null = `1707bd62e6fe35308fc095bbb79cf777c5b4f3e7`

/**
 * Better words for the changelog (`/changelog`), by pull request number. A commit subject is
 * written for developers; when it reads badly to a visitor, map its number to one plain sentence
 * here. Map it to `null` to leave the change out, such as a fix to something never released.
 *
 * The page applies these when it renders, so a change here needs no new `deno task changelog`.
 */
export const CHANGELOG_OVERRIDES: Readonly<Record<number, string | null>> = {
  10: `The website has a blog with an RSS feed, and a newsletter.`,
  11: `The website says how Anton sets the same agent workflow up for a team.`,
  15:
    `The website has pricing, privacy and terms pages, the docs, the API reference and this changelog.`,
}
