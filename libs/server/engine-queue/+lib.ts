/**
 * The engine queue's public surface: code outside `libs/server/engine-queue/` imports this file,
 * not the files behind it. It re-exports only what outside code uses.
 *
 * Two kinds of import stay deep:
 *
 * - These files under `libs/server/` are loaded by this entry point itself, so importing it back
 *   would be an import cycle: `engine-overview/waiting.ts`, `engine-report/obstacles.ts`,
 *   `engine-runs/store.ts`, `engine-settings/ceiling.ts`, `engine-settings/load-limits.ts`,
 *   `engine-settings/priorities.ts`, `engine-waiting/classify.ts`, `engine-waiting/waiting.ts`.
 * - The helpers in `testing/`: a test helper never enters the production surface.
 *
 * @module
 */

export { recheckActions } from "./action-recheck.ts"
export {
  type Canon,
  mergeAliases,
  readCurrentNames,
  type Rename,
  renamer,
  repoAliases,
  saveAliasMoves,
  saveRepoIds,
} from "./aliases.ts"
export { answerMarker, postAnswers, sqlCommentStore } from "./answer-comments.ts"
export {
  applyAnswers,
  applyDone,
  applyEvidence,
  closeSessionAsks,
  decisionSection,
  doneAnswer,
  doneSection,
  evidenceSection,
  readyAnswers,
} from "./answered.ts"
export { PLAN_NAME_PREFIX, PLAN_RELATIONS_MAX } from "./apply-plan.ts"
export { batchStore } from "./auto-batch.ts"
export { prepareBatch } from "./batch.ts"
export { type Rows } from "./build.ts"
export { CARRIED_PREFIX, fromOldQueue } from "./carry-over.ts"
export { type CiPipelines, hostCiPipelines } from "./ci-flake.ts"
export { main as tickCli, runTick } from "./cli.ts"
export { dailyWorktreeSweep, idleWorktrees, runningRuns, sweptRepos } from "./close-out.ts"
export {
  DEPLOY_MARKER_MAX_MS,
  deployHoldPath,
  type DeployMarker,
  deployMarkerPath,
  deployRefusalAt,
  removeDeployMarker,
} from "./deploy-marker.ts"
export { designGate, readDesignState, reopenRefused } from "./design-approval.ts"
export {
  batchSessions,
  dispatch,
  type DispatcherDeps,
  mergeStep,
  readSignals,
  startingPass,
  startRoom,
} from "./dispatcher.ts"
export { main as factsCli, parseFacts } from "./facts.ts"
export { DiagnosticError } from "./failure.ts"
export { sqlNewestPrs } from "./finished-blockers.ts"
export { gatePassedAt, isBatch, sweepGates } from "./gate-sweep.ts"
export {
  Actor,
  type Exec,
  GH_TIMEOUT_MS,
  ghCli,
  type GitHub,
  type Issue,
  type MainCommit,
  MERGE_PR_FIELDS,
  Milestone,
  type PrState,
  RED,
  REPO_IDENTITY_JQ,
  user,
  type WaitingIssue,
  type WaitingPull,
} from "./github.ts"
export {
  accountHeld,
  emptyParkHeld,
  emptyParkHold,
  groupHeld,
  HOLD_UNTIL_UNPAUSED,
  projectHeld,
  projectStopped,
} from "./holds.ts"
export { holdOnIdleStreak, IDLE_HOLD_MS, liftIdleHolds } from "./idle-hold.ts"
export {
  AFTER_MERGE,
  LandingKind,
  landOnItem,
  RELEASE_RECORDED,
  RELEASE_STOPPED,
  saveLandings,
} from "./landed.ts"
export { hostLibraryUpgradeDeps, hourlyLibraryUpgrades } from "./library-upgrade.ts"
export { hostLiveRedDeps, liveRedMains, liveRepos, sqlRedStore } from "./live-red-main.ts"
export { type LoadSignals, machineSignals, PRESSURE_FILE } from "./load-hold.ts"
export { mainWatch, watchedRepos } from "./main-watch.ts"
export { MANUAL_CHILDREN } from "./manual-children.ts"
export {
  canceled,
  type ConflictHold,
  LeadState,
  MAIN_GREEN,
  RedAct,
  UNFINISHED,
} from "./merge-green.ts"
export { mergeMainer } from "./merge-main.ts"
export { milestoneFirst } from "./milestone-first.ts"
export { doneKey, hostMilestoneDeps, milestonePushes, stuckKey } from "./milestone-pushes.ts"
export { readInputs, readParked, readRelations, spentToday, USAGE_MAX_AGE_MS } from "./mirror.ts"
export { unreadClosing } from "./overlap.ts"
export {
  ownInputs,
  ownUsage,
  readAccountHolds,
  readActivePause,
  readOwnPause,
  readOwnProjects,
  readPassActivePause,
  readPassPause,
} from "./own-settings.ts"
export { AGENT_REMOVED } from "./owner-held.ts"
export { fileNotes, noteMarker, sqlNoteStore } from "./owner-notes.ts"
export { pinBumper } from "./pin-bump.ts"
export { buildPlan, byDue, ordered, PLAN_MAX_AGE_MS, PLAN_MIN_GAP_MS } from "./plan.ts"
export {
  anotherRunWorks,
  type Decision,
  DecisionKind,
  MERGING,
  notRegistered,
  oldQueueHolds,
  type QueueItem,
  QueueStatus,
  RED_MAIN_KINDS,
  RELEASE_KINDS,
  RELEASING,
  waitsInQueue,
  WATCHING,
} from "./queue.ts"
export { recover } from "./recovery.ts"
export { projectOf, TEXT_MAX } from "./refs.ts"
export {
  deleteReleaseBranch,
  jsrLatest,
  queuedToOpen,
  releaseBumper,
  sqlBumpSaves,
} from "./release-bump.ts"
export {
  publishingAt,
  type PublishReads,
  releasePublisher,
  sqlPublishSaves,
} from "./release-publish.ts"
export { releaseResolver } from "./release-stop.ts"
export {
  checkAndTag,
  mergeBump,
  releasesAt,
  releaseTagger,
  sqlTagSaves,
  type TagPorts,
} from "./release-tag.ts"
export { type RescueDeps, rescueRun } from "./rescue.ts"
export { noLeadRoom, NoSlot, noSlotIn, projectFull } from "./room.ts"
export { clearScratchTrees } from "./scratch-leftovers.ts"
export {
  runtimeScratchFiles,
  type ScratchFiles,
  type ScratchPorts,
  type ScratchRun,
  scrubbedRun,
} from "./scratch-tree.ts"
export { hostSeedSyncDeps, hourlySeedSyncs, readSeedLags, type SeedLag } from "./seed-sync.ts"
export { LIMITED_REASON, type SettleDeps, settleRun } from "./settle.ts"
export { type SettleEndedDeps, settleEndedRuns } from "./settle-ended.ts"
export { main as reportCli, readReportInputs } from "./shadow-report-cli.ts"
export { reconcileSignInRefusals } from "./sign-in-reconcile.ts"
export {
  causeKey,
  fixLine,
  type RedFix,
  sqlStandstillStore,
  STANDSTILL_PUSH_MS,
} from "./standstill.ts"
export {
  guard,
  LEAD_BRIEF_FILE,
  LEAD_BUDGET_MICROS,
  LEAD_DEADLINE_SEC,
  LEAD_LEASE_MS,
  leadBriefText,
  leadInput,
  NO_WHY,
  OLD_ENGINE_UNIT,
  oldEngineState,
  PLAN_BRIEF_FILE,
  planBriefText,
  startDecided,
  type StarterDeps,
} from "./starter.ts"
export { NO_FOCUS } from "./stops.ts"
export {
  checkRules,
  claimItem,
  claimParked,
  claimPlan,
  expireClaims,
  giveBackItem,
  giveBackParked,
  insertDecisions,
  liveProjects,
  queueItem,
  readBriefItem,
  readDiagnoses,
  readItems,
  readLinkVersions,
  readRedStreaks,
  readRelatedTargets,
  redHeads,
  registeredProjects,
  RELATED_AT_MS,
  saveBlockerStates,
  saveDiagnoses,
  saveItem,
  saveRedStreaks,
  saveUnlessChanged,
  unrecordedRefusals,
  withTickLock,
} from "./store.ts"
export {
  dryTick,
  STALE_NOTE,
  START_CAP,
  tick,
  type TickDeps,
  type TickResult,
  UNREAD_PULLS,
} from "./tick.ts"
export { hostTickOutage } from "./tick-outage.ts"
export { CI_STUCK_KEY, hostTroubleDeps, sqlMarks } from "./trouble-pushes.ts"
export {
  type AccountExec,
  accountsRecorder,
  saveAccounts,
  USAGE_READ_EVERY_MS,
  usagePoll,
  usageRefresher,
  usageStore,
} from "./usage-reader.ts"
export { holdRecheck, holdStore, recheckedPoll } from "./codex-hold-recheck.ts"
export {
  type ConditionHost,
  type ConditionReads,
  hostConditions,
  keepPushPipelines,
  mainPipeline,
  MAX_WATCH_MS,
  tagPipeline,
} from "./wakes.ts"
