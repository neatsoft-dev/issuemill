import type { JSX } from "preact"
import type { Language } from "@domain/identity"
import { ComparisonTable } from "@spy4x/preact-ui/comparison-table"
import { FaqList } from "@spy4x/preact-ui/faq-list"
import { useFormat } from "@spy4x/preact-ui/format"
import { PageHero } from "@spy4x/preact-ui/page-hero"
import { faqPageJsonLd } from "@spy4x/platform/universal/seo"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { siteEnglishText } from "@ui/site-text.ts"
import { Band } from "../../components/band.tsx"
import { CompareAlternatives } from "../../components/compare-alternatives.tsx"
import { FollowButton } from "../../components/follow-button.tsx"
import { TeamHandoff } from "../../components/team-handoff.tsx"
import {
  ALTERNATIVES,
  CHECKED_ON,
  COMPARE_PATH,
  COMPARE_ROWS,
  PRODUCTS,
} from "../../compare-data.ts"
import { DEFAULT_LANGUAGE, localePath } from "../../languages.ts"
import {
  PERSON_JSON_LD,
  SITE_AUTHOR,
  SITE_NAME,
  siteBreadcrumbsJsonLd,
  SiteFrame,
  softwareId,
} from "../../site.tsx"
import { useSite } from "../../use-site.tsx"
import { define, type State } from "../../utils.ts"

/** The page's title and description in the language of `t`. */
export function compareHead(t: Translator<string>): { title: string; description: string } {
  return {
    title: t.t(`Compare.title`, { site: SITE_NAME }),
    description: t.t(`Compare.description`, { site: SITE_NAME }),
  }
}

/** The page's head in English, for the page list. */
export const COMPARE_HEAD = compareHead(siteEnglishText())

/** What a visitor asks that the table and the cards do not answer, as catalog keys. */
const FAQ = [
  { id: `faq-neutral`, question: `CompareFaq.neutralQuestion`, answer: `CompareFaq.neutralAnswer` },
  { id: `faq-today`, question: `CompareFaq.todayQuestion`, answer: `CompareFaq.todayAnswer` },
  { id: `faq-adds`, question: `CompareFaq.addsQuestion`, answer: `CompareFaq.addsAnswer` },
] as const

/** The questions in the language of `t`. */
function faqItems(t: Translator<string>) {
  return FAQ.map(({ id, question, answer }) => ({
    id,
    question: t.t(question, { site: SITE_NAME }),
    answerText: t.t(answer, { site: SITE_NAME }),
  }))
}

/** The page's structured data: the page and its check date, its author, its trail, the FAQ. */
function compareJsonLd(t: Translator<string>, origin: string, language: Language): unknown[] {
  const url = `${origin}${localePath(language, COMPARE_PATH)}`
  const head = compareHead(t)
  return [
    {
      "@type": `WebPage`,
      "@id": `${url}#webpage`,
      url,
      name: head.title,
      description: head.description,
      inLanguage: language,
      dateModified: CHECKED_ON,
      author: { "@id": PERSON_JSON_LD["@id"] },
      about: { "@id": softwareId(origin) },
    },
    PERSON_JSON_LD,
    faqPageJsonLd(faqItems(t)),
    siteBreadcrumbsJsonLd(origin, COMPARE_PATH, t.t(`Compare.crumb`), language),
  ]
}

/** A link inside a sentence, in the page's link style. */
function link(href: string): (text: string) => JSX.Element {
  return (text) => <a href={href} class="text-primary underline">{text}</a>
}

/**
 * `/compare`: Ringmaster beside the agents a developer would otherwise run on GitHub issues. The
 * answer and the disclosure first, then the table with its method and fit, when each other product
 * is the better pick with the pages its facts come from, the questions, and the one way to follow
 * it. No sign-up, demo or source link: none is open. Server-rendered; it needs no JavaScript.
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
      <CompareBody state={state} />
    </SiteFrame>
  )
})

/**
 * The page inside the site's frame, where the frame's formatters are in reach: the check date is
 * written once, the way the hero writes it in the page's language.
 */
function CompareBody({ state }: { state: State }): JSX.Element {
  const { t, rich, href, language } = useSite()
  const checkedOn = useFormat().utc().date(CHECKED_ON)
  return (
    <>
      <PageHero
        class="site-glow"
        eyebrow={t.t(`Compare.crumb`)}
        title={t.t(`Compare.heroTitle`, { site: SITE_NAME })}
        lead={t.t(`Compare.heroLead`, { site: SITE_NAME })}
        author={SITE_AUTHOR}
        updated={CHECKED_ON}
        labels={{ updated: t.t(`Compare.checked`) }}
        note={t.t(`Compare.heroNote`, { site: SITE_NAME })}
      />
      <Band id="table" labelledBy="table-title">
        <div class="flex flex-col gap-8">
          <h2 id="table-title" class="text-2xl font-semibold tracking-tight text-balance">
            {t.t(`Compare.tableTitle`)}
          </h2>
          <ComparisonTable
            caption={t.t(`Compare.caption`, { site: SITE_NAME, date: checkedOn })}
            products={PRODUCTS}
            rows={COMPARE_ROWS.map(({ capability, note, values }) => ({
              capability: t.t(capability),
              note: note && t.t(note, { site: SITE_NAME }),
              values,
            }))}
            checkedOn={new Date(`${CHECKED_ON}T00:00:00Z`)}
            locale={language === DEFAULT_LANGUAGE ? `en-GB` : language}
            labels={{
              // The table writes its own date in long form; the page names it one way.
              checkedOn: () => t.t(`Compare.checkedOn`, { date: checkedOn }),
              partialMeaning: t.t(`Compare.partialMeaning`),
              noMeaning: t.t(`Compare.noMeaning`),
            }}
            method={t.t(`Compare.method`, { site: SITE_NAME })}
            fit={t.t(`Compare.fit`, { site: SITE_NAME })}
          />
          <p class="max-w-3xl text-sm text-muted text-pretty">
            {rich(`Compare.more`, { features: link(href(`/features`)) }, { site: SITE_NAME })}
          </p>
        </div>
      </Band>
      <Band tone="alt" id="alternatives" labelledBy="alternatives-title">
        <div class="flex flex-col gap-8">
          <div class="flex max-w-3xl flex-col gap-3">
            <h2 id="alternatives-title" class="text-2xl font-semibold tracking-tight text-balance">
              {t.t(`Compare.fitTitle`)}
            </h2>
            <p class="text-muted text-pretty">{t.t(`Compare.fitLead`, { site: SITE_NAME })}</p>
          </div>
          <CompareAlternatives items={ALTERNATIVES} checkedOn={checkedOn} />
        </div>
      </Band>
      <Band id="faq" labelledBy="faq-title" width="3xl">
        <div class="flex flex-col gap-8">
          <h2 id="faq-title" class="text-2xl font-semibold tracking-tight text-balance">
            {t.t(`CompareFaq.title`)}
          </h2>
          <FaqList
            items={faqItems(t).map(({ id, question, answerText }) => ({
              id,
              question,
              answer: <p>{answerText}</p>,
            }))}
          />
          <FollowButton state={state} from="compare" />
        </div>
      </Band>
      <TeamHandoff from="compare" />
    </>
  )
}
