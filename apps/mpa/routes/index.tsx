import type { JSX } from "preact"
import type { PublicContactLink } from "@domain/contact-links"
import { Button } from "@spy4x/preact-ui/button"
import { FaqList } from "@spy4x/preact-ui/faq-list"
import { FeatureCard } from "@spy4x/preact-ui/feature-card"
import { PlanCard } from "@spy4x/preact-ui/billing"
import { Steps } from "@spy4x/preact-ui/steps"
import { WindowFrame } from "@spy4x/preact-ui/window-frame"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { formatMoney } from "@spy4x/platform/universal/money"
import { useFormat } from "@spy4x/preact-ui/format"
import type { Formatters } from "@spy4x/time/format"
import { faqPageJsonLd } from "@spy4x/platform/universal/seo"
import type { Language } from "@domain/identity"
import { siteEnglishText } from "@ui/site-text.ts"
import { Band } from "../components/band.tsx"
import WatchButton, { WATCH_ID } from "../islands/watch-button.tsx"
import { Shot } from "../components/shot.tsx"
import { postAddress } from "../blog.ts"
import { CONTACT_PATH, contactPath, type ContactService } from "../contact-path.ts"
import { organizationId, organizationJsonLd } from "../contact-links.ts"
import { DEMO_VIDEO } from "../demo-video.ts"
import { SITE_LANGUAGES } from "../languages.ts"
import { ltrAmount, websiteNumber, type WebsiteNumbers, websiteNumbers } from "../numbers.ts"
import { PILOT_OPEN, PRICES } from "../services.ts"
import {
  PERSON_JSON_LD,
  SITE_NAME,
  SiteFrame,
  type SitePageHead,
  softwareId,
  softwareJsonLd,
} from "../site.tsx"
import { useSite } from "../use-site.tsx"
import { define } from "../utils.ts"

/** The demo video as `demo-video.ts` describes it; the home page draws a player only with one. */
export type HomeVideo = typeof DEMO_VIDEO

/** The currency every offer is priced in. */
const CURRENCY = `USD`

/**
 * The post that says how the numbers were counted. It is in English only, so every language links to
 * its own address (another language's address answers 301). A translated post means changing this
 * and the "in English" words.
 */
const COUNTING_ADDRESS = postAddress({
  language: `en`,
  slug: `claude-code-cost-per-merged-pull-request`,
})
/** Where the numbers block links: the section of that post on the home page's numbers. */
export const COUNTING_POST = `${COUNTING_ADDRESS}#how-do-i-count-the-numbers-on-the-home-page`

/** One way to work with Anton: its card's words, its price in cents and its contact link. */
interface Offer {
  service: ContactService
  name: string
  /** The price line, with `{price}` for the formatted amount. */
  priceLine: string
  /** The price in cents: the card's figure and the JSON-LD's, from one number. */
  amount: number
  /** The price is a floor ("from"), not a fixed figure. */
  from: boolean
  /** Billed each month, not once. */
  monthly: boolean
  text: string
}

/** The three offers, in price order with none highlighted, so the page pushes none of them. */
export const HOME_OFFERS: readonly Offer[] = [
  {
    service: `setup`,
    name: `Home.setupName`,
    priceLine: `Home.setupPrice`,
    amount: PRICES.setup,
    from: false,
    monthly: false,
    text: `Home.setupText`,
  },
  {
    service: `managed`,
    name: `Home.managedName`,
    priceLine: `Home.managedPrice`,
    amount: PRICES.managedFrom,
    from: true,
    monthly: true,
    text: `Home.managedText`,
  },
  {
    service: `team-workflow`,
    name: `Home.teamName`,
    priceLine: `Home.teamPrice`,
    amount: PRICES.teamFrom,
    from: true,
    monthly: false,
    text: `Home.teamText`,
  },
]

/** `cents` as whole dollars in the page's language, such as `$1,500`. */
function price(cents: number, language: string): string {
  return ltrAmount(
    formatMoney(cents, CURRENCY, language, { trailingZeroDisplay: `stripIfInteger` }),
  )
}

/** An engine day, `YYYY-MM-DD`, as a `Date` at midnight UTC. */
function day(text: string): Date {
  return new Date(`${text}T00:00:00Z`)
}

