import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { isUuid } from "@spy4x/platform/universal/uuid"
import { App } from "@spy4x/preact-server"
import AppWrapper from "./routes/_app.tsx"
import Layout from "./routes/_layout.tsx"
import { handler as contact } from "./routes/[[lang]]/contact.tsx"
import { handler as sent } from "./routes/[[lang]]/contact/sent.tsx"
import { CONTACT_SENT_COOKIE } from "./contact-page.tsx"
import { pageMiddleware } from "./middleware.ts"
import type { State } from "./utils.ts"

const site = `https://www.example.com`
const config = {
  apiUrl: `http://api:8000`,
  webAppOrigin: site,
  apiOrigin: `https://app.example.com`,
}
const info = {
  remoteAddr: { transport: `tcp`, hostname: `192.0.2.7`, port: 4000 },
  completed: Promise.resolve(),
} as Deno.ServeHandlerInfo<Deno.NetAddr>

const view = (component: unknown) => component as Parameters<App<State>["appWrapper"]>[0]

/** The contact pages behind the website's middleware, with an API that answers `answer()`. */
function contactSite(answer: () => Promise<Response>) {
  const calls: { url: string; body: Record<string, string> }[] = []
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body ?? `{}`)) })
    return await answer()
  }) as typeof globalThis.fetch
  const app = new App<State>()
    .use(pageMiddleware(config, fetch, () => false))
    .appWrapper(view(AppWrapper))
    .layout(`*`, view(Layout))
    .get(`/contact`, contact.GET!)
    .post(`/contact`, contact.POST!)
    .get(`/:lang/contact`, contact.GET!)
    .post(`/:lang/contact`, contact.POST!)
    .get(`/contact/sent`, sent.GET!)
    .get(`/:lang/contact/sent`, sent.GET!)
    .handler()
  return { app: (request: Request) => app(request, info), calls }
}

const accepted = () => Promise.resolve(new Response(null, { status: 202 }))
const unreachable = () => Promise.reject(new TypeError(`connection refused`))

const FILLED = {
  id: `019ad5a0-0000-7000-8000-000000000001`,
  language: `en`,
  name: `Ada Lovelace`,
  email: `ada@example.com`,
  service: `managed`,
  message: `Please run the agents for my team.`,
  website: ``,
}

function post(path: string, fields: Record<string, string> = FILLED): Request {
  return new Request(`${site}${path}`, {
    method: `POST`,
    headers: {
      origin: site,
      "sec-fetch-site": `same-origin`,
      "content-type": `application/x-www-form-urlencoded`,
    },
    body: new URLSearchParams(fields),
  })
}

/** The opening tag of the control named `name`. */
function control(html: string, name: string): string {
  return html.match(new RegExp(`<(?:input|select|textarea)\\b[^>]*name="${name}"[^>]*>`))?.[0] ?? ``
}

