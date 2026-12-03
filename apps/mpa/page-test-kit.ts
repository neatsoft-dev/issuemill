// What a page test needs to render website pages behind the real middleware, layout and wrapper,
// and to read the parts of the HTML it checks. Imported only by `*.test.ts` files.
import { App } from "@spy4x/preact-server"
import AppWrapper from "./routes/_app.tsx"
import Layout from "./routes/_layout.tsx"
import { pageMiddleware } from "./middleware.ts"
import type { State } from "./utils.ts"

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
 * The given routes behind the website's middleware (no API; the newsletter off unless
 * `newsletter` is true), in its layout, and a function that fetches one address from them.
 */
export function pageApp(routes: readonly TestRoute[], { newsletter = false } = {}) {
  let app = new App<State>()
    .use(
      pageMiddleware(
        TEST_CONFIG,
        () => Promise.reject(new Error(`called the API`)),
        () => newsletter,
      ),
    )
    .appWrapper(view(AppWrapper))
    .layout(`*`, view(Layout))
  for (const { path, component, get } of routes) {
    for (const address of [path, `/:lang${path}`]) {
      app = component ? app.route(address, { component: view(component) }) : app.get(address, get)
    }
  }
  const handler = app.handler()
  return async (path: string) => {
    const response = await handler(new Request(`${TEST_CONFIG.webAppOrigin}${path}`), info)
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
