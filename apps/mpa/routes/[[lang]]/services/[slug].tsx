// A service page exists in every language the site serves: its words are keys of the `site`
// catalog and its prices are values, both named in `services.ts`.
import type { ComponentChildren, JSX } from "preact"
import type { Language } from "@domain/identity"
import type { Translator } from "@spy4x/platform/universal/i18n"
import type { Formatters } from "@spy4x/time/format"
import { HttpError } from "@spy4x/preact-server"
import { IconArrowRight, IconCheck } from "@spy4x/preact-icons"
import { Badge } from "@spy4x/preact-ui/badge"
import { FactList } from "@spy4x/preact-ui/fact-list"
import { FaqList } from "@spy4x/preact-ui/faq-list"
import { FeatureCard } from "@spy4x/preact-ui/feature-card"
import { useFormat } from "@spy4x/preact-ui/format"
import { Steps } from "@spy4x/preact-ui/steps"
import { InnerPage, innerPageJsonLd } from "../../../components/inner-page.tsx"
import { GLOSSARY_TERMS, glossaryPath, type GlossaryTermId } from "../../../glossary.ts"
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
  THIRD_PARTY,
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
function offerJsonLd(t: Translator<string>, offer: ServiceOffer, url: string): unknown {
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

const LINK = `font-medium text-primary underline underline-offset-4`

/** A list whose items may hold links, each marked with a tick. */
function Ticks({ items }: { items: readonly ComponentChildren[] }): JSX.Element {
  return (
    <ul class="flex flex-col gap-3">
      {items.map((item, index) => (
        <li key={index} class="flex items-start gap-2">
          <IconCheck class="mt-1 size-4 shrink-0 text-primary" aria-hidden="true" />
          <span class="text-pretty">{item}</span>
        </li>
      ))}
    </ul>
  )
}

/**
 * One service's page, in the order a buyer's doubts come up: the cost, why trust one person, what
 * if either side stops, what the client provides, the steps, the result, the limits, questions,
 * and the other services, then the page's own closing band.
 */
function ServiceBody(
  { page, pilotOpen }: { page: ServicePage; pilotOpen: boolean },
): JSX.Element {
  const { t, href, rich } = useSite()
  const values = { ...serviceValues(useFormat()), site: SITE_NAME }
  const term = (id: GlossaryTermId) => (text: string) => (
    <a href={href(glossaryPath(id))} class={LINK}>{text}</a>
  )
  const out = (url: string) => (text: string) => (
    <a href={url} class={LINK} rel="noopener">{text}</a>
  )
  // Every glossary term is a tag of its own id, so a string links a term's first use by its anchor.
  const tags = {
    ...Object.fromEntries(GLOSSARY_TERMS.map(({ id }) => [id, term(id as GlossaryTermId)])),
    strong: (text: string) => <strong class="font-semibold">{text}</strong>,
    managed: (text: string) => <a href={href(servicePath(`managed`))} class={LINK}>{text}</a>,
    "claude-pricing": out(THIRD_PARTY.claude.source),
    "claude-terms": out(THIRD_PARTY.claude.terms),
    "server-pricing": out(THIRD_PARTY.server.source),
  }
  const say = (key: string) => rich(key, tags, values)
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
      note={page.note && shown(page.note) ? say(page.note) : undefined}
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
              <CostTable page={page} say={say} />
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

/**
 * Everything the client pays, in a real table: what, to whom and how much. On a phone "to whom"
 * moves under "what", so two columns stay readable at 390 px.
 */
function CostTable(
  { page, say }: { page: ServicePage; say: (key: string) => JSX.Element },
): JSX.Element {
  const { t } = useSite()
  const cell = `px-4 py-3 align-top text-start`
  return (
    <div class="overflow-x-auto rounded-card border border-subtle" data-e2e="service-costs">
      <table class="w-full text-sm">
        <caption class="sr-only">{t.t(`Service.costsCaption`)}</caption>
        <thead class="bg-canvas">
          <tr>
            <th scope="col" class={`${cell} font-medium`}>{t.t(`Service.costsWhat`)}</th>
            <th scope="col" class={`${cell} hidden font-medium sm:table-cell`}>
              {t.t(`Service.costsWho`)}
            </th>
            <th scope="col" class={`${cell} font-medium`}>{t.t(`Service.costsAmount`)}</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-subtle bg-surface">
          {page.costs.map(({ what, who, amount }) => (
            <tr key={what}>
              <th scope="row" class={`${cell} w-1/3 font-medium`}>
                {say(what)}
                <span class="mt-1 block font-normal text-muted sm:hidden">{say(who)}</span>
              </th>
              <td class={`${cell} hidden text-muted sm:table-cell`}>{say(who)}</td>
              <td class={`${cell} text-pretty`}>{say(amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
