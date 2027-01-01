/**
 * The All groups page's words (spy4x/ringmaster#442), in the spec's copy. English only, as the rest
 * of Issuemill's screens (`limits-text.ts`): the page joins the catalogs when Issuemill is
 * translated. The hold lines and the account lines are Limits' own (`LIMITS_TEXT`).
 *
 * @module
 */

/** Every fixed string of the All groups page. */
export const ALL_GROUPS_TEXT = {
  title: `All groups`,
  enginePausedUntil: `Engine paused until`,
  /** The account verdict when the engine is running. */
  held: (held: number, total: number) =>
    held === 0
      ? `Nothing is held`
      : `${held} of ${total} ${total === 1 ? `account` : `accounts`} held`,
  loading: `Loading groups`,
  error: `Couldn't load groups. Check your connection, then try again.`,
  refused: `The server refused to show these groups. Sign in again, or try again later.`,
  offlineEmpty: `You're offline. Groups show here once you're back online.`,
  noGroup: `No group`,
  noGroupLine: `Offered to no project until you assign it to a group.`,
  emptyGroup: `No account in this group yet.`,
  emptyGroupLink: `Assign one on Limits`,
  used: (used: number) => `${used}% used`,
  elapsed: (elapsed: number) => `${elapsed}% of week elapsed`,
  difference: (points: number) =>
    `${Math.abs(points)} percentage ${Math.abs(points) === 1 ? `point` : `points`} ${
      points > 0 ? `ahead of` : `behind`
    } pace`,
  resets: (date: string, when: string) => `Resets ${date} · ${when}`,
  updated: (age: string) => `Updated ${age}`,
  missing: `No recent usage reported`,
  noReset: `Reset time unavailable`,
  expired: `Waiting for this week’s first reading`,
  /** A row's name: what it is and where it leads. */
  rowLabel: (account: string, group: string) => `${account}, ${group}: open ${group}'s limits`,
  rowLabelNoGroup: (account: string) => `${account}, no group: open limits`,
  inNoGroupTitle: `You belong to no group yet`,
  inNoGroupBody: `Once someone adds you to a group, its accounts and runs show here.`,
  /** Limits' row that leads here. */
  limitsLabel: `All groups`,
  limitsValue: `Runs, spend and holds of every group`,
  limitsLink: `View all groups`,
} as const
