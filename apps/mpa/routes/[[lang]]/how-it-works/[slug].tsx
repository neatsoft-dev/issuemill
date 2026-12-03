// A topic page of How it works exists in every language the site serves: its words are keys of the
// `site` catalog, named in `how-it-works-data.ts`.
import type { JSX } from "preact"
import type { Context } from "@spy4x/preact-server"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { formatMoney } from "@spy4x/platform/universal/money"
import { Button } from "@spy4x/preact-ui/button"
import { useFormat } from "@spy4x/preact-ui/format"
import { InnerPage, innerPageJsonLd } from "../../../components/inner-page.tsx"
import { termLinks } from "../../../components/term-links.tsx"
import {
  HOW_IT_WORKS_PATH,
  HOW_IT_WORKS_UPDATED,
  type Topic,
  topicOf,
  topicPath,
} from "../../../how-it-works-data.ts"
import { localePath, siteTranslator } from "../../../languages.ts"
import { websiteNumber } from "../../../numbers.ts"
import { SITE_NAME, SiteFrame } from "../../../site.tsx"
import { SiteLanguage, useSite } from "../../../use-site.tsx"
import { define, type State } from "../../../utils.ts"
import { DEVELOPERS_PATH } from "../how-it-works.tsx"

/** A topic page's title and description in the language of `t`. */
export function topicHead(
  t: Translator<string>,
  topic: Topic,
): { title: string; description: string } {
  return {
    title: t.t(topic.title, { site: SITE_NAME }),
    description: t.t(topic.description, { site: SITE_NAME }),
  }
}

/**
 * `/how-it-works/<slug>`: one step of the loop in the address's language, answering one question.
 * An unknown slug, `constructor` too, answers 404 with the way back to How it works.
 */
export const handler = define.handlers({
  GET(ctx) {
    const topic = topicOf(ctx.params.slug ?? ``)
    if (!topic) return renderNotFound(ctx)
    const { language } = ctx.state
    const t = siteTranslator(language)
    const head = topicHead(t, topic)
    return ctx.render(
      <SiteLanguage language={language}>
        <SiteFrame
          state={ctx.state}
          path={topicPath(topic.slug)}
          head={{
            ...head,
            og: `features`,
            ogType: `article`,
            jsonLd: innerPageJsonLd({
              origin: ctx.state.webAppOrigin,
              language,
              path: topicPath(topic.slug),
              ...head,
              updated: HOW_IT_WORKS_UPDATED,
              kind: `TechArticle`,
              trail: [
                { name: t.t(`Hiw.crumb`), path: HOW_IT_WORKS_PATH },
                { name: t.t(topic.crumb) },
              ],
            }),
          }}
        >
          <TopicPage topic={topic} />
        </SiteFrame>
      </SiteLanguage>,
    )
  },
})

/**
 * The numbers a topic's example quotes, read from `numbers.json` and written in the page's
 * language, or `undefined` when one is missing: the example is then left out. It reads the date
 * formatter inside `SiteFrame`, which sets it to the page's language.
 */
function useExampleNumbers(): Record<string, string> | undefined {
  const { language } = useSite()
  const format = useFormat().utc()
  const runs = websiteNumber((n) => n.runs?.total)
  const picked = {
    runs,
    projects: websiteNumber((n) => n.projects),
    merged: websiteNumber((n) => n.mergedPrs?.total),
    blocked: websiteNumber((n) => n.runs?.blocked),
    median: websiteNumber((n) => n.costPerMergedPr?.medianCents),
    p90: websiteNumber((n) => n.costPerMergedPr?.p90Cents),
  }
  if (!runs || Object.values(picked).some((number) => !number)) return undefined
  const count = (value = 0) => new Intl.NumberFormat(language).format(value)
  const usd = (cents = 0) => formatMoney(cents, `USD`, language)
  return {
    from: format.date(runs.from),
    to: format.date(runs.to),
    runs: count(picked.runs?.value),
    projects: count(picked.projects?.value),
    merged: count(picked.merged?.value),
    blocked: count(picked.blocked?.value),
    median: usd(picked.median?.value),
    p90: usd(picked.p90?.value),
  }
}

/** The page: its question and answer, then what you see, how it decides and what it does not do. */
function TopicPage({ topic }: { topic: Topic }): JSX.Element {
  const { t, href, rich } = useSite()
  const terms = termLinks(href)
  const values = { site: SITE_NAME }
  const numbers = useExampleNumbers()
  const sections = topic.sections.filter(({ id }) => id !== `example` || numbers)
  return (
    <InnerPage
      crumbs={[{ label: t.t(`Hiw.crumb`), path: HOW_IT_WORKS_PATH }]}
      crumb={t.t(topic.crumb)}
      title={t.t(topic.h1, values)}
      lead={rich(topic.lead, terms, values)}
      updated={HOW_IT_WORKS_UPDATED}
      from={`how-it-works-${topic.slug}`}
      sections={sections.map(({ id, title, paragraphs }) => ({
        id,
        title: t.t(title),
        children: paragraphs.map((paragraph) => (
          <p key={paragraph} class="text-pretty">
            {rich(paragraph, terms, { ...values, ...numbers })}
          </p>
        )),
      }))}
      readNext={[
        { label: t.t(`Hiw.allSteps`, values), path: HOW_IT_WORKS_PATH },
        { label: t.t(`Hiw.developers`), path: DEVELOPERS_PATH },
      ]}
    />
  )
}

/** The 404 of an address with no topic page, and the way back to How it works. */
function renderNotFound(ctx: Context<State>): Response | Promise<Response> {
  const t = siteTranslator(ctx.state.language)
  return ctx.render(
    <SiteLanguage language={ctx.state.language}>
      <SiteFrame
        state={ctx.state}
        path={ctx.url.pathname}
        head={{
          title: t.t(`HiwMissing.title`),
          description: t.t(`HiwMissing.description`),
          noindex: true,
        }}
      >
        <section
          aria-labelledby="topic-missing"
          class="site-glow flex min-h-[60vh] items-center"
          data-e2e="topic-missing"
          data-analytics-view="not-found"
        >
          <div class="mx-auto flex w-full max-w-md flex-col items-start gap-6 px-4 py-16">
            <p class="font-mono text-6xl font-semibold text-muted" aria-hidden="true">404</p>
            <h1 id="topic-missing" class="text-3xl font-semibold tracking-tight text-balance">
              {t.t(`HiwMissing.title`)}
            </h1>
            <p class="text-muted text-pretty">{t.t(`HiwMissing.description`)}</p>
            <Button href={localePath(ctx.state.language, HOW_IT_WORKS_PATH)}>
              {t.t(`HiwMissing.action`)}
            </Button>
          </div>
        </section>
      </SiteFrame>
    </SiteLanguage>,
    { status: 404 },
  )
}
