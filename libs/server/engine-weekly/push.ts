/**
 * Formats and links the weekly message ntfy notice.
 *
 * @module
 */
import type { EnvReader } from "@spy4x/platform/server/process"
import type { WeeklyShippedProject } from "@domain/engine"
import { type Push, PushKind } from "@server/engine-pushes/+lib.ts"

/**
 * Builds the link to a weekly message page on `DOMAIN` (http when `ENV` is `dev`, else https).
 * Falls back to a plain description when `DOMAIN` is missing or invalid, matching `answerLink` in
 * `libs/server/engine-asks/ask.ts`.
 */
export function weeklyLink(env: EnvReader, id: string): string {
  const domain = env.get(`DOMAIN`)?.trim()
  const scheme = env.get(`ENV`) === `dev` ? `http` : `https`
  if (domain && /^[\w.-]+(:\d{1,5})?$/.test(domain)) return `${scheme}://${domain}/weekly/${id}`
  return `the panel's Weekly page`
}

/** Formats the weekly notice push with total shipped count, idea count, and link. */
export function formatWeeklyPush(
  shipped: readonly WeeklyShippedProject[],
  ideaCount: number,
  link: string,
): Push {
  const shippedTotal = shipped.reduce(
    (sum, project) => sum + project.features.length + project.otherCount,
    0,
  )
  const ideasLabel = ideaCount === 0
    ? `no ideas`
    : ideaCount === 1
    ? `1 idea`
    : `${ideaCount} ideas`
  const title = `This week: ${shippedTotal} shipped, ${ideasLabel} to approve`
  const body = ideaCount === 0
    ? `See what shipped: ${link}`
    : `See what shipped and pick ideas to build: ${link}`
  return { kind: PushKind.Notice, title, body }
}
