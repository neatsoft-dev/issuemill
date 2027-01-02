/**
 * The engine report's public surface: code outside `libs/server/engine-report/` imports this file,
 * not the files behind it. It re-exports only what outside code uses.
 *
 * Two kinds of import stay deep:
 *
 * - `engine-lessons/lessons.ts` imports `quoted` from `engine-report/digest.ts`. This entry point
 *   loads `lessons.ts` itself, so importing it back would be an import cycle.
 * - The helpers in `testing/`: a test helper never enters the production surface.
 *
 * @module
 */

export { main as reportCli, type ReportCliDeps } from "./cli.ts"
export { buildDayPage, readDayListFor, readDayPageFor } from "./day-history.ts"
export {
  buildAndStoreDayRecords,
  computeDailyRecords,
  isIssueRef,
  lastStoredEngineDate,
} from "./day-record.ts"
export { calendarDayBounds, isLiveBoundary, missedEngineDates } from "./day-window.ts"
export { type Digest, digestText, type Obstacle, type ReportRun } from "./digest.ts"
export { readGroupSections } from "./groups.ts"
export { readDigestList, readDigestListFor, readDigestPage, readDigestPageFor } from "./history.ts"
export { memoryDir, readMemory } from "./memory.ts"
export { readMergeWaits } from "./merge-waits.ts"
export { readDocsTroubles } from "./docs-troubles.ts"
export { readMissedRetros } from "./missed-retros.ts"
export { readObstacles } from "./obstacles.ts"
export { CLOSED_MARK, readDigest } from "./read.ts"
export { readRedMains } from "./red-mains.ts"
export { readStretches } from "./standstills.ts"
export { factsJson, lastDigestAt, storeDigest } from "./store.ts"
export {
  cleanSummary,
  digestSummary,
  SUMMARY_ITEMS_MAX,
  SUMMARY_NAME,
  summaryInput,
} from "./summary.ts"
