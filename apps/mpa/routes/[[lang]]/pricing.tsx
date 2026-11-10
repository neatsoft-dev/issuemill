import type { ComponentChildren, JSX } from "preact"
import { Badge } from "@spy4x/preact-ui/badge"
import { Button } from "@spy4x/preact-ui/button"
import { PageHero } from "@spy4x/preact-ui/page-hero"
import type { Language } from "@domain/identity"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { siteEnglishText } from "@ui/site-text.ts"
import { Band } from "../../components/band.tsx"
import { TeamHandoff } from "../../components/team-handoff.tsx"
import { BLOG_PATH } from "../../blog.ts"
import {
  SITE_NAME,
  siteBreadcrumbsJsonLd,
  SiteFrame,
  type SitePageHead,
  softwareJsonLd,
} from "../../site.tsx"
import { useSite } from "../../use-site.tsx"
import { define } from "../../utils.ts"

/** The day this page's wording last changed: the sitemap's `lastmod`. Change it with it. */
export const PRICING_UPDATED = `2026-11-10`

/** The page's title and description in the language of `t`. */
export function pricingHead(t: Translator<string>): { title: string; description: string } {
  return {
    title: t.t(`Pricing.title`, { site: SITE_NAME }),
    description: t.t(`Pricing.description`, { site: SITE_NAME }),
  }
}

/** The page's head in English, for the page list. */
export const PRICING_HEAD = pricingHead(siteEnglishText())

/** The page's structured data: the software, free to run, and its place under the home page. */
function pricingJsonLd(t: Translator<string>, origin: string, language: Language): unknown[] {
  return [
    {
      ...softwareJsonLd(origin, t.t(`Pricing.description`, { site: SITE_NAME })) as object,
      offers: { "@type": `Offer`, price: 0, priceCurrency: `USD` },
    },
    siteBreadcrumbsJsonLd(origin, `/pricing`, t.t(`Pricing.crumb`), language),
  ]
}

/** One way to get the product: its name, that it is not open yet, what that means, and its text. */
function WayCard(
  { id, title, status, unit, children }: {
    id: string
    title: string
    status: string
    unit: string
    children: ComponentChildren
  },
): JSX.Element {
  return (
    <article
      aria-labelledby={id}
      class="flex flex-col gap-4 rounded-card border border-subtle bg-surface p-6"
      data-e2e={id}
    >
      <h3 id={id} class="text-lg font-semibold">{title}</h3>
      <p class="flex flex-col items-start gap-2">
        <Badge color="gray" type="outline" text={status} />
        <span class="text-sm text-muted">{unit}</span>
      </p>
      <p class="text-muted text-pretty">{children}</p>
    </article>
  )
}

/**
 * The pricing page: the source opens under AGPL-3.0, free to run on your own server, and a hosted
 * cloud comes later; neither is open yet, so nothing here is for sale. Its one action is the
 * newsletter, to hear when it opens, while the API takes subscriptions; else the blog while it has a
 * post; else none. Never a sign-up or a trial.
 */
export default define.page(function Pricing({ state }) {
  const { t, language, href } = useSite()
  const follow = state.newsletter
    ? { to: `/subscribe`, label: t.t(`PricingNext.newsletter`), event: `newsletter` }
    : state.blog
    ? { to: BLOG_PATH, label: t.t(`PricingNext.blog`), event: `blog` }
    : undefined
  const head: SitePageHead = {
    ...pricingHead(t),
    jsonLd: pricingJsonLd(t, state.webAppOrigin, language),
  }
  return (
    <SiteFrame state={state} path="/pricing" head={head}>
      <PageHero
        class="site-glow"
        eyebrow={t.t(`Pricing.crumb`)}
        title={t.t(`PricingHero.title`)}
        lead={t.t(`PricingHero.lead`, { site: SITE_NAME })}
      />
      <Band labelledBy="ways-title">
        <div class="flex flex-col gap-8">
          <h2 id="ways-title" class="text-2xl font-semibold tracking-tight text-balance">
            {t.t(`PricingWays.title`, { site: SITE_NAME })}
          </h2>
          <div class="grid gap-4 md:grid-cols-2 md:gap-6">
            <WayCard
              id="way-run"
              title={t.t(`PricingWays.runTitle`)}
              status={t.t(`PricingWays.status`)}
              unit={t.t(`PricingWays.runUnit`)}
            >
              {t.t(`PricingWays.runText`)}
            </WayCard>
            <WayCard
              id="way-cloud"
              title={t.t(`PricingWays.cloudTitle`, { site: SITE_NAME })}
              status={t.t(`PricingWays.status`)}
              unit={t.t(`PricingWays.cloudUnit`)}
            >
              {t.t(`PricingWays.cloudText`)}
            </WayCard>
          </div>
          {follow && (
            <div>
              <Button
                href={href(follow.to)}
                data-e2e="pricing-follow"
                data-umami-event={follow.event}
                data-umami-event-from="pricing"
              >
                {follow.label}
              </Button>
            </div>
          )}
        </div>
      </Band>
      <TeamHandoff from="pricing" />
    </SiteFrame>
  )
})
