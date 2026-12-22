// A service page exists in every language the site serves: its words are keys of the `site`
// catalog and its prices are values, both named in `services.ts`.
import type { JSX } from "preact"
import type { Language } from "@domain/identity"
import type { Translator } from "@spy4x/platform/universal/i18n"
import type { Formatters } from "@spy4x/time/format"
import { HttpError } from "@spy4x/preact-server"
import { IconArrowRight } from "@spy4x/preact-icons"
import { Badge } from "@spy4x/preact-ui/badge"
import { FactList } from "@spy4x/preact-ui/fact-list"
import { FaqList } from "@spy4x/preact-ui/faq-list"
import { FeatureCard } from "@spy4x/preact-ui/feature-card"
import { Steps } from "@spy4x/preact-ui/steps"
import { InnerPage, innerPageJsonLd } from "../../../components/inner-page.tsx"
import { CostTable, Ticks, useServiceText } from "../../../components/service-text.tsx"
import { siteTranslator } from "../../../languages.ts"
import {
  PILOT_OPEN,
  RUN_NUMBER_KEYS,
  SERVICE_CARDS,
  type ServiceOffer,
  serviceOffers,
  type ServicePage,
  servicePage,
  servicePath,
  SERVICES_PARENT,
  SERVICES_UPDATED,
  serviceValues,
} from "../../../services.ts"
import { PERSON_JSON_LD, SITE_NAME, siteFormat, SiteFrame } from "../../../site.tsx"
import { SiteLanguage, useSite } from "../../../use-site.tsx"
import { define } from "../../../utils.ts"

/** A service page's title and description, its prices written as `format` writes them. */
export function serviceHead(
  t: Translator<string>,
  page: ServicePage,
  format: Formatters,
): { title: string; description: string } {
  const values = { ...serviceValues(format), site: SITE_NAME }
  return { title: t.t(page.title, values), description: t.t(page.description, values) }
}

/** An offer's `Offer` node: a fixed price, or a lowest price, once or each month. */
export function offerJsonLd(t: Translator<string>, offer: ServiceOffer, url: string): unknown {
  const price = offer.cents / 100
  const base = { "@type": `Offer`, name: t.t(offer.name), url, priceCurrency: `USD` }
  if (offer.kind === `fixed`) return { ...base, price }
  const monthly = offer.kind === `monthlyFrom`
  return {
    ...base,
    priceSpecification: {
      "@type": monthly ? `UnitPriceSpecification` : `PriceSpecification`,
      minPrice: price,
      priceCurrency: `USD`,
      ...(monthly ? { unitCode: `MON`, unitText: `month` } : {}),
    },
  }
}

/**
 * The page's structured data: the page, its trail, and the `Service` the owner provides with its
 * offers, each price the one the page shows, the pilot's only while the pilot is open.
 */
export function serviceJsonLd(
  t: Translator<string>,
  origin: string,
  language: Language,
  page: ServicePage,
  pilotOpen: boolean,
): unknown[] {
  const head = serviceHead(t, page, siteFormat(language))
  const graph = innerPageJsonLd({
    origin,
    language,
    path: servicePath(page.slug),
    ...head,
    updated: SERVICES_UPDATED,
    trail: [{ name: t.t(`Pricing.crumb`), path: SERVICES_PARENT }, { name: t.t(page.crumb) }],
  })
  const url = (graph[0] as { url: string }).url
  return [
    ...graph,
    {
      "@type": `Service`,
      "@id": `${url}#service`,
      url,
      name: t.t(page.crumb),
      description: head.description,
      provider: { "@id": PERSON_JSON_LD[`@id`] },
      offers: serviceOffers(page, pilotOpen).map((offer) => offerJsonLd(t, offer, url)),
    },
  ]
}

/**
 * The handlers of `/services/<slug>`: one service's page in the address's language, and the
 * site's 404 for an unknown slug, `constructor` too. `pilotOpen` is a parameter so a test can
 * render the setup page with the pilot closed.
 */
export function serviceHandlers(pilotOpen: boolean) {
  return define.handlers({
    GET(ctx) {
      const page = servicePage(ctx.params.slug ?? ``)
      if (!page) throw new HttpError(404)
      const { language } = ctx.state
      const t = siteTranslator(language)
      return ctx.render(
        <SiteLanguage language={language}>
          <SiteFrame
            state={ctx.state}
            path={servicePath(page.slug)}
            head={{
              ...serviceHead(t, page, siteFormat(language)),
              jsonLd: serviceJsonLd(t, ctx.state.webAppOrigin, language, page, pilotOpen),
            }}
          >
            <ServiceBody page={page} pilotOpen={pilotOpen} />
          </SiteFrame>
        </SiteLanguage>,
      )
    },
  })
}

export const handler = serviceHandlers(PILOT_OPEN)

/**
 * One service's page, in the order a buyer's doubts come up: the cost, why trust one person, what
 * if either side stops, what the client provides, the steps, the result, the limits, questions,
 * and the other services, then the page's own closing band.
 */
