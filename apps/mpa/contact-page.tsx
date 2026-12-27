import type { Context } from "@spy4x/preact-server"
import { readFormBody } from "@spy4x/server/http/bounded-body"
import { isRecord } from "@spy4x/platform/universal/is-record"
import { isUuid, uuidV7 } from "@spy4x/platform/universal/uuid"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { Button } from "@spy4x/preact-ui/button"
import { Field } from "@spy4x/preact-ui/field"
import { Input, Select, Textarea } from "@spy4x/preact-ui/input"
import { Notice } from "@spy4x/preact-ui/notice"
import { PageHero } from "@spy4x/preact-ui/page-hero"
import {
  CONTACT_HONEYPOT_FIELD,
  CONTACT_MESSAGE_MAX_LENGTH,
  CONTACT_MESSAGE_MIN_LENGTH,
  CONTACT_NAME_MAX_LENGTH,
  type ContactField,
  type ContactService as StoredService,
  DEFAULT_CONTACT_SERVICE,
  isContactService,
} from "@domain/contact-messages"
import { EMAIL_INPUT_MAX_LENGTH } from "@domain/identity"
import { FORM_ACTIONS } from "@ui/shell/progressive.tsx"
import { siteEnglishText } from "@ui/newsletter/site-text.ts"
import type { ApiAnswer } from "./api.ts"
import { Band } from "./components/band.tsx"
import { CONTACT_PATH, type ContactService } from "./contact-path.ts"
import { API_BODIES, FORM_LIMITS } from "./forms.ts"
import { localePath, siteTranslator } from "./languages.ts"
import { siteBreadcrumbsJsonLd, SiteFrame, type SitePageHead } from "./site.tsx"
import { SiteLanguage } from "./use-site.tsx"
import { define, type State } from "./utils.ts"

/** The page a sent message lands on (Post-Redirect-Get). Not in the sitemap, and `noindex`. */
export const CONTACT_SENT_PATH = `${CONTACT_PATH}/sent`

/** The day the contact page's wording last changed: the sitemap's `lastmod`. Change it with it. */
export const CONTACT_UPDATED = `2026-12-02`

/**
 * The cookie that carries the sender's name and address from the post to the sent page, so neither
 * goes into an address. Only that page's path gets it, it lasts ten minutes, and the sent page
 * deletes it as it reads it. The privacy page names it.
 */
export const CONTACT_SENT_COOKIE = `contact_sent`
const CONTACT_SENT_SECONDS = 600

/** The contact page's title and description in the language of `t`. */
export function contactHead(t: Translator<string>): SitePageHead {
  return { title: t.t(`ContactPage.title`), description: t.t(`ContactPage.description`) }
}

/** The contact page's head in English, for the page list (`pages.ts`). */
export const CONTACT_HEAD: SitePageHead = contactHead(siteEnglishText())

/**
 * Every choice of "What are you interested in?", in order: the question first, then the services
 * the service pages link with (`contactPath`). Keyed by the service pages' own type, so a service
 * they add fails to compile here until it has a label.
 */
const SERVICE_LABELS: Record<
  typeof DEFAULT_CONTACT_SERVICE | ContactService,
  (t: Translator<string>) => string
> = {
  question: (t) => t.t(`ContactPage.serviceQuestion`),
  setup: (t) => t.t(`ContactPage.serviceSetup`),
  managed: (t) => t.t(`ContactPage.serviceManaged`),
  "team-workflow": (t) => t.t(`ContactPage.serviceTeamWorkflow`),
}

/** The API stores exactly the choices this page offers: either side alone fails to compile. */
const _sameServices: [StoredService] extends [keyof typeof SERVICE_LABELS]
  ? [keyof typeof SERVICE_LABELS] extends [StoredService] ? true : never
  : never = true

/** What the visitor typed, kept through every answer but the sent one. */
interface ContactValues {
  id: string
  name: string
  email: string
  service: StoredService
  message: string
}

/** The notice above the form when the API refused the message as a whole. */
type ContactNotice = `failed` | `rateLimited`

/** The fields of the form, in the order a person meets them: focus goes to the first refused. */
const FIELDS: readonly ContactField[] = [`name`, `email`, `service`, `message`]

/** A field's error text by the catalog key, or the notice for a refusal no field explains. */
export interface ContactRefusal {
  fields: Partial<Record<ContactField, string>>
  notice: ContactNotice | null
}

/**
 * How the page explains an API answer that is not 202: a validation error on the visitor's own
 * fields is shown under each, and anything else (an id or a language the page made, a choice that
 * is not offered, a server error, an API that cannot be reached) is the "didn't go through" notice.
 */
