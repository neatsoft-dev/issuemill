import type { ComponentChildren, JSX } from "preact"
import { Head } from "@spy4x/preact-server"
import type { PublicContactLink } from "@domain/contact-links"
import type { Language } from "@domain/identity"
import { DEFAULT_SUBSCRIBER_LIST } from "@domain/subscribers"
import { IconGitHub } from "@spy4x/preact-icons"
import { BrandMark } from "@spy4x/preact-ui/brand-mark"
import { Button } from "@spy4x/preact-ui/button"
import { FormatContext } from "@spy4x/preact-ui/format"
import { Input } from "@spy4x/preact-ui/input"
import { LanguagePicker } from "@spy4x/preact-ui/language-picker"
import type { OnThisPageLink } from "@spy4x/preact-ui/on-this-page"
import { SEOHead } from "@spy4x/preact-system/seo-head"
import { SiteFooter, type SiteFooterGroup } from "@spy4x/preact-system/site-footer"
import { SiteHeader } from "@spy4x/preact-system/site-header"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { createFormatters, type Formatters } from "@spy4x/time/format"
import { FORM_ACTIONS, SCREEN_PATHS } from "@ui/progressive.tsx"
import { BLOG_PATH, RSS_PATH } from "./blog.ts"
import { AUTHOR_URL, REPOSITORY_URL, SITE_ICON, SITE_NAME } from "./brand.ts"
import { contactFooterLinks } from "./contact-links.ts"
import { HIRE_PAGE_URL } from "./hire.ts"
import {
  DEFAULT_LANGUAGE,
  isSiteLanguage,
  localePath,
  ogLocale,
  SITE_LANGUAGES,
} from "./languages.ts"
import { useSite } from "./use-site.tsx"
import type { State } from "./utils.ts"

export { AUTHOR_URL, REPOSITORY_URL, SITE_ICON, SITE_NAME }

/** The SPA's sign-in page: the website has no session, the product signs its owner in. */
export function spaLinks(spaOrigin: string): { signIn: string } {
  return { signIn: `${spaOrigin}${SCREEN_PATHS.signIn}` }
}

/** The id of the product's one entity, which the home page's structured data points at. */
export function softwareId(origin: string): string {
  return `${origin}/#software`
}

