import { ACROSS_DAYS } from "@domain/engine"

/** The start of the cards across projects: {@link ACROSS_DAYS} × 24 hours before `now`. */
export const acrossSince = (now: Date): Date =>
  new Date(now.getTime() - ACROSS_DAYS * 24 * 60 * 60 * 1000)
