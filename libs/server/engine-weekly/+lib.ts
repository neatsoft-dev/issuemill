/**
 * Weekly message generator: previous-week shipped summary, fair low-priority idea selection,
 * idempotent persistence, CLI, and ntfy push (spy4x/issuemill#3442).
 *
 * @module
 */
export { answerWeeklyIdea, undoWeeklyIdea, type WeeklyAnswerOutcome } from "./answers.ts"
export { weeklyCli, type WeeklyCliDeps, type WeeklyCliOutcome } from "./cli.ts"
export { readCandidateIdeas, type WeeklyRepoTarget } from "./github.ts"
export { readWeeklyListFor, readWeeklyPageFor } from "./history.ts"
export {
  type CandidateMilestone,
  ideaExcerpt,
  type IdeaHistoryEntry,
  type SelectedWeeklyIdea,
  selectWeeklyIdeas,
  type SelectWeeklyIdeasOptions,
  type WeeklyIdeaCandidate,
} from "./ideas.ts"
export { formatWeeklyPush, weeklyLink } from "./push.ts"
export {
  groupShippedIssues,
  isFeatTitle,
  readWeeklyShipped,
  type ShippedIssueRow,
} from "./shipped.ts"
export {
  markWeeklyPushed,
  readIdeaHistory,
  storeWeeklyMessage,
  type StoreWeeklyMessageInput,
  type StoreWeeklyMessageResult,
} from "./store.ts"
export { previousWeekBounds, type WeekBounds } from "./window.ts"
