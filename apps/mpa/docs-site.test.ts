import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { walk } from "@std/fs/walk"
import { fromFileUrl } from "@std/path"
import { REPOSITORY_URL } from "./brand.ts"
import { WATCH_ID } from "./islands/watch-button.tsx"
import { localePath } from "./languages.ts"
import {
  DOC_SLUGS,
  docNeighbours,
  isPublishedDoc,
  PUBLISHED_GUIDES,
  PUBLISHED_IMAGES,
  readDoc,
  rewriteDocLinks,
} from "./docs-site.ts"

const ROOT = fromFileUrl(new URL(`../../`, import.meta.url))
const english = (path: string) => path
const german = (path: string) => `/de${path}`
/** German addresses as the website writes them: the home page is `/de`, not `/de/`. */
const siteGerman = (path: string) => localePath(`de`, path)

/** A guide with a picture, for the picture test, in place of this product's own list. */
const GUIDES = [{
  title: `Guides`,
  docs: [{
    file: `docs/fixture-install.md`,
    slug: `install`,
    summary: `install`,
    text: `# Install\n`,
    pictures: { "fixture.svg": `<svg/>` },
  }],
}]

describe(`rewriteDocLinks`, () => {
  const rewrite = (href: string, localize = english, self?: string) =>
    rewriteDocLinks(`<p><a href="${href}">x</a></p>`, localize, self, undefined, REPOSITORY_URL)
  /** The same, with {@link GUIDES} as the published guides. */
  const rewriteIn = (href: string, localize = english) =>
    rewriteDocLinks(`<p><a href="${href}">x</a></p>`, localize, undefined, GUIDES, REPOSITORY_URL)

  it(`points a published guide at its page, in the page's language, with its anchor`, () => {
    expect(rewrite(`deploy.md`)).toBe(`<p><a href="/docs/deploy">x</a></p>`)
    expect(rewrite(`./deploy.md#releases`, german)).toBe(
      `<p><a href="/de/docs/deploy#releases">x</a></p>`,
    )
  })

  it(`points a relative picture at /docs/<file>, in no language, and leaves an address elsewhere alone`, () => {
    const picture = (src: string, localize = english, self?: string) =>
      rewriteDocLinks(`<p><img src="${src}" alt="x"></p>`, localize, self, GUIDES)

    expect(picture(`fixture.svg`)).toBe(`<p><img src="/docs/fixture.svg" alt="x"></p>`)
    expect(picture(`./fixture.svg`, german, `install`)).toBe(
      `<p><img src="/docs/fixture.svg" alt="x"></p>`,
    )
    for (
      const src of [`https://example.com/a.svg`, `data:image/svg+xml,x`, `//example.com/a.svg`]
    ) {
      expect(picture(src, german, `install`), src).toBe(`<p><img src="${src}" alt="x"></p>`)
    }
  })

  it(`points a link to a published picture at /docs/<file>, in no language, and any other picture at GitHub`, () => {
    expect(rewriteIn(`fixture.svg`, german)).toBe(`<p><a href="/docs/fixture.svg">x</a></p>`)
    expect(rewrite(`x.svg`, german)).toContain(`href="${REPOSITORY_URL}/blob/main/docs/x.svg"`)
  })

  it(`points a root-absolute address at that page of the website, in the page's language`, () => {
    expect(rewrite(`/blog`)).toBe(`<p><a href="/blog">x</a></p>`)
    expect(rewrite(`/blog`, siteGerman)).toBe(`<p><a href="/de/blog">x</a></p>`)
    expect(rewrite(`/#demo`, siteGerman)).toBe(`<p><a href="/de#demo">x</a></p>`)
    expect(rewrite(`/subscribe?from=docs`, siteGerman))
      .toBe(`<p><a href="/de/subscribe?from=docs">x</a></p>`)
  })

  it(`points an internal doc and any other file at GitHub, marked as leaving the site`, () => {
    const handoff = rewrite(`handoff.md#traps`)
    expect(handoff).toContain(`href="${REPOSITORY_URL}/blob/main/docs/handoff.md#traps"`)
    expect(handoff).toContain(`rel="noopener noreferrer"`)
    expect(handoff).toContain(`<span class="sr-only"> (on GitHub)</span>`)
    expect(rewrite(`../apps/mpa/`)).toContain(`href="${REPOSITORY_URL}/tree/main/apps/mpa/"`)
    expect(rewrite(`../README.md`)).toContain(`href="${REPOSITORY_URL}/blob/main/README.md"`)
  })

  it(`points an anchor written the GitHub way at the website's id of that heading`, () => {
    // GitHub drops the apostrophe of "The SPA's policy"; the website turns it into a hyphen.
    expect(rewrite(`#the-spas-policy`, english, `security-headers`))
      .toBe(`<p><a href="#the-spa-s-policy">x</a></p>`)
    expect(rewrite(`security-headers.md#the-spas-policy`))
      .toBe(`<p><a href="/docs/security-headers#the-spa-s-policy">x</a></p>`)
  })

  it(`resolves the links of a guide in a subfolder of docs/ against that folder`, () => {
    const guide = (file: string, slug: string, text = `# ${slug}\n`) => ({
      file,
      slug,
      summary: slug,
      text,
    })
    const groups = [{
      title: `Guides`,
      docs: [
        guide(`docs/product/install.md`, `install`),
        guide(`docs/product/backups.md`, `backups`, `# Backups\n\n## Daily runs\n`),
        guide(`docs/deploy.md`, `deploy`),
      ],
    }]
    const html = [
      `backups.md#daily-runs`,
      `./backups.md`,
      `../deploy.md`,
      `../handoff.md`,
      `../token-api.md`,
    ]
      .map((href) => `<a href="${href}">x</a>`).join(``)

    const links = [
      ...rewriteDocLinks(html, german, `install`, groups, REPOSITORY_URL).matchAll(
        /href="([^"]*)"/g,
      ),
    ].map((match) => match[1])

    expect(links).toEqual([
      `/de/docs/backups#daily-runs`,
      `/de/docs/backups`,
      `/de/docs/deploy`,
      `${REPOSITORY_URL}/blob/main/docs/handoff.md`,
      `${REPOSITORY_URL}/blob/main/docs/token-api.md`,
    ])
  })

  it(`handles a malformed % escape as written instead of throwing`, () => {
    expect(rewrite(`a%zz.md`)).toContain(`href="${REPOSITORY_URL}/blob/main/docs/a%zz.md"`)
    expect(rewriteIn(`fixture-install.md#bad%anchor`))
      .toBe(`<p><a href="/docs/install#bad%anchor">x</a></p>`)
  })

  it(`leaves an anchor in the page and a link to another site as they are`, () => {
    expect(rewrite(`#limits`)).toBe(`<p><a href="#limits">x</a></p>`)
    expect(rewrite(`https://stripe.com/docs`)).toBe(
      `<p><a href="https://stripe.com/docs">x</a></p>`,
    )
    expect(rewrite(`mailto:hi@example.com`)).toBe(`<p><a href="mailto:hi@example.com">x</a></p>`)
  })
})

