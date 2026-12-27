// What a page test needs to render website pages behind the real middleware, layout and wrapper,
// and to read the parts of the HTML it checks. Imported only by `*.test.ts` files.
import { App, fsRoutes } from "@spy4x/preact-server"
import AppWrapper from "./routes/_app.tsx"
import Layout from "./routes/_layout.tsx"
import { pageMiddleware } from "./middleware.ts"
import { SITE_PAGES } from "./pages.ts"
import type { State } from "./utils.ts"
import type { WebsiteNumbers } from "./numbers.ts"
import { WebsiteNumbersContext } from "./use-website-values.ts"
import { h } from "preact"
import { walk } from "@std/fs"
import { fromFileUrl, relative, toFileUrl } from "@std/path"

/** The website's configuration in a test: no API, a fixed origin. */
export const TEST_CONFIG = {
  apiUrl: `http://api:8000`,
  webAppOrigin: `https://www.example.com`,
  apiOrigin: `https://app.example.com`,
}

const info = {
  remoteAddr: { transport: `tcp`, hostname: `192.0.2.7`, port: 4000 },
  completed: Promise.resolve(),
} as Deno.ServeHandlerInfo<Deno.NetAddr>

/** An API that hands out a form ticket and fails on any other call. */
export const ticketApi: typeof fetch = (input) =>
  new URL(new Request(input).url).pathname === `/api/subscribers/ticket`
    ? Promise.resolve(Response.json({ ticket: `test-ticket` }))
    : Promise.reject(new Error(`called the API`))

/** What a browser sends with a page view, the only request whose forms need a ticket. */
export const PAGE_VIEW = { headers: { accept: `text/html` } }

/** A page component as the app takes it. */
export const view = (component: unknown) => component as Parameters<App<State>[`appWrapper`]>[0]

/** A page at `path` and at `/:lang` + `path`, as a component or a GET handler. */
export interface TestRoute {
  path: string
  component?: unknown
  // deno-lint-ignore no-explicit-any
  get?: any
}

/**
 * The given routes behind the website's middleware (an API that only hands out a form ticket; the newsletter off unless
 * `newsletter` is true), in its layout, and a function that fetches one address from them. The
 * pages quote `numbers` instead of `numbers.json` when it is given.
 */
export function pageApp(
  routes: readonly TestRoute[],
  { newsletter = false, numbers }: { newsletter?: boolean; numbers?: WebsiteNumbers } = {},
) {
  const layout = numbers
    ? (props: Parameters<typeof Layout>[0]) =>
      h(WebsiteNumbersContext.Provider, { value: numbers }, h(Layout, props))
    : Layout
  let app = new App<State>()
    .use(
      pageMiddleware(
        TEST_CONFIG,
        ticketApi,
        () => newsletter,
      ),
    )
    .appWrapper(view(AppWrapper))
    .layout(`*`, view(layout))
  for (const { path, component, get } of routes) {
    for (const address of [path, `/:lang${path}`]) {
      app = component ? app.route(address, { component: view(component) }) : app.get(address, get)
    }
  }
  const handler = app.handler()
  return async (path: string) => {
    const response = await handler(
      new Request(`${TEST_CONFIG.webAppOrigin}${path}`, PAGE_VIEW),
      info,
    )
    return { status: response.status, headers: response.headers, html: await response.text() }
  }
}

const ROUTES = fromFileUrl(new URL(`./routes/`, import.meta.url))

/**
 * Every route file under `routes/` but its tests and `skip` (paths relative to `routes/`), keyed
 * `./routes/<file>` and loaded on demand, as `import.meta.glob` hands them to the server.
 */
async function routeFiles(skip: readonly string[]) {
  const files: Parameters<typeof fsRoutes<State>>[1] = {}
  for await (const { path } of walk(ROUTES, { exts: [`.ts`, `.tsx`], skip: [/\.test\./] })) {
    const file = relative(ROUTES, path)
    if (!skip.includes(file)) files[`./routes/${file}`] = () => import(toFileUrl(path).href)
  }
  return files
}

/**
 * The whole website as the server builds it from its route files, behind the test's middleware
 * (an API that only hands out a form ticket; the newsletter on or off), without the route files in `skip`, and a function that
 * fetches one address from it. A page of `SITE_PAGES` that answers 404 throws an error naming it:
 * either its route file is missing from the app, or its handler found no page.
 */
export async function siteApp(
  { newsletter = false, skip = [] }: { newsletter?: boolean; skip?: readonly string[] } = {},
) {
  const app = new App<State>().use(
    pageMiddleware(
      TEST_CONFIG,
      ticketApi,
      () => newsletter,
    ),
  )
  await fsRoutes(app, await routeFiles(skip))
  const handler = app.handler()
  return async (path: string) => {
    const response = await handler(
      new Request(`${TEST_CONFIG.webAppOrigin}${path}`, PAGE_VIEW),
      info,
    )
    if (response.status === 404 && SITE_PAGES.some((page) => page.path === path)) {
      throw new Error(
        `${path} is in SITE_PAGES but answers 404: its route file is missing from the test's app, ` +
          `or its handler found no page`,
      )
    }
    return { status: response.status, headers: response.headers, html: await response.text() }
  }
}

/** The text of the page's `<h1>`, tags removed. */
export function headingOne(html: string): string | undefined {
  return html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/)?.[1].replace(/<[^>]+>/g, ``).trim()
}

/** The `<main>` element of the page, with its content. */
export function main(html: string): string {
  return html.match(/<main\b[\s\S]*?<\/main>/)?.[0] ?? ``
}

/** Every `href` inside `html`, `&amp;` unescaped. */
export function hrefs(html: string): string[] {
  return [...html.matchAll(/<a\b[^>]*\bhref="([^"]*)"/g)].map((match) =>
    match[1].replaceAll(`&amp;`, `&`)
  )
}

/** The entities of the page's JSON-LD `@graph`. */
export function jsonLdGraph(html: string): Record<string, unknown>[] {
  return [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)]
    .flatMap((match) => JSON.parse(match[1])[`@graph`])
}

/** HTML text as a page shows it: `'`, `"` and `&` unescaped. */
export function unescape(html: string): string {
  return html.replaceAll(`&#39;`, `'`).replaceAll(`&quot;`, `"`).replaceAll(`&amp;`, `&`)
}
