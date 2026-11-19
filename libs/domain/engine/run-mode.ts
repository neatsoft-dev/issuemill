/**
 * What a run may do. The numbers are stored in `runs.mode`, by the old engine (`Mode` in its
 * `src/agent-run.ts`) and by this one, which starts only `Read`, `Write` and `Lead` runs.
 */
export enum RunMode {
  /** No edits: `dontAsk` permissions, the write tools refused, only `--allow` tools allowed. */
  Read = 1,
  /** Every tool, without prompts. */
  Write = 2,
  Lead = 3,
  /** A planning run: every tool, without prompts, as a lead; it takes a lead slot of its project. */
  Plan = 4,
}