describe(`the published guides`, () => {
  it(`publishes the guides of docs/README.md and never an internal doc`, () => {
    expect(DOC_SLUGS).toContain(`deploy`)
    for (
      const slug of [
        `handoff`,
        `financy-extraction-inventory`,
        `postgres-upgrade`,
        `woodpecker-ci-setup`,
        `runtime-policy`,
        `README`,
        `aggregates`,
        `get-started`,
        `start-a-product`,
        `token-api`,
        `../README`,
      ]
    ) {
      expect({ slug, published: isPublishedDoc(slug) }).toEqual({ slug, published: false })
      expect(readDoc(slug, english), slug).toBeUndefined()
    }
  })

  it(`reads every published guide: its heading, a description of at most 155 characters and its body`, () => {
    for (const slug of DOC_SLUGS) {
      const doc = readDoc(slug, english)!
      expect(doc.title.length, slug).toBeGreaterThan(0)
      expect(doc.description.length, slug).toBeLessThanOrEqual(155)
      expect(doc.html, slug).not.toContain(`Also on the website`)
      expect(doc.html, slug).not.toMatch(/<h1\b/)
    }
  })

  it(`imports every published guide from the file it names, which starts with its heading`, async () => {
    for (const { file, text } of PUBLISHED_GUIDES) {
      const source = await Deno.readTextFile(`${ROOT}${file}`)
      expect(text === source, file).toBe(true)
      expect(source.split(`\n`)[0], file).toMatch(/^# /)
    }
  })

  it(`keeps seedsaas.com pointer lines out of every doc, as the sync copies docs into products`, async () => {
    const pointing: string[] = []
    for await (const entry of walk(`${ROOT}docs`, { exts: [`.md`] })) {
      const text = await Deno.readTextFile(entry.path)
      if (/^> Also on the website: .*seedsaas\.com/m.test(text)) pointing.push(entry.path)
    }
    expect(pointing).toEqual([])
  })

  it(`leads from the start guide only to the video, the blog, the newsletter, pricing, the contact page, the source and the install guide, naming no sign-up, live demo or Seed`, async () => {
    const doc = readDoc(`start-with-issuemill`, siteGerman)!
    const source = await Deno.readTextFile(`${ROOT}docs/start-with-issuemill.md`)
    const hrefs = [...doc.html.matchAll(/<a href="([^"]*)"/g)].map(([, href]) => href)

    expect(DOC_SLUGS[0]).toBe(`start-with-issuemill`)
    expect(hrefs.sort()).toEqual(
      [
        `/de#${WATCH_ID}`,
        `/de/blog`,
        `/de/subscribe`,
        `/de/pricing`,
        `/de/contact`,
        `/de/docs/install`,
        `${REPOSITORY_URL}/blob/main/README.md`,
      ].sort(),
    )
    expect(source).not.toMatch(/sign[- ]?up|live demo|try it|\bSeed\b/i)
    expect(doc.headings[0]?.text).toBe(`Run it yourself`)
    expect(source).not.toContain(`It runs on my own machine`)
    expect(source).not.toContain(`**You need:** a browser`)
    expect(source).not.toContain(`is where a short video of it goes`)
  })

  it(`gives the install guide a troubleshooting section and descriptive link labels instead of raw .md filenames`, async () => {
    const doc = readDoc(`install`, english)!
    const source = await Deno.readTextFile(`${ROOT}docs/install.md`)
    expect(doc.headings.map(({ text }) => text)).toContain(`Something went wrong`)
    const rawMdLabels = [...source.matchAll(/\[([^\]]*\.md)\]\(/g)].map(([, label]) => label)
    expect(rawMdLabels).toEqual([])
  })

  it(`keeps seedsaas.com pointer lines out of every doc, as the sync copies docs into products`, async () => {
    const pointing: string[] = []
    for await (const entry of walk(`${ROOT}docs`, { exts: [`.md`] })) {
      const text = await Deno.readTextFile(entry.path)
      if (/^> Also on the website: .*seedsaas\.com/m.test(text)) pointing.push(entry.path)
    }
    expect(pointing).toEqual([])
  })

  it(`resolves every link of every published guide: a guide and its section, a section here, a file on GitHub`, async () => {
    const broken: string[] = []
    for (const slug of DOC_SLUGS) {
      const doc = readDoc(slug, english)!
      const own = new Set(doc.headings.map(({ id }) => id))
      for (const [, href] of doc.html.matchAll(/<a href="([^"]*)"/g)) {
        const [path, hash] = href.replaceAll(`&amp;`, `&`).split(`#`) as [string, string?]
        const file = /^.*?\/(?:blob|tree)\/main\/(.*)$/.exec(path)?.[1]
        if (/^(?:https?:|mailto:)/.test(path) && file === undefined) continue
        let ok: boolean
        if (path === ``) ok = hash !== undefined && own.has(hash)
        else if (!path.startsWith(`/docs/`) && path.startsWith(`/`)) ok = await isSitePage(path)
        else if (PUBLISHED_IMAGES.has(path.slice(`/docs/`.length))) ok = hash === undefined
        else if (path.startsWith(`/docs/`)) {
          const target = readDoc(path.slice(`/docs/`.length), english)
          ok = target !== undefined &&
            (hash === undefined || target.headings.some(({ id }) => id === hash))
        } else if (file !== undefined) {
          ok = await Deno.stat(`${ROOT}${decodeURIComponent(file)}`).then(() => true, () => false)
        } else ok = false
        if (!ok) broken.push(`${slug}: ${href}`)
      }
    }
    expect(broken).toEqual([])
  })

  it(`walks every guide in reading order, forwards and back, across the groups`, () => {
    const walk = (from: string, step: `next` | `previous`) => {
      const walked = [from]
      for (let slug = docNeighbours(from)[step]; slug; slug = docNeighbours(slug)[step]) {
        walked.push(slug)
      }
      return walked
    }

    expect(walk(DOC_SLUGS[0], `next`)).toEqual([...DOC_SLUGS])
    expect(walk(DOC_SLUGS.at(-1)!, `previous`)).toEqual([...DOC_SLUGS].reverse())
  })
})

/** Whether a route file draws the website's page at `path`, such as `/blog` or `/`. */
async function isSitePage(path: string): Promise<boolean> {
  const routes = `${ROOT}apps/mpa/routes`
  const page = path.split(`?`)[0].replace(/\/$/, ``)
  const files = page === `` ? [`${routes}/index.tsx`] : [`.tsx`, `.ts`, `/index.tsx`, `/index.ts`]
    .map((end) => `${routes}/[[lang]]${page}${end}`)
  for (const file of files) {
    if (await Deno.stat(file).then(() => true, () => false)) return true
  }
  return false
}
