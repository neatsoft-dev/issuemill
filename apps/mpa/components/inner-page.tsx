// The one template of the website's inner pages: How it works and its topics, Developers, Security,
// About, the comparisons, the service pages and the glossary. Each page hands it its words and
// sections; the template draws the trail, the heading, the date, "In short", the page's contents,
// the video, the sections, the way to contact the author and what to read next, the same on every
// page. Server-rendered; nothing in it needs JavaScript.
import type { ComponentChildren, JSX } from "preact"
import type { Language } from "@domain/identity"
import { IconArrowRight } from "@spy4x/preact-icons"
import { Breadcrumbs } from "@spy4x/preact-ui/breadcrumbs"
import { Button } from "@spy4x/preact-ui/button"
import { DemoVideo, type DemoVideoPoster, type DemoVideoSource } from "@spy4x/preact-ui/demo-video"
import { useFormat } from "@spy4x/preact-ui/format"
import { OnThisPage } from "@spy4x/preact-ui/on-this-page"
import { TldrBox } from "@spy4x/preact-ui/tldr-box"
import { WindowFrame } from "@spy4x/preact-ui/window-frame"
import { breadcrumbListJsonLd } from "@spy4x/platform/universal/seo"
import { contactPath, type ContactService } from "../contact-path.ts"
import { localePath } from "../languages.ts"
import { PERSON_JSON_LD, SITE_AUTHOR, SITE_NAME, softwareId } from "../site.tsx"
import { useSite } from "../use-site.tsx"

import { Band } from "./band.tsx"

/** The page about the author, which a byline links to. */
export const ABOUT_PATH = `/about`

/** One step of the trail between the home page and the page itself. */
export interface InnerCrumb {
  label: string
  /** The page's path in the default language, such as `/how-it-works`. */
  path: string
}

/** One section of the page: an `h2` with an anchor, listed in "On this page". */
export interface InnerSection {
  /** The anchor, such as `costs`: `/services/setup#costs`. */
  id: string
  title: string
  children: ComponentChildren
}

/** A page's video: the poster, the files and what it shows, for a reader who cannot watch. */
export interface InnerVideo {
  title: string
  poster: DemoVideoPoster
  sources: readonly DemoVideoSource[]
  /** One sentence per shot. */
  transcript: readonly string[]
}

/** What every inner page hands {@link InnerPage}. */
export interface InnerPageProps {
  /** The trail between the home page and this page; empty for a page right under home. */
  crumbs?: readonly InnerCrumb[]
  /** The name of this page in the trail. */
  crumb: string
  /** The `h1`: the one question the page answers. */
  title: string
  /** The first paragraph, which answers the question on its own. */
  lead: ComponentChildren
  /** The day the content last changed, `YYYY-MM-DD`. */
  updated: string
  /** A line under the date, such as "Not open yet". */
  note?: ComponentChildren
  /** Content between the answer and the hero's contact button, such as a service's total cost. */
  hero?: ComponentChildren
  /** At most five points that answer the page's question first. */
  inShort?: readonly ComponentChildren[]
  /** The page's video, once one is recorded; until then the page draws no slot. */
  video?: InnerVideo
  sections: readonly InnerSection[]
  /** Two or three pages to read next, each a path in the default language and its name. */
  readNext?: readonly { label: string; path: string }[]
  /** Names the page in the contact click's Umami event, such as `security`. */
  from: string
  /**
   * The page sells an offer, so its contact button also sits in the hero, under the answer.
   * An explainer page shows the button only in the closing band.
   */
  heroContact?: boolean
  /** The service a service page sells, which its contact links name. */
  service?: ContactService
  /** The byline links the author's name to `/about`; only `/about` itself turns it off. */
  bylineLink?: boolean
  /**
   * The closing band's words, for a page that sells one offer, such as a service page, or asks a
   * question of its own, such as the security page. Without them the band asks the general
   * question every inner page shares. When `href` is set, the button links there instead of the
   * contact page and is not tracked as a contact click.
   */
  contact?: { title: string; text: string; action: string; href?: string }
}

const HEADING = `scroll-mt-16 text-2xl font-semibold tracking-tight text-balance`

/**
 * An inner page, in this order: the trail, the question as the heading, the answer, the byline
 * and date, the contact button (only on a page that sells), "In short", the video, "On this page"
 * (folded on a phone, a column beside the sections from 1280 px), the sections, the closing
 * contact band and "Read next".
 */
