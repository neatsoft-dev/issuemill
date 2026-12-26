/**
 * Codex (`codex exec --json`) event logs for the worktree rescue's and sweep's tests.
 *
 * The lines are recorded from engine runs on the host and trimmed: most lines are dropped, commands,
 * outputs and messages are cut short, and the token counts are as recorded. Paths are rewritten to
 * the caller's worktree, `/home/owner` and repository names the tests use. In each log, `quoted` is
 * a worktree that only a command's output names, so the run did not work there. The log that names
 * absolute paths joins lines of two runs.
 *
 * @module
 */

const lines = (...events: unknown[]) => events.map((event) => JSON.stringify(event)).join(`\n`)

/** A command item as it starts (`output` null) or completes. */
function command(id: string, text: string, output: string | null) {
  return {
    type: output === null ? `item.started` : `item.completed`,
    item: {
      id,
      type: `command_execution`,
      command: `/usr/bin/zsh -lc '${text}'`,
      aggregated_output: output ?? ``,
      exit_code: output === null ? null : 0,
      status: output === null ? `in_progress` : `completed`,
    },
  }
}

/** The output of `git worktree list` that names `quoted`. */
const listing = (quoted: string) =>
  `/home/owner/sync/code/shop 1d5cf979b [main]\n${quoted} 7302e1fc1 [fix/other]\n`

/**
 * A run that names its worktree only relatively, as `git -C <tree> …` from the code root: `tree` is
 * the text after `-C`.
 */
export function codexRelativeLog(tree: string, quoted: string): string {
  return lines(
    { type: `thread.started`, thread_id: `01a29164-0ecb-7c13-9e7a-340fed5b6c95` },
    { type: `turn.started` },
    {
      type: `item.completed`,
      item: {
        id: `item_2`,
        type: `agent_message`,
        text: `I’ll check the upload path and existing fixes.`,
        phase: `commentary`,
      },
    },
    command(`item_13`, `git -C shop worktree list`, listing(quoted)),
    command(`item_15`, `git -C ${tree} status -sb`, null),
    command(`item_15`, `git -C ${tree} status -sb`, `## fix/a...origin/fix/a [ahead 1]\n`),
    { type: `turn.completed`, usage: { input_tokens: 239526, output_tokens: 1457 } },
  )
}

/** A run that edits a file in `tree`, an absolute path, and starts a subagent. */
export function codexAbsoluteLog(tree: string, quoted: string): string {
  const changes = [{ path: `${tree}/libs/server/engine-queue/ci-flake.test.ts`, kind: `update` }]
  const spawn = {
    id: `item_28`,
    type: `collab_tool_call`,
    tool: `spawn_agent`,
    sender_thread_id: `01a29032-1268-7023-b302-f808aae95edb`,
    receiver_thread_ids: [`01a29033-bfa6-73d3-aea0-cc382749f0d2`],
    prompt: null,
    agents_states: {},
    status: `completed`,
  }
  return lines(
    { type: `thread.started`, thread_id: `01a28fe1-ea26-723d-bc81-279949b7dcf8` },
    { type: `turn.started` },
    command(`item_7`, `git -C shop worktree list | grep fix`, listing(quoted)),
    {
      type: `item.completed`,
      item: { id: `item_16`, type: `file_change`, changes, status: `completed` },
    },
    { type: `item.completed`, item: spawn },
    { type: `turn.completed`, usage: { input_tokens: 3817472, output_tokens: 9910 } },
  )
}
