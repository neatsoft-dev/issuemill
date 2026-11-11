import type { DocsNavGroup } from "@spy4x/preact-ui/docs-nav"
import { type MarkdownHeading, renderMarkdown } from "@spy4x/platform/universal/markdown"
import { readingMinutes } from "@spy4x/platform/universal/text"
import { API_DOCS_PATH } from "./api-docs.ts"
import { REPOSITORY_URL, SITE_NAME } from "./brand.ts"
import { CHANGELOG } from "./changelog.ts"
import apiErrors from "../../docs/api-errors.md" with { type: "text" }
import backups from "../../docs/backups.md" with { type: "text" }
import certificates from "../../docs/certificates.md" with { type: "text" }
import deploy from "../../docs/deploy.md" with { type: "text" }
import operatorAccess from "../../docs/operator-access.md" with { type: "text" }
import releases from "../../docs/releases.md" with { type: "text" }
import restore from "../../docs/restore.md" with { type: "text" }
import securityHeaders from "../../docs/security-headers.md" with { type: "text" }
import settings from "../../docs/settings.md" with { type: "text" }
import startWithRingmaster from "../../docs/start-with-ringmaster.md" with { type: "text" }

/** The docs' index. */
export const DOCS_PATH = `/docs`

/**
 * The address of the website the docs' own pointer lines name (`docs/*.md`, the README). The
 * guides came from Seed unchanged, and Seed's website publishes them too; this website drops the
 * line from the page it draws.
 */
export const DOCS_SITE_ORIGIN = `https://seedsaas.com`

/** One published guide: its file under `docs/` without `.md`, and its line on the index. */
export interface PublishedDoc {
  slug: string
  summary: string
  /**
   * Written for this website alone, so Seed's website has no copy to point at. Such a file has no
   * pointer line until this website has a public address of its own.
   */
  own?: true
}

/**
 * The guides the website publishes at `/docs/<slug>`: how to start, and the ones on running your
 * own copy of Ringmaster. Every other file under `docs/` stays in the repository only: the guides
 * on building with Seed, the handoff, the design and product documents and the decisions. A file
 * listed here needs its import below, its line in `.dockerignore` and `infra/deploy/include.txt`,
 * and the pointer line at its top unless it is `own` (`docs-site.test.ts` checks all four).
 */
export const PUBLISHED_DOCS: readonly { title: string; docs: readonly PublishedDoc[] }[] = [
  {
    title: `Start`,
    docs: [
      {
        slug: `start-with-ringmaster`,
        summary: `What you can do today, while sign-ups are closed.`,
        own: true,
      },
    ],
  },
  {
    title: `Self-host`,
    docs: [
      { slug: `deploy`, summary: `From a fresh server to a healthy deployment with HTTPS.` },
      { slug: `certificates`, summary: `How each host gets its certificate, and retrying one.` },
      {
        slug: `operator-access`,
        summary: `The first administrator, roles, and opening Grafana.`,
      },
      { slug: `releases`, summary: `A version tag publishes the images to Docker Hub.` },
      { slug: `backups`, summary: `Turn on the daily backup, and rehearse it.` },
      { slug: `restore`, summary: `Bring back the database, the files and the push keys.` },
    ],
  },
  {
    title: `Reference`,
    docs: [
      { slug: `settings`, summary: `Every variable of the env file.` },
      { slug: `api-errors`, summary: `The one error body every failed API answer has.` },
      {
        slug: `security-headers`,
        summary: `The headers every answer of the API, SPA and MPA sends.`,
      },
    ],
  },
]

/** Each published guide's Markdown, by slug. */
const SOURCES: Readonly<Record<string, string>> = {
  "api-errors": apiErrors,
  backups,
  certificates,
  deploy,
  "operator-access": operatorAccess,
  releases,
  restore,
  "security-headers": securityHeaders,
  settings,
  "start-with-ringmaster": startWithRingmaster,
}

