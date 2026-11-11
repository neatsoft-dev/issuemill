import type { Language } from "@domain/identity"
import { FaqList } from "@spy4x/preact-ui/faq-list"
import { FeatureCard } from "@spy4x/preact-ui/feature-card"
import { PageHero } from "@spy4x/preact-ui/page-hero"
import { StatusMark } from "@spy4x/preact-ui/status-mark"
import { Steps } from "@spy4x/preact-ui/steps"
import { faqPageJsonLd } from "@spy4x/platform/universal/seo"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { siteEnglishText } from "@ui/site-text.ts"
import { Band } from "../../components/band.tsx"
import { CheckList } from "../../components/features-section.tsx"
import { FollowButton } from "../../components/follow-button.tsx"
import { TeamHandoff } from "../../components/team-handoff.tsx"
import { COMPARE_PATH } from "../../compare-data.ts"
import { featurePath, FEATURES, FEATURES_PATH, FEATURES_UPDATED } from "../../features-data.ts"
import {
  PERSON_JSON_LD,
  SITE_AUTHOR,
  SITE_NAME,
  siteBreadcrumbsJsonLd,
  SiteFrame,
  softwareJsonLd,
} from "../../site.tsx"
import { useSite } from "../../use-site.tsx"
import { define } from "../../utils.ts"

/** The page's title and description in the language of `t`. */
export function featuresHead(t: Translator<string>): { title: string; description: string } {
  return {
    title: t.t(`Features.title`, { site: SITE_NAME }),
    description: t.t(`Features.description`, { site: SITE_NAME }),
  }
}

/** The page's head in English, for the page list. */
export const FEATURES_HEAD = featuresHead(siteEnglishText())

/** How one issue moves through the product, step by step, as catalog keys. */
const FLOW = [
  `FeaturesFlow.issue`,
  `FeaturesFlow.queue`,
  `FeaturesFlow.lead`,
  `FeaturesFlow.review`,
  `FeaturesFlow.merge`,
] as const

/** What is not there yet, as catalog keys. */
const NOT_YET = [
  `FeaturesNotYet.machine`,
  `FeaturesNotYet.claude`,
  `FeaturesNotYet.github`,
] as const

/** What a visitor asks that the sections do not answer, as catalog keys. */
const FAQ = [
  { id: `faq-source`, question: `FeaturesFaq.sourceQuestion`, answer: `FeaturesFaq.sourceAnswer` },
  { id: `faq-agent`, question: `FeaturesFaq.agentQuestion`, answer: `FeaturesFaq.agentAnswer` },
  { id: `faq-merge`, question: `FeaturesFaq.mergeQuestion`, answer: `FeaturesFaq.mergeAnswer` },
] as const

/** The questions in the language of `t`. */
function faqItems(t: Translator<string>) {
  return FAQ.map(({ id, question, answer }) => ({
    id,
    question: t.t(question),
    answerText: t.t(answer, { site: SITE_NAME }),
  }))
}

/** The page's structured data: the software with its features, the questions, the page's place. */
function featuresJsonLd(t: Translator<string>, origin: string, language: Language): unknown[] {
  return [
    {
      ...softwareJsonLd(origin, t.t(`Features.description`, { site: SITE_NAME })) as object,
      featureList: FEATURES.map(({ title }) => t.t(title)),
    },
    PERSON_JSON_LD,
    faqPageJsonLd(faqItems(t)),
    siteBreadcrumbsJsonLd(origin, FEATURES_PATH, t.t(`SiteNav.features`), language),
  ]
}

/**
 * `/features`: what the background lead does today, one card per feature in the order an issue
 * meets them, with a link to the feature's own page where it has one; then what is not there yet
 * with the way to the comparison, the questions, and the one way to follow it. No sign-up, demo or source link: none is open.
 */
export default define.page(function Features({ state }) {
  const { t, rich, href, language } = useSite()
  const head = {
    ...featuresHead(t),
    og: `features` as const,
    jsonLd: featuresJsonLd(t, state.webAppOrigin, language),
  }
  return (
    <SiteFrame state={state} path={FEATURES_PATH} head={head}>
      <PageHero
        class="site-glow"
        eyebrow={t.t(`SiteNav.features`)}
        title={t.t(`FeaturesHero.title`, { site: SITE_NAME })}
        lead={t.t(`FeaturesHero.lead`, { site: SITE_NAME })}
        author={SITE_AUTHOR}
        updated={FEATURES_UPDATED}
        note={t.t(`FeaturesHero.note`)}
      />
      <Band labelledBy="flow-title">
        <div class="flex flex-col gap-8">
          <h2 id="flow-title" class="text-2xl font-semibold tracking-tight text-balance">
            {t.t(`FeaturesFlow.title`)}
          </h2>
          <Steps orientation="horizontal" items={FLOW.map((step) => ({ title: t.t(step) }))} />
        </div>
      </Band>
      <Band tone="alt" labelledBy="not-yet-title">
        <div class="flex flex-col gap-6">
          <div class="grid items-start gap-6 lg:grid-cols-2" data-e2e="features-list">
            {FEATURES.map(({ id, title, lead, facts, page }, index) => (
              <FeatureCard
                key={id}
                id={id}
                title={t.t(title)}
                headingLevel={2}
                // The last card of an odd count spans the row, so no hole is left beside it.
                wide={FEATURES.length % 2 === 1 && index === FEATURES.length - 1}
                class="[&_h2]:scroll-mt-16"
                href={page && featurePath(page.slug, language)}
                linkLabel={t.t(`FeaturesList.more`)}
              >
                <div class="flex flex-col gap-4">
                  <p class="text-muted text-pretty">{t.t(lead, { site: SITE_NAME })}</p>
                  <CheckList items={facts.map((fact) => t.t(fact))} />
                </div>
              </FeatureCard>
            ))}
          </div>
          <div
            class="flex flex-col gap-3 rounded-card border border-dashed border-strong p-6"
            data-e2e="features-not-yet"
          >
            <h2 id="not-yet-title">
              <StatusMark
                status="wip"
                label={t.t(`FeaturesNotYet.title`)}
                class="gap-2 text-lg font-semibold"
              />
            </h2>
            <ul class="flex list-disc flex-col gap-2 ps-6 text-muted">
              {NOT_YET.map((key) => <li key={key} class="text-pretty">{t.t(key)}</li>)}
            </ul>
            <p class="text-pretty" data-e2e="features-compare">
              {rich(`FeaturesNotYet.compare`, {
                compare: (text) => (
                  <a href={href(COMPARE_PATH)} class="text-primary underline">{text}</a>
                ),
              }, { site: SITE_NAME })}
            </p>
          </div>
        </div>
      </Band>
      <Band id="faq" labelledBy="faq-title" width="3xl">
        <div class="flex flex-col gap-8">
          <h2 id="faq-title" class="text-2xl font-semibold tracking-tight text-balance">
            {t.t(`FeaturesFaq.title`)}
          </h2>
          <FaqList
            items={faqItems(t).map(({ id, question, answerText }) => ({
              id,
              question,
              answer: <p>{answerText}</p>,
            }))}
          />
          <FollowButton state={state} from="features" />
        </div>
      </Band>
      <TeamHandoff from="features" />
    </SiteFrame>
  )
})
