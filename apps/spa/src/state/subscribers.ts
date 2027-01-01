import {
  SUBSCRIBE_TICKET_MIN_AGE_MS,
  SUBSCRIBE_TICKET_TTL_MS,
  type SubscriptionConfirmState,
  type UnsubscribeState,
} from "@domain/subscribers"
import { type ApiErrorAnswer, readApiError } from "@domain/errors"
import { HONEYPOT_FIELD_NAME } from "@spy4x/platform/universal/honeypot"
import { apiErrorText, languages } from "../i18n.ts"
import { spendBotCheck } from "./bot-check.ts"

/** The `fetch` these calls use; tests pass a fake. */
export type SubscribersFetch = (url: string, init?: RequestInit) => Promise<Response>

/** The browser's `fetch`, for the public routes that have no session and so no user to name. */
export const publicFetch: SubscribersFetch = (url, init) => fetch(url, init)

/** A token step's answer: its state, and the address while it still asks for the click. */
export interface TokenStep<S extends string> {
  state: S
  email?: string
}

/**
 * Reads `{ state, email? }` from a token route. These routes answer a refused token with a 4xx
 * status and an error whose `reason` is the state, so the body counts on every status. A state
 * outside `known`,
 * a body that is not JSON or a network failure reads as `error`.
 */
async function tokenStep<S extends string>(
  fetcher: SubscribersFetch,
  url: string,
  init: RequestInit,
  known: readonly S[],
): Promise<TokenStep<S | "error">> {
  try {
    const response = await fetcher(url, { credentials: "include", ...init })
    const body = await response.json() as { state?: unknown; email?: unknown }
    // A link that no longer works is refused, and the refusal's reason names the state.
    const said = response.ok ? body.state : readApiError(body)?.reason
    const state = known.find((candidate) => candidate === said)
    if (!state) return { state: "error" }
    return typeof body.email === "string" ? { state, email: body.email } : { state }
  } catch {
    return { state: "error" }
  }
}

const CONFIRM_STATES = ["confirm", "done", "expired", "invalid"] as const
const UNSUBSCRIBE_STATES = ["confirm", "done", "not-recognised"] as const

/** The clock of {@link createFormTicket}, injected by tests. */
export interface TicketClock {
  now: () => number
  wait: (ms: number) => Promise<void>
}

const browserClock: TicketClock = {
  now: () => Date.now(),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}

/**
 * The ticket of one open subscribe form. Asks `request` for one at once; the function it returns
 * resolves on submit with a ticket the API mails for, or with `null` when there is none. The API
 * answers every ticket alike but mails for none younger than two seconds, so an early submit waits
 * for the rest of them. A ticket that failed to load or is a day old is asked for again.
 */
export function createFormTicket(
  request: () => Promise<string | null>,
  clock: TicketClock = browserClock,
): () => Promise<string | null> {
  const ask = async () => {
    const ticket = await request()
    return ticket === null ? null : { ticket, receivedAt: clock.now() }
  }
  let asked = ask()
  return async () => {
    let held = await asked
    if (!held || clock.now() - held.receivedAt >= SUBSCRIBE_TICKET_TTL_MS) {
      asked = ask()
      held = await asked
    }
    if (!held) return null
    const left = SUBSCRIBE_TICKET_MIN_AGE_MS - (clock.now() - held.receivedAt)
    if (left > 0) await clock.wait(left)
    return held.ticket
  }
}

/** The calls behind the subscribe, confirm and unsubscribe pages. */
export function createSubscribersApi(fetcher: SubscribersFetch = publicFetch) {
  return {
    /**
     * A fresh form ticket for the subscribe form, or `null` when the API gives none. The API mails
     * only for a ticket at least a moment old, so the page asks for it when the form opens.
     */
    async ticket(): Promise<string | null> {
      try {
        const response = await fetcher("/api/subscribers/ticket", { credentials: "include" })
        if (!response.ok) return null
        const { ticket } = await response.json() as { ticket?: unknown }
        return typeof ticket === "string" ? ticket : null
      } catch {
        return null
      }
    },

    /**
     * Asks for a confirm link, sending the form's honeypot value and its ticket, if it has one.
     * The API answers the same for every address, so `ok` says only that the request was
     * accepted; `error` is the API's message for a refused one, and `refusal` the refusal itself.
     */
    async subscribe(
      email: string,
      list: string,
      honeypot: string,
      ticket: string | null,
    ): Promise<{ ok: true } | { ok: false; error: string; refusal?: ApiErrorAnswer }> {
      try {
        const response = await fetcher("/api/subscribers", {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          // The mails are written in the language the page shows now.
          body: JSON.stringify({
            email,
            list,
            language: languages.translator.peek().language,
            [HONEYPOT_FIELD_NAME]: honeypot,
            ...(ticket === null ? {} : { ticket }),
            ...spendBotCheck(),
          }),
        })
        if (response.ok) return { ok: true }
        const refusal = readApiError(await response.json().catch(() => null))
        return refusal
          ? { ok: false, error: apiErrorText(refusal), refusal }
          : { ok: false, error: "" }
      } catch {
        return { ok: false, error: "" }
      }
    },

    /** What a confirm link holds: the address to confirm, or why the link no longer works. */
    previewConfirm(list: string, token: string): Promise<TokenStep<SubscriptionConfirmState>> {
      const query = new URLSearchParams({ list, token })
      return tokenStep(fetcher, `/api/subscribers/confirm?${query}`, {}, CONFIRM_STATES)
    },

    /** Confirms the subscription a link holds. */
    confirm(list: string, token: string): Promise<TokenStep<SubscriptionConfirmState>> {
      return tokenStep(fetcher, "/api/subscribers/confirm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ list, token, language: languages.translator.peek().language }),
      }, CONFIRM_STATES)
    },

    /** What an unsubscribe link holds: the address it removes, or that it is not recognised. */
    previewUnsubscribe(list: string, token: string): Promise<TokenStep<UnsubscribeState>> {
      const query = new URLSearchParams({ list, token })
      return tokenStep(
        fetcher,
        `/api/subscribers/unsubscribe/preview?${query}`,
        {},
        UNSUBSCRIBE_STATES,
      )
    },

    /** Removes the address an unsubscribe link holds. The token goes in the form body, not the URL. */
    unsubscribe(list: string, token: string): Promise<TokenStep<UnsubscribeState>> {
      return tokenStep(
        fetcher,
        `/api/subscribers/unsubscribe?${new URLSearchParams({ list })}`,
        { method: "POST", body: new URLSearchParams({ token }) },
        UNSUBSCRIBE_STATES,
      )
    },
  }
}

export const subscribersApi = createSubscribersApi()
