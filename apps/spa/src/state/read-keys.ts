/**
 * The name of every read copy the device keeps (ADR 003, level 2 "offline-readable"): one key per
 * list, in the read cache of the signed-in user. A store reads through its key
 * (`localReads` in `apps/spa/src/modules.ts`); nothing else names one. Notes are not here: they are
 * offline-writable and keep their own copy beside their queue (`apps/spa/src/offline/`).
 */
export const READ_KEYS = {
  groups: "groups",
  profile: "profile",
  members: (groupId: string) => `members:${groupId}`,
  groupInvitations: (groupId: string) => `invitations:${groupId}`,
  myInvitations: "invitations:mine",
  /** The first page only: a later page is read live, so its copies cannot pile up. */
  notifications: "notifications:",
  unreadCount: "notifications:unread",
  /** The first page only, as for the notifications. */
  activity: (groupId: string) => `activity:${groupId}:`,
  /** One overview widget's last answer, whatever its range: the value names the range it was for. */
  overviewWidget: (groupId: string, widgetId: string) => `overview:${groupId}:${widgetId}`,
  billing: (groupId: string) => `billing:${groupId}`,
  apiTokens: "api-tokens",
  appCredentials: "app-credentials",
  devices: "devices",
  /** Now's overview of `group` (`null`: every group), or one project's page. */
  engineOverview: (project: string | null, group: string | null = null) =>
    `engine-overview:${project ?? ""}${group === null ? "" : `:${group}`}`,
  /** Projects, Limits and Priorities for the selected group; All groups for every group (`null`). */
  engineProjects: (groupId: string | null) => `engine-projects:${groupId ?? ""}`,
  /** Runs saved for one query without search text. The key includes the query as JSON. */
  engineRuns: (query: string) => `engine-runs:${query}`,
  engineDigests: "engine-digests",
  engineDigest: (id: string) => `engine-digest:${id}`,
  /** One calendar day's structured digest page for `group` (`null`: every group). */
  engineDay: (date: string, group: string | null = null) => `engine-day:${date}:${group ?? ""}`,
  engineWeeklyList: "engine-weekly-list",
  engineWeekly: (id: string) => `engine-weekly:${id}`,
  /** Spend for one range of days. */
  engineSpend: (from: string, to: string) => `engine-spend:${from}:${to}`,
  /** Spend for the current month, which the engine picks in its own zone. */
  engineSpendCurrent: "engine-spend:current",
  /** The Limits page's Pushes group: whether the engine's pushes are on, and the latest test. */
  enginePushes: "engine-pushes",
  /** One run's page. */
  engineRun: (runId: string) => `engine-run:${runId}`,
  /** One chat with its answers. */
  engineChat: (chatId: string) => `engine-chat:${chatId}`,
  /** The chats asked in last: about run `runId`, or every chat (`null`). */
  engineChats: (runId: string | null) => `engine-chats:${runId ?? ""}`,
} as const

/** These pages share one limit on the number of copies saved per user. */
export function countsTowardEngineLimit(key: string): boolean {
  return /^engine-(runs?|chats?|digest|day|weekly|spend):/.test(key)
}
