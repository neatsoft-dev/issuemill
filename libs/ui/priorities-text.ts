/**
 * The Priorities page's words (spy4x/ringmaster#338), in the spec's copy. English only, as the
 * rest of Issuemill's screens (`limits-text.ts`): the page joins the catalogs when Issuemill is
 * translated.
 *
 * @module
 */
import { LIMITS_TEXT } from "./limits-text.ts"

/** Every fixed string of the Priorities page. */
export const PRIORITIES_TEXT = {
  title: `Priorities`,
  subtitle: `Who gets the next free run, first to last.`,
  help:
    `The switch turns on Focus today, which ends at midnight on the engine's clock. In share mode a higher weight gets more of the free runs; weight 0 runs only when no other project has work, unless Focus today is on for it.`,
  /** The visible "was 3" on a row whose saved position differs. */
  was: (position: number) => `was ${position}`,
  /** The visible "weight was 1" on a row whose saved weight differs. */
  weightWas: (weight: number) => `weight was ${weight}`,
  /** The visible word before a row's weight stepper; screen readers hear the stepper's own name. */
  weight: `Weight`,
  weightLabel: (name: string) => `Weight: ${name}`,
  sharing: `Sharing`,
  mode: `Share mode`,
  modeShare: `Share`,
  modeStrict: `Strict`,
  shareHint: `Free runs are split by weight over the last 24 hours. Ties go by the order.`,
  strictHint:
    `Free runs go by the order. Weight 0 still waits for the others, unless Focus today is on for it.`,
  wait: `Longest wait`,
  /** The longest wait's hint while it is on. */
  waitHint: (hours: number) =>
    `A project with weight above 0, work waiting, nothing running and no run started in ${
      hours === 1 ? `1 hour` : `${hours} hours`
    } goes first.`,
  waitOff: `Off`,
  waitOffHint: `Off. No project goes first for waiting.`,
  focus: (name: string) => `Focus today: ${name}`,
  moveUp: (name: string) => `Move ${name} up`,
  moveDown: (name: string) => `Move ${name} down`,
  unsaved: (count: number) => count === 1 ? `1 unsaved change` : `${count} unsaved changes`,
  discard: `Discard`,
  save: `Save`,
  saving: `Saving…`,
  conflict:
    `Someone else changed the priorities while you were editing. Your changes are kept: save again to replace theirs, or discard to take theirs.`,
  saveFailed: `Couldn't save the priorities. Check your connection, then try again.`,
  saved: `Priorities saved.`,
  /** The saved toast's body: who goes first now. */
  savedBody: (first: string) => `${first} gets the next free run.`,
  already: `The priorities are already set.`,
  alreadyBody: `Nothing changed.`,
  emptyTitle: `No projects yet.`,
  emptyBody: `Add a project, then order it here.`,
  addProject: LIMITS_TEXT.addProject,
  readError: `Couldn't load the priorities. Check your connection, then try again.`,
  readRefused: `The server refused to show the priorities. Sign in again, or try again later.`,
  retry: LIMITS_TEXT.retry,
  loading: `Loading the priorities`,
  offline: `You're offline. Connect to save.`,
  leaveMessage: `Your changes aren't saved. If you leave now, you'll lose them.`,
  undo: LIMITS_TEXT.undo,
  plansTitle: `Planning order`,
  plansHelp: `The order each repository's newest planning run gave its issues.`,
  plansNone: `No planning run has finished yet.`,
  /** A plan's issue count, in its summary line. */
  planIssues: (count: number) => count === 1 ? `1 issue` : `${count} issues`,
  openRun: `Open the run`,
  /** The Limits page's last row, which links here. */
  limitsLabel: `Priorities`,
  limitsValue: `Which project gets the next free run`,
  limitsLink: `Edit priorities`,
} as const