/** One published guide, ready to draw. */
export interface SiteDoc {
  slug: string
  /** The file's `#` heading. */
  title: string
  /** The group it is listed under, such as `Start` or `Self-host`. */
  group: string
  /** Its line on the index. */
  summary: string
  /** Its first sentence, at most 155 characters, for the meta description. */
  description: string
  /** The body as HTML, its links rewritten for the website (`rewriteDocLinks`). */
  html: string
  headings: MarkdownHeading[]
  minutes: number
  /** The file, from the repository's root. */
  source: string
  /** The file's last commit, ISO 8601, from `deno task changelog`; `undefined` without it. */
  updated?: string
}

/**
 * A guide's pointer to its copy on the website, the line under its heading, or `undefined` for a
 * guide of this website alone (`PublishedDoc.own`), which has none.
 */
export function pointerLine(slug: string): string | undefined {
  if (PUBLISHED_DOCS.some((group) => group.docs.some((doc) => doc.slug === slug && doc.own))) {
    return undefined
  }
  const url = `${DOCS_SITE_ORIGIN}${DOCS_PATH}/${slug}`
  return `> Also on the website: [${url.replace(`https://`, ``)}](${url}).`
}

/** Every published slug, in reading order. */
export const DOC_SLUGS: readonly string[] = PUBLISHED_DOCS.flatMap((group) =>
  group.docs.map(({ slug }) => slug)
)

const PUBLISHED = new Set(DOC_SLUGS)

/** Whether `slug` names a published guide. */
export function isPublishedDoc(slug: string): boolean {
  return PUBLISHED.has(slug)
}

/** An address that leaves this repository's files: another site, a mail, a protocol-relative one. */
const ELSEWHERE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i

/** The external-link mark after a link to GitHub, as `SiteHeader` draws one: an arrow, hidden from readers. */
const EXTERNAL_MARK =
  `<span aria-hidden="true" data-doc-external=""> ↗</span><span class="sr-only"> (on GitHub)</span>`

/**
 * `html` with each link of the guide `docs/<slug>.md` pointed at its place on the website: a
 * published guide at `localize("/docs/<slug>")`, the API reference at its page, an anchor in the
 * page as it is, a root-absolute address such as `/blog` at that page of the website in the page's
 * language, and any other file of the repository at that file on GitHub at `main`, marked as
 * leaving the site. Links to other sites are left alone.
 */
export function rewriteDocLinks(
  html: string,
  localize: (path: string) => string,
  self?: string,
): string {
  return html.replace(
    /<a href="([^"]*)"([^>]*)>([\s\S]*?)<\/a>/g,
    (link, href: string, rest, text) => {
      if (href.startsWith(`#`)) {
        return self === undefined ? link : `<a href="${siteAnchor(self, href)}"${rest}>${text}</a>`
      }
      if (ELSEWHERE.test(href)) return link
      const target = new URL(href.replaceAll(`&amp;`, `&`), `https://repo.invalid/docs/`)
      const path = decodeURIComponent(target.pathname)
      const doc = /^\/docs\/([^/]+)\.md$/.exec(path)?.[1]
      if (doc !== undefined && isPublishedDoc(doc)) {
        const hash = siteAnchor(doc, target.hash)
        return `<a href="${localize(`${DOCS_PATH}/${doc}`)}${hash}"${rest}>${text}</a>`
      }
      if (path === `/docs/token-api.md`) {
        return `<a href="${localize(API_DOCS_PATH)}${target.hash}"${rest}>${text}</a>`
      }
      if (href.startsWith(`/`)) {
        return `<a href="${
          localize(`${target.pathname}${target.search}`)
        }${target.hash}"${rest}>${text}</a>`
      }
      const kind = path.endsWith(`/`) ? `tree` : `blob`
      const url = `${REPOSITORY_URL}/${kind}/main${target.pathname}${target.hash}`
      return `<a href="${url}" rel="noopener noreferrer"${rest}>${text}${EXTERNAL_MARK}</a>`
    },
  )
}

/** A heading's anchor as GitHub writes it: lower case, punctuation dropped, spaces as hyphens. */
function githubAnchor(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, ``).replace(/\s/g, `-`)
}

