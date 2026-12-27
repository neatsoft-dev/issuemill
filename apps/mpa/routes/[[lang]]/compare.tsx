import type { JSX } from "preact"
import type { Language } from "@domain/identity"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { ComparisonTable } from "@spy4x/preact-ui/comparison-table"
import { FeatureCard } from "@spy4x/preact-ui/feature-card"
import { useFormat } from "@spy4x/preact-ui/format"
import { siteEnglishText } from "@ui/newsletter/site-text.ts"
import { useCompareText } from "../../components/compare-facts.tsx"
import { InnerPage, innerPageJsonLd } from "../../components/inner-page.tsx"
import {
  CHECKED_ON,
  COMPARE_PAGES,
  COMPARE_PATH,
  COMPARE_READ_NEXT,
  comparePath,
  HUB_OPTIONS,
  HUB_ROWS,
} from "../../compare-data.ts"
import { DEFAULT_LANGUAGE } from "../../languages.ts"
import { SITE_NAME, SiteFrame } from "../../site.tsx"
import { useSite } from "../../use-site.tsx"
import { define } from "../../utils.ts"

/** The hub's title and description in the language of `t`. */
export function compareHead(t: Translator<string>): { title: string; description: string } {
  return {
    title: t.t(`CmpHub.title`, { site: SITE_NAME }),
    description: t.t(`CmpHub.description`, { site: SITE_NAME }),
  }
}

/** The hub's head in English, for the page list. */
export const COMPARE_HEAD = compareHead(siteEnglishText())

/**
 * `/compare`: {site} beside the reader's three other options in one short table, then a card for
 * each option's own page. Server-rendered; it needs no JavaScript.
 */
export default define.page(function Compare({ state }) {
  const { t, language } = useSite()
  const head = {
    ...compareHead(t),
    og: `compare` as const,
    jsonLd: compareJsonLd(t, state.webAppOrigin, language),
  }
  return (
    <SiteFrame state={state} path={COMPARE_PATH} head={head}>
      <CompareHub />
    </SiteFrame>
  )
})

/** The hub's structured data: a `WebPage` with its date, author and trail. */
function compareJsonLd(t: Translator<string>, origin: string, language: Language): unknown[] {
  return innerPageJsonLd({
    origin,
    language,
    path: COMPARE_PATH,
    ...compareHead(t),
    updated: CHECKED_ON,
    trail: [{ name: t.t(`CmpHub.crumb`) }],
  })
}

/** The hub inside the site's frame, where the frame's date format is in reach. */
function CompareHub(): JSX.Element {
  const { t, href, language } = useSite()
  const text = useCompareText()
  const checkedOn = useFormat().utc().date(CHECKED_ON)
  return (
    <InnerPage
      crumb={t.t(`CmpHub.crumb`)}
      title={t.t(`CmpHub.heading`)}
      lead={text(`CmpHub.lead`)}
      updated={CHECKED_ON}
      from="compare"
      inShort={[
        text(`CmpHub.short1`),
        text(`CmpHub.short2`),
        text(`CmpHub.short3`),
        text(`CmpHub.short4`),
        text(`CmpHub.short5`),
      ]}
      sections={[
        {
          id: `table`,
          title: t.t(`CmpHub.tableTitle`),
          children: (
            <ComparisonTable
              caption={t.t(`CmpHub.caption`, { site: SITE_NAME, date: checkedOn })}
              products={[SITE_NAME, ...HUB_OPTIONS.map((key) => t.t(key))]}
              rows={HUB_ROWS.map(({ capability, note, values }) => ({
                capability: t.t(capability),
                note: note && t.t(note, { site: SITE_NAME }),
                values,
              }))}
              checkedOn={new Date(`${CHECKED_ON}T00:00:00Z`)}
              locale={language === DEFAULT_LANGUAGE ? `en-GB` : language}
              labels={{
                yes: t.t(`CmpHub.yes`),
                partial: t.t(`CmpHub.partial`),
                no: t.t(`CmpHub.no`),
                yesMeaning: t.t(`CmpHub.yesMeaning`),
                partialMeaning: t.t(`CmpHub.partialMeaning`),
                noMeaning: t.t(`CmpHub.noMeaning`),
                legend: t.t(`CmpHub.legend`),
                capability: t.t(`CmpHub.capability`),
                ours: t.t(`CmpHub.ours`),
                method: t.t(`CmpHub.methodLabel`),
                fit: t.t(`CmpHub.fitLabel`),
                // The table writes its own date in long form; the page names it one way.
                checkedOn: () => t.t(`CmpHub.checkedOn`, { date: checkedOn }),
              }}
              method={t.t(`CmpHub.method`)}
              fit={t.t(`CmpHub.fit`, { site: SITE_NAME })}
            />
          ),
        },
        {
          id: `pages`,
          title: t.t(`CmpHub.pagesTitle`),
          children: (
            <ul class="grid gap-4 md:grid-cols-3 md:gap-6">
              {COMPARE_PAGES.map((page) => (
                <li key={page.slug} class="flex" data-e2e="compare-card">
                  <FeatureCard
                    id={`compare-${page.slug}`}
                    title={t.t(page.crumb)}
                    href={href(comparePath(page.slug))}
                    linkLabel={t.t(`CmpHub.cardLink`)}
                    headingLevel={3}
                    class="w-full"
                  >
                    {t.t(page.card, { site: SITE_NAME })}
                  </FeatureCard>
                </li>
              ))}
            </ul>
          ),
        },
      ]}
      readNext={[
        { label: t.t(`SiteNav.howItWorks`), path: `/how-it-works` },
        ...COMPARE_READ_NEXT.map(({ label, path }) => ({ label: t.t(label), path })),
      ]}
    />
  )
}
