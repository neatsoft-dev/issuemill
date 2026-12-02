import { type } from "arktype"
import { hasUnstorableTextCharacters } from "@spy4x/platform/universal/text"
import { EMAIL_INPUT_MAX_LENGTH, LANGUAGES } from "@domain/identity"

/**
 * Contact messages: what a visitor sends through the public website's contact page (`/contact`)
 * to ask a question or order a service. The API stores each one and queues a mail and a push to
 * the owner; the SQL and the jobs are `libs/server/jobs/contact-message.ts`, the whole flow is
 * `docs/contact.md`.
 *
 * @module
 */

/**
 * What a message is about: the four choices of the form's "What are you interested in?". The
 * service pages link to `/contact?service=<value>` with one of the last three.
 */
export const CONTACT_SERVICES = [`question`, `setup`, `managed`, `team-workflow`] as const
export type ContactService = typeof CONTACT_SERVICES[number]

/** The service a form starts on, and the one an unknown or missing `?service=` falls back to. */
export const DEFAULT_CONTACT_SERVICE: ContactService = `question`

/** True for one of {@link CONTACT_SERVICES}. */
export function isContactService(value: unknown): value is ContactService {
  return typeof value === `string` && (CONTACT_SERVICES as readonly string[]).includes(value)
}

/** Each service as the owner's mail and push name it. They are for him, so English only. */
export const CONTACT_SERVICE_LABELS: Record<ContactService, string> = {
  question: `Question`,
  setup: `Setup on your servers`,
  managed: `I run it for you`,
  "team-workflow": `AI workflow for your team`,
}

// #region Limits
// Each matches its column's check in migration `t_2026_12_01_182210_contact_messages.sql`.

export const CONTACT_NAME_MAX_LENGTH = 100
export const CONTACT_MESSAGE_MIN_LENGTH = 10
export const CONTACT_MESSAGE_MAX_LENGTH = 5000

/** How long a message is kept: then the nightly cleanup deletes it. */
export const CONTACT_MESSAGE_RETENTION_DAYS = 365

/**
 * The honeypot: a field the page hides from people. A bot that fills every field fills it too, and
 * its message is answered as sent and dropped.
 */
export const CONTACT_HONEYPOT_FIELD = `website`

// #endregion

/** Trimmed text of `min` to `max` characters that Postgres can store. */
function text(min: number, max: number) {
  return type(`string`)
    .narrow((value) => !hasUnstorableTextCharacters(value))
    .pipe((value) => value.trim())
    .to(`${min} <= string <= ${max}`)
}

/**
 * The body of `POST /api/contact-messages`. `id` is made when the page renders (a UUID of any
 * version), so a form sent twice is stored once. `language` is the page's.
 */
export const contactMessageSchema = type({
  id: `string.uuid`,
  name: text(1, CONTACT_NAME_MAX_LENGTH),
  email: type(`string`).pipe((value) => value.trim()).to(
    `string.email & string <= ${EMAIL_INPUT_MAX_LENGTH}`,
  ),
  service: type.enumerated(...CONTACT_SERVICES),
  message: text(CONTACT_MESSAGE_MIN_LENGTH, CONTACT_MESSAGE_MAX_LENGTH),
  "language?": type.enumerated(...LANGUAGES),
  [`${CONTACT_HONEYPOT_FIELD}?`]: `string <= 2000`,
})
export type ContactMessageInput = typeof contactMessageSchema.infer

/** The fields of the form a visitor fills in, as the API names them in a validation answer. */
export type ContactField = `name` | `email` | `service` | `message`