export function InnerPage(props: InnerPageProps): JSX.Element {
  const { t, href, rich } = useSite()
  const format = useFormat().utc()
  const { crumbs = [], sections, readNext = [], from, bylineLink = true } = props
  // A short page reads at a glance; its contents list would only push the answer down.
  const contents = sections.length >= 4
  return (
    <>
      <div class="site-glow border-b border-subtle" data-e2e="inner-hero">
        <header class="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-12 sm:px-6 lg:px-8 lg:py-16">
          <Breadcrumbs
            items={[
              { label: SITE_NAME, href: href(`/`) },
              ...crumbs.map(({ label, path }) => ({ label, href: href(path) })),
              { label: props.crumb },
            ]}
          />
          <h1 class="max-w-3xl text-3xl font-semibold tracking-tight text-balance lg:text-5xl">
            {props.title}
          </h1>
          <p class="max-w-2xl text-lg text-pretty lg:text-xl" data-e2e="inner-lead">{props.lead}</p>
          <p class="text-sm text-muted">
            {bylineLink
              ? rich(`InnerPage.byline`, {
                author: (text) => (
                  <a href={href(ABOUT_PATH)} class="underline underline-offset-4">{text}</a>
                ),
              }, { name: SITE_AUTHOR.name })
              : rich(`InnerPage.byline`, { author: (text) => text }, { name: SITE_AUTHOR.name })} ·
            {" "}
            <time dateTime={props.updated}>
              {t.t(`InnerPage.updated`, { date: format.date(props.updated) })}
            </time>
          </p>
          {props.note && <p class="text-sm text-muted">{props.note}</p>}
          {props.hero && <div class="max-w-2xl">{props.hero}</div>}
          {props.heroContact && (
            <div>
              <Button
                href={href(contactPath(props.service))}
                size="lg"
                data-e2e="inner-contact"
                data-umami-event="contact"
                data-umami-event-from={`${from}-hero`}
              >
                {props.contact?.action ?? t.t(`InnerPage.contactAction`)}
              </Button>
            </div>
          )}
        </header>
      </div>
      <div class="mx-auto grid w-full max-w-6xl gap-12 px-4 py-12 sm:px-6 lg:px-8 lg:py-16 xl:grid-cols-[minmax(0,1fr)_14rem]">
        <div class="flex min-w-0 max-w-3xl flex-col gap-12">
          {props.inShort && props.inShort.length > 0 && (
            <TldrBox items={props.inShort} title={t.t(`InnerPage.inShort`)} />
          )}
          {props.video && <PageVideo video={props.video} from={from} />}
          {contents && (
            <div class="xl:hidden">
              <OnThisPage
                label={t.t(`InnerPage.onThisPage`)}
                openFrom="xl"
                links={sections.map(({ id, title }) => ({ label: title, href: `#${id}` }))}
              />
            </div>
          )}
          {sections.map(({ id, title, children }) => (
            <section key={id} aria-labelledby={id} class="flex flex-col gap-4">
              <h2 id={id} class={HEADING}>{title}</h2>
              {children}
            </section>
          ))}
        </div>
        {contents && (
          <aside class="hidden xl:block">
            <div class="sticky top-20">
              <OnThisPage
                label={t.t(`InnerPage.onThisPage`)}
                openFrom="lg"
                links={sections.map(({ id, title }) => ({ label: title, href: `#${id}` }))}
              />
            </div>
          </aside>
        )}
      </div>
      <ContactBand from={from} words={props.contact} service={props.service} />
      {readNext.length > 0 && (
        <Band labelledBy="read-next">
          <nav aria-labelledby="read-next" class="flex flex-col gap-4" data-e2e="inner-read-next">
            <h2 id="read-next" class="text-lg font-semibold">{t.t(`InnerPage.readNext`)}</h2>
            <ul class="flex flex-col gap-2">
              {readNext.map(({ label, path }) => (
                <li key={path}>
                  <a
                    href={href(path)}
                    class="inline-flex min-h-11 items-center gap-1 font-medium text-primary underline-offset-4 hover:underline"
                  >
                    {label} <IconArrowRight class="size-4" aria-hidden="true" />
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        </Band>
      )}
    </>
  )
}

/** The page's video with its transcript, which a reader without the video reads instead. */
function PageVideo({ video, from }: { video: InnerVideo; from: string }): JSX.Element {
  const { t } = useSite()
  return (
    <figure class="flex flex-col gap-3" data-e2e="inner-video">
      <WindowFrame variant="plain">
        <DemoVideo
          poster={video.poster}
          sources={video.sources}
          title={video.title}
          data-umami-event="video"
          data-umami-event-from={from}
        />
      </WindowFrame>
      <details class="text-sm">
        <summary class="cursor-pointer py-3 font-medium">{t.t(`InnerPage.transcript`)}</summary>
        <ol class="flex list-decimal flex-col gap-1 ps-6 text-muted">
          {video.transcript.map((line) => <li key={line}>{line}</li>)}
        </ol>
      </details>
    </figure>
  )
}

/**
 * The closing band every inner page ends with: one question to the author, and the one button to
 * the contact page. A page that sells one offer names it in `words`.
 */
export function ContactBand(
  { from, words, service }: {
    from: string
    words?: InnerPageProps["contact"]
    service?: ContactService
  },
): JSX.Element {
  const { t, href } = useSite()
  const to = words?.href ?? contactPath(service)
  const tracking = words?.href === undefined
    ? { "data-umami-event": `contact`, "data-umami-event-from": from }
    : {}
  return (
    <Band tone="accent" labelledBy="contact-title">
      <div class="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
        <div class="flex max-w-3xl flex-col gap-3">
          <h2 id="contact-title" class="text-2xl font-semibold tracking-tight text-balance">
            {words?.title ?? t.t(`InnerPage.contactTitle`)}
          </h2>
          <p class="text-muted text-pretty">{words?.text ?? t.t(`InnerPage.contactText`)}</p>
        </div>
        <Button
          href={href(to)}
          size="lg"
          class="shrink-0"
          data-e2e="inner-contact-band"
          {...tracking}
        >
          {words?.action ?? t.t(`InnerPage.contactAction`)}
        </Button>
      </div>
    </Band>
  )
}

/** The schema.org type of an inner page's own node. */
export type InnerPageKind = `WebPage` | `TechArticle` | `Article` | `AboutPage`

/** What {@link innerPageJsonLd} needs to describe one inner page. */
export interface InnerPageGraph {
  origin: string
  language: Language
  /** The page's path in the default language. */
  path: string
  title: string
  description: string
  updated: string
  /** The trail between home and the page, then the page's own name last. */
  trail: readonly { name: string; path?: string }[]
  /** `TechArticle` or `Article` for a page that reads as one, `AboutPage` for `/about`. */
  kind?: InnerPageKind
  /** Nodes only this page has, such as a glossary's `DefinedTermSet` or a service's `Service`. */
  extra?: readonly unknown[]
  /** The page's video, described as a `VideoObject` with the page's description. */
  video?: InnerVideoGraph
}

/** A page's video for its structured data: paths from the site's root, text in its language. */
export interface InnerVideoGraph {
  name: string
  poster: string
  mp4: string
  uploadDate: string
  seconds: number
  width: number
  height: number
  transcript: readonly string[]
}

/**
 * An inner page's structured data: the page (or article) by its author about the software, the
 * author, its breadcrumb trail, and the nodes only this page has. A page built with `InnerPage` has
 * no `FAQPage`: its rich result is gone, so the markup would only be one more thing to keep in step
 * with the page. The pricing page, which builds its own graph, does have one.
 */
export function innerPageJsonLd(page: InnerPageGraph): unknown[] {
  const { origin, language, kind = `WebPage` } = page
  const url = `${origin}${localePath(language, page.path)}`
  const article = kind === `Article` || kind === `TechArticle`
  return [
    {
      "@type": kind,
      "@id": `${url}#${article ? `article` : `webpage`}`,
      url,
      [article ? `headline` : `name`]: page.title,
      description: page.description,
      inLanguage: language,
      dateModified: page.updated,
      author: { "@id": PERSON_JSON_LD["@id"] },
      about: { "@id": softwareId(origin) },
      isPartOf: { "@id": `${origin}/#website` },
      ...(article ? { mainEntityOfPage: url, publisher: { "@id": PERSON_JSON_LD["@id"] } } : {}),
    },
    PERSON_JSON_LD,
    breadcrumbListJsonLd(url, [
      { name: SITE_NAME, href: `${origin}${localePath(language, `/`)}` },
      ...page.trail.map(({ name, path }) =>
        path ? { name, href: `${origin}${localePath(language, path)}` } : { name }
      ),
    ]),
    ...(page.extra ?? []),
    ...(page.video ? [videoObject(page, url, page.video)] : []),
  ]
}

/** The page's video as a `VideoObject`, about the software, described by the page. */
function videoObject(page: InnerPageGraph, url: string, video: InnerVideoGraph): unknown {
  return {
    "@type": `VideoObject`,
    "@id": `${url}#video`,
    name: video.name,
    description: page.description,
    inLanguage: page.language,
    thumbnailUrl: `${page.origin}${video.poster}`,
    contentUrl: `${page.origin}${video.mp4}`,
    uploadDate: video.uploadDate,
    duration: `PT${video.seconds}S`,
    width: video.width,
    height: video.height,
    transcript: video.transcript.join(` `),
    about: { "@id": softwareId(page.origin) },
  }
}
