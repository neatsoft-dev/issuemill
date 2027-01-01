import { Hono, type MiddlewareHandler } from "hono"
import { createMiddleware } from "hono/factory"
import { validate } from "@spy4x/validation"
import { isRecord } from "@spy4x/platform/universal/is-record"
import { readJsonBody } from "@spy4x/server/http/bounded-body"
import { createSameOriginMutationGuard } from "@spy4x/server/http/same-origin"
import { CONTACT_HONEYPOT_FIELD, contactMessageSchema } from "@domain/contact-messages"
import type { NewContactMessage } from "@server/jobs/contact-message.ts"
import type { APIContext } from "../_types.ts"
import { errorResponse, validationResponse } from "../services/error-response.ts"

/** A message is at most 5,000 characters; 64 KiB holds it in any script, with the other fields. */
export const CONTACT_MAX_BYTES = 64 * 1024

export const CONTACT_NOT_STORED = `The message could not be stored`
const CONTACT_NOT_TEXT = `Every field of the message must be text`

/** With the checked message the route's first step leaves for its last. */
type ContactContext = APIContext & { Variables: { contactMessage: NewContactMessage } }

export interface ContactMessagesRouteDependencies {
  /** The app's own address, as `config.webAppUrl`: posts from any other origin are refused. */
  webAppUrl: string
  /** Spends one of the client IP's messages, once checked (`createContactRateLimit`). */
  rateLimit: MiddlewareHandler<APIContext>
  /**
   * Stores a message and queues its mail and push (`storeContactMessage`). Answers `false` when its
   * `id` is stored already.
   */
  store: (message: NewContactMessage) => Promise<boolean>
  /** Told when a message could not be stored. Gets no name, address or text. */
  log: (line: string) => void
}

/**
 * `POST /api/contact-messages`: the website's contact page (docs/contact.md). The MPA forwards the
 * visitor's form here. Answers 202 once the message is stored, and the same for a form sent twice
 * (one `id`, one row) and for a form whose hidden honeypot field is filled, which is dropped.
 */
export function createContactMessagesRoute(
  deps: ContactMessagesRouteDependencies,
): Hono<APIContext> {
  const sameOrigin = createSameOriginMutationGuard<APIContext>({
    expectedOrigin: new URL(deps.webAppUrl).origin,
    requireSessionCookie: false,
  })
  // Runs before the rate limit, so a post that stores nothing does not spend it.
  const readMessage = createMiddleware<ContactContext>(async (c, next) => {
    const body = await readJsonBody(c, { maxBytes: CONTACT_MAX_BYTES })
    // A bot fills every field, the hidden one too. It is told the message went, so it learns
    // nothing, and nothing is stored, mailed or pushed.
    const trap = isRecord(body) ? body[CONTACT_HONEYPOT_FIELD] : undefined
    if (typeof trap === `string` && trap.trim() !== ``) return c.json({}, 202)
    // Every field is text. A deeply nested one overflows the stack in the validator, which would
    // answer 500 and spend an error report, with no limit in front.
    if (!isRecord(body) || Object.values(body).some((value) => typeof value === `object`)) {
      return errorResponse(c, `bad_request`, { message: CONTACT_NOT_TEXT, reason: `validation` })
    }
    const checked = validate(contactMessageSchema, body)
    if (checked.error) return validationResponse(c, checked.error.details)
    const { id, name, email, service, message, language = null } = checked.data
    c.set(`contactMessage`, { id, name, email, service, message, language })
    await next()
  })
  return new Hono<APIContext>()
    .post(`/`, sameOrigin, readMessage, deps.rateLimit, async (c) => {
      const message = c.get(`contactMessage`)
      try {
        await deps.store(message)
      } catch (error) {
        deps.log(`contact message ${message.id} not stored (${(error as Error).name})`)
        return errorResponse(c, `internal`, { message: CONTACT_NOT_STORED, status: 500 })
      }
      return c.json({}, 202)
    })
}
