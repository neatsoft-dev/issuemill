/// <reference lib="deno.ns" />
/**
 * Holds the old-host redirects in `infra/compose/compose.prod.yml` to what spy4x/issuemill#852
 * needs: the hosts that `APP_REDIRECT_RULE` and `ADMIN_REDIRECT_RULE` match answer a permanent
 * redirect to the same path on `DOMAIN` and `ADMIN_DOMAIN`, over HTTPS and plain HTTP alike, and
 * an empty rule matches no request.
 */

import { expect } from "@std/expect"
import { fromFileUrl } from "@std/path"
import { parse } from "@std/yaml"

interface ComposeService {
  labels?: string[]
}

async function services(): Promise<Record<string, ComposeService>> {
  const path = fromFileUrl(new URL("../infra/compose/compose.prod.yml", import.meta.url))
  const compose = parse(await Deno.readTextFile(path)) as {
    services?: Record<string, ComposeService>
  }
  if (!compose.services) throw new Error("compose.prod.yml has no services")
  return compose.services
}

function label(service: ComposeService | undefined, key: string): string | undefined {
  const prefix = `${key}=`
  return service?.labels?.find((entry) => entry.startsWith(prefix))?.slice(prefix.length)
}

interface Redirect {
  service: string
  variable: string
  domain: string
  middleware: string
  https: string
  http: string
}

const APP: Redirect = {
  service: "api",
  variable: "APP_REDIRECT_RULE",
  domain: "${DOMAIN}",
  middleware: "traefik.http.middlewares.to-app-${PROJECT}",
  https: "traefik.http.routers.redirect-app-${PROJECT}",
  http: "traefik.http.routers.redirect-app-http-${PROJECT}",
}

const ADMIN: Redirect = {
  service: "admin",
  variable: "ADMIN_REDIRECT_RULE",
  domain: "${ADMIN_DOMAIN:-}",
  middleware: "traefik.http.middlewares.to-admin-${PROJECT}",
  https: "traefik.http.routers.redirect-admin-${PROJECT}",
  http: "traefik.http.routers.redirect-admin-http-${PROJECT}",
}

async function expectMatchesNothingWhenEmpty(redirect: Redirect) {
  const service = (await services())[redirect.service]
  for (const router of [redirect.https, redirect.http]) {
    expect(label(service, `${router}.rule`), router).toBe(
      "${" + redirect.variable + ":-!PathPrefix(`/`)}",
    )
  }
}

async function expectPermanentRedirectOverHttps(redirect: Redirect) {
  const service = (await services())[redirect.service]
  const name = redirect.middleware.split(".").at(-1)
  expect(label(service, `${redirect.middleware}.redirectregex.regex`)).toBe("^https?://[^/]+(.*)")
  expect(label(service, `${redirect.middleware}.redirectregex.replacement`)).toBe(
    `https://${redirect.domain}$\${1}`,
  )
  expect(label(service, `${redirect.middleware}.redirectregex.permanent`)).toBe("true")
  expect(label(service, `${redirect.https}.entrypoints`)).toBe("websecure")
  expect(label(service, `${redirect.https}.tls`)).toBe("true")
  expect(label(service, `${redirect.https}.tls.certresolver`)).toContain("TRAEFIK_CERT_RESOLVER")
  expect(label(service, `${redirect.https}.middlewares`)).toBe(name)
  expect(label(service, `${redirect.https}.service`)).toBe("noop@internal")
}

async function expectPlainHttpRedirects(redirect: Redirect) {
  const service = (await services())[redirect.service]
  const name = redirect.middleware.split(".").at(-1)
  expect(label(service, `${redirect.http}.entrypoints`), redirect.http).toBe("web")
  expect(label(service, `${redirect.http}.tls`), redirect.http).toBeUndefined()
  expect(label(service, `${redirect.http}.middlewares`), redirect.http).toBe(name)
  expect(label(service, `${redirect.http}.service`), redirect.http).toBe("noop@internal")
}

Deno.test("with APP_REDIRECT_RULE empty, the app's old-host routers match no request", async () => {
  await expectMatchesNothingWhenEmpty(APP)
})

Deno.test("with APP_REDIRECT_RULE set, its hosts redirect for good to the same path on DOMAIN", async () => {
  await expectPermanentRedirectOverHttps(APP)
})

Deno.test("with ADMIN_REDIRECT_RULE empty, the admin app's old-host routers match no request", async () => {
  await expectMatchesNothingWhenEmpty(ADMIN)
})

Deno.test("with ADMIN_REDIRECT_RULE set, its hosts redirect for good to the same path on ADMIN_DOMAIN", async () => {
  await expectPermanentRedirectOverHttps(ADMIN)
})

Deno.test("plain HTTP on an old host redirects too, for the app and the admin app", async () => {
  await expectPlainHttpRedirects(APP)
  await expectPlainHttpRedirects(ADMIN)
})
