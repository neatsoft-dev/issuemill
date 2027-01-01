import type { Translator } from "@spy4x/platform/universal/i18n"
import { IconArrowRight } from "@spy4x/preact-icons"
import { siteEnglishText } from "@ui/newsletter/site-text.ts"
import { InnerPage, innerPageJsonLd } from "../../components/inner-page.tsx"
import { termLinks } from "../../components/term-links.tsx"
import { HOW_IT_WORKS_VIDEO } from "../../demo-video.ts"
import { innerVideo, videoGraph } from "../../page-video.ts"
import {
  HOW_IT_WORKS_PATH,
  HOW_IT_WORKS_STEPS,
  HOW_IT_WORKS_UPDATED,
  topicPath,
} from "../../how-it-works-data.ts"
import { SITE_NAME, SiteFrame } from "../../site.tsx"
import { useSite } from "../../use-site.tsx"
import { define } from "../../utils.ts"

/** Where the technical detail for a reader's developer lives. */
export const DEVELOPERS_PATH = `/developers`

/** The page's title and description in the language of `t`. */
export function howItWorksHead(t: Translator<string>): { title: string; description: string } {
  return {
    title: t.t(`Hiw.title`, { site: SITE_NAME }),
    description: t.t(`Hiw.description`),
  }
}

/** The page's head in English, for the page list. */
export const HOW_IT_WORKS_HEAD = howItWorksHead(siteEnglishText())

/**
 * `/how-it-works`: the whole loop for a business reader, one plain step per section, from the
 * task written on GitHub to the morning digest, each step linking to its own topic page.
 */
export default define.page(function HowItWorks({ state }) {
  const { t, href, rich, language } = useSite()
  const terms = termLinks(href)
  const values = { site: SITE_NAME }
  const head = {
    ...howItWorksHead(t),
    og: `how-it-works` as const,
    jsonLd: innerPageJsonLd({
      origin: state.webAppOrigin,
      language,
      path: HOW_IT_WORKS_PATH,
      ...howItWorksHead(t),
      updated: HOW_IT_WORKS_UPDATED,
      trail: [{ name: t.t(`Hiw.crumb`) }],
      video: videoGraph(HOW_IT_WORKS_VIDEO, t.t(`Hiw.h1`, values), t),
    }),
  }
  return (
    <SiteFrame state={state} path={HOW_IT_WORKS_PATH} head={head}>
      <InnerPage
        crumb={t.t(`Hiw.crumb`)}
        title={t.t(`Hiw.h1`, values)}
        lead={rich(`Hiw.lead`, terms, values)}
        updated={HOW_IT_WORKS_UPDATED}
        from="how-it-works"
        video={innerVideo(HOW_IT_WORKS_VIDEO, t)}
        inShort={[
          t.t(`Hiw.short1`),
          t.t(`Hiw.short2`),
          t.t(`Hiw.short3`),
          t.t(`Hiw.short4`),
          t.t(`Hiw.short5`),
        ]}
        sections={HOW_IT_WORKS_STEPS.map(({ id, title, text, topic }) => ({
          id,
          title: t.t(title),
          children: (
            <>
              <p class="text-pretty">{rich(text, terms, values)}</p>
              {topic && (
                <p>
                  <a
                    href={href(topicPath(topic.slug))}
                    class="inline-flex min-h-11 items-center gap-1 font-medium text-primary underline-offset-4 hover:underline"
                    data-e2e="how-it-works-topic"
                  >
                    {t.t(topic.link)} <IconArrowRight class="size-4" aria-hidden="true" />
                  </a>
                </p>
              )}
            </>
          ),
        }))}
        readNext={[
          { label: t.t(`Hiw.developers`), path: DEVELOPERS_PATH },
          { label: t.t(`Hiw.compare`), path: `/compare` },
        ]}
      />
    </SiteFrame>
  )
})