export function contactRefusal(answer: ApiAnswer, t: Translator<string>): ContactRefusal {
  if (answer.status === 429) return { fields: {}, notice: `rateLimited` }
  const error = isRecord(answer.body) && isRecord(answer.body.error) ? answer.body.error : null
  const refused = error?.reason === `validation` && isRecord(error.fields) ? error.fields : null
  if (!refused) return { fields: {}, notice: `failed` }
  const fields: Partial<Record<ContactField, string>> = {}
  for (const [name, detail] of Object.entries(refused)) {
    const code = isRecord(detail) ? detail.code : undefined
    if (name === `name`) fields.name = t.t(`ContactPage.errorName`)
    else if (name === `email`) fields.email = t.t(`ContactPage.errorEmail`)
    else if (name === `message`) {
      fields.message = code === `maxLength`
        ? t.t(`ContactPage.errorMessageLong`)
        : t.t(`ContactPage.errorMessageShort`)
    } else return { fields: {}, notice: `failed` }
  }
  return { fields, notice: null }
}

/** The translator and the addresses of the request's language. */
function speech(ctx: Context<State>) {
  const t = siteTranslator(ctx.state.language)
  return { t, href: (path: string) => localePath(ctx.state.language, path) }
}

/**
 * `GET` shows the empty form, the choice from `?service=` picked (an unknown or missing one picks
 * the question). `POST` forwards the form to `POST /api/contact-messages`; on success it sets the
 * sent cookie and 303s to the sent page, else it shows the form again with what the visitor typed
 * and why it did not go.
 */
export const contactHandlers = define.handlers({
  GET(ctx) {
    const asked = ctx.url.searchParams.get(`service`)
    return renderContact(ctx, {
      values: {
        id: uuidV7(),
        name: ``,
        email: ``,
        service: isContactService(asked) ? asked : DEFAULT_CONTACT_SERVICE,
        message: ``,
      },
      refusal: { fields: {}, notice: null },
      status: 200,
    })
  },
  async POST(ctx) {
    const { t, href } = speech(ctx)
    const body = API_BODIES.contact(await readFormBody(ctx.req, FORM_LIMITS))
    const answer = await ctx.state.api.call(`POST`, `/api/contact-messages`, body)
    if (answer.status === 202) {
      const sentPath = href(CONTACT_SENT_PATH)
      const secure = ctx.state.webAppOrigin.startsWith(`https:`) ? `; Secure` : ``
      const value = encodeURIComponent(
        JSON.stringify({ name: body.name.trim(), email: body.email.trim() }),
      )
      return new Response(null, {
        status: 303,
        headers: {
          location: sentPath,
          "set-cookie": `${CONTACT_SENT_COOKIE}=${value}; Path=${sentPath}; ` +
            `Max-Age=${CONTACT_SENT_SECONDS}; HttpOnly; SameSite=Lax${secure}`,
        },
      })
    }
    return renderContact(ctx, {
      values: {
        // A valid id is kept, so sending the same form again stays one message. A missing or
        // malformed one is replaced, so the next send can still be stored.
        id: isUuid(body.id) ? body.id : uuidV7(),
        name: body.name,
        email: body.email,
        service: isContactService(body.service) ? body.service : DEFAULT_CONTACT_SERVICE,
        message: body.message,
      },
      refusal: contactRefusal(answer, t),
      status: answer.status >= 400 && answer.status < 600 ? answer.status : 502,
      retryAfter: answer.retryAfter,
    })
  },
})

