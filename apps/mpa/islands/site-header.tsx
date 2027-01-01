import type { JSX } from "preact"
import { IconGitHub } from "@spy4x/preact-icons"
import { BrandMark } from "@spy4x/preact-ui/brand-mark"
import { Button } from "@spy4x/preact-ui/button"
import { isCurrentLink, SiteHeader, type SiteHeaderLink } from "@spy4x/preact-system/site-header"
import { SITE_ICON, SITE_NAME } from "../brand.ts"
import LanguageMenu from "./language-menu.tsx"

/** What the page sends the header: addresses and translated words, all JSON. */
export interface SiteHeaderBarProps {
  /** The home page's address in the page's language: the brand links there. */
  home: string
  /** How it works, pricing, the developers' page and the blog once it is on. */
  links: SiteHeaderLink[]
  /** The page's own address, so its link gets `aria-current="page"`. */
  currentPath: string
  /** The language menu's props: the page's language, each language's address, its name. */
  languages: { current: string; hrefs: Record<string, string>; label: string }
  /** The source link, at a stage that opens it. */
  source?: { href: string; label: string }
  contact: { href: string; label: string }
  labels: { nav: string; menu: string }
}

/**
 * The website's header, as an island so it wakes in the browser: Escape then closes the phone
 * menu and puts focus back on its button, and so does a link inside it. Without JavaScript the
 * menu is the library's `<details>`, which opens and lists every link all the same. Its language
 * menu wakes with it, since an island inside an island is part of it.
 */
export default function SiteHeaderBar(
  { home, links, currentPath, languages, source, contact, labels }: SiteHeaderBarProps,
): JSX.Element {
  return (
    <SiteHeader
      class="sticky top-0 z-20"
      links={links}
      currentPath={currentPath}
      labels={labels}
      brand={
        <a
          href={home}
          class="flex items-center rounded-control max-sm:min-h-11 max-[374px]:text-sm"
          data-e2e="site-brand"
        >
          <BrandMark Icon={SITE_ICON} name={SITE_NAME} />
        </a>
      }
      phoneMenuFooter={source && (
        <div class="mt-3 border-t border-subtle pt-3 sm:hidden">
          <a
            href={source.href}
            class="flex min-h-11 items-center gap-2 rounded-control text-sm font-medium text-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-focus"
            data-e2e="site-phone-github"
          >
            <IconGitHub class="size-5 shrink-0" aria-hidden="true" />
            <span>{source.label}</span>
          </a>
        </div>
      )}
      actions={
        <div class="flex items-center gap-1 sm:gap-3">
          <div class="max-[374px]:hidden" data-e2e="site-header-languages">
            <LanguageMenu {...languages} />
          </div>
          {source && (
            <Button
              href={source.href}
              variant="icon"
              size="none"
              aria-label={source.label}
              title={source.label}
              // A phone's row has no room for it; the footer links the source on every page.
              class="size-9 max-sm:hidden"
              data-e2e="site-github"
            >
              <IconGitHub class="size-5" aria-hidden="true" />
            </Button>
          )}
          <Button
            href={contact.href}
            aria-current={isCurrentLink(contact.href, currentPath) ? `page` : undefined}
            class="whitespace-nowrap px-2 sm:px-3 max-sm:min-h-11"
            data-e2e="site-contact"
          >
            {contact.label}
          </Button>
        </div>
      }
    />
  )
}
