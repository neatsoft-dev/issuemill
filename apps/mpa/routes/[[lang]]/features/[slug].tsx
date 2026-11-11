// A feature page exists in every language the site serves: its words are keys of the `site`
// catalog, named in `features-data.ts`.
import type { ComponentChildren, JSX } from "preact"
import type { Context } from "@spy4x/preact-server"
import type { Language } from "@domain/identity"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { breadcrumbListJsonLd, faqPageJsonLd } from "@spy4x/platform/universal/seo"
import { IconArrowRight } from "@spy4x/preact-icons"
import { Breadcrumbs } from "@spy4x/preact-ui/breadcrumbs"
import { Button } from "@spy4x/preact-ui/button"
import { FaqList } from "@spy4x/preact-ui/faq-list"
import { FeatureCard } from "@spy4x/preact-ui/feature-card"
import { useFormat } from "@spy4x/preact-ui/format"
import { Band } from "../../../components/band.tsx"
import { CheckList } from "../../../components/features-section.tsx"
import { TeamHandoff } from "../../../components/team-handoff.tsx"
import {
  type Feature,
  FEATURE_PAGES,
  featureOfPage,
  type FeaturePage,
  featurePath,
  FEATURES_PATH,
  FEATURES_UPDATED,
} from "../../../features-data.ts"
import { localePath, siteTranslator } from "../../../languages.ts"
import { PERSON_JSON_LD, SITE_NAME, SiteFrame, softwareId } from "../../../site.tsx"
import { SiteLanguage, useSite } from "../../../use-site.tsx"
import { define, type State } from "../../../utils.ts"

/** A feature page's head in the language of `t`. */
export function featurePageHead(
  t: Translator<string>,
  page: FeaturePage,
): { title: string; description: string } {
  return {
    title: t.t(page.title, { site: SITE_NAME }),
    description: t.t(page.description, { site: SITE_NAME }),
  }
}

/**
 * `/features/<slug>`: one feature's page in the address's language, naming its version in every
 * language. An unknown slug, `constructor` too, answers 404 with the way to every feature.
 */
export const handler = define.handlers({
  GET(ctx) {
    const feature = featureOfPage(ctx.params.slug ?? ``)
    if (!feature) return renderNotFound(ctx)
    const { language } = ctx.state
    const t = siteTranslator(language)
    return ctx.render(
      <SiteLanguage language={language}>
        <SiteFrame
          state={ctx.state}
          path={featurePath(feature.page.slug)}
          head={{
            ...featurePageHead(t, feature.page),
            og: `features`,
            ogType: `article`,
            jsonLd: pageJsonLd(t, ctx.state.webAppOrigin, feature, language),
          }}
        >
          <FeaturePageBody feature={feature} />
        </SiteFrame>
      </SiteLanguage>,
    )
  },
})

/** The page's structured data: the page about the software, its trail and its questions. */
function pageJsonLd(
  t: Translator<string>,
  origin: string,
  { title, page }: Feature & { page: FeaturePage },
  language: Language,
): unknown[] {
  const url = `${origin}${featurePath(page.slug, language)}`
  return [
    {
      "@type": `WebPage`,
      "@id": `${url}#webpage`,
      url,
      name: t.t(page.title, { site: SITE_NAME }),
      description: t.t(page.description, { site: SITE_NAME }),
      inLanguage: language,
      dateModified: FEATURES_UPDATED,
      author: { "@id": PERSON_JSON_LD["@id"] },
      about: { "@id": softwareId(origin) },
      isPartOf: { "@id": `${origin}/#website` },
    },
    PERSON_JSON_LD,
    breadcrumbListJsonLd(url, [
      { name: SITE_NAME, href: `${origin}${localePath(language, `/`)}` },
      { name: t.t(`SiteNav.features`), href: `${origin}${localePath(language, FEATURES_PATH)}` },
      { name: t.t(title) },
    ]),
    faqPageJsonLd(page.questions.map(({ question, answer }) => ({
      question: t.t(question),
      answerText: t.t(answer, { site: SITE_NAME }),
    }))),
  ]
}

const HEADING = `scroll-mt-16 text-2xl font-semibold tracking-tight text-balance`

/** One section of the page, labelled by its heading. */
function Section(
  { id, label, children }: { id: string; label: string; children: ComponentChildren },
): JSX.Element {
  return (
    <section aria-labelledby={id} class="flex flex-col gap-4">
      <h2 id={id} class={HEADING}>{label}</h2>
      {children}
    </section>
  )
}

/**
 * The page in reading order: trail, heading, date and answer, then what you get, how it works,
 * its limits and its questions; then the other features and the help band.
 */