function renderContact(
  ctx: Context<State>,
  page: {
    values: ContactValues
    refusal: ContactRefusal
    status: number
    retryAfter?: string
  },
): Response | Promise<Response> {
  const { t, href } = speech(ctx)
  const { values, refusal } = page
  const first = FIELDS.find((name) => refusal.fields[name])
  const id = (name: string) => `contact-${name}`
  const head: SitePageHead = {
    ...contactHead(t),
    jsonLd: [
      siteBreadcrumbsJsonLd(
        ctx.state.webAppOrigin,
        CONTACT_PATH,
        t.t(`ContactPage.crumb`),
        ctx.state.language,
      ),
    ],
  }
  return ctx.render(
    <SiteLanguage language={ctx.state.language}>
      <SiteFrame state={ctx.state} path={CONTACT_PATH} head={head}>
        <PageHero
          class="site-glow"
          title={t.t(`ContactPage.title`)}
          lead={t.t(`ContactPage.lead`)}
        />
        <Band class="pt-8 lg:pt-8">
          <form
            method="post"
            action={href(FORM_ACTIONS.contact)}
            class="flex max-w-md flex-col gap-6"
            data-e2e="contact-form"
            data-analytics-submit="contact"
          >
            {refusal.notice && (
              <Notice
                tone="danger"
                urgent
                tabIndex={-1}
                autofocus
                data-e2e={`contact-${refusal.notice}`}
              >
                {refusal.notice === `rateLimited`
                  ? t.t(`ContactPage.rateLimited`)
                  : t.t(`ContactPage.failed`)}
              </Notice>
            )}
            <input type="hidden" name="id" value={values.id} />
            <input type="hidden" name="language" value={ctx.state.language} />
            <div class="sr-only" aria-hidden="true">
              <label for={id(CONTACT_HONEYPOT_FIELD)}>{t.t(`ContactPage.honeypot`)}</label>
              <input
                id={id(CONTACT_HONEYPOT_FIELD)}
                name={CONTACT_HONEYPOT_FIELD}
                type="text"
                tabIndex={-1}
                autocomplete="off"
              />
            </div>
            <Field
              id={id(`name`)}
              label={t.t(`ContactPage.name`)}
              error={refusal.fields.name}
              required
            >
              <Input
                name="name"
                value={values.name}
                autocomplete="name"
                maxLength={CONTACT_NAME_MAX_LENGTH}
                autofocus={first === `name`}
                data-e2e="contact-name"
              />
            </Field>
            <Field
              id={id(`email`)}
              label={t.t(`ContactPage.email`)}
              hint={t.t(`ContactPage.emailHint`)}
              error={refusal.fields.email}
              required
            >
              <Input
                name="email"
                type="email"
                value={values.email}
                autocomplete="email"
                maxLength={EMAIL_INPUT_MAX_LENGTH}
                autofocus={first === `email`}
                data-e2e="contact-email"
              />
            </Field>
            <Field id={id(`service`)} label={t.t(`ContactPage.service`)}>
              <Select
                name="service"
                value={values.service}
                options={(Object.keys(SERVICE_LABELS) as (keyof typeof SERVICE_LABELS)[]).map(
                  (value) => ({ value, label: SERVICE_LABELS[value](t) }),
                )}
                data-e2e="contact-service"
              />
            </Field>
            <Field
              id={id(`message`)}
              label={t.t(`ContactPage.message`)}
              hint={t.t(`ContactPage.messageHint`)}
              error={refusal.fields.message}
              required
            >
              <Textarea
                name="message"
                value={values.message}
                rows={8}
                minLength={CONTACT_MESSAGE_MIN_LENGTH}
                maxLength={CONTACT_MESSAGE_MAX_LENGTH}
                autofocus={first === `message`}
                data-e2e="contact-message"
              />
            </Field>
            <div class="flex flex-col sm:flex-row sm:justify-end">
              <Button type="submit" data-e2e="contact-submit">{t.t(`ContactPage.submit`)}</Button>
            </div>
            <div class="flex flex-col gap-2 text-sm">
              <p class="text-pretty">
                {t.t(`ContactPage.privacy`)}{" "}
                <a class="underline" href={href(`/privacy`)}>{t.t(`ContactPage.privacyLink`)}</a>
              </p>
              <p class="text-muted">{t.t(`ContactPage.company`)}</p>
            </div>
          </form>
        </Band>
      </SiteFrame>
    </SiteLanguage>,
    {
      status: page.status,
      headers: page.retryAfter ? { "retry-after": page.retryAfter } : {},
    },
  )
}

/** The name and address the sent cookie of `request` carries, or `null` without a usable one. */
export function readSentCookie(request: Request): { name: string; email: string } | null {
  for (const part of (request.headers.get(`cookie`) ?? ``).split(`;`)) {
    const [key, ...rest] = part.trim().split(`=`)
    if (key !== CONTACT_SENT_COOKIE) continue
    try {
      const value: unknown = JSON.parse(decodeURIComponent(rest.join(`=`)))
      if (!isRecord(value)) return null
      const { name, email } = value
      if (typeof name !== `string` || typeof email !== `string`) return null
      if (name.length > CONTACT_NAME_MAX_LENGTH || email.length > EMAIL_INPUT_MAX_LENGTH) {
        return null
      }
      if (name === `` || email === ``) return null
      return { name, email }
    } catch {
      return null
    }
  }
  return null
}

/**
 * The sent page: thanks the visitor by name and says where the reply goes, from the sent cookie,
 * which it deletes. Without the cookie (a reload, an old tab) it says only that the message went.
 * Never in search results.
 */
export const contactSentHandlers = define.handlers({
  GET(ctx) {
    const { t, href } = speech(ctx)
    const sender = readSentCookie(ctx.req)
    const head: SitePageHead = { ...contactHead(t), title: t.t(`ContactSent.title`), noindex: true }
    return ctx.render(
      <SiteLanguage language={ctx.state.language}>
        <SiteFrame state={ctx.state} path={CONTACT_SENT_PATH} head={head}>
          <PageHero
            class="site-glow"
            title={<span data-e2e="contact-sent">{t.t(`ContactSent.title`)}</span>}
            lead={sender
              ? <span class="wrap-anywhere">{t.t(`ContactSent.text`, sender)}</span>
              : undefined}
          >
            <div class="flex flex-col sm:flex-row">
              <Button href={href(`/`)} variant="secondary" data-e2e="contact-sent-home">
                {t.t(`ContactSent.home`)}
              </Button>
            </div>
          </PageHero>
        </SiteFrame>
      </SiteLanguage>,
      {
        headers: {
          "set-cookie": `${CONTACT_SENT_COOKIE}=; Path=${href(CONTACT_SENT_PATH)}; Max-Age=0; ` +
            `HttpOnly; SameSite=Lax`,
        },
      },
    )
  },
})
