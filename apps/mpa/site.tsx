import type { ComponentChildren, JSX } from "preact"
import { Head } from "@spy4x/preact-server"
import type { PublicContactLink } from "@domain/contact-links"
import type { Language } from "@domain/identity"
import { DEFAULT_SUBSCRIBER_LIST } from "@domain/subscribers"
import { BrandMark } from "@spy4x/preact-ui/brand-mark"
import { Button } from "@spy4x/preact-ui/button"
import { FormatContext } from "@spy4x/preact-ui/format"
import { honeypotField } from "@spy4x/preact-ui/honeypot"
import { HONEYPOT_FIELD_NAME } from "@spy4x/platform/universal/honeypot"
import { Input } from "@spy4x/preact-ui/input"
import { LanguagePicker } from "@spy4x/preact-ui/language-picker"
import { OnThisPage, type OnThisPageLink } from "@spy4x/preact-ui/on-this-page"
import { SEOHead } from "@spy4x/preact-system/seo-head"
import { SiteFooter, type SiteFooterGroup } from "@spy4x/preact-system/site-footer"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { breadcrumbListJsonLd } from "@spy4x/platform/universal/seo"
import { createFormatters, type Formatters } from "@spy4x/time/format"
import { FORM_ACTIONS } from "@ui/shell/progressive.tsx"
import { siteEnglishText } from "@ui/newsletter/site-text.ts"
import { BLOG_PATH, RSS_PATH } from "./blog.ts"
import { AUTHOR_URL, REPOSITORY_URL, SITE_ICON, SITE_NAME } from "./brand.ts"
import { CHANGELOG_FORMAT, CHANGELOG_PATH } from "./changelog.ts"
import { DOCS_PATH } from "./docs-site.ts"
import { contactFooterLinks } from "./contact-links.ts"
import { stageActions } from "./config.ts"
import { CONTACT_PATH } from "./contact-path.ts"
import { servicePath } from "./services.ts"
import { OG_IMAGE_SIZE, ogImageAlt, type OgImageKey, ogImageUrl } from "./og-images.ts"
import {
  DEFAULT_LANGUAGE,
  isSiteLanguage,
  localePath,
  ogLocale,
  SITE_LANGUAGES,
} from "./languages.ts"
import { useSite } from "./use-site.tsx"
import SiteHeaderBar from "./islands/site-header.tsx"
import type { State } from "./utils.ts"

export { AUTHOR_URL, REPOSITORY_URL, SITE_ICON, SITE_NAME }
export type { OgImageKey }

/** The id of the product's one entity, which the home page's structured data points at. */
export function softwareId(origin: string): string {
  return `${origin}/#software`
}

/**
 * The product as one JSON-LD entity. It claims its source code, and links the repository, only
 * once the stage opens the source: before that the link would answer a search engine with a 404.
 */
export function softwareJsonLd(origin: string, description: string): unknown {
  const { source } = stageActions()
  return {
    "@type": source ? [`SoftwareApplication`, `SoftwareSourceCode`] : `SoftwareApplication`,
    "@id": softwareId(origin),
    name: SITE_NAME,
    url: `${origin}/`,
    description,
    applicationCategory: `DeveloperApplication`,
    operatingSystem: `Linux (Docker)`,
    ...(source ? { codeRepository: source, programmingLanguage: `TypeScript` } : {}),
  }
}

/**
 * The author as a JSON-LD entity, with the id other entities point at, such as a blog post's
 * publisher. `sameAs` and the company match the Person antonshubin.com publishes, so engines join
 * the two into one person.
 */
export const PERSON_JSON_LD = {
  "@type": `Person`,
  "@id": `${AUTHOR_URL}/#person`,
  name: `Anton Shubin`,
  url: AUTHOR_URL,
  jobTitle: `Senior Full-Stack Engineer & Tech Lead`,
  sameAs: [
    `https://www.upwork.com/freelancers/ashubin`,
    `https://github.com/spy4x`,
    `https://www.linkedin.com/in/anton-shubin`,
    `https://www.youtube.com/@anton-shubin`,
    `https://www.youtube.com/@anton-shubin-live`,
    `https://x.com/spy4x`,
  ],
  worksFor: {
    "@type": `Role`,
    roleName: `Co-Founder and CEO`,
    worksFor: {
      "@type": `Organization`,
      "@id": `https://neatsoft.dev/#org`,
      name: `NeatSoft PTE LTD`,
      url: `https://neatsoft.dev`,
    },
  },
} as const

