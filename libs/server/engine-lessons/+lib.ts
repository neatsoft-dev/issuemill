/**
 * The engine lessons public surface. Callers outside this module import from here, except:
 *
 * - `engine-queue/starter.ts` and `engine-runs/{answer,closing,denial-reasons}.ts` import
 *   `lessons.ts` directly. This entry point loads them via `retro.ts` and `engine-queue/+lib.ts`,
 *   so importing it back would create a cycle.
 * - Test fixtures in `testing/` stay out of production imports.
 *
 * @module
 */

export { retroBrief } from "./brief.ts"
export { type LessonCliOutcome, main as lessonCli } from "./cli.ts"
export { type ExperimentFiles, main as experimentCli } from "./experiment.ts"
export { type IssueCliDeps, main as issueCli } from "./issue.ts"
export {
  addLesson,
  BRIEF_LESSON_KINDS,
  closeKind,
  closeLesson,
  DENIED_COMMAND_MAX,
  expireLessons,
  LESSON_KINDS,
  type LessonGroup,
  lessonKinds,
  lessonLines,
  recordDenials,
} from "./lessons.ts"
export { ensureRetroRole, RETRO_ROLE, RETRO_TABLES } from "./retro-role.ts"
export { main as retroSqlCli } from "./retro-sql.ts"
export {
  countedRetro,
  DEPLOYED_PLACE,
  main as retroCli,
  RETRO_ALLOW,
  RETRO_COMMANDS,
  RETRO_TEMPLATE,
  retroReads,
  retroStop,
} from "./retro.ts"