/** A guide's Markdown without its `#` heading and its pointer line, which the page draws itself. */
function docBody(source: string): string {
  return source.replace(/^# .*\n/m, ``).replace(/^> Also on the website: .*\n/m, ``)
}

const HEADINGS = new Map<string, MarkdownHeading[]>()

/**
 * `hash` (`#…` or empty) pointed at its heading in the published guide `slug`. The guides are
 * written for GitHub, whose anchors drop a `/` that the website's ids turn into a hyphen, so an
 * anchor that names no id here but matches a heading the GitHub way becomes that heading's id.
 */
function siteAnchor(slug: string, hash: string): string {
  const anchor = decodeURIComponent(hash.slice(1))
  if (anchor === ``) return hash
  let headings = HEADINGS.get(slug)
  if (!headings) HEADINGS.set(slug, headings = renderMarkdown(docBody(SOURCES[slug])).headings)
  if (headings.some(({ id }) => id === anchor)) return hash
  const heading = headings.find(({ text }) => githubAnchor(text) === anchor)
  return heading ? `#${heading.id}` : hash
}

/** The first sentence of `markdown`'s first paragraph, as plain text of at most 155 characters. */
export function firstSentence(markdown: string): string | undefined {
  const paragraph = markdown.split(/\n\s*\n/).map((block) => block.trim())
    .find((block) => block !== `` && !/^(?:#|>|\||[-*+] |\d+\. |```|<)/.test(block))
  if (paragraph === undefined) return undefined
  const text = paragraph.replace(/\s+/g, ` `)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, `$1`)
    .replace(/[`*_]/g, ``)
  const sentence = /^.*?[.!?](?=\s|$)/.exec(text)?.[0] ?? text
  if (sentence.length <= 155) return sentence
  return `${sentence.slice(0, 154).replace(/\s+\S*$/, ``)}…`
}

const CACHE = new Map<string, SiteDoc>()

/**
 * The published guide `slug`, rendered for the page in the language `localize` writes addresses
 * in, or `undefined` for any other name: an internal doc answers 404 like an unknown one.
 */
export function readDoc(slug: string, localize: (path: string) => string): SiteDoc | undefined {
  if (!isPublishedDoc(slug)) return undefined
  const key = `${localize(``)}:${slug}`
  const cached = CACHE.get(key)
  if (cached) return cached
  const source = SOURCES[slug]
  const group = PUBLISHED_DOCS.find((entry) => entry.docs.some((doc) => doc.slug === slug))!
  const title = /^# (.+)$/m.exec(source)?.[1].trim() ?? slug
  const body = docBody(source)
  const { html, headings } = renderMarkdown(body)
  const path = `docs/${slug}.md`
  const doc: SiteDoc = {
    slug,
    title,
    group: group.title,
    summary: group.docs.find((entry) => entry.slug === slug)!.summary,
    description: firstSentence(body) ??
      `${title}: how it works in ${SITE_NAME}, and how to set it up.`,
    html: rewriteDocLinks(html, localize, slug),
    headings,
    minutes: readingMinutes(body),
    source: path,
    updated: CHANGELOG.docs[path],
  }
  CACHE.set(key, doc)
  return doc
}

/** The docs' side list, every published guide under its group, in `localize`'s language. */
export function docsNavGroups(localize: (path: string) => string): DocsNavGroup[] {
  return PUBLISHED_DOCS.map((group) => ({
    title: group.title,
    items: group.docs.map(({ slug }) => ({
      href: localize(`${DOCS_PATH}/${slug}`),
      title: readDoc(slug, localize)!.title,
    })),
  }))
}

/** The guides before and after `slug` in reading order, across the groups. */
export function docNeighbours(slug: string): { previous?: string; next?: string } {
  const index = DOC_SLUGS.indexOf(slug)
  return {
    previous: index > 0 ? DOC_SLUGS[index - 1] : undefined,
    next: index >= 0 && index < DOC_SLUGS.length - 1 ? DOC_SLUGS[index + 1] : undefined,
  }
}