/** The author as a byline: his name and his site. */
export const SITE_AUTHOR = { name: PERSON_JSON_LD.name, href: AUTHOR_URL } as const

/** A page's breadcrumb trail, always rooted at the home page's full address in the page's language. */
export function siteBreadcrumbsJsonLd(
  origin: string,
  path: string,
  name: string,
  language: Language = DEFAULT_LANGUAGE,
): unknown {
  return breadcrumbListJsonLd(`${origin}${localePath(language, path)}`, [
    { name: SITE_NAME, href: `${origin}${localePath(language, `/`)}` },
    { name },
  ])
}

/** The title and description of one page, for its `<head>` and its social previews. */
export interface SitePageHead {
  title: string
  description: string
  /** Keeps the page out of search results, as for the error page or a mailed link's page. */
  noindex?: boolean
  /**
   * The page's main content exists in the default language only, such as a legal page or the docs:
   * every language's address shows it in the page's frame, its canonical address is the default
   * language's, and it names no other language version.
   */
  oneLanguage?: boolean
  /**
   * The page's language versions, itself included, when they are not every served language at
   * the same path, such as a blog post and its translations: each language with its path in the
   * default language's form (`/blog/hallo-welt`). A page with no other version names none.
   */
  alternates?: readonly { language: Language; path: string }[]
  /**
   * With {@link alternates}: where the language picker sends a language the page has no version
   * in, such as the blog's index. Without it, the page's own path in that language.
   */
  elsewhere?: string
  /** The page's Open Graph card, at `/og/<key>.png`: the home page's unless set. */
  og?: OgImageKey
  /** An image of the page's own, such as a blog post's card or cover, shared instead of {@link og}. */
  image?: { url: string; alt: string; width?: number; height?: number }
  /** The Open Graph type: `article` for a blog post. Defaults to `website`. */
  ogType?: `website` | `article`
  /** Structured data about the page, such as the software, for its JSON-LD graph. */
  jsonLd?: readonly unknown[]
  /** The path of the page's Markdown twin, linked from the head: `/docs/deploy.md`. */
  markdown?: string
}

/**
 * A page's `<title>`: its own title, then the site's name, unless the title names the site
 * already, so no title says "Issuemill" twice.
 */
export function pageTitle(title: string): string {
  return title.includes(SITE_NAME) ? title : `${title} · ${SITE_NAME}`
}

/**
 * The direction isolates: in a right-to-left language the translator wraps every inserted value in
 * U+2068 and U+2069, and an Arabic price sits between U+2066 and U+2069 (`ltrAmount`).
 */
const ISOLATE_MARKS = /[\u2066\u2068\u2069]/g

/**
 * `value` without the translator's isolate marks, for the head tags and the JSON-LD: a search
 * result or a social preview shows them as boxes or stray spaces. The visible text keeps them,
 * where they keep "{site}" in one piece inside Arabic.
 */
export function withoutIsolates<T>(value: T): T {
  return typeof value === `string`
    ? value.replace(ISOLATE_MARKS, ``) as T
    : JSON.parse(JSON.stringify(value).replace(ISOLATE_MARKS, ``))
}

/**
 * The language versions of the page at `path`, as `hreflang` alternates: every served language at
 * its own address, or the page's own {@link SitePageHead.alternates}, then `x-default`, the default
 * language's when there is one. Empty for a page kept out of search results, and for a page whose
 * only version is itself.
 */
export function languageAlternates(
  origin: string,
  path: string,
  head: Pick<SitePageHead, "noindex" | "oneLanguage" | "alternates">,
): { hreflang: string; href: string }[] {
  if (head.noindex || head.oneLanguage) return []
  const versions = head.alternates ?? SITE_LANGUAGES.map((language) => ({ language, path }))
  if (versions.length < 2) return []
  const fallback = versions.find(({ language }) => language === DEFAULT_LANGUAGE)
  return [
    ...versions.map((version) => ({
      hreflang: version.language,
      href: `${origin}${localePath(version.language, version.path)}`,
    })),
    ...(fallback
      ? [{ hreflang: `x-default`, href: `${origin}${localePath(DEFAULT_LANGUAGE, fallback.path)}` }]
      : []),
  ]
}

