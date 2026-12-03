// A comparison page exists in every language the site serves: its words are keys of the `site`
// catalog, named in `compare-data.ts`.
import type { JSX } from "preact"
import { HttpError } from "@spy4x/preact-server"
import { useFormat } from "@spy4x/preact-ui/format"
import type { Language } from "@domain/identity"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { CompareFacts, useCompareText } from "../../../components/compare-facts.tsx"
import { InnerPage, innerPageJsonLd } from "../../../components/inner-page.tsx"
import {
  CHECKED_ON,
  COMPARE_PAGES,
  COMPARE_PATH,
  COMPARE_READ_NEXT,
  type ComparePage,
  comparePage,
  comparePath,
  isCompareSlug,
  RUN_NUMBER_KEYS,
} from "../../../compare-data.ts"
import { siteTranslator } from "../../../languages.ts"
import { websiteValues } from "../../../numbers.ts"
import { SITE_NAME, SiteFrame } from "../../../site.tsx"
import { SiteLanguage, useSite } from "../../../use-site.tsx"
import { define } from "../../../utils.ts"

/** A comparison page's title and description in the language of `t`. */
export function comparePageHead(
  t: Translator<string>,
  page: ComparePage,
): { title: string; description: string } {
  return {
    title: t.t(page.title, { site: SITE_NAME }),
    description: t.t(page.description, { site: SITE_NAME }),
  }
}

/**
 * `/compare/<slug>`: {site} beside one of the reader's other options, in the address's language.
 * An unknown slug, `constructor` too, answers the site's 404.
 */
export const handler = define.handlers({
  GET(ctx) {
    const slug = ctx.params.slug ?? ``
    if (!isCompareSlug(slug)) throw new HttpError(404)
    const page = comparePage(slug)
    const { language } = ctx.state
    const t = siteTranslator(language)
    return ctx.render(
      <SiteLanguage language={language}>
        <SiteFrame
          state={ctx.state}
          path={comparePath(slug)}
          head={{
            ...comparePageHead(t, page),
            og: `compare`,
            ogType: `article`,
            jsonLd: pageJsonLd(t, ctx.state.webAppOrigin, page, language),
          }}
        >
          <ComparePageBody page={page} />
        </SiteFrame>
      </SiteLanguage>,
    )
  },
})

/** The page's structured data: an `Article` with its date, author and trail through the hub. */
function pageJsonLd(
  t: Translator<string>,
  origin: string,
  page: ComparePage,
  language: Language,
): unknown[] {
  return innerPageJsonLd({
    origin,
    language,
    path: comparePath(page.slug),
    ...comparePageHead(t, page),
    updated: CHECKED_ON,
    kind: `Article`,
    trail: [{ name: t.t(`CmpHub.crumb`), path: COMPARE_PATH }, { name: t.t(page.crumb) }],
  })
}

/** One comparison page: its answer, "In short", its sections, and the other comparisons. */
function ComparePageBody({ page }: { page: ComparePage }): JSX.Element {
  const { t } = useSite()
  const text = useCompareText()
  // The lines that quote the run numbers show only while `numbers.json` has them all.
  const counted = `runs` in websiteValues(useFormat())
  const shown = (key: string) => counted || !RUN_NUMBER_KEYS.has(key)
  return (
    <InnerPage
      crumbs={[{ label: t.t(`CmpHub.crumb`), path: COMPARE_PATH }]}
      crumb={t.t(page.crumb)}
      title={t.t(page.heading, { site: SITE_NAME })}
      lead={text(page.lead)}
      updated={CHECKED_ON}
      from={`compare-${page.slug}`}
      inShort={page.inShort.filter(shown).map(text)}
      heroContact={page.heroContact}
      contact={page.contact && {
        title: t.t(page.contact.title),
        text: t.t(page.contact.text),
        action: t.t(page.contact.action),
      }}
      sections={page.sections.filter(({ paragraphs }) => paragraphs.every(shown)).map((
        section,
      ) => ({
        id: section.id,
        title: t.t(section.title, { site: SITE_NAME }),
        children: (
          <div class="flex max-w-3xl flex-col gap-4">
            {section.paragraphs.map((key) => <p key={key} class="text-pretty">{text(key)}</p>)}
            {section.list && (
              <ul class="flex list-disc flex-col gap-2 ps-6">
                {section.list.map((key) => <li key={key} class="text-pretty">{text(key)}</li>)}
              </ul>
            )}
            {section.facts && <CompareFacts facts={section.facts} />}
          </div>
        ),
      }))}
      readNext={[
        ...COMPARE_PAGES.filter(({ slug }) => slug !== page.slug).map(({ slug, crumb }) => ({
          label: t.t(crumb),
          path: comparePath(slug),
        })),
        ...COMPARE_READ_NEXT.slice(0, 1).map(({ label, path }) => ({ label: t.t(label), path })),
      ]}
    />
  )
}
