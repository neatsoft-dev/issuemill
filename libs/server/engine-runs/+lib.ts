/**
 * The engine runs public surface. Only names imported by callers outside this folder belong here.
 * Tests import helpers directly from `testing/` so production code never loads them.
 *
 * This entry point loads the following modules under `libs/server/`. They keep their value
 * imports direct to avoid a cycle. Type-only imports can still use this entry point.
 *
 * - `engine-docs/store.ts`, `engine-import/write.ts`, `engine-lessons/retro.ts`,
 *   `engine-overview/runs.ts`, `engine-run/read-run.ts`, `engine-waiting/waiting.ts`.
 * - In `engine-report/`: `cli.ts`, `groups.ts`, `read.ts`, `summary.ts`.
 * - In `engine-queue/`: `apply-plan.ts`, `close-out.ts`,
 *   `codex-hold-recheck.ts`, `mirror.ts`, `own-settings.ts`, `recovery.ts`,
 *   `rescue.ts`, `review-answers.ts`, `scratch-tree.ts`, `settle-ended.ts`, `settle.ts`,
 *   `standings.ts`, `standstill.ts`, `starter.ts`, `store.ts`, `unfinished.ts`, `usage-reader.ts`,
 *   `waits.ts`.
 *
 * @module
 */

export { cannotTell, refusedAccountCall } from "./account-call.ts"
export { type AccountFilesPort, type SignInReading } from "./account-token.ts"
export { main as agentRunCli, USAGE } from "./agent-run.ts"
export { agentFor, claudeAgent, codexAgent, offeredAccounts } from "./agent.ts"
export { agyPath, agyStdin, agyTranscriptFile } from "./agy.ts"
export { RunAnswer } from "./answer.ts"
export { storeRunAsks } from "./asks.ts"
export { eraseChatQuestions } from "./chat-erase.ts"
export {
  type ChatImageRefusal,
  chatImagesFull,
  deleteChatImage,
  keepChatImage,
  readChatImage,
  stripChatImage,
  sweepChatImages,
} from "./chat-images.ts"
export { readChat, readChats } from "./chat-read.ts"
export {
  type ChatQuestion,
  retryChat,
  type RetryChatOutcome,
  sendChat,
  type SendChatOutcome,
} from "./chat-request.ts"
export {
  CHAT_FOLLOW_UP_TEMPLATE,
  CHAT_GENERAL_TEMPLATE,
  CHAT_TEMPLATE,
  type ChatDeps,
  chatLoop,
  chatPass,
  chatReads,
} from "./chat-starter.ts"
export {
  claudeArgs,
  deadlineWrapText,
  EDIT_OWN_FOLDER,
  fetchHookCommand,
  fetchHooks,
  filingHookCommand,
  handoffText,
  READ_RUN_REFUSED,
  SECRET_READS,
  wrapUpText,
} from "./claude-args.ts"
export { type CliDeps, main as runCli } from "./cli.ts"
export { finishClosingSteps } from "./closing.ts"
export { type AppServer, type RateLimitsRead, readRateLimits } from "./codex-rate-limits.ts"
export { recordCodexRefusal, rememberLeadRefusals } from "./codex-refusal.ts"
export { codexRunFiles } from "./codex.ts"
export { callCost, type Usage } from "./cost.ts"
export { rewrite, shellQuote } from "./docker-label.ts"
export { holdOnTwoFailures } from "./failure-pause.ts"
export { readBounded, type RunFilesPort } from "./files.ts"
export { BRIEF_MAX_BYTES, PROMPT_MAX_BYTES } from "./flags.ts"
export { freezeMeter } from "./freeze-meter.ts"
export { githubText } from "./github-text.ts"
export {
  fillInstall,
  type Harness,
  harnessDir,
  INSTALL_DIR,
  INSTALL_PLACE,
  MEMORY_PLACE,
  OWNER_PLACE,
  readHarness,
  rulesThenBrief,
  runProject,
  WOODPECKER_PLACE,
} from "./harness.ts"
export { ingest } from "./ingest.ts"
export {
  activeRuns,
  BUDGET_STOP,
  deadlineCheck,
  type EngineDeps,
  finish,
  GH_SHIM_DIR,
  ghShimEnv,
  keptEnv,
  NO_RESUME,
  type Outcome,
  runTarget,
  start,
  type StartInput,
  stepFailure,
  stop,
  stopCheck,
  supervise,
  wait,
  watchOnce,
} from "./lifecycle.ts"
export { holdAccount } from "./limit-refusal.ts"
export {
  deliverMessages,
  messageFile,
  messageText,
  sendMessage,
  type SendMessageOutcome,
} from "./message-request.ts"
export { askPush, sendRunPushes } from "./push-request.ts"
export { readRunTextScope, type RunTextOwner } from "./run-text.ts"
export {
  ClosingStep,
  DEADLINE_STOP,
  DEADLINE_WRAP_MIN_DEADLINE_SEC,
  DEADLINE_WRAP_SEC,
  DOCKER_TIMEOUT_MS,
  GRACEFUL_STOP_SEC,
  HANDOFF_AT_SEC,
  HANDOFF_MIN_DEADLINE_SEC,
  INGEST_POLL_MS,
  isNonLocalRun,
  KEPT_ENV,
  type Run,
  RUN_LOCALE,
  RunEventKind,
  runFiles,
  RunStatus,
  STATUS_NAMES,
  STOP_POLL_MS,
} from "./run.ts"
export { askStop, type AskStopOutcome, readRunStop, recordStop } from "./stop-request.ts"
export {
  addEvent,
  closeRun,
  getRun,
  ingestState,
  insertRun,
  runEvents,
  saveIngest,
  saveIssueLink,
  saveNote,
} from "./store.ts"
export { claudeToolInput, readEvents, type StreamState } from "./stream.ts"
export {
  MEMORY_MAX,
  runtimeMaxSec,
  STOP_TIMEOUT_SEC,
  systemdRunner,
  TASKS_MAX,
} from "./systemd-runner.ts"
export { QuotaSource } from "./quota-history.ts"
export {
  type ProviderUsageOptions,
  saveProviderUsage,
  saveUsage,
  type UsageReading,
  type UsageWindow,
} from "./usage.ts"
