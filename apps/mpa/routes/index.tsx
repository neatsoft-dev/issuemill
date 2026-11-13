import type { JSX } from "preact"
import type { PublicContactLink } from "@domain/contact-links"
import { IconGitHub } from "@spy4x/preact-icons"
import { Button } from "@spy4x/preact-ui/button"
import { WindowFrame } from "@spy4x/preact-ui/window-frame"
import type { Translator } from "@spy4x/platform/universal/i18n"
import type { Language } from "@domain/identity"
import { siteEnglishText } from "@ui/site-text.ts"
import { Band } from "../components/band.tsx"
import { Shot } from "../components/shot.tsx"
import { ShotViewer } from "../components/shot-viewer.tsx"
import { TeamHandoff } from "../components/team-handoff.tsx"
import { organizationId, organizationJsonLd } from "../contact-links.ts"
import { DEMO_VIDEO, DEMO_VIDEO_DURATION } from "../demo-video.ts"
import { DEFAULT_LANGUAGE, SITE_LANGUAGES } from "../languages.ts"
import {
  REPOSITORY_URL,
  SITE_NAME,
  SiteFrame,
  type SitePageHead,
  softwareId,
  softwareJsonLd,
  spaLinks,
} from "../site.tsx"
import { useSite } from "../use-site.tsx"
import { define } from "../utils.ts"

/** The home page's title and description in the language of `t`. */
export function homeHead(t: Translator<string>): { title: string; description: string } {
  return { title: t.t(`Home.title`), description: t.t(`Home.description`) }
}

/** The day the home page's content last changed: the sitemap's `lastmod`. Change it with it. */
export const HOME_UPDATED = `2026-11-13`

/** The home page's head in English, for the page list. */
export const HOME_HEAD = homeHead(siteEnglishText())

/**
 * The page's structured data: the site, the software, the demo video with its transcript, and the
 * organization with its contact links once there are any.
 */
function homeJsonLd(
  t: Translator<string>,
  origin: string,
  language: Language,
  contactLinks: readonly PublicContactLink[],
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
    softwareJsonLd(origin, t.t(`Home.description`)),
    demoVideoJsonLd(t, origin, language),
    ...(organization ? [organization] : []),
  ]
}

/** The demo video as a `VideoObject`, named by the home page's headline. */
export function demoVideoJsonLd(
  t: Translator<string>,
  origin: string,
  language: Language,
): unknown {
  return {
    "@type": `VideoObject`,
    "@id": `${origin}/#video`,
    name: t.t(`HomeHero.title`),
    description: t.t(`HomeHero.lead`),
    inLanguage: language,
    thumbnailUrl: `${origin}${DEMO_VIDEO.poster}`,
    contentUrl: `${origin}${DEMO_VIDEO.mp4}`,
    uploadDate: DEMO_VIDEO.uploadDate,
    duration: DEMO_VIDEO_DURATION,
    width: DEMO_VIDEO.width,
    height: DEMO_VIDEO.height,
    transcript: DEMO_VIDEO.transcript.join(` `),
    about: { "@id": softwareId(origin) },
  }
}

function Hero({ signIn }: { signIn: string }): JSX.Element {
  const { t } = useSite()
  return (
    <section id="hero" aria-labelledby="hero-title" class="relative overflow-hidden">
      <div aria-hidden="true" class="site-grid pointer-events-none absolute inset-0" />
      <div class="site-glow relative">
        <div class="mx-auto flex w-full max-w-3xl flex-col items-start gap-6 px-4 pb-12 pt-12 sm:items-center sm:px-6 sm:text-center lg:px-8 lg:pt-16">
          <h1
            id="hero-title"
            class="text-4xl font-semibold tracking-tight text-balance sm:text-5xl"
          >
            {t.t(`HomeHero.title`)}
          </h1>
          <p class="text-lg text-muted text-pretty">{t.t(`HomeHero.lead`)}</p>
          <div class="flex w-full flex-col gap-4 sm:w-auto sm:flex-row">
            <Button href={signIn} size="lg" data-e2e="home-sign-in">
              {t.t(`SiteFrame.signIn`)}
            </Button>
            <Button href={REPOSITORY_URL} variant="outline" size="lg">
              <IconGitHub class="size-5" /> {t.t(`HomeHero.source`)}
            </Button>
          </div>
        </div>
      </div>
    </section>
  )
}

/**
 * The demo video in a plain frame: the native player only, so the page loads no script for it. It
 * loads nothing but the poster before a click, never starts by itself and works without
 * JavaScript. Its size is fixed, so nothing moves when the poster arrives. The captions are burned
 * into the picture; the transcript under it is the video's text for a reader who cannot watch it.
 */