function FeaturePageBody(
  { feature: { title, facts, page } }: { feature: Feature & { page: FeaturePage } },
): JSX.Element {
  const { t, href, rich, language } = useSite()
  const format = useFormat().utc()
  const others = FEATURE_PAGES.filter((other) => other.page.slug !== page.slug)
  return (
    <>
      <article
        class="mx-auto flex w-full max-w-3xl flex-col gap-12 px-4 py-12 sm:px-6 lg:px-8 lg:py-16"
        data-e2e="feature-page"
      >
        <header class="flex min-w-0 flex-col gap-4">
          <Breadcrumbs
            items={[
              { label: SITE_NAME, href: href(`/`) },
              { label: t.t(`SiteNav.features`), href: href(FEATURES_PATH) },
              { label: t.t(title) },
            ]}
          />
          <h1 class="text-3xl font-semibold tracking-tight text-balance lg:text-4xl">
            {t.t(page.h1)}
          </h1>
          <p class="text-sm text-muted">
            {rich(`FeaturePage.updated`, {
              time: (text) => <time dateTime={FEATURES_UPDATED}>{text}</time>,
            }, { date: format.date(FEATURES_UPDATED) })}
          </p>
          <p class="text-lg text-pretty" data-e2e="feature-page-answer">
            {t.t(page.answer, { site: SITE_NAME })}
          </p>
        </header>
        <Section id="what" label={t.t(`FeaturePage.what`)}>
          <CheckList items={facts.map((fact) => t.t(fact))} />
        </Section>
        <Section id="how" label={t.t(`FeaturePage.how`)}>
          {page.how.map((key) => (
            <p key={key} class="text-pretty">{t.t(key, { site: SITE_NAME })}</p>
          ))}
        </Section>
        <Section id="limits" label={t.t(`FeaturePage.limits`)}>
          <p class="text-pretty">{t.t(page.limits, { site: SITE_NAME })}</p>
        </Section>
        <Section id="questions" label={t.t(`FeaturePage.questions`)}>
          <FaqList
            headingLevel={3}
            items={page.questions.map(({ question, answer }, index) => ({
              id: `question-${index + 1}`,
              question: t.t(question),
              answer: <p>{t.t(answer, { site: SITE_NAME })}</p>,
            }))}
          />
        </Section>
      </article>
      <Band tone="alt" labelledBy="other-features">
        <div class="flex flex-col gap-8">
          <h2 id="other-features" class={HEADING}>{t.t(`FeaturePage.others`)}</h2>
          <div class="grid items-start gap-6 md:grid-cols-2">
            {others.map((other) => (
              <FeatureCard
                key={other.id}
                id={`other-${other.id}`}
                title={t.t(other.title)}
                href={featurePath(other.page.slug, language)}
                linkLabel={t.t(`FeaturesList.more`)}
              >
                <p class="text-muted text-pretty">{t.t(other.lead, { site: SITE_NAME })}</p>
              </FeatureCard>
            ))}
          </div>
          <a
            href={href(FEATURES_PATH)}
            class="inline-flex min-h-11 items-center gap-1 self-start font-medium text-primary underline-offset-4 hover:underline"
            data-e2e="feature-page-all"
          >
            {t.t(`FeaturePage.all`)}{" "}
            <IconArrowRight class="size-4 rtl:rotate-180" aria-hidden="true" />
          </a>
        </div>
      </Band>
      <TeamHandoff from={`feature-${page.slug}`} />
    </>
  )
}

/** The 404 of an address with no feature page, and the way to every feature. */
function renderNotFound(ctx: Context<State>): Response | Promise<Response> {
  const t = siteTranslator(ctx.state.language)
  return ctx.render(
    <SiteLanguage language={ctx.state.language}>
      <SiteFrame
        state={ctx.state}
        path={ctx.url.pathname}
        head={{
          title: t.t(`FeaturePageMissing.title`),
          description: t.t(`FeaturePageMissing.description`),
          noindex: true,
        }}
      >
        <section
          aria-labelledby="feature-missing"
          class="site-glow flex min-h-[60vh] items-center"
          data-e2e="feature-page-missing"
          data-analytics-view="not-found"
        >
          <div class="mx-auto flex w-full max-w-md flex-col items-start gap-6 px-4 py-16">
            <p class="font-mono text-6xl font-semibold text-muted" aria-hidden="true">404</p>
            <h1 id="feature-missing" class="text-3xl font-semibold tracking-tight text-balance">
              {t.t(`FeaturePageMissing.title`)}
            </h1>
            <p class="text-muted text-pretty">{t.t(`FeaturePageMissing.description`)}</p>
            <Button href={localePath(ctx.state.language, FEATURES_PATH)}>
              {t.t(`FeaturePageMissing.action`)}
            </Button>
          </div>
        </section>
      </SiteFrame>
    </SiteLanguage>,
    { status: 404 },
  )
}
