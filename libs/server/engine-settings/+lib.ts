/**
 * The engine settings public surface. Tests import `testing.ts` directly because it sets the
 * installation when loaded.
 *
 * This entry point loads the following modules under `libs/server/`. They keep their value
 * imports direct to avoid a cycle. Type-only imports can still use this entry point.
 *
 * - In `engine-asks/`: `answers.ts`, `cli.ts`.
 * - In `engine-lessons/`: `retro.ts`.
 * - In `engine-overview/`: `account-stats.ts`, `accounts.ts`, `days.ts`, `project-list.ts`,
 *   `project-scope.ts`, `projects.ts`, `runs.ts`, `spend.ts`.
 * - In `engine-queue/`: `action-recheck.ts`, `aliases.ts`, `answer-comments.ts`, `apply-plan.ts`,
 *   `build.ts`, `close-out.ts`, `codex-hold-recheck.ts`, `dispatcher.ts`, `facts.ts`,
 *   `full-ci-pace.ts`, `gate-sweep.ts`, `github.ts`, `landed.ts`, `library-upgrade.ts`,
 *   `live-red-main.ts`, `load-hold.ts`, `main-watch.ts`, `merge-green.ts`, `mirror.ts`, `narrowed.ts`,
 *   `own-settings.ts`, `owner-held.ts`, `owner-notes.ts`, `parked.ts`, `pin-bump.ts`, `plan.ts`,
 *   `planners.ts`, `pull-steps.ts`, `recovery.ts`, `refs.ts`, `release-bump.ts`, `release-stop.ts`,
 *   `release-tag.ts`, `rescue.ts`, `scratch-tree.ts`, `seed-sync.ts`, `settle.ts`, `stale.ts`,
 *   `standstill.ts`, `starter.ts`, `tick.ts`, `unfinished.ts`, `usage-reader.ts`, `waits.ts`,
 *   `wakes.ts`.
 * - In `engine-report/`: `digest.ts`, `docs-troubles.ts`, `groups.ts`, `history.ts`, `memory.ts`,
 *   `merge-waits.ts`, `missed-retros.ts`, `obstacles.ts`, `read.ts`.
 * - In `engine-review/`: `direction.ts`, `review.ts`.
 * - In `engine-run/`: `read-run.ts`.
 * - In `engine-runs/`: `account-call.ts`, `asks.ts`, `chat-starter.ts`, `github-text.ts`,
 *   `harness.ts`, `lifecycle.ts`, `message-request.ts`, `run-text.ts`, `stop-request.ts`.
 * - In `engine-waiting/`: `classify.ts`, `waiting.ts`.
 *
 * @module
 */

export {
  type AccountPause,
  readAccountPauses,
  readGroupAccountPauses,
  setAccountPause,
  type SetAccountPauseOutcome,
} from "./account-pause.ts"
export {
  readAccountGroupPause,
  readGroupPauses,
  readProjectGroupPause,
  setGroupPause,
  type SetGroupPauseOutcome,
} from "./group-pause.ts"
export {
  readAccountProvider,
  readOfferedAccounts,
  saveOfferedAccounts,
  type SetAccountOutcome,
  setProjectAccount,
} from "./account.ts"
export { addProject, type AddProjectOutcome } from "./add-project.ts"
export { readCeiling, setCeiling, type SetCeilingOutcome } from "./ceiling.ts"
export { projectDirections } from "./directions.ts"
export { readProjectChecks, setProjectChecks, type SetProjectChecksOutcome } from "./checks.ts"
export { main, NO_BUDGET, sqlSettingsStore } from "./cli.ts"
export {
  FIRST_CEILING,
  FIRST_GROUP_LIMIT_USD,
  type GroupScope,
  inScope,
  type ProjectGroup,
  readAccountGroupHold,
  readAccountGroups,
  readAccountGroupWeights,
  readGroupChoices,
  readGroupHolds,
  readGroupScope,
  readHeldGroups,
  readLimitsSum,
  readProjectBinding,
  readProjectGroupHold,
  readProjectGroups,
  readRunAccount,
  readRunScope,
  readSelectedScope,
  readTokenScope,
  type RunAccount,
  runGroup,
  type RunOwner,
  setAccountGroup,
  type SetAccountGroupOutcome,
  setAccountGroupWeight,
  setGroupLimit,
  type SetGroupLimitOutcome,
  setProjectGroup,
  type SetProjectGroupOutcome,
} from "./groups.ts"
export {
  checkoutOf,
  codeProject,
  engineTimeZone,
  install,
  issuemillRepo,
  ownerRepo,
  publishTimeZone,
  readInstall,
  readIssuemillRepo,
  readTimeZone,
  readWoodpeckerUrl,
  recordTimeZone,
  setInstall,
  slugProject,
  startTimeZone,
  warnOwnerCasing,
} from "./install.ts"
export { readProjectCloud, setProjectCloud, type SetProjectCloudOutcome } from "./cloud.ts"
export { setLeadLimit, type SetLeadLimitOutcome } from "./lead-limit.ts"
export { setProjectLive, type SetProjectLiveOutcome } from "./live.ts"
export {
  readWorkstationCpuReadback,
  retryWorkstationCpu,
  type RetryWorkstationCpuOutcome,
  setWorkstationCpu,
  type SetWorkstationCpuOutcome,
} from "./workstation-cpu.ts"
export { readLoadLimits, setLoadLimits, type SetLoadLimitsOutcome } from "./load-limits.ts"
export { setPause, type SetPauseOutcome } from "./pause.ts"
export { readPriorities, setPriorities, type SetPrioritiesOutcome } from "./priorities.ts"
export { readGroupPools } from "./project-pool.ts"
export { setProjectReview, type SetProjectReviewOutcome } from "./review.ts"
export { setProjectStop, type SetProjectStopOutcome } from "./stop.ts"
export { runWorkstationCpu, workstationCpuDeps } from "./workstation-cpu-controller.ts"