/**
 * The days from `from` to `to` through the site's one date formatter, such as
 * "6 November 2026 – 1 December 2026". The formatter has no range, so both dates carry the year.
 */
function period(format: Formatters, from: string, to: string, length: `long` | `medium`): string {
  return `${format.date(day(from), length)} – ${format.date(day(to), length)}`
}

/**
 * What the page shows from `numbers.json`, each piece only when the file has every value it needs,
 * dates included. `runs.done` and `runs.parked` are never read: a parked run may have handed its
 * change on, so the two do not split finished from unfinished.
 */
function homeNumbers(numbers: WebsiteNumbers) {
  const at = (pick: (n: WebsiteNumbers) => number | undefined) => websiteNumber(pick, numbers)
  const runs = at((n) => n.runs?.total)
  const projects = at((n) => n.projects)
  const merged = at((n) => n.mergedPrs?.total)
  const passes = at((n) => n.mergedPrs?.firstRoundPasses)
  const reviewed = at((n) => n.mergedPrs?.reviewed)
  const cost = at((n) => n.costPerMergedPr?.medianCents)
  const waiting = at((n) => n.runs?.waiting)
  const blocked = at((n) => n.runs?.blocked)
  const failed = at((n) => n.runs?.failed)
  return {
    period: numbers.period,
    runs: runs && projects ? { runs: runs.value, projects: projects.value } : undefined,
    merged: merged?.value,
    firstRound: passes && reviewed ? { passes: passes.value, reviewed: reviewed.value } : undefined,
    costCents: cost?.value,
    outcomes: waiting && blocked && failed
      ? { waiting: waiting.value, blocked: blocked.value, failed: failed.value }
      : undefined,
  }
}

/** The home page's title and description in the language of `t`. */
export function homeHead(t: Translator<string>): { title: string; description: string } {
  const [setup, managed] = HOME_OFFERS
  return {
    title: t.t(`Home.title`, { site: SITE_NAME }),
    description: t.t(`Home.description`, {
      setup: price(setup.amount, t.language),
      managed: price(managed.amount, t.language),
    }),
  }
}

/** The day the home page's content last changed: the sitemap's `lastmod`. Change it with it. */
export const HOME_UPDATED = `2026-12-22`

/** The home page's head in English, for the page list. */
export const HOME_HEAD = homeHead(siteEnglishText())

/** The four steps of "How it works", each a title and a line. */
const STEPS = [
  { title: `Home.step1Title`, text: `Home.step1Text` },
  { title: `Home.step2Title`, text: `Home.step2Text` },
  { title: `Home.step3Title`, text: `Home.step3Text` },
  { title: `Home.step4Title`, text: `Home.step4Text` },
] as const

/** The three cards of "What keeps it safe"; the first is the page's central proof. */
const SAFETY = [
  { id: `safe-asks`, title: `Home.safe1Title`, text: `Home.safe1Text` },
  { id: `safe-limit`, title: `Home.safe2Title`, text: `Home.safe2Text` },
  { id: `safe-yours`, title: `Home.safe3Title`, text: `Home.safe3Text` },
] as const

/** Anton's past products, with facts from his own record only. */
const PRODUCTS = [
  { name: `FoodRazor`, text: `Home.foodrazor` },
  { name: `Corecircle`, text: `Home.corecircle` },
  { name: `SmartLite`, text: `Home.smartlite` },
] as const

/**
 * Two Upwork reviews of Anton's past client work, word for word. They stay in English in every
 * language, since a translated quote is no longer what the client wrote; only the label is
 * translated. They are never framed as reviews of the product.
 */
export const HOME_REVIEWS = [
  { client: `GoPingu`, quote: `looks after our money like it is his own` },
  {
    client: `Connectful`,
    quote:
      `tell me when something was needed to be done differently from how I wanted it to be done`,
  },
] as const

/** The five questions, each in the reader's words. */
const FAQ = [
  { id: `faq-technical`, question: `Home.faq1Question`, answer: `Home.faq1Answer` },
  { id: `faq-anthropic`, question: `Home.faq2Question`, answer: `Home.faq2Answer` },
  { id: `faq-code`, question: `Home.faq3Question`, answer: `Home.faq3Answer` },
  { id: `faq-stop`, question: `Home.faq4Question`, answer: `Home.faq4Answer` },
  { id: `faq-one-person`, question: `Home.faq5Question`, answer: `Home.faq5Answer` },
] as const

