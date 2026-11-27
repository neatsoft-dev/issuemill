/**
 * The Priorities page's words (spy4x/ringmaster-next#338), in the spec's copy. English only, as the
 * rest of Ringmaster's screens (`limits-text.ts`): the page joins the catalogs when Ringmaster is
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
    `The switch turns on Focus today, which ends at midnight on the engine's clock. Weights, share mode and the longest wait stay as they are.`,
  /** The visible "was 3" on a row whose saved position differs. */
  was: (position: number) => `was ${position}`,
  focus: (name: string) => `Focus today: ${name}`,
  moveUp: (name: string) => `Move ${name} up`,
  moveDown: (name: string) => `Move ${name} down`,
  unsaved: (count: number) => count === 1 ? `1 unsaved change` : `${count} unsaved changes`,
  discard: `Discard`,
  save: `Save`,
  saving: `Saving…`,
  conflict:
    `Someone else changed the priorities while you were editing. Your order is kept: save again to replace theirs, or discard to take theirs.`,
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
  retry: LIMITS_TEXT.retry,
  loading: `Loading the priorities`,
  offline: `You're offline. Connect to save.`,
  leaveMessage: `Your new order isn't saved. If you leave now, you'll lose it.`,
  undo: LIMITS_TEXT.undo,
  /** The Limits page's last row, which links here. */
  limitsLabel: `Priorities`,
  limitsValue: `Which project gets the next free run`,
  limitsLink: `Edit priorities`,
} as const
