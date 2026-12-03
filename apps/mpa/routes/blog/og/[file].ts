import { define } from "../../../utils.ts"
import { seedPostFiles } from "../../../seed-post-files.ts"

/**
 * The link-preview cards of the post files, `<slug>.jpg` in `libs/server/blog/seed-posts/og/`,
 * drawn with each cover by `deno task blog:cover`. The source (`routes/blog/og/`) and the
 * build (`dist/server/assets/`) sit at the same depth, so the path holds in both.
 */
export const CARDS = await seedPostFiles(
  new URL(`../../../../../libs/server/blog/seed-posts/og/`, import.meta.url),
  `jpg`,
)

export const handler = define.handlers({
  GET: (ctx) => CARDS.serve(ctx.req, ctx.params.file),
})