function faqItems(t: Translator<string>) {
  return FAQ.map(({ id, question, answer }) => ({
    id,
    question: t.t(question),
    answerText: t.t(answer),
  }))
}

/**
 * The service Anton sells as a `ProfessionalService`, with him as its provider and the three
 * offers as its `OfferCatalog`, priced as the cards are. While `pilotOpen`, the setup's pilot
 * price follows it as an offer of its own, as on the pricing page.
 */
function serviceJsonLd(t: Translator<string>, origin: string, pilotOpen: boolean): unknown {
  const offerJsonLd = (offer: Offer) => ({
    "@type": `Offer`,
    name: t.t(offer.name),
    description: t.t(offer.text),
    url: `${origin}${contactPath(offer.service)}`,
    price: offer.amount / 100,
    priceCurrency: CURRENCY,
    ...(offer.from || offer.monthly
      ? {
        priceSpecification: {
          "@type": offer.monthly ? `UnitPriceSpecification` : `PriceSpecification`,
          ...(offer.from ? { minPrice: offer.amount / 100 } : { price: offer.amount / 100 }),
          priceCurrency: CURRENCY,
          ...(offer.monthly ? { unitText: `MONTH` } : {}),
        },
      }
      : {}),
  })
  return {
    "@type": `ProfessionalService`,
    "@id": `${origin}/#service`,
    name: SITE_NAME,
    url: `${origin}/`,
    description: t.t(`Home.lead`),
    areaServed: `Worldwide`,
    provider: PERSON_JSON_LD,
    hasOfferCatalog: {
      "@type": `OfferCatalog`,
      name: t.t(`Home.offersTitle`),
      itemListElement: HOME_OFFERS.flatMap((offer) =>
        pilotOpen && offer.service === `setup`
          ? [
            offerJsonLd(offer),
            offerJsonLd({ ...offer, name: `Service.pilotOffer`, amount: PRICES.pilot }),
          ]
          : [offerJsonLd(offer)]
      ),
    },
  }
}

/** The demo video as a `VideoObject`, named by the home page's headline. */
function videoJsonLd(
  t: Translator<string>,
  origin: string,
  language: Language,
  video: HomeVideo,
): unknown {
  return {
    "@type": `VideoObject`,
    "@id": `${origin}/#video`,
    name: t.t(`Home.h1`),
    description: t.t(`Home.lead`),
    inLanguage: language,
    thumbnailUrl: `${origin}${video.poster}`,
    contentUrl: `${origin}${video.mp4}`,
    uploadDate: video.uploadDate,
    duration: `PT${video.seconds}S`,
    width: video.width,
    height: video.height,
    transcript: video.transcript.join(` `),
    about: { "@id": softwareId(origin) },
  }
}

/**
 * The page's structured data: the site, the software, the service with its offers, the video
 * when there is one, the questions, and the organization with its contact links once there are any.
 */
function homeJsonLd(
  t: Translator<string>,
  origin: string,
  language: Language,
  contactLinks: readonly PublicContactLink[],
  video: HomeVideo | undefined,
  pilotOpen: boolean,
): unknown[] {
  const organization = organizationJsonLd(origin, contactLinks)
  return [
    {
      "@type": `WebSite`,
      "@id": `${origin}/#website`,
      name: SITE_NAME,
      url: `${origin}/`,
      inLanguage: SITE_LANGUAGES,
      ...(organization ? { publisher: { "@id": organizationId(origin) } } : {}),
      about: { "@id": softwareId(origin) },
    },
    softwareJsonLd(origin, t.t(`Home.lead`)),
    serviceJsonLd(t, origin, pilotOpen),
    ...(video ? [videoJsonLd(t, origin, language, video)] : []),
    faqPageJsonLd(faqItems(t)),
    ...(organization ? [organization] : []),
  ]
}