/** What every page hands {@link SiteFrame}. */
export interface SiteFrameProps {
  /**
   * The request's state: the website's own origin for canonical links, the SPA's origin, and
   * whether the header shows the blog and the footer the newsletter.
   */
  state: Pick<
    State,
    | "webAppOrigin"
    | "spaOrigin"
    | "demoOrigin"
    | "newsletter"
    | "formTicket"
    | "blog"
    | "blogLanguages"
    | "contactLinks"
  >
  /**
   * The page's path on this website in the default language, such as `/`. The frame puts the
   * page's language in front of it for the canonical address and the links.
   */
  path: string
  head: SitePageHead
  /**
   * Shows the newsletter in the footer. Off by default: the email list belongs to the developers'
   * pages and the blog, and a page that already shows the form in its content leaves it off.
   */
  footerNewsletter?: boolean
  children: ComponentChildren
}

/**
 * The frame of every page of the public website: its head tags, a link that skips to the content,
 * the header with how it works, pricing, the developers' page, the blog (once a post is live), the
 * language menu, the source (at a stage that opens it) and the button to the contact page, the
 * content as full-width bands, and the footer with its link columns and the language links. No
 * page links to the app's sign-in: only the owner signs in, by the app's own address. Every link
 * and form works with JavaScript turned off, and every link to another page of the site keeps the
 * page's language.
 */
export function SiteFrame(
  { state, path, head, footerNewsletter = false, children }: SiteFrameProps,
): JSX.Element {
  const { t, language, href } = useSite()
  const stage = stageActions()
  const og = head.og ?? `home`
  const blog = state.blog === true
  const origin = state.webAppOrigin
  // This page in another language: its translated version, or where the page says to go instead;
  // the home page in place of another language's blog index while it has no posts.
  const languageHref = (tag: string) => {
    const target = isSiteLanguage(tag) ? tag : DEFAULT_LANGUAGE
    const version = head.alternates?.find(({ language }) => language === target)
    const to = version?.path ?? (head.alternates && head.elsewhere) ?? path
    const empty = to === BLOG_PATH && target !== language && !state.blogLanguages?.has(target)
    return localePath(target, empty ? `/` : to)
  }
  const links = [
    { label: t.t(`SiteNav.howItWorks`), href: href(`/how-it-works`) },
    { label: t.t(`SiteNav.pricing`), href: href(`/pricing`) },
    { label: t.t(`SiteNav.developers`), href: href(`/developers`) },
    ...(blog ? [{ label: t.t(`SiteNav.blog`), href: href(BLOG_PATH) }] : []),
  ]
  // A page under a link's path, such as a topic of How it works, marks that link as current.
  const here = href(path)
  return (
    <>
      <Head>
        <SEOHead
          title={withoutIsolates(pageTitle(head.title))}
          description={withoutIsolates(head.description)}
          canonical={`${origin}${localePath(head.oneLanguage ? DEFAULT_LANGUAGE : language, path)}`}
          ogType={head.ogType}
          ogImage={head.image?.url ?? ogImageUrl(origin, og)}
          imageAlt={withoutIsolates(head.image?.alt ?? ogImageAlt(og))}
          imageWidth={head.image ? head.image.width : OG_IMAGE_SIZE.width}
          imageHeight={head.image ? head.image.height : OG_IMAGE_SIZE.height}
          siteName={SITE_NAME}
          locale={ogLocale(language)}
          noindex={head.noindex}
          jsonLd={head.jsonLd && withoutIsolates(head.jsonLd)}
          alternates={languageAlternates(origin, path, head)
            .map(({ hreflang, href }) => ({ lang: hreflang, url: href }))}
        />
        {head.markdown && (
          <link rel="alternate" type="text/markdown" href={`${origin}${head.markdown}`} />
        )}
        {blog && (
          <link
            rel="alternate"
            type="application/rss+xml"
            title={withoutIsolates(t.t(`Blog.name`, { site: SITE_NAME }))}
            href={`${origin}${RSS_PATH}`}
          />
        )}
      </Head>
      <a
        href="#main"
        class="sr-only rounded-control bg-primary px-4 py-2 font-medium text-primary-foreground focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus:z-50"
        data-e2e="skip-link"
      >
        {t.t(`SiteFrame.skip`)}
      </a>
      <SiteHeaderBar
        home={href(`/`)}
        links={links}
        currentPath={links.find((link) => here.startsWith(`${link.href}/`))?.href ?? here}
        languages={{
          current: language,
          hrefs: Object.fromEntries(SITE_LANGUAGES.map((tag) => [tag, languageHref(tag)])),
          label: t.t(`LanguagePicker.label`),
        }}
        source={stage.source ? { href: stage.source, label: t.t(`SiteNav.github`) } : undefined}
        contact={{ href: href(CONTACT_PATH), label: t.t(`SiteNav.contact`) }}
        labels={{ nav: t.t(`SiteNav.label`), menu: t.t(`SiteHeader.menu`) }}
      />
      <main id="main" tabIndex={-1} class="outline-none">
        <FormatContext.Provider value={siteFormat(language)}>{children}</FormatContext.Provider>
      </main>
      <SiteFooter
        brand={
          <div class="flex max-w-sm flex-col gap-3">
            <BrandMark Icon={SITE_ICON} name={SITE_NAME} />
            <p class="text-sm text-muted">{t.t(`SiteFooter.pitch`)}</p>
          </div>
        }
        groups={footerGroups(t, href, blog, state.contactLinks ?? [])}
        aside={state.formTicket && footerNewsletter
          ? <FooterNewsletter ticket={state.formTicket} />
          : undefined}
        bottom={
          <div data-e2e="site-languages">
            <LanguagePicker
              mode="links"
              languages={SITE_LANGUAGES}
              current={language}
              href={languageHref}
            />
          </div>
        }
      />
    </>
  )
}