describe(`the contact page`, () => {
  it(`renders a form that posts without JavaScript, with a fresh id, a hidden honeypot and a label for every control`, async () => {
    const { app } = contactSite(accepted)
    const response = await app(new Request(`${site}/contact`))
    const html = await response.text()

    expect(response.status).toBe(200)
    expect(response.headers.get(`cache-control`)).toBe(`no-store`)
    expect(html).toContain(`<form method="post" action="/contact"`)
    const id = control(html, `id`).match(/value="([^"]+)"/)?.[1] ?? ``
    expect(isUuid(id) && id[14] === `7`).toBe(true)
    expect(control(html, `website`)).toContain(`tabindex="-1"`)
    for (const name of [`name`, `email`, `service`, `message`, `website`]) {
      const id = control(html, name).match(/id="([^"]+)"/)?.[1]
      expect(html, name).toMatch(new RegExp(`<label[^>]*for="${id}"`))
    }
  })

  it(`preselects the service the link names, and the question for an unknown or missing one`, async () => {
    const { app } = contactSite(accepted)
    const selected = async (query: string) => {
      const html = await (await app(new Request(`${site}/contact${query}`))).text()
      return html.match(/<option\b[^>]*\bselected\b[^>]*>/)?.[0].match(/value="([^"]+)"/)?.[1]
    }

    expect(await selected(`?service=team-workflow`)).toBe(`team-workflow`)
    expect(await selected(`?service=setup`)).toBe(`setup`)
    expect(await selected(`?service=nonsense`)).toBe(`question`)
    expect(await selected(``)).toBe(`question`)
  })

  it(`forwards the form to the API and redirects to the sent page in the visitor's language`, async () => {
    const { app, calls } = contactSite(accepted)
    const response = await app(post(`/de/contact`, { ...FILLED, language: `de` }))

    expect(response.status).toBe(303)
    expect(response.headers.get(`location`)).toBe(`/de/contact/sent`)
    const cookie = response.headers.get(`set-cookie`) ?? ``
    expect(cookie).toContain(`${CONTACT_SENT_COOKIE}=`)
    expect(cookie).toContain(`Path=/de/contact/sent`)
    expect(cookie).toContain(`HttpOnly`)
    expect(cookie).toContain(`Secure`)
    expect(calls).toEqual([{
      url: `http://api:8000/api/contact-messages`,
      body: { ...FILLED, language: `de` },
    }])
  })

  it(`shows each refused field's error tied to it, keeps what was typed and focuses the first refused field`, async () => {
    const refusal = {
      error: {
        reason: `validation`,
        fields: { email: { code: `pattern` }, message: { code: `minLength` } },
      },
    }
    const { app } = contactSite(() => Promise.resolve(Response.json(refusal, { status: 400 })))
    const response = await app(post(`/contact`, { ...FILLED, email: `ada@`, message: `hi` }))
    const html = await response.text()

    expect(response.status).toBe(400)
    expect(html).toContain(`Enter an email address such as name@example.com.`)
    expect(html).toContain(`Write a few words about what you need.`)
    const email = control(html, `email`)
    expect(email).toContain(`value="ada@"`)
    expect(email).toContain(`aria-invalid="true"`)
    expect(email).toMatch(/autofocus/)
    expect(control(html, `message`)).not.toMatch(/autofocus/)
    expect(html).not.toMatch(/data-e2e="contact-(failed|rateLimited)"/)
    const described = email.match(/aria-describedby="([^"]+)"/)?.[1] ?? ``
    const errorId = described.split(` `).find((id) =>
      new RegExp(`id="${id}"[^>]*>[^<]*Enter an email address`).test(html)
    )
    expect(errorId).toBeDefined()
    expect(control(html, `name`)).toContain(`value="Ada Lovelace"`)
    expect(control(html, `id`)).toContain(`value="${FILLED.id}"`)
    expect(html).toMatch(/<textarea\b[^>]*name="message"[^>]*>hi<\/textarea>/)
  })

  it(`tells a visitor over the hourly limit to wait, passes Retry-After on and keeps the message`, async () => {
    const { app } = contactSite(() =>
      Promise.resolve(
        Response.json({ error: { reason: `rate_limited` } }, {
          status: 429,
          headers: { "retry-after": `1200` },
        }),
      )
    )
    const response = await app(post(`/contact`))
    const html = await response.text()

    expect(response.status).toBe(429)
    expect(response.headers.get(`retry-after`)).toBe(`1200`)
    expect(html).toContain(`data-e2e="contact-rateLimited"`)
    expect(html).toContain(FILLED.message)
  })

  it(`says the message did not go through when the API cannot be reached, and keeps the message`, async () => {
    const { app } = contactSite(unreachable)
    const response = await app(post(`/contact`))
    const html = await response.text()

    expect(response.status).toBe(502)
    expect(html).toContain(`data-e2e="contact-failed"`)
    expect(html).toContain(FILLED.message)
    expect(control(html, `email`)).toContain(`value="${FILLED.email}"`)
  })

  it(`replaces a malformed form id with a fresh one and keeps a valid one, after a refused send`, async () => {
    const { app } = contactSite(unreachable)
    const id = async (fields: Record<string, string>) => {
      const html = await (await app(post(`/contact`, fields))).text()
      return control(html, `id`).match(/value="([^"]+)"/)?.[1] ?? ``
    }

    const replaced = await id({ ...FILLED, id: `not-a-uuid` })
    expect(replaced).not.toBe(`not-a-uuid`)
    expect(isUuid(replaced)).toBe(true)
    expect(await id(FILLED)).toBe(FILLED.id)
  })

  it(`moves focus to the notice after a failed send or the rate limit, and to no field then`, async () => {
    const answers = {
      failed: unreachable,
      rateLimited: () => Promise.resolve(Response.json({}, { status: 429 })),
    }
    for (const [notice, answer] of Object.entries(answers)) {
      const html = await (await contactSite(answer).app(post(`/contact`))).text()
      const tag = html.match(new RegExp(`<[^>]*data-e2e="contact-${notice}"[^>]*>`))?.[0] ?? ``
      expect(tag, `the ${notice} notice takes focus on load`).toMatch(/autofocus/)
      expect(tag, `the ${notice} notice can take focus`).toContain(`tabindex="-1"`)
      expect(html.indexOf(tag), `the ${notice} notice sits above the form's fields`).toBeLessThan(
        html.indexOf(control(html, `name`)),
      )
      expect(html.match(/autofocus/g), `only the ${notice} notice asks for focus`).toHaveLength(1)
    }
  })
})

describe(`the contact sent page`, () => {
  it(`thanks the sender by name, deletes the cookie, and stays out of caches and search results`, async () => {
    const { app } = contactSite(accepted)
    const value = encodeURIComponent(JSON.stringify({ name: `Ada`, email: `ada@example.com` }))
    const response = await app(
      new Request(`${site}/contact/sent`, {
        headers: { cookie: `${CONTACT_SENT_COOKIE}=${value}` },
      }),
    )
    const html = await response.text()

    expect(response.status).toBe(200)
    expect(html).toContain(`Thank you, Ada. I'll reply to ada@example.com myself.`)
    expect(html).toMatch(/<meta name="robots" content="noindex/)
    expect(response.headers.get(`cache-control`)).toBe(`no-store`)
    expect(response.headers.get(`set-cookie`)).toContain(`Max-Age=0`)
  })

  it(`says only that the message went when the cookie is gone or broken`, async () => {
    const { app } = contactSite(accepted)
    for (const cookie of [``, `${CONTACT_SENT_COOKIE}=%7Bbroken`]) {
      const html = await (await app(new Request(`${site}/contact/sent`, { headers: { cookie } })))
        .text()

      expect(html, cookie).toContain(`Message sent`)
      expect(html, cookie).not.toContain(`Thank you`)
    }
  })
})
