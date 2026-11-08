import type { ComponentChildren, JSX } from "preact"
import { Head } from "@spy4x/preact-server"
import type { PublicContactLink } from "@domain/contact-links"
import type { Language } from "@domain/identity"
import { IconGitHub } from "@spy4x/preact-icons"
import { BrandMark } from "@spy4x/preact-ui/brand-mark"
import { Button } from "@spy4x/preact-ui/button"
import { FormatContext } from "@spy4x/preact-ui/format"
import { LanguagePicker } from "@spy4x/preact-ui/language-picker"
import { SEOHead } from "@spy4x/preact-system/seo-head"
import { SiteFooter, type SiteFooterGroup } from "@spy4x/preact-system/site-footer"
import { SiteHeader } from "@spy4x/preact-system/site-header"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { createFormatters, type Formatters } from "@spy4x/time/format"
import { SCREEN_PATHS } from "@ui/progressive.tsx"
import { REPOSITORY_URL, SITE_ICON, SITE_NAME } from "./brand.ts"
import { contactFooterLinks } from "./contact-links.ts"
import {
  DEFAULT_LANGUAGE,
  isSiteLanguage,
  localePath,
  ogLocale,
  SITE_LANGUAGES,
} from "./languages.ts"
import { useSite } from "./use-site.tsx"
import type { State } from "./utils.ts"

export { REPOSITORY_URL, SITE_ICON, SITE_NAME }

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

/** The title and description of one page, for its `<head>` and its social previews. */
export interface SitePageHead {
  title: string
  description: string
  /** Keeps the page out of search results, as for the error page. */
  noindex?: boolean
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
 * its own address, then `x-default`, the default language's. Empty for a page kept out of search
 * results, and while the site serves one language.
 */
export function languageAlternates(
  origin: string,
  path: string,
  head: Pick<SitePageHead, "noindex">,
): { hreflang: string; href: string }[] {
  if (head.noindex || SITE_LANGUAGES.length < 2) return []
  return [
    ...SITE_LANGUAGES.map((language) => ({
      hreflang: language,
      href: `${origin}${localePath(language, path)}`,
    })),
    { hreflang: `x-default`, href: `${origin}${localePath(DEFAULT_LANGUAGE, path)}` },
  ]
}

/** What every page hands {@link SiteFrame}. */
export interface SiteFrameProps {
  /** The request's state: the website's own origin for canonical links, the SPA's for sign-in. */
  state: Pick<State, "webAppOrigin" | "spaOrigin" | "contactLinks">
  /**
   * The page's path on this website in the default language, such as `/`. The frame puts the
   * page's language in front of it for the canonical address and the links.
   */
  path: string
  head: SitePageHead
  children: ComponentChildren
}

/**
 * The frame of every page of the public website: its head tags, a link that skips to the content,
 * the header with the language menu and the way to sign in, the content as full-width bands, and
 * the footer with the source and the language links. Every link works with JavaScript turned off,
 * and every link to another page of the site keeps the page's language.
 */
export function SiteFrame({ state, path, head, children }: SiteFrameProps): JSX.Element {
  const { t, language, href } = useSite()
  const spa = spaLinks(state.spaOrigin)
  const origin = state.webAppOrigin
  const languageHref = (tag: string) =>
    localePath(isSiteLanguage(tag) ? tag : DEFAULT_LANGUAGE, path)
  return (
    <>
      <Head>
        <SEOHead
          title={pageTitle(head.title)}
          description={head.description}
          canonical={`${origin}${localePath(language, path)}`}
          siteName={SITE_NAME}
          locale={ogLocale(language)}
          noindex={head.noindex}
          jsonLd={head.jsonLd}
          alternates={languageAlternates(origin, path, head)
            .map(({ hreflang, href }) => ({ lang: hreflang, url: href }))}
        />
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
        links={[{ label: t.t(`SiteNav.github`), href: REPOSITORY_URL, Icon: IconGitHub }]}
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
        groups={footerGroups(t, spa, state.contactLinks ?? [])}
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
 * The footer's link columns: the way in, the source, and, once the operator has added any, the
 * contact links.
 */
function footerGroups(
  t: Translator<string>,
  spa: { signIn: string },
  contactLinks: readonly PublicContactLink[],
): SiteFooterGroup[] {
  const contact: SiteFooterGroup[] = contactLinks.length > 0
    ? [{ title: t.t(`SiteFooter.contact`), links: contactFooterLinks(contactLinks) }]
    : []
  return [
    {
      title: t.t(`SiteFooter.product`),
      links: [{ label: t.t(`SiteFrame.signIn`), href: spa.signIn }],
    },
    {
      title: t.t(`SiteFooter.openSource`),
      links: [
        { label: t.t(`SiteFooter.source`), href: REPOSITORY_URL, external: true },
        { label: t.t(`SiteFooter.issue`), href: `${REPOSITORY_URL}/issues`, external: true },
      ],
    },
    ...contact,
  ]
}