/** The quiet link for a reader who has a developer; `from` names its place in the click's event. */
function DevelopersLink({ from }: { from: string }): JSX.Element {
  const { t, href } = useSite()
  return (
    <a
      href={href(`/developers`)}
      class="inline-flex min-h-11 items-center rounded-control text-sm font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400"
      data-umami-event="developers"
      data-umami-event-from={from}
      data-e2e={`${from}-developers`}
    >
      {t.t(`Home.developers`)} <span aria-hidden="true" class="ms-1 rtl:-scale-x-100">→</span>
    </a>
  )
}

/**
 * The demo video in a plain frame: the native player, started only by a press on it or on "Watch
 * how it works" (`WatchButton`). It loads nothing but the poster before a press. Its size is fixed,
 * so nothing moves when the poster arrives.
 *
 * The link's target is a wrapper outside the frame: the frame clips its content, which would clip
 * the scroll margin too. The sticky header is 69 px tall from `lg`, more than the largest scroll
 * step (64 px), so the wrapper starts 16 px above the frame (`pt-4`, undone by `-mt-4`) and the
 * frame lands 80 px from the top.
 */
function HeroVideo({ video }: { video: HomeVideo }): JSX.Element {
  const { t } = useSite()
  return (
    <div id={WATCH_ID} class="-mt-4 scroll-mt-16 pt-4">
      <WindowFrame variant="plain">
        <video
          controls
          preload="none"
          playsInline
          poster={video.poster}
          width={video.width}
          height={video.height}
          class="block h-auto w-full bg-canvas focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-400"
          aria-label={t.t(`Home.videoLabel`, { site: SITE_NAME, seconds: video.seconds })}
          data-e2e="home-video"
        >
          <source src={video.webm} type={`video/webm; codecs="vp9, opus"`} />
          <source src={video.mp4} type="video/mp4" />
          <a href={video.mp4}>{t.t(`Home.videoDownload`, { size: video.mp4Size })}</a>
        </video>
      </WindowFrame>
    </div>
  )
}

/**
 * The first screen: what is sold and by whom, "Write to me", the way to the video when there is
 * one, the person behind it and the quiet link for developers. Words take 5/12 and the media 7/12
 * from `lg`; on a phone they stack, words first.
 */
