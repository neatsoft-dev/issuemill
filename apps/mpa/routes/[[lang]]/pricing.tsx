// The pricing page: every offer with its price, what the client also pays others, who owns what,
// what happens on stopping, and the questions a business reader asks before writing. Every price
// and date comes from `services.ts`.
import type { JSX } from "preact"
import { Badge } from "@spy4x/preact-ui/badge"
import { PlanCard } from "@spy4x/preact-ui/billing"
import { Breadcrumbs } from "@spy4x/preact-ui/breadcrumbs"
import { FaqList } from "@spy4x/preact-ui/faq-list"
import { useFormat } from "@spy4x/preact-ui/format"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { faqPageJsonLd } from "@spy4x/platform/universal/seo"
import type { Formatters } from "@spy4x/time/format"
import type { Language } from "@domain/identity"
import { Band } from "../../components/band.tsx"
import { ContactBand } from "../../components/inner-page.tsx"
import { CostTable, Ticks, useServiceText } from "../../components/service-text.tsx"
import { contactPath, type ContactService } from "../../contact-path.ts"
import { localePath } from "../../languages.ts"
import {
  OTHERS_COSTS,
  PILOT_OPEN,
  SERVICE_PAGES,
  type ServiceOffer,
  servicePath,
  SERVICES_UPDATED,
  serviceValues,
} from "../../services.ts"
import { money } from "../../numbers.ts"
import {
  PERSON_JSON_LD,
  SITE_NAME,
  siteBreadcrumbsJsonLd,
  siteFormat,
  SiteFrame,
} from "../../site.tsx"
import { useSite } from "../../use-site.tsx"
import { define } from "../../utils.ts"
import { offerJsonLd } from "./services/[slug].tsx"
import { siteEnglishText } from "@ui/newsletter/site-text.ts"

/** Where the free offer sends a reader: the technical page for their developer. */
const DEVELOPERS_PATH = `/developers`

/** One card of "The offers": its words as catalog keys, its `Offer`, and the service it sells. */
interface PricingOffer {
  id: `free` | ContactService
  /** The service page and contact subject; the free offer has neither. */
  service?: ContactService
  name: string
  /** The price line, with `{price}` for the amount. */
  price: string
  fits: string
  /** A line under the price, such as the quote sentence of a "from" price. */
  note?: string
  offer: ServiceOffer
}

/** The four offers, cheapest first, none highlighted. */
export const PRICING_OFFERS: readonly PricingOffer[] = [
  {
    id: `free`,
    name: `Pricing.freeName`,
    price: `Pricing.freePrice`,
    fits: `Pricing.freeFits`,
    offer: { name: `Pricing.freeName`, cents: 0, kind: `fixed` },
  },
  {
    id: `setup`,
    service: `setup`,
    name: `Home.setupName`,
    price: `Home.setupPrice`,
    fits: `Service.cardSetupText`,
    offer: SERVICE_PAGES.setup.offer,
  },
  {
    id: `managed`,
    service: `managed`,
    name: `Home.managedName`,
    price: `Home.managedPrice`,
    fits: `Service.cardManagedText`,
    note: `Service.quoteAfterCall`,
    offer: SERVICE_PAGES.managed.offer,
  },
  {
    id: `team-workflow`,
    service: `team-workflow`,
    name: `Home.teamName`,
    price: `Home.teamPrice`,
    fits: `Service.cardTeamText`,
    note: `Service.quoteAfterCall`,
    offer: SERVICE_PAGES[`team-workflow`].offer,
  },
]

/** The questions, each answered in plain text so the page and its `FAQPage` say the same. */
const QUESTIONS = [
  { id: `why-anthropic`, question: `Pricing.q1`, answer: `Pricing.a1` },
  { id: `free-first`, question: `Pricing.q2`, answer: `Pricing.a2` },
  { id: `setup-includes`, question: `Pricing.q3`, answer: `Pricing.a3`, link: `setup` as const },
  { id: `from-price`, question: `Pricing.q4`, answer: `Service.quoteAfterCall` },
  { id: `cloud`, question: `Pricing.q5`, answer: `Pricing.a5` },
] as const

function questionItems(t: Translator<string>) {
  return QUESTIONS.map(({ id, question, answer }) => ({
    id,
    question: t.t(question),
    answerText: t.t(answer),
  }))
}

/** The page's title and description in the language of `t`, its prices written by `format`. */
export function pricingHead(
  t: Translator<string>,
  format: Formatters,
): { title: string; description: string } {
  return {
    title: t.t(`Pricing.title`, { site: SITE_NAME }),
    description: t.t(`Pricing.description`, serviceValues(format)),
  }
}