/**
 * How the website writes a date and a number in `language`, in UTC, so the server's own locale and
 * zone never change what a page says. English is British English, like its prose: `16 Oct 2026`.
 */
export function siteFormat(language: Language): Formatters {
  let format = SITE_FORMATS.get(language)
  if (!format) {
    format = createFormatters({ locale: language === `en` ? `en-GB` : language, timeZone: `UTC` })
    SITE_FORMATS.set(language, format)
  }
  return format
}

const SITE_FORMATS = new Map<Language, Formatters>()

/**
 * The footer's link columns: what the product is, the developers' reading, the ways to work with
 * Anton (the three service pages, contact and about), the legal pages and, once the operator has
 * added any, the contact links. The source and the install guide join the developers' column only
 * at a stage that has them.
 */
function footerGroups(
  t: Translator<string>,
  href: (path: string) => string,
  blog: boolean,
  contactLinks: readonly PublicContactLink[],
): SiteFooterGroup[] {
  const stage = stageActions()
  const contact: SiteFooterGroup[] = contactLinks.length > 0
    ? [{ title: t.t(`SiteFooter.contact`), links: contactFooterLinks(contactLinks) }]
    : []
  return [
    {
      title: t.t(`SiteFooter.product`),
      links: [
        { label: t.t(`SiteNav.howItWorks`), href: href(`/how-it-works`) },
        { label: t.t(`SiteFooter.security`), href: href(`/security`) },
        { label: t.t(`SiteNav.pricing`), href: href(`/pricing`) },
        { label: t.t(`SiteFooter.compare`), href: href(`/compare`) },
      ],
    },
    {
      title: t.t(`SiteFooter.learn`),
      links: [
        { label: t.t(`SiteNav.developers`), href: href(`/developers`) },
        { label: t.t(`SiteFooter.docs`), href: href(DOCS_PATH) },
        ...(stage.install ? [{ label: t.t(`SiteFooter.install`), href: href(stage.install) }] : []),
        ...(stage.source
          ? [{ label: t.t(`SiteNav.github`), href: stage.source, external: true }]
          : []),
        ...(blog ? [{ label: t.t(`SiteNav.blog`), href: href(BLOG_PATH) }] : []),
        { label: t.t(`SiteFooter.changelog`), href: href(CHANGELOG_PATH) },
      ],
    },
    {
      title: t.t(`SiteFooter.author`),
      links: [
        { label: t.t(`Service.setupCrumb`), href: href(servicePath(`setup`)) },
        { label: t.t(`Service.managedCrumb`), href: href(servicePath(`managed`)) },
        { label: t.t(`Service.teamCrumb`), href: href(servicePath(`team-workflow`)) },
        { label: t.t(`SiteNav.contact`), href: href(CONTACT_PATH) },
        { label: t.t(`SiteFooter.about`), href: href(`/about`) },
      ],
    },
    {
      title: t.t(`SiteFooter.legal`),
      links: [
        { label: t.t(`SiteFooter.privacy`), href: href(`/privacy`) },
        { label: t.t(`SiteFooter.terms`), href: href(`/terms`) },
      ],
    },
    ...contact,
  ]
}