/** Ringmaster as one JSON-LD entity: the software and its source code under one id. */
export function softwareJsonLd(origin: string, description: string): unknown {
  return {
    "@type": [`SoftwareApplication`, `SoftwareSourceCode`],
    "@id": softwareId(origin),
    name: SITE_NAME,
    url: `${origin}/`,
    description,
    applicationCategory: `DeveloperApplication`,
    operatingSystem: `Linux (Docker)`,
    codeRepository: REPOSITORY_URL,
    programmingLanguage: `TypeScript`,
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
  jobTitle: `Senior full-stack engineer`,
  sameAs: [
    `https://www.upwork.com/freelancers/ashubin`,
    `https://github.com/spy4x`,
    `https://www.linkedin.com/in/anton-shubin`,
    `https://www.youtube.com/@anton-shubin`,
    `https://www.youtube.com/@anton-shubin-live`,
    `https://x.com/spy4x`,
  ],
  worksFor: {
    "@type": `Organization`,
    "@id": `https://neatsoft.dev/#org`,
    name: `NeatSoft PTE LTD`,
    url: `https://neatsoft.dev`,
  },
} as const

/** The title and description of one page, for its `<head>` and its social previews. */
export interface SitePageHead {
  title: string
  description: string
  /** Keeps the page out of search results, as for the error page or a mailed link's page. */
  noindex?: boolean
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
  /** An image of the page's own, such as a blog post's card or cover, for its social previews. */
  image?: { url: string; alt: string; width?: number; height?: number }
  /** The Open Graph type: `article` for a blog post. Defaults to `website`. */
  ogType?: `website` | `article`
  /** Structured data about the page, such as the software, for its JSON-LD graph. */
  jsonLd?: readonly unknown[]
}

/**
 * A page's `<title>`: its own title, then the site's name, unless the title names the site
 * already, so no title says "Ringmaster" twice.
 */
export function pageTitle(title: string): string {
  return title.includes(SITE_NAME) ? title : `${title} · ${SITE_NAME}`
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
  head: Pick<SitePageHead, "noindex" | "alternates">,
): { hreflang: string; href: string }[] {
  if (head.noindex) return []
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
   * The request's state: the website's own origin for canonical links, the SPA's for sign-in, and
   * whether the header shows the blog and the footer the newsletter.
   */
  state: Pick<
    State,
    "webAppOrigin" | "spaOrigin" | "newsletter" | "blog" | "blogLanguages" | "contactLinks"
  >
  /**
   * The page's path on this website in the default language, such as `/`. The frame puts the
   * page's language in front of it for the canonical address and the links.
   */
  path: string
  head: SitePageHead
  /**
   * Leaves the newsletter out of the footer, for a page that already shows the form in its
   * content, so the page does not offer the same form twice.
   */
  footerNewsletter?: boolean
  children: ComponentChildren
}

/**
 * The frame of every page of the public website: its head tags, a link that skips to the content,
 * the header with the blog (once a post is live), the language menu and the way to sign in, the
 * content as full-width bands, and the footer with the source, the language links and, while the
 * API takes subscriptions, the newsletter form. Every link and form works with JavaScript turned
 * off, and every link to another page of the site keeps the page's language.
 */
export function SiteFrame(
  { state, path, head, footerNewsletter = true, children }: SiteFrameProps,
): JSX.Element {
  const { t, language, href } = useSite()
  const spa = spaLinks(state.spaOrigin)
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
  return (
    <>
      <Head>
        <SEOHead
          title={pageTitle(head.title)}
          description={head.description}
          canonical={`${origin}${localePath(language, path)}`}
          ogType={head.ogType}
          ogImage={head.image?.url}
          imageAlt={head.image?.alt}
          imageWidth={head.image?.width}
          imageHeight={head.image?.height}
          siteName={SITE_NAME}
          locale={ogLocale(language)}
          noindex={head.noindex}
          jsonLd={head.jsonLd}
          alternates={languageAlternates(origin, path, head)
            .map(({ hreflang, href }) => ({ lang: hreflang, url: href }))}
        />
        {blog && (
          <link
            rel="alternate"
            type="application/rss+xml"
            title={t.t(`Blog.name`, { site: SITE_NAME })}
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
      <SiteHeader
        class="lg:sticky lg:top-0 lg:z-20"
        currentPath={href(path)}
        brand={
          <a href={href(`/`)} class="rounded-control" data-e2e="site-brand">
            <BrandMark Icon={SITE_ICON} name={SITE_NAME} />
          </a>
        }
        links={[
          ...(blog ? [{ label: t.t(`SiteNav.blog`), href: href(BLOG_PATH) }] : []),
          { label: t.t(`SiteNav.github`), href: REPOSITORY_URL, Icon: IconGitHub },
        ]}
        actions={
          <>
            <div data-e2e="site-header-languages">
              <LanguagePicker
                mode="menu"
                languages={SITE_LANGUAGES}
                current={language}
                href={languageHref}
              />
            </div>
            <Button href={spa.signIn} size="sm" data-e2e="site-sign-in">
              {t.t(`SiteFrame.signIn`)}
            </Button>
          </>
        }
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
        groups={footerGroups(t, href, spa, blog, state.contactLinks ?? [])}
        aside={state.newsletter && footerNewsletter ? <FooterNewsletter /> : undefined}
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
function siteFormat(language: Language): Formatters {
  let format = SITE_FORMATS.get(language)
  if (!format) {
    format = createFormatters({ locale: language === `en` ? `en-GB` : language, timeZone: `UTC` })
    SITE_FORMATS.set(language, format)
  }
  return format
}

const SITE_FORMATS = new Map<Language, Formatters>()

/**
 * The footer's link columns: the blog once a post is live, the way in, the source, Anton's offer to
 * set the workflow up for a team, and, once the operator has added any, the contact links.
 */
function footerGroups(
  t: Translator<string>,
  href: (path: string) => string,
  spa: { signIn: string },
  blog: boolean,
  contactLinks: readonly PublicContactLink[],
): SiteFooterGroup[] {
  const contact: SiteFooterGroup[] = contactLinks.length > 0
    ? [{ title: t.t(`SiteFooter.contact`), links: contactFooterLinks(contactLinks) }]
    : []
  return [
    {
      title: t.t(`SiteFooter.product`),
      links: [
        ...(blog ? [{ label: t.t(`SiteNav.blog`), href: href(BLOG_PATH) }] : []),
        { label: t.t(`SiteFrame.signIn`), href: spa.signIn },
      ],
    },
    {
      title: t.t(`SiteFooter.openSource`),
      links: [
        { label: t.t(`SiteFooter.source`), href: REPOSITORY_URL, external: true },
        { label: t.t(`SiteFooter.issue`), href: `${REPOSITORY_URL}/issues`, external: true },
      ],
    },
    {
      title: t.t(`SiteFooter.help`),
      links: [{
        label: t.t(`SiteFooter.hire`),
        href: HIRE_PAGE_URL,
        external: true,
        externalHint: t.t(`SiteNav.hireHint`),
      }],
    },
    ...contact,
  ]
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
function FooterNewsletter(): JSX.Element {
  const { t } = useSite()
  return (
    <section aria-labelledby="footer-news" class="flex flex-col gap-3">
      <h2 id="footer-news" class="text-sm font-semibold">{t.t(`FooterNewsletter.title`)}</h2>
      <p class="text-sm text-muted">{t.t(`FooterNewsletter.lead`, { site: SITE_NAME })}</p>
      <NewsletterForm id="footer" />
    </section>
  )
}

/**
 * The newsletter's one-field form: a real `<form method="post">` to the subscribe page in the
 * page's language, so it works without JavaScript and answers in that language. `id` names its
 * field (`<id>-email`) and its `data-e2e` hooks, so two forms never share an id; a page shows at
 * most one besides the footer's, and hides the footer's then (`SiteFrameProps.footerNewsletter`).
 */
export function NewsletterForm({ id }: { id: string }): JSX.Element {
  const { t, href, language } = useSite()
  return (
    <form
      method="post"
      action={href(FORM_ACTIONS.subscribe)}
      class="flex gap-2"
      data-analytics-submit="newsletter-subscribe"
    >
      <input type="hidden" name="list" value={DEFAULT_SUBSCRIBER_LIST} />
      <input type="hidden" name="language" value={language} />
      <label for={`${id}-email`} class="sr-only">{t.t(`NewsletterForm.email`)}</label>
      <Input
        id={`${id}-email`}
        name="email"
        type="email"
        autocomplete="email"
        placeholder={t.t(`NewsletterForm.placeholder`)}
        required
        data-e2e={`${id}-subscribe-email`}
      />
      <Button type="submit" variant="secondary" data-e2e={`${id}-subscribe-submit`}>
        {t.t(`NewsletterForm.submit`)}
      </Button>
    </form>
  )
}