/** The page's head in English, for the page list. */
export const PRICING_HEAD = pricingHead(siteEnglishText(), siteFormat(`en`))

/**
 * The page's structured data: the page, its trail, the owner, the offers as an `OfferCatalog`
 * (the pilot's only while `pilotOpen`) and the questions.
 */
export function pricingJsonLd(
  t: Translator<string>,
  origin: string,
  language: Language,
  pilotOpen: boolean,
): unknown[] {
  const url = `${origin}${localePath(language, `/pricing`)}`
  const pilot = SERVICE_PAGES.setup.pilot
  const offers = PRICING_OFFERS.flatMap(({ service, offer }) => {
    const at = `${origin}${localePath(language, service ? servicePath(service) : DEVELOPERS_PATH)}`
    const own = offerJsonLd(t, offer, at)
    return service === `setup` && pilotOpen && pilot
      ? [own, offerJsonLd(t, pilot.offer, at)]
      : [own]
  })
  return [
    {
      "@type": `WebPage`,
      "@id": `${url}#webpage`,
      url,
      ...pricingHead(t, siteFormat(language)),
      inLanguage: language,
      dateModified: SERVICES_UPDATED,
      isPartOf: { "@id": `${origin}/#website` },
      mainEntity: { "@id": `${url}#offers` },
    },
    {
      "@type": `OfferCatalog`,
      "@id": `${url}#offers`,
      name: t.t(`Pricing.offersTitle`),
      url,
      provider: { "@id": PERSON_JSON_LD[`@id`] },
      itemListElement: offers,
    },
    PERSON_JSON_LD,
    faqPageJsonLd(questionItems(t)),
    siteBreadcrumbsJsonLd(origin, `/pricing`, t.t(`Pricing.crumb`), language),
  ]
}

const LINK = `inline-flex min-h-11 items-center gap-1 font-medium text-primary hover:underline`

/** The four offers as plan cards: who each fits, its price and its two ways on. */
function Offers({ pilotOpen }: { pilotOpen: boolean }): JSX.Element {
  const { t, href } = useSite()
  const format = useFormat()
  const values = serviceValues(format)
  return (
    <Band id="offers" labelledBy="offers-title">
      <div class="flex flex-col gap-8">
        <h2 id="offers-title" class="text-2xl font-semibold tracking-tight text-balance">
          {t.t(`Pricing.offersTitle`)}
        </h2>
        <div class="grid gap-6 md:grid-cols-2 xl:grid-cols-4" data-e2e="pricing-offers">
          {PRICING_OFFERS.map(({ id, service, name, price, fits, note, offer }) => {
            const pilot = pilotOpen && service === `setup`
            return (
              <PlanCard
                key={id}
                subgrid
                headingLevel={3}
                planName={t.t(name)}
                description={t.t(fits)}
                price={t.t(price, { price: money(format, offer.cents) })}
                priceNote={note && t.t(note)}
                action={service
                  ? {
                    href: href(contactPath(service)),
                    variant: `primary`,
                    children: t.t(`Home.ask`),
                    "aria-label": t.t(`Home.askAbout`, { offer: t.t(name) }),
                    ...{
                      "data-umami-event": `contact`,
                      "data-umami-event-service": service,
                      "data-umami-event-from": `pricing-offers`,
                      "data-e2e": `pricing-offer-${id}`,
                    },
                  }
                  : {
                    href: href(DEVELOPERS_PATH),
                    children: t.t(`Home.developers`),
                    ...{
                      "data-umami-event": `developers`,
                      "data-umami-event-from": `pricing-offers`,
                      "data-e2e": `pricing-offer-${id}`,
                    },
                  }}
                notes={service && (
                  <>
                    {pilot && (
                      <p class="flex flex-col items-start gap-2 pb-2" data-e2e="pricing-pilot">
                        <Badge text={t.t(`Service.pilotBadge`)} />
                        <span class="text-pretty">{t.t(`Pricing.pilot`, values)}</span>
                      </p>
                    )}
                    <p>
                      <a
                        href={href(servicePath(service))}
                        class={LINK}
                        aria-label={t.t(`Pricing.includedAbout`, { offer: t.t(name) })}
                        data-e2e={`pricing-included-${id}`}
                      >
                        {t.t(`Pricing.included`)}
                        <span aria-hidden="true" class="rtl:-scale-x-100">→</span>
                      </a>
                    </p>
                  </>
                )}
              />
            )
          })}
        </div>
      </div>
    </Band>
  )
}

