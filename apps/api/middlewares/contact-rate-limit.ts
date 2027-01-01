import type { MiddlewareHandler } from "hono"
import {
  type Clock,
  createStoreLimiter,
  failOpenLimiter,
  type RateLimitStore,
} from "@spy4x/platform/rate-limit"
import {
  createRateLimitMiddleware,
  serveRemoteAddr,
  userThenIp,
} from "@spy4x/platform/rate-limit/hono"
import type { APIContext } from "../_types.ts"

/** Contact messages one client IP may send per {@link CONTACT_WINDOW_MS}, unless set otherwise. */
export const CONTACT_MESSAGES_PER_IP = 5

/** The window of {@link CONTACT_MESSAGES_PER_IP}: one hour. */
export const CONTACT_WINDOW_MS = 60 * 60_000

export interface ContactRateLimitSettings {
  /** Builds the limiter's store; `name` is its key prefix. See `AuthRateLimitSettings.store`. */
  store: (name: string) => RateLimitStore
  /** Told when the store fails; the message then goes through. Gets no key: it holds an IP. */
  onStoreError: (error: unknown) => void
  /** Messages per window, 1 or more; {@link CONTACT_MESSAGES_PER_IP} when unset. */
  limit?: number
  /** Injected by tests. */
  clock?: Clock
}

/**
 * The contact page's limit: `limit` accepted messages an hour per client IP, read as the auth
 * limits read it (`X-Real-IP` from Traefik or the MPA, else the connection's address). The route
 * runs it after its checks. Over it the API answers 429 with `Retry-After`. It fails open when the
 * store fails: a lost message can be a lost client, and the honeypot and the hour's budget are spam
 * guards, not security.
 */
export function createContactRateLimit(
  settings: ContactRateLimitSettings,
): MiddlewareHandler<APIContext> {
  const { store, clock, onStoreError, limit = CONTACT_MESSAGES_PER_IP } = settings
  const limiter = failOpenLimiter(
    createStoreLimiter(store(`ratelimit-contact`), { windowMs: CONTACT_WINDOW_MS, limit, clock }),
    { limit, onError: (error) => onStoreError(error) },
  )
  return createRateLimitMiddleware(limiter, {
    remoteAddr: serveRemoteAddr,
    keyResolver: userThenIp<APIContext>(() => undefined, { trustedProxy: `x-real-ip` }),
    keyPrefix: `contact:`,
  })
}
