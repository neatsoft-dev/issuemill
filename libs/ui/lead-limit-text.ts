/**
 * Lead-limit toast text that imports nothing, so a browser spec can read it: Playwright resolves
 * modules the Node way and cannot follow the workspace aliases `project-text.ts` imports.
 */

/** The toast's second line after a raise: the group's daily limit still caps spend. */
export const LEAD_LIMIT_RAISED = `Its group's daily limit still applies.`
