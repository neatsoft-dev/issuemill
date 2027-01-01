import { FORM_ACTIONS } from "@ui/shell/progressive.tsx"
import { llmsTxt } from "@spy4x/platform/universal/seo"
import { SITE_NAME } from "../brand.ts"
import { stageActions } from "../config.ts"
import { blogPages } from "../blog.ts"
import { DOCS_PATH } from "../docs-site.ts"
import { SITE_PAGES, type SitePage } from "../pages.ts"
import { define } from "../utils.ts"
import { HOME_HEAD } from "./index.tsx"

/**
 * The website for AI assistants (llmstxt.org): what the product is, then every public page with its
 * description, on this website's own origin. The newsletter page is left out while subscriptions
 * are off. The published guides follow in a Docs section. The blog's live posts follow in a section of their own, which is left out while no post
 * is live or the API cannot answer.
 */
export const handler = define.handlers({
  async GET(ctx) {
    const blog = await blogPages(ctx.state.api)
    const link = ({ path, title, description }: SitePage) => ({
      title,
      url: `${ctx.state.webAppOrigin}${path}`,
      description,
    })
    const { source } = stageActions()
    const body = llmsTxt({
      title: SITE_NAME,
      summary: HOME_HEAD.description,
      sections: [
        {
          title: `Pages`,
          links: SITE_PAGES
            .filter(({ path }) => ctx.state.newsletter || path !== FORM_ACTIONS.subscribe)
            .filter(({ path }) => !path.startsWith(`${DOCS_PATH}/`))
            .map(link),
        },
        {
          title: `Docs`,
          links: SITE_PAGES
            .filter(({ path }) => path.startsWith(`${DOCS_PATH}/`))
            .map(link),
        },
        ...(blog.length === 0 ? [] : [{
          title: `Blog`,
          links: blog.map(({ path, title, description }) => ({
            title,
            url: `${ctx.state.webAppOrigin}${path}`,
            description,
          })),
        }]),
        ...(source === undefined ? [] : [{
          title: `Source code`,
          links: [{
            title: `${SITE_NAME} on GitHub`,
            url: source,
            description: `The code, the README and the docs, under the AGPL-3.0 licence.`,
          }],
        }]),
      ],
    })
    return new Response(body, { headers: { "content-type": "text/plain; charset=utf-8" } })
  },
})
