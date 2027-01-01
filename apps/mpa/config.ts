import { FORM_ACTIONS } from "@ui/shell/progressive.tsx"
import { readIndexNowKey } from "@domain/blog"
import { REPOSITORY_URL } from "@ui/shell/brand.ts"

/**
 * How far the product is open, which decides every call to action on the website
 * (`docs/design/website/report.md`, "Stages"). `closed`: only the author runs it, and its source
 * is private. `source`: anyone can install it from the public source. Sign-ups stay closed at
 * every stage, so no page links to the app's sign-in.
 */
export type SiteStage = `closed` | `source`

/** The stage the website speaks for. Moving to the next stage is this one line. */
export const SITE_STAGE: SiteStage = `closed`

/** What every page offers at one stage. No page names an action of its own outside this table. */
export interface StageActions {
  /** The public source, shown as the GitHub link; `undefined` while it is private. */
  source?: string
  /** The install guide; `undefined` while it does not exist. */
  install?: string
  /**
   * The message key of the newsletter button on the developers' page, which is about the code
   * opening: it promises the opening while there is none. Every other form offers new posts.
   */
  subscribe: `NewsletterForm.submitClosed` | `NewsletterForm.submit`
}

/** Every stage's actions. */
export const STAGE_ACTIONS: Readonly<Record<SiteStage, StageActions>> = {
  closed: { subscribe: `NewsletterForm.submitClosed` },
  source: {
    source: REPOSITORY_URL,
    install: `/install`,
    subscribe: `NewsletterForm.submit`,
  },
}

/** The actions of the stage the website speaks for. */
export function stageActions(stage: SiteStage = SITE_STAGE): StageActions {
  return STAGE_ACTIONS[stage]
}

/** What the MPA needs to know about its surroundings. */
export interface MpaConfig {
  /** Where the MPA reaches the API from the server, such as `http://app-api:8000`. Never a browser URL. */
  apiUrl: string
  /**
   * The origin the browser sees the MPA at, such as `https://www.example.com`, from `MPA_DOMAIN`.
   * The MPA refuses a post from any other origin.
   */
  webAppOrigin: string
  /**
   * The origin the API accepts posts from, such as `https://app.example.com`: the value the API
   * derives from `ENV` and `DOMAIN`, where the SPA is served.
   */
  apiOrigin: string
  /**
   * The origin of a demo on a host of its own, such as `https://demo.example.com`, from
   * `DEMO_ORIGIN`: every "try it" link goes to its `/try`. `undefined` keeps them on the app.
   */
  demoOrigin?: string
  /** Where page views and events go, or `undefined` when the website runs without analytics. */
  analytics?: AnalyticsConfig
  /**
   * The site's IndexNow key from `INDEXNOW_KEY` (docs/blog.md), served at `/<key>.txt` so the search
   * engines can check the worker's pings. `undefined` serves no key file. The key is public.
   */
  indexNowKey?: string
  /**
   * The bot check's public Turnstile site key, from `TURNSTILE_SITE_KEY` (docs/bot-check.md): the
   * subscribe form shows Cloudflare's widget, and the policy allows its script and frame.
   * `undefined` leaves the check off.
   */
  botCheckSiteKey?: string
}

/**
 * A self-hosted Umami (`docs/analytics.md`): its origin, which serves `/script.js` and takes the
 * events, and the website's id there. The id is public: it is written into every page.
 */
export interface AnalyticsConfig {
  origin: string
  websiteId: string
}

/** Who `robots.txt` lets in, and where no crawler goes. */
export interface RobotsPolicy {
  /**
   * Crawlers named in a group of their own, each allowed everything but {@link disallow}. A
   * crawler obeys only the group that names it, so each group repeats the disallowed paths.
   */
  allowBots: readonly string[]
  /** Paths no crawler fetches, such as the one-time links a newsletter mails. */
  disallow: readonly string[]
}

/**
 * The website's crawler policy: every crawler is let in, and the AI search bots are named so the
 * choice is plain to read. `Google-Extended` is never blocked: it also decides whether Gemini may
 * use the site in its answers. A product built on Seed changes this to choose differently.
 */
export const ROBOTS_POLICY: RobotsPolicy = {
  allowBots: [`OAI-SearchBot`, `PerplexityBot`, `Claude-SearchBot`, `Bingbot`],
  disallow: [FORM_ACTIONS.subscribeConfirm, FORM_ACTIONS.unsubscribe],
}

/**
 * Reads the configuration from the environment: `ENV`, `DOMAIN` (as the API reads them), `API_URL`
 * and `MPA_DOMAIN`, the optional pair `MPA_UMAMI_ORIGIN` and `MPA_UMAMI_WEBSITE_ID`, and the
 * optional `INDEXNOW_KEY`, `DEMO_ORIGIN` and `TURNSTILE_SITE_KEY`. Throws when a required one is missing, when
 * `MPA_DOMAIN` carries a scheme (it would become the host `https`), when only one of the Umami pair
 * is set, when the IndexNow key is malformed, or when `DEMO_ORIGIN` is not a bare `https:` origin,
 * so a misconfigured MPA refuses to start.
 */
export function readMpaConfig(env: { get(name: string): string | undefined }): MpaConfig {
  const required = (name: string): string => {
    const value = env.get(name)
    if (!value) throw new Error(`${name} is required: the MPA cannot start without it`)
    return value
  }
  const scheme = required("ENV") === "dev" ? "http" : "https"
  if (required("MPA_DOMAIN").includes("://")) {
    throw new Error("MPA_DOMAIN must be a host such as www.example.com, without a scheme")
  }
  const apiOrigin = new URL(`${scheme}://${required("DOMAIN")}`).origin
  return {
    apiUrl: new URL(required("API_URL")).origin,
    webAppOrigin: new URL(`${scheme}://${required("MPA_DOMAIN")}`).origin,
    apiOrigin,
    analytics: readAnalytics(env),
    indexNowKey: readIndexNowKey(env) ?? undefined,
    demoOrigin: readDemoOrigin(env.get("DEMO_ORIGIN")),
    botCheckSiteKey: env.get("TURNSTILE_SITE_KEY")?.trim() || undefined,
  }
}

/** An `https:` origin and nothing more, or `undefined` when the setting is empty. */
function readDemoOrigin(value = ""): string | undefined {
  if (!value) return undefined
  const url = URL.parse(value)
  if (url?.protocol !== `https:` || `${url.origin}/` !== url.href) {
    throw new Error(`DEMO_ORIGIN must be an origin such as https://demo.example.com`)
  }
  return url.origin
}

/** Both Umami values, or neither: one alone is a mistake, not a choice to turn analytics off. */
function readAnalytics(
  env: { get(name: string): string | undefined },
): AnalyticsConfig | undefined {
  const origin = env.get("MPA_UMAMI_ORIGIN") ?? ""
  const websiteId = env.get("MPA_UMAMI_WEBSITE_ID") ?? ""
  if (!origin && !websiteId) return undefined
  if (!origin || !websiteId) {
    throw new Error("MPA_UMAMI_ORIGIN and MPA_UMAMI_WEBSITE_ID are set together or not at all")
  }
  const url = URL.parse(origin)
  if (url?.protocol !== "https:" && url?.protocol !== "http:") {
    throw new Error("MPA_UMAMI_ORIGIN must be an address such as https://stats.example.com")
  }
  if (/[;,]/.test(url.origin)) {
    throw new Error("MPA_UMAMI_ORIGIN must not contain a semicolon or comma in its origin")
  }
  return { origin: url.origin, websiteId }
}
