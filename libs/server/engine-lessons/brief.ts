/**
 * The two briefs that carry the open lessons, assembled as the old engine assembled them, byte for
 * byte: a lead run's tick brief, and the daily retro's. Pure: the template, the item and the
 * lessons come in, so the handover (spy4x/ringmaster#60) only wires them to a start.
 *
 * @module
 */
import { isUnblock, UNBLOCK } from "@server/engine-queue/queue.ts"
import { BRIEF_LESSON_KINDS, type LessonGroup, lessonLines } from "./lessons.ts"

/** The queue item a lead run works on, as its brief names it. */
export interface BriefItem {
  /** `owner/repo#n`. */
  issue: string
  title: string
  source: string
  /** Where an earlier run left it, or null. */
  reason: string | null
  /** The last run's handoff, or null. */
  handoff: string | null
  /** The issue is `in-progress` with no commit or new claim for 24 hours. */
  staleClaim: boolean
}

/**
 * A lead run's brief: the tick brief template, then `## Your issue`, the last run's handoff when
 * there is one, and `## Open lessons` with the top {@link BRIEF_LESSON_KINDS} kinds of `lessons`.
 */
export function leadBrief(
  template: string,
  item: BriefItem,
  lessons: readonly LessonGroup[],
): string {
  return [
    template.trim(),
    `## Your issue`,
    [
      `- Issue: ${item.issue}`,
      `- Title: ${item.title}`,
      `- Source: ${item.source}`,
      ...(item.reason ? [`- Where an earlier run left it: ${item.reason}`] : []),
      ...(isUnblock(item.source)
        ? [
          `- Why now: ${
            item.source.slice(UNBLOCK.length)
          } waits on it; it runs outside its project's lead limit`,
        ]
        : []),
      ...(item.staleClaim
        ? [
          `- Claim: stale (\`in-progress\`, no commit or new claim for 24 hours); resume it, see the brief`,
        ]
        : []),
    ].join(`\n`),
    ...(item.handoff ? [`## The last run's handoff`, item.handoff] : []),
    `## Open lessons`,
    lessonLines(lessons.slice(0, BRIEF_LESSON_KINDS)),
  ].join(`\n\n`)
}

/** What the retro brief's `{{database}}` and `{{state}}` name, and its closing commands line. */
export interface RetroPlaces {
  database: string
  state: string
  commands: string
}

/**
 * The retro's brief: the retro template with its places filled, then `## Open lessons by kind`
 * with every kind of `lessons`, then `## Commands`.
 */
export function retroBrief(
  template: string,
  places: RetroPlaces,
  lessons: readonly LessonGroup[],
): string {
  return [
    template.trim()
      .replaceAll(`{{database}}`, places.database)
      .replaceAll(`{{state}}`, places.state),
    `## Open lessons by kind`,
    lessonLines(lessons),
    `## Commands`,
    places.commands,
  ].join(`\n\n`)
}