/** What a legal page hands {@link LegalPage}: its frame's props, with its title and summary. */
export interface LegalPageProps extends Omit<SiteFrameProps, "head"> {
  title: string
  /** The `<title>` and social title, when it says more than the `h1`. Defaults to `title`. */
  headTitle?: string
  description: string
  /** The day the text last changed, `YYYY-MM-DD`: shown as `10 November 2026` and in the JSON-LD. */
  updated: string
  /** The page's `h2` anchors, for its table of contents. */
  sections: readonly { label: string; href: string }[]
  /** A line under the date, such as what the page covers. */
  lead?: ComponentChildren
  /** The page's Open Graph card: the legal pages' unless set. */
  og?: OgImageKey
}

/**
 * A translated page's `WebPage` entity: its head, the day it last changed and its author, about
 * the product. `head` is the one the page's `<head>` uses, so the two never differ.
 */
export function webPageJsonLd(
  origin: string,
  language: Language,
  path: string,
  head: { title: string; description: string },
  dateModified: string,
): unknown {
  const url = `${origin}${localePath(language, path)}`
  return {
    "@type": `WebPage`,
    "@id": `${url}#webpage`,
    url,
    name: head.title,
    description: head.description,
    inLanguage: language,
    dateModified,
    author: { "@id": PERSON_JSON_LD["@id"] },
    about: { "@id": softwareId(origin) },
  }
}

/**
 * A legal page's structured data: the page itself, part of the site the home page declares, and
 * its place under the home page.
 */
function legalPageJsonLd(
  origin: string,
  path: string,
  crumb: string,
  name: string,
  description: string,
  updated: string,
): unknown[] {
  const url = `${origin}${path}`
  return [
    {
      "@type": `WebPage`,
      "@id": `${url}#webpage`,
      url,
      name,
      description,
      inLanguage: DEFAULT_LANGUAGE,
      dateModified: updated,
      isPartOf: { "@id": `${origin}/#website` },
    },
    siteBreadcrumbsJsonLd(origin, path, crumb),
  ]
}

/**
 * A page whose text exists in the default language only: the privacy policy, the terms or the API
 * reference. Its title, the date it last changed, an optional `lead`, and its text in one reading
 * column, marked as the default language's. At another language's address the frame speaks that
 * language, a line says the text is in English only, and the canonical address is the default
 * language's: a machine translation of a contract is a legal risk. Headings, lists and links
 * inside `children` get the page's prose styles.
 */
export function LegalPage(
  { state, path, title, headTitle, description, updated, sections, lead, og = `legal`, children }:
    LegalPageProps,
): JSX.Element {
  const { t, language } = useSite()
  const en = siteEnglishText()
  return (
    <SiteFrame
      state={state}
      path={path}
      head={{
        title: headTitle ?? title,
        description,
        oneLanguage: true,
        og,
        jsonLd: legalPageJsonLd(
          state.webAppOrigin,
          path,
          title,
          headTitle ?? title,
          description,
          updated,
        ),
      }}
    >
      <div class="mx-auto flex w-full max-w-6xl flex-col gap-8 px-4 py-12 sm:px-6 lg:px-8 lg:py-16">
        {language !== DEFAULT_LANGUAGE && (
          <p class="text-sm text-muted" data-e2e="english-only">{t.t(`LegalPage.englishOnly`)}</p>
        )}
        {/* A box, not `contents`: the column lays out left to right only if it is its own flex. */}
        <div lang={DEFAULT_LANGUAGE} dir="ltr" class="flex flex-col gap-8">
          <header class="flex max-w-3xl flex-col gap-4">
            <h1 class="text-3xl font-semibold tracking-tight lg:text-4xl">{title}</h1>
            <p class="font-mono text-sm text-muted">
              {en.t(`LegalPage.updated`, { date: CHANGELOG_FORMAT.date(updated, `long`) })}
            </p>
            {lead}
          </header>
          <div class="grid gap-8 lg:grid-cols-4">
            <div class="lg:order-2 lg:sticky lg:top-24 lg:self-start">
              <OnThisPage links={sectionLinks(sections)} label={en.t(`OnThisPage.title`)} />
            </div>
            {/* Links in the text only: a heading's anchor (Prose's `anchors`) and a link inside a heading keep their own style. */}
            <article class="flex min-w-0 max-w-3xl flex-col gap-4 lg:order-1 lg:col-span-3 [&_a:not([data-prose-anchor],:is(h2,h3,h4)_a)]:text-primary [&_a:not([data-prose-anchor],:is(h2,h3,h4)_a)]:underline [&_h2]:mt-6 [&_h2]:scroll-mt-16 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_li]:text-pretty [&_p]:text-pretty [&_ul]:list-disc [&_ul]:space-y-2 [&_ul]:ps-6">
              {children}
            </article>
          </div>
        </div>
      </div>
    </SiteFrame>
  )
}