/** What the client pays Anthropic and the host, with the sources and the day they were read. */
function Costs(): JSX.Element {
  const { t } = useSite()
  const { say } = useServiceText()
  return (
    <Band id="costs" labelledBy="costs-title" tone="alt">
      <div class="flex max-w-4xl flex-col gap-6">
        <h2 id="costs-title" class="text-2xl font-semibold tracking-tight text-balance">
          {t.t(`Pricing.costsTitle`)}
        </h2>
        <CostTable rows={OTHERS_COSTS} say={say} e2e="pricing-costs" />
        <p class="text-pretty">{say(`Service.costsWhyTeam`)}</p>
        <p class="text-pretty">{say(`Service.costsWhyServer`)}</p>
        <p class="font-medium text-pretty">{say(`Service.costsNothingOnTop`)}</p>
        <p class="text-sm text-muted text-pretty" data-e2e="pricing-sources">
          {say(`Service.costsSources`)}
        </p>
      </div>
    </Band>
  )
}

/** Who owns what, and what happens when either side stops: two short lists side by side. */
function Yours(): JSX.Element {
  const { t } = useSite()
  const { say } = useServiceText()
  const part = (id: string, title: string, items: readonly string[]) => (
    <section id={id} aria-labelledby={`${id}-title`} class="flex scroll-mt-16 flex-col gap-4">
      <h2 id={`${id}-title`} class="text-2xl font-semibold tracking-tight text-balance">
        {t.t(title)}
      </h2>
      <Ticks items={items.map(say)} />
    </section>
  )
  return (
    <Band>
      <div class="grid gap-12 lg:grid-cols-2">
        {part(`yours`, `Pricing.yoursTitle`, [
          `Service.yours1`,
          `Service.yours2`,
          `Service.yours3`,
        ])}
        {part(`stop`, `Pricing.stopTitle`, [`Pricing.stop1`, `Pricing.stop2`])}
      </div>
    </Band>
  )
}

/** Five questions, as native disclosures; the setup's answer links its page. */
function Questions(): JSX.Element {
  const { t, href } = useSite()
  const texts = questionItems(t)
  return (
    <Band id="questions" labelledBy="questions-title" tone="alt" width="3xl">
      <div class="flex flex-col gap-8">
        <h2 id="questions-title" class="text-2xl font-semibold tracking-tight text-balance">
          {t.t(`Service.questionsTitle`)}
        </h2>
        <FaqList
          headingLevel={3}
          items={QUESTIONS.map((item, index) => ({
            id: item.id,
            question: texts[index].question,
            answer: (
              <>
                <p>{texts[index].answerText}</p>
                {`link` in item && (
                  <p>
                    <a href={href(servicePath(item.link))} class={LINK}>
                      {t.t(`Pricing.setupPage`)}
                      <span aria-hidden="true" class="rtl:-scale-x-100">→</span>
                    </a>
                  </p>
                )}
              </>
            ),
          }))}
        />
      </div>
    </Band>
  )
}

/**
 * The pricing page, with the pilot price only while `pilotOpen`: a parameter so a test can render
 * it closed. Each offer asks about itself; "Write to me" is in the header and the closing band.
 */
export function pricingPage(pilotOpen: boolean) {
  return define.page(function Pricing({ state }) {
    const { t, href, language } = useSite()
    return (
      <SiteFrame
        state={state}
        path="/pricing"
        head={{
          ...pricingHead(t, siteFormat(language)),
          og: `pricing`,
          jsonLd: pricingJsonLd(t, state.webAppOrigin, language, pilotOpen),
        }}
      >
        <div class="site-glow border-b border-subtle">
          <header class="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-12 sm:px-6 lg:px-8 lg:pt-16 lg:pb-8">
            <Breadcrumbs
              items={[{ label: SITE_NAME, href: href(`/`) }, { label: t.t(`Pricing.crumb`) }]}
            />
            <h1 class="max-w-3xl text-3xl font-semibold tracking-tight text-balance lg:text-5xl">
              {t.t(`Pricing.h1`)}
            </h1>
            <p class="max-w-2xl text-lg text-pretty lg:text-xl">{t.t(`Pricing.lead`)}</p>
          </header>
        </div>
        <Offers pilotOpen={pilotOpen} />
        <Costs />
        <Yours />
        <Questions />
        <ContactBand
          from="pricing"
          words={{
            title: t.t(`Pricing.closeTitle`),
            text: t.t(`Pricing.closeText`),
            action: t.t(`SiteNav.contact`),
          }}
        />
      </SiteFrame>
    )
  })
}

export default pricingPage(PILOT_OPEN)
