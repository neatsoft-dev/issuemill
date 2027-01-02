/**
 * Where a run executes. The numbers are stored in `runs.place`.
 */
export enum RunPlace {
  /** A systemd unit on this machine. */
  Local = 1,
  /** A Claude Code cloud session. */
  Cloud = 2,
}