function DemoSlot(): JSX.Element {
  const { t, language } = useSite()
  return (
    <Band id="demo" labelledBy="demo-title" width="3xl" class="pt-0 lg:pt-0">
      <div class="flex flex-col gap-3" data-e2e="home-demo-slot">
        <h2 id="demo-title" class="text-center text-sm font-medium text-muted">
          {t.t(`HomeDemo.title`)}
        </h2>
        <WindowFrame variant="plain">
          <video
            controls
            preload="none"
            playsInline
            poster={DEMO_VIDEO.poster}
            width={DEMO_VIDEO.width}
            height={DEMO_VIDEO.height}
            class="block h-auto w-full bg-canvas focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-400"
            aria-label={t.t(`HomeDemo.label`, { seconds: DEMO_VIDEO.seconds })}
            aria-describedby="demo-transcript"
            data-e2e="home-demo-video"
          >
            <source src={DEMO_VIDEO.webm} type={`video/webm; codecs="vp9, opus"`} />
            <source src={DEMO_VIDEO.mp4} type="video/mp4" />
            <a href={DEMO_VIDEO.mp4}>{t.t(`HomeDemo.download`, { size: DEMO_VIDEO.mp4Size })}</a>
          </video>
        </WindowFrame>
        <details class="text-sm text-muted" data-e2e="home-demo-transcript">
          <summary class="mx-auto w-fit cursor-pointer rounded-sm py-3 sm:py-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400">
            {t.t(`HomeDemo.transcriptTitle`)}
          </summary>
          <div id="demo-transcript" class="flex flex-col gap-3 pt-2">
            <p>{t.t(`HomeDemo.sound`)}</p>
            {language === DEFAULT_LANGUAGE ? null : <p>{t.t(`HomeDemo.transcriptEnglish`)}</p>}
            <ol lang="en" dir="ltr" class="flex list-decimal flex-col gap-2 ps-6 text-foreground">
              {DEMO_VIDEO.transcript.map((line) => <li key={line} class="text-pretty">{line}</li>)}
            </ol>
            <p>{t.t(`HomeDemo.sampleData`)}</p>
          </div>
        </details>
      </div>
    </Band>
  )
}

/** The screenshots the home page shows (`static/shots/`), with their caption and alt text keys. */
export const HOME_SHOTS = [
  { name: `dashboard`, caption: `HomeShots.dashboard`, alt: `HomeShots.dashboardAlt` },
  { name: `project`, caption: `HomeShots.project`, alt: `HomeShots.projectAlt` },
  { name: `run`, caption: `HomeShots.run`, alt: `HomeShots.runAlt` },
] as const

/**
 * What the panel looks like: the dashboard wide, then one project's page and one run's page side
 * by side from 640 px, stacked on a phone. Each picture follows the page's theme, and opens in the
 * lightbox with JavaScript on; without it they stay plain pictures.
 */
function ShotsBand(): JSX.Element {
  const { t } = useSite()
  const [dashboard, ...rest] = HOME_SHOTS
  const frame = (shot: (typeof HOME_SHOTS)[number], sizes: string) => (
    <WindowFrame key={shot.name} variant="plain" caption={t.t(shot.caption)}>
      <Shot name={shot.name} alt={t.t(shot.alt)} sizes={sizes} />
    </WindowFrame>
  )
  return (
    <Band id="panel" labelledBy="shots-title" class="pt-0 lg:pt-0">
      <div class="flex flex-col gap-8" data-e2e="home-shots">
        <div class="flex max-w-3xl flex-col gap-3 sm:mx-auto sm:text-center">
          <h2 id="shots-title" class="text-2xl font-semibold tracking-tight text-balance">
            {t.t(`HomeShots.title`)}
          </h2>
          <p class="text-muted text-pretty">{t.t(`HomeShots.lead`)}</p>
        </div>
        {frame(dashboard, `(min-width: 1152px) 1088px, calc(100vw - 2rem)`)}
        <div class="grid gap-8 sm:grid-cols-2">
          {rest.map((shot) =>
            frame(shot, `(min-width: 1152px) 528px, (min-width: 640px) 50vw, 100vw`)
          )}
        </div>
      </div>
      <ShotViewer />
    </Band>
  )
}

/**
 * The home page, the website's one page: what Ringmaster is, the way to sign in, the place of
 * the demo video, screenshots of the panel, and the way to have Anton set the same workflow up
 * for a team. `/` in the default language and `/<language>` in every other (`routes/[lang]/index.tsx`).
 */
export default define.page(function Home({ state }) {
  const { t } = useSite()
  const head: SitePageHead = {
    ...homeHead(t),
    jsonLd: homeJsonLd(t, state.webAppOrigin, state.language, state.contactLinks ?? []),
  }
  return (
    <SiteFrame state={state} path="/" head={head}>
      <Hero signIn={spaLinks(state.spaOrigin).signIn} />
      <DemoSlot />
      <ShotsBand />
      <TeamHandoff />
    </SiteFrame>
  )
})
