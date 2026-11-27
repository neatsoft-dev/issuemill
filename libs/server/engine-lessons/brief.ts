/**
 * The daily retro's brief, assembled as the old engine assembled it, byte for byte. Pure: the
 * template, its places and the lessons come in. A lead run's brief, which carries the top kinds of
 * open lessons too, is the starter's (`leadBriefText`, `@server/engine-queue/starter.ts`).
 *
 * @module
 */
import { type LessonGroup, lessonKindLines, lessonLines } from "./lessons.ts"

/** What the retro brief's `{{database}}` and `{{state}}` name, and its closing commands line. */
export interface RetroPlaces {
  database: string
  state: string
  commands: string
}

/**
 * The retro's brief: the retro template with its places and `{{lessonKinds}}` (the kind list,
 * {@link lessonKindLines}) filled, then `## Open lessons by kind` with every kind of `lessons`,
 * then `## Commands`.
 */
export function retroBrief(
  template: string,
  places: RetroPlaces,
  lessons: readonly LessonGroup[],
): string {
  return [
    template.trim()
      .replaceAll(`{{database}}`, places.database)
      .replaceAll(`{{state}}`, places.state)
      .replaceAll(`{{lessonKinds}}`, lessonKindLines()),
    `## Open lessons by kind`,
    lessonLines(lessons),
    `## Commands`,
    places.commands,
  ].join(`\n\n`)
}
