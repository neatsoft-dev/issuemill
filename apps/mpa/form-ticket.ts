import { decodeBase64Url } from "@std/encoding/base64url"
import { SUBSCRIBE_TICKET_MIN_AGE_MS, SUBSCRIBE_TICKET_TTL_MS } from "@domain/subscribers"
import type { Api } from "./api.ts"

/** A fresh form ticket from the API, or `undefined` when it gives none: the page then omits signup. */
export async function formTicket(api: Api): Promise<string | undefined> {
  const answer = await api.call(`GET`, `/api/subscribers/ticket`)
  const ticket = answer.status === 200 && (answer.body as { ticket?: unknown } | null)?.ticket
  return typeof ticket === `string` && ticket.trim() ? ticket : undefined
}

/**
 * What the visitor has to be told about a posted ticket. The API answers 202 for every ticket and
 * mails only for a good one, so the page itself must not say "sent" for one it can see is `missing`,
 * `young` or `expired`. Only the API can check the signature: a ticket this cannot read is `ready`,
 * and the API decides.
 */
export function ticketState(
  ticket: string | undefined,
  now = Date.now(),
): "missing" | "young" | "expired" | "ready" {
  if (!ticket) return `missing`
  const issuedAt = issuedAtOf(ticket)
  if (issuedAt === null) return `ready`
  const age = now - issuedAt
  if (age < SUBSCRIBE_TICKET_MIN_AGE_MS) return `young`
  return age < SUBSCRIBE_TICKET_TTL_MS ? `ready` : `expired`
}

/** When a ticket says it was issued, in Unix milliseconds, or `null` when it does not say. */
function issuedAtOf(ticket: string): number | null {
  try {
    const envelope = JSON.parse(new TextDecoder().decode(decodeBase64Url(ticket.split(`.`)[0])))
    const issuedAt = envelope?.payload?.issuedAt
    return typeof issuedAt === `number` ? issuedAt : null
  } catch {
    return null
  }
}