/**
 * A page's sections as `OnThisPage` links, each counted in Umami as an `on-this-page` click with its
 * section's id, so every list on the site reports the same event.
 */
export function sectionLinks(
  sections: readonly { label: string; href: string }[],
): OnThisPageLink[] {
  return sections.map(({ label, href }) => ({
    label,
    href,
    "data-umami-event": `on-this-page`,
    "data-umami-event-section": href.slice(1),
  }))
}

/** The footer's newsletter: a heading, one line on what it sends, and {@link NewsletterForm}. */
function FooterNewsletter({ ticket }: { ticket: string }): JSX.Element {
  const { t } = useSite()
  return (
    <section aria-labelledby="footer-news" class="flex flex-col gap-3">
      <h2 id="footer-news" class="text-sm font-semibold">{t.t(`FooterNewsletter.title`)}</h2>
      <p class="text-sm text-muted">{t.t(`FooterNewsletter.lead`, { site: SITE_NAME })}</p>
      <NewsletterForm id="footer" ticket={ticket} />
    </section>
  )
}

/**
 * The newsletter's one-field form: a real `<form method="post">` to the subscribe page in the
 * page's language, so it works without JavaScript and answers in that language. `id` names its
 * field (`<id>-email`) and its `data-e2e` hooks, so two forms never share an id; a page shows at
 * most one besides the footer's, and hides the footer's then (`SiteFrameProps.footerNewsletter`).
 * The field and button sit side by side where the form has room, and stack where it does not.
 * The button offers new posts unless `submit` says what the form offers there instead, as the
 * developers' page does with the stage's opening.
 * `ticket` is the page view's `State.formTicket`, posted as a hidden field.
 */
export function NewsletterForm(
  { id, ticket, submit }: { id: string; ticket: string; submit?: string },
): JSX.Element {
  const { t, href, language } = useSite()
  return (
    <div class="@container">
      <form
        method="post"
        action={href(FORM_ACTIONS.subscribe)}
        class="flex flex-col gap-2 @lg:flex-row"
        data-analytics-submit="newsletter-subscribe"
      >
        {honeypotField(HONEYPOT_FIELD_NAME, t.t(`NewsletterForm.honeypot`))}
        <input type="hidden" name="list" value={DEFAULT_SUBSCRIBER_LIST} />
        <input type="hidden" name="language" value={language} />
        <input type="hidden" name="ticket" value={ticket} />
        <label for={`${id}-email`} class="sr-only">{t.t(`NewsletterForm.email`)}</label>
        <Input
          id={`${id}-email`}
          name="email"
          type="email"
          autocomplete="email"
          placeholder={t.t(`NewsletterForm.placeholder`)}
          required
          class="min-w-0 @lg:flex-1"
          data-e2e={`${id}-subscribe-email`}
        />
        <Button
          type="submit"
          variant="secondary"
          class="@lg:shrink-0 @lg:whitespace-nowrap"
          data-e2e={`${id}-subscribe-submit`}
        >
          {submit ?? t.t(`NewsletterForm.submitPosts`)}
        </Button>
      </form>
    </div>
  )
}
