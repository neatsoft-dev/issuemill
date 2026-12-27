/**
 * Public entry point for run pages and reports. Tests import fixtures directly from `testing/`
 * to keep test helpers out of the runtime dependency graph.
 *
 * @module
 */

export {
  leadingEvents,
  MAX_LESSONS,
  readAround,
  readEngineRun,
  readNewRun,
  TIMELINE,
  timelineDetail,
} from "./read-run.ts"
export { MAX_TEXT, parseReport } from "./report.ts"