function Hero(
  { video, numbers }: { video: HomeVideo | undefined; numbers: HomeNumbers },
): JSX.Element {
  const { t, href, rich } = useSite()
  const format = useFormat()
  const { runs, period: days } = numbers
  // `overflow-clip`, unlike `overflow-hidden`, makes no scroll container, so the jump to the video
  // keeps its scroll margin.
  return (
    <section id="hero" aria-labelledby="hero-title" class="relative overflow-clip">
      <div aria-hidden="true" class="site-grid pointer-events-none absolute inset-0" />
      <div class="site-glow relative">
        <div class="mx-auto grid w-full max-w-6xl items-start gap-12 px-4 pb-12 pt-12 sm:px-6 lg:grid-cols-12 lg:px-8 lg:pt-16">
          <div class="flex flex-col items-start gap-6 lg:col-span-5">
            <h1
              id="hero-title"
              class="text-4xl font-semibold tracking-tight text-balance sm:text-5xl"
            >
              {t.t(`Home.h1`)}
            </h1>
            <p class="text-lg text-muted text-pretty">{t.t(`Home.lead`)}</p>
            <div class="flex w-full flex-col gap-3 sm:w-auto sm:flex-row sm:flex-wrap">
              <Button
                href={href(CONTACT_PATH)}
                size="lg"
                data-e2e="home-contact"
                data-umami-event="contact"
                data-umami-event-from="home-hero"
              >
                {t.t(`SiteNav.contact`)}
              </Button>
              {video && <WatchButton label={t.t(`Home.watch`)} />}
            </div>
            <div class="flex flex-col gap-1">
              <p class="text-sm text-muted text-pretty" data-e2e="home-person">
                {rich(`Home.person`, {
                  about: (text) => (
                    <a href={href(`/about`)} class="font-medium text-primary underline">{text}</a>
                  ),
                })}
              </p>
              <DevelopersLink from="home-hero" />
            </div>
            {runs && days && (
              <p class="text-sm text-muted text-pretty" data-e2e="home-proof">
                {t.t(`Home.proof`, {
                  count: runs.runs,
                  projects: runs.projects,
                  period: period(format, days.from, days.to, `medium`),
                })} ·{" "}
                <a href="#numbers" class="whitespace-nowrap font-medium text-primary underline">
                  {t.t(`Home.proofLink`)}
                </a>
              </p>
            )}
          </div>
          <div class="min-w-0 lg:col-span-7">
            {video ? <HeroVideo video={video} /> : (
              <WindowFrame variant="plain">
                <Shot
                  screen="now"
                  alt={t.t(`Home.shotAlt`, { site: SITE_NAME })}
                  sizes="(min-width: 1152px) 620px, calc(100vw - 2rem)"
                />
              </WindowFrame>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}

/** Four plain steps from a request to finished work, then the panel where each task is followed. */
function HowItWorks(): JSX.Element {
  const { t } = useSite()
  return (
    <Band id="how" labelledBy="how-title">
      <div class="flex flex-col gap-8">
        <h2 id="how-title" class="text-2xl font-semibold tracking-tight text-balance">
          {t.t(`Home.howTitle`)}
        </h2>
        <Steps
          orientation="horizontal"
          items={STEPS.map((step) => ({ title: t.t(step.title), text: t.t(step.text) }))}
        />
        <WindowFrame variant="plain" caption={t.t(`Home.shotCaption`)}>
          <Shot
            screen="now"
            alt={t.t(`Home.shotAlt`, { site: SITE_NAME })}
            sizes="(min-width: 1152px) 1088px, calc(100vw - 2rem)"
            e2e="home-how-shot"
          />
        </WindowFrame>
      </div>
    </Band>
  )
}

/** What keeps the agents in bounds: three cards, "It stops and asks" first. */
function Safety(): JSX.Element {
  const { t } = useSite()
  return (
    <Band id="safe" labelledBy="safe-title" tone="alt">
      <div class="flex flex-col gap-8">
        <h2 id="safe-title" class="text-2xl font-semibold tracking-tight text-balance">
          {t.t(`Home.safeTitle`)}
        </h2>
        <div class="grid items-start gap-6 lg:grid-cols-3">
          {SAFETY.map((card) => (
            <FeatureCard key={card.id} id={card.id} title={t.t(card.title)} headingLevel={3}>
              <p class="text-pretty">{t.t(card.text)}</p>
            </FeatureCard>
          ))}
        </div>
      </div>
    </Band>
  )
}

type HomeNumbers = ReturnType<typeof homeNumbers>

/**
 * One figure: its value large, its label under it; the label comes first for a screen reader. The
 * reversed column packs to its top (`justify-end`), so every value in a row sits on one line even
 * when one label runs longer.
 */
function Tile({ value, label, note }: { value: string; label: string; note?: string }) {
  return (
    <div class="flex flex-col-reverse justify-end gap-1" data-e2e="home-tile">
      <dt class="text-muted text-pretty">
        {label}
        {note && <span class="mt-1 block text-sm">{note}</span>}
      </dt>
      <dd class="text-3xl font-semibold tabular-nums tracking-tight">{value}</dd>
    </div>
  )
}

/**
 * Anton's own use of the coordinator, dated: four figures and the runs that did not end in a merge,
 * every value from `numbers.json`. Draws nothing when the file has no period or no figure.
 * `linked` says the post on the counting is live, without which it draws no link to it.
 */
function Numbers(
  { numbers, linked }: { numbers: HomeNumbers; linked: boolean },
): JSX.Element | null {
  const { t, language } = useSite()
  const format = useFormat()
  const { period: days, runs, merged, firstRound, costCents, outcomes } = numbers
  const count = (value: number) => new Intl.NumberFormat(language).format(value)
  if (!days || (!runs && merged === undefined && !firstRound && costCents === undefined)) {
    return null
  }
  return (
    <Band id="numbers" labelledBy="numbers-title">
      <div class="flex flex-col gap-8">
        <h2 id="numbers-title" class="text-2xl font-semibold tracking-tight text-balance">
          {t.t(`Home.numbersTitle`, { period: period(format, days.from, days.to, `long`) })}
        </h2>
        <dl class="grid gap-6 sm:grid-cols-2 lg:grid-cols-4" data-e2e="home-numbers">
          {runs && (
            <Tile
              value={count(runs.runs)}
              label={t.t(`Home.numbersRuns`, { count: runs.runs, projects: runs.projects })}
            />
          )}
          {merged !== undefined && (
            <Tile value={count(merged)} label={t.t(`Home.numbersMerged`, { count: merged })} />
          )}
          {firstRound && (
            <Tile
              value={t.t(`Home.numbersFirstRoundValue`, firstRound)}
              label={t.t(`Home.numbersFirstRound`)}
            />
          )}
          {costCents !== undefined && (
            <Tile
              value={ltrAmount(formatMoney(costCents, CURRENCY, language))}
              label={t.t(`Home.numbersCost`)}
              note={t.t(`Home.numbersCostNote`)}
            />
          )}
        </dl>
        {(outcomes || linked) && (
          <p class="max-w-3xl text-muted text-pretty" data-e2e="home-outcomes">
            {outcomes && t.t(`Home.numbersOutcomes`, outcomes)} {linked && (
              <a
                class="inline-block font-medium text-primary underline"
                href={COUNTING_POST}
                hreflang="en"
              >
                {t.t(`Home.numbersLink`)}
              </a>
            )}
          </p>
        )}
      </div>
    </Band>
  )
}

/** The person who answers for the result: two sentences, three past products, two reviews. */
function WhoRunsIt(): JSX.Element {
  const { t, rich } = useSite()
  return (
    <Band id="who" labelledBy="who-title" tone="alt">
      <div class="grid gap-8 lg:grid-cols-2">
        <div class="flex flex-col gap-4">
          <h2 id="who-title" class="text-2xl font-semibold tracking-tight text-balance">
            {t.t(`Home.whoTitle`)}
          </h2>
          <p class="text-lg text-muted text-pretty">{t.t(`Home.whoLead`)}</p>
        </div>
        <div class="flex flex-col gap-8">
          <ul role="list" class="flex flex-col gap-4" data-e2e="home-products">
            {PRODUCTS.map((product) => (
              <li key={product.name} class="flex flex-col gap-1">
                <span class="font-semibold">{product.name}</span>
                <span class="text-muted text-pretty">{t.t(product.text)}</span>
              </li>
            ))}
          </ul>
          <div class="flex flex-col gap-6" data-e2e="home-reviews">
            {HOME_REVIEWS.map((review) => (
              <figure key={review.client} class="flex flex-col gap-2 border-s-2 border-strong ps-4">
                <blockquote class="text-pretty">
                  <p>
                    {rich(`Home.reviewQuote`, {
                      quote: (text) => <span lang="en">{text}</span>,
                    }, { quote: review.quote })}
                  </p>
                </blockquote>
                <figcaption class="text-sm text-muted">
                  {t.t(`Home.review`, { client: review.client })}
                </figcaption>
              </figure>
            ))}
          </div>
        </div>
      </div>
    </Band>
  )
}

/**
 * The three offers as plan cards with no highlight, each asking about itself on the contact page,
 * then the total cost, the free route and the way to the full comparison. The setup card names
 * the pilot price only while `pilotOpen`.
 */
function Offers({ pilotOpen }: { pilotOpen: boolean }): JSX.Element {
  const { t, href, rich, language } = useSite()
  return (
    <Band id="offers" labelledBy="offers-title">
      <div class="flex flex-col gap-8">
        <h2 id="offers-title" class="text-2xl font-semibold tracking-tight text-balance">
          {t.t(`Home.offersTitle`)}
        </h2>
        <div class="grid gap-6 lg:grid-cols-3" data-e2e="home-offers">
          {HOME_OFFERS.map((offer) => (
            <PlanCard
              key={offer.service}
              subgrid
              headingLevel={3}
              planName={t.t(offer.name)}
              price={t.t(offer.priceLine, { price: price(offer.amount, language) })}
              priceNote={pilotOpen && offer.service === `setup`
                ? t.t(`Home.setupPilot`, { price: price(PRICES.pilot, language) })
                : undefined}
              description={t.t(offer.text)}
              action={{
                href: href(contactPath(offer.service)),
                children: t.t(`Home.ask`),
                "aria-label": t.t(`Home.askAbout`, { offer: t.t(offer.name) }),
                // A spread, since the props' type lists no `data-*` key; they pass through.
                ...{
                  "data-umami-event": `contact`,
                  "data-umami-event-service": offer.service,
                  "data-e2e": `home-offer-${offer.service}`,
                },
              }}
            />
          ))}
        </div>
        <div class="flex max-w-3xl flex-col gap-3 text-muted">
          <p class="text-pretty">{t.t(`Home.totalCost`)}</p>
          <p class="text-pretty">
            {rich(`Home.freeRoute`, {
              developers: (text) => (
                <a
                  href={href(`/developers`)}
                  class="font-medium text-primary underline"
                  data-umami-event="developers"
                  data-umami-event-from="home-offers"
                >
                  {text}
                </a>
              ),
            })}
          </p>
          <p>
            <a
              href={href(`/pricing`)}
              class="inline-flex min-h-11 items-center rounded-control font-medium text-primary hover:underline"
            >
              {t.t(`Home.compare`)} <span aria-hidden="true" class="ms-1 rtl:-scale-x-100">→</span>
            </a>
          </p>
        </div>
      </div>
    </Band>
  )
}

/** Five questions a business reader asks before writing, as native disclosures. */
function Questions(): JSX.Element {
  const { t } = useSite()
  return (
    <Band id="faq" labelledBy="faq-title" tone="alt" width="3xl">
      <div class="flex flex-col gap-8">
        <h2 id="faq-title" class="text-2xl font-semibold tracking-tight text-balance">
          {t.t(`Home.faqTitle`)}
        </h2>
        <FaqList
          headingLevel={3}
          items={faqItems(t).map(({ id, question, answerText }) => ({
            id,
            question,
            answer: <p>{answerText}</p>,
          }))}
        />
      </div>
    </Band>
  )
}

/** The accent band that closes the page: one heading, one line, "Write to me". */
function Closing(): JSX.Element {
  const { t, href } = useSite()
  return (
    <Band id="close" labelledBy="close-title" tone="accent" width="3xl">
      <div class="flex flex-col items-center gap-4 text-center">
        <h2 id="close-title" class="text-2xl font-semibold tracking-tight text-balance">
          {t.t(`Home.closeTitle`)}
        </h2>
        <p class="text-muted text-pretty">{t.t(`Home.closeText`)}</p>
        <Button
          href={href(CONTACT_PATH)}
          size="lg"
          class="w-full sm:w-auto"
          data-e2e="home-close-contact"
          data-umami-event="contact"
          data-umami-event-from="home-close"
        >
          {t.t(`SiteNav.contact`)}
        </Button>
        <DevelopersLink from="home-close" />
      </div>
    </Band>
  )
}

/**
 * The home page for business readers, with `video` in the hero when there is one: what is sold and
 * by whom, how it works, what keeps it safe, Anton's own numbers from `numbers`, who runs it, the
 * offers (the pilot price only while `pilotOpen`), the questions and the closing band. `/` in the
 * default language and `/<language>` in every other (`routes/[lang]/index.tsx`).
 */
export function homePage(
  video: HomeVideo | undefined,
  numbers: WebsiteNumbers = websiteNumbers,
  pilotOpen: boolean = PILOT_OPEN,
) {
  const shown = homeNumbers(numbers)
  return define.page(function Home({ state }) {
    const { t } = useSite()
    const head: SitePageHead = {
      ...homeHead(t),
      jsonLd: homeJsonLd(
        t,
        state.webAppOrigin,
        state.language,
        state.contactLinks ?? [],
        video,
        pilotOpen,
      ),
    }
    return (
      <SiteFrame state={state} path="/" head={head}>
        <Hero video={video} numbers={shown} />
        <HowItWorks />
        <Safety />
        <Numbers numbers={shown} linked={state.blogAddresses?.has(COUNTING_ADDRESS) === true} />
        <WhoRunsIt />
        <Offers pilotOpen={pilotOpen} />
        <Questions />
        <Closing />
      </SiteFrame>
    )
  })
}

export default homePage(DEMO_VIDEO)