function ServiceBody(
  { page, pilotOpen }: { page: ServicePage; pilotOpen: boolean },
): JSX.Element {
  const { t, href } = useSite()
  const { say, values } = useServiceText()
  // A line that quotes the run numbers shows only while `numbers.json` has them all.
  const shown = (key: string) => `runs` in values || !RUN_NUMBER_KEYS.has(key)
  const pilot = pilotOpen ? page.pilot : undefined
  const inShort = page.inShort.map(say)
  if (pilot) inShort.splice(1, 0, say(pilot.inShort))
  const questions = pilot
    ? [...page.questions, { question: pilot.question, answer: pilot.answer }]
    : page.questions
  const others = SERVICE_CARDS.filter(({ slug }) => slug !== page.slug)
  return (
    <InnerPage
      crumbs={[{ label: t.t(`Pricing.crumb`), path: SERVICES_PARENT }]}
      crumb={t.t(page.crumb)}
      title={t.t(page.heading, values)}
      lead={
        <>
          {say(page.lead)}
          {pilot && <>{` `}{say(pilot.lead)}</>}
        </>
      }
      updated={SERVICES_UPDATED}
      note={shown(`Service.setupProof`) ? say(`Service.setupProof`) : undefined}
      bylineLink
      hero={
        <FactList
          facts={[
            {
              id: `fee-me`,
              label: t.t(`Service.feeMeLabel`),
              value: say(page.fees.me),
              hint: pilot && say(pilot.hint),
            },
            {
              id: `fee-claude`,
              label: t.t(`Service.feeClaudeLabel`),
              value: say(page.fees.claude),
            },
            { id: `fee-host`, label: t.t(`Service.feeHostLabel`), value: say(page.fees.host) },
          ]}
        />
      }
      heroContact
      service={page.slug}
      from={`service-${page.slug}`}
      contact={{
        title: t.t(page.bandTitle, values),
        text: t.t(page.bandText, values),
        action: t.t(page.action),
      }}
      inShort={inShort}
      readNext={page.readNext.map(({ label, path }) => ({ label: t.t(label, values), path }))}
      sections={[
        {
          id: `costs`,
          title: t.t(`Service.costsTitle`),
          children: (
            <>
              <CostTable rows={page.costs} say={say} e2e="service-costs" />
              {page.totals.map((key) => <p key={key} class="text-pretty">{say(key)}</p>)}
              <p class="text-pretty">{say(`Service.costsWhyTeam`)}</p>
              <p class="text-pretty">{say(`Service.costsWhyServer`)}</p>
              <p class="text-sm text-muted text-pretty" data-e2e="service-sources">
                {say(`Service.costsSources`)}
              </p>
              <p class="font-medium text-pretty">{say(`Service.costsNothingOnTop`)}</p>
              {pilot && (
                <div
                  class="flex flex-col items-start gap-3 rounded-card border border-subtle bg-surface p-6"
                  data-e2e="service-pilot"
                >
                  <Badge text={t.t(pilot.badge)} />
                  <p class="text-pretty">{say(pilot.text)}</p>
                </div>
              )}
            </>
          ),
        },
        {
          id: `trust`,
          title: t.t(`Service.trustTitle`),
          children: [`Service.trust1`, `Service.trust2`, `Service.trust3`].filter(shown).map((
            key,
          ) => <p key={key} class="text-pretty">{say(key)}</p>),
        },
        {
          id: `yours`,
          title: t.t(`Service.yoursTitle`),
          children: (
            <Ticks
              items={[
                ...[`Service.yours1`, `Service.yours2`, `Service.yours3`, `Service.yours4`].map(
                  say,
                ),
                ...(page.yoursExtra ? [say(page.yoursExtra)] : []),
              ]}
            />
          ),
        },
        {
          id: `provide`,
          title: t.t(`Service.provideTitle`),
          children: <Ticks items={page.provide.map(say)} />,
        },
        {
          id: `steps`,
          title: t.t(`Service.stepsTitle`),
          children: (
            <Steps
              items={page.steps.map(({ title, text }) => ({ title: t.t(title), text: say(text) }))}
            />
          ),
        },
        {
          id: `result`,
          title: t.t(page.resultTitle),
          children: <Ticks items={page.result.map(say)} />,
        },
        {
          id: `limits`,
          title: t.t(`Service.limitsTitle`),
          children: (
            <ul class="flex list-disc flex-col gap-3 ps-6 marker:text-muted">
              {page.limits.filter(shown).map((key) => (
                <li key={key} class="text-pretty">{say(key)}</li>
              ))}
            </ul>
          ),
        },
        {
          id: `questions`,
          title: t.t(`Service.questionsTitle`),
          children: (
            <FaqList
              headingLevel={3}
              items={questions.map(({ question, answer }, index) => ({
                id: `question-${index + 1}`,
                question: t.t(question, values),
                answer: <p>{say(answer)}</p>,
              }))}
            />
          ),
        },
        {
          id: `other`,
          title: t.t(`Service.otherTitle`),
          children: (
            <>
              <div class="grid items-start gap-6 md:grid-cols-3" data-e2e="service-others">
                {others.map(({ slug, title, text }) => (
                  <FeatureCard
                    key={slug}
                    id={`other-${slug}`}
                    title={t.t(title, values)}
                    href={href(servicePath(slug))}
                    linkLabel={t.t(`Service.cardLink`)}
                  >
                    <p class="text-muted text-pretty">{say(text)}</p>
                  </FeatureCard>
                ))}
                <FeatureCard
                  id="other-developers"
                  title={t.t(`Service.cardSelf`)}
                  href={href(`/developers`)}
                  linkLabel={t.t(`Service.cardSelfLink`)}
                >
                  <p class="text-muted text-pretty">{say(`Service.cardSelfText`)}</p>
                </FeatureCard>
              </div>
              <a
                href={href(SERVICES_PARENT)}
                class="inline-flex min-h-11 items-center gap-1 self-start font-medium text-primary underline-offset-4 hover:underline"
                data-e2e="service-pricing"
              >
                {t.t(`Service.pricingLink`)}{" "}
                <IconArrowRight class="size-4 rtl:rotate-180" aria-hidden="true" />
              </a>
            </>
          ),
        },
      ]}
    />
  )
}
