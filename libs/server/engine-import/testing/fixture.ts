/**
 * Synthetic Claude Code transcripts, written by hand, that both engines import: the parity test
 * compares this import's rows with the rows the old engine stored for the same files
 * (`old-rows.ts`, docs/engine-import.md "Parity"). No real transcript content.
 *
 * Two passes: {@link FIRST} as the files stand at {@link FIRST_MTIME}, then {@link APPENDED} added
 * to them at {@link SECOND_MTIME}. Both passes read in chunks of {@link FIXTURE_CHUNK} bytes, so
 * calls, titles and tool results land in chunks apart from what they update.
 *
 * @module
 */

/** The projects folder; the old engine's rows are rewritten to it. */
export const ROOT = `/projects`
/** The `import_since` both engines start from. */
export const SINCE = `2026-11-01T00:00:00.000Z`
export const FIRST_MTIME = Date.parse(`2026-11-02T00:00:00.000Z`)
export const SECOND_MTIME = Date.parse(`2026-11-02T00:10:00.000Z`)
/** A file last modified before {@link SINCE}: neither engine reads it. */
export const STALE_MTIME = Date.parse(`2026-10-01T00:00:00.000Z`)
export const FIXTURE_CHUNK = 700

const PROJECT = `-srv-code-shop`
export const MAIN = `01a1d000-0000-7000-8000-000000000001`
export const OTHER = `01a1d000-0000-7000-8000-000000000002`
const STALE = `01a1d000-0000-7000-8000-000000000003`
const SUBAGENTS = `${ROOT}/${PROJECT}/${MAIN}/subagents`

export const MAIN_PATH = `${ROOT}/${PROJECT}/${MAIN}.jsonl`
export const OTHER_PATH = `${ROOT}/${PROJECT}/${OTHER}.jsonl`
export const STALE_PATH = `${ROOT}/${PROJECT}/${STALE}.jsonl`

const place = { cwd: `/srv/code/shop`, gitBranch: `feat/checkout`, entrypoint: `cli` }

/** A minute and millisecond offset after 2026-11-02 08:00 UTC, with odd milliseconds. */
function at(minutes: number, ms = 0): string {
  return new Date(Date.parse(`2026-11-02T08:00:00.000Z`) + minutes * 60_000 + ms).toISOString()
}

const line = (entry: unknown) => `${JSON.stringify(entry)}\n`

let uuids = 0
function user(time: string, content: unknown, extra: Record<string, unknown> = {}) {
  return line({
    ...place,
    type: `user`,
    uuid: `u-${++uuids}`,
    timestamp: time,
    message: { role: `user`, content },
    ...extra,
  })
}

function assistant(
  time: string,
  id: string,
  model: string,
  content: unknown[],
  usage: Record<string, unknown> = { input_tokens: 10, output_tokens: 20 },
) {
  return line({
    ...place,
    type: `assistant`,
    uuid: `u-${++uuids}`,
    timestamp: time,
    message: { role: `assistant`, id, model, content, usage },
  })
}

function result(time: string, id: string, content: unknown, extra: Record<string, unknown> = {}) {
  const { isError, ...rest } = extra
  return user(time, [{ type: `tool_result`, tool_use_id: id, content, is_error: isError }], rest)
}

const tool = (id: string, name: string, input: unknown) => ({ type: `tool_use`, id, name, input })

/** The main session's last line, written in two halves: the first pass sees half a line. */
const SPLIT = user(at(30), `the line the second pass finishes`)

/** Every file as the first pass reads it, by path. */
export const FIRST: Record<string, string> = {
  [MAIN_PATH]: [
    user(`2026-10-31T23:59:59.999Z`, `before import_since: dropped`),
    user(at(0), `Add a checkout page`),
    assistant(at(1, 7), `msg-1`, `claude-opus-5-5`, [{ type: `thinking`, thinking: `` }], {
      input_tokens: 3,
      output_tokens: 1,
    }),
    assistant(at(1, 9), `msg-1`, `claude-opus-5-5`, [{ type: `text`, text: `Plan:\nfirst` }], {
      input_tokens: 3,
      output_tokens: 900,
      cache_read_input_tokens: 120_000,
      cache_creation_input_tokens: 5000,
      cache_creation: { ephemeral_5m_input_tokens: 2000, ephemeral_1h_input_tokens: 3000 },
    }),
    assistant(at(2, 123), `msg-2`, `claude-opus-5`, [
      tool(`toolu_ci`, `Bash`, { command: `gh pr checks 7 --watch` }),
    ], { input_tokens: 25, output_tokens: 1564, cache_read_input_tokens: 181_754 }),
    `{"type":"user","broken\n`,
    result(at(5, 789), `toolu_ci`, [{ type: `text`, text: `a${`é`.repeat(9000)}` }], {
      isError: true,
    }),
    assistant(at(6), `msg-3`, `<synthetic>`, [
      tool(`toolu_spawn`, `Agent`, { subagent_type: `reviewer` }),
    ]),
    line({
      type: `pr-link`,
      prUrl: `https://github.com/o/shop/pull/7`,
      prRepository: `o/shop`,
      prNumber: 7,
      timestamp: at(7),
    }),
    line({ type: `custom-title`, customTitle: `Shop checkout` }),
    user(at(8), `half a surrogate pair: \ud800, then text`),
    assistant(at(9), `msg-4`, `claude-unknown-9`, [{ type: `text`, text: `?` }], {
      input_tokens: 10,
    }),
    SPLIT.slice(0, 20),
  ].join(``),
  [`${SUBAGENTS}/agent-rev.jsonl`]: [
    assistant(at(6, 500), `sub-1`, `claude-haiku-5-5`, [
      tool(`toolu_nest`, `Agent`, { subagent_type: `haiku` }),
    ], { input_tokens: 200_000, output_tokens: 50 }),
  ].join(``),
  [`${SUBAGENTS}/agent-rev.meta.json`]: JSON.stringify({
    agentType: `reviewer`,
    description: `Review the checkout`,
    toolUseId: `toolu_spawn`,
  }),
  [`${SUBAGENTS}/agent-nest.jsonl`]: [
    assistant(at(6, 900), `sub-2`, `claude-sonnet-5-5`, [{ type: `text`, text: `nested` }]),
  ].join(``),
  [`${SUBAGENTS}/agent-nest.meta.json`]: JSON.stringify({
    agentType: `haiku`,
    toolUseId: `toolu_nest`,
  }),
  // No meta file: the subagent's parent is its transcript's main session.
  [`${SUBAGENTS}/agent-lost.jsonl`]: user(at(10), `no meta`),
  [`${SUBAGENTS}/agent-bad.jsonl`]: user(at(11), `broken meta`),
  [`${SUBAGENTS}/agent-bad.meta.json`]: `{"agentType":`,
  // Only a title so far: there is no session to name yet.
  [OTHER_PATH]: line({ type: `custom-title`, customTitle: `Too early a title` }),
}

/** What the second pass finds appended to each file. */
export const APPENDED: Record<string, string> = {
  [MAIN_PATH]: [
    SPLIT.slice(20),
    // The same API call, its usage grown: the call is updated, not added.
    assistant(at(31), `msg-1`, `claude-opus-5-5`, [{ type: `text`, text: `more` }], {
      input_tokens: 3,
      output_tokens: 1800,
      cache_creation_input_tokens: 1_000_000,
    }),
    // The CI wait ends a second time, later: the call keeps the last result.
    result(at(32, 1), `toolu_ci`, `passed`),
    result(at(33), `toolu_nest`, `ok`, { toolUseResult: { resumedAgentId: `nest` } }),
    line({ type: `custom-title`, customTitle: `Shop checkout v2` }),
  ].join(``),
  [`${SUBAGENTS}/agent-nest.jsonl`]: [
    result(at(34, 333), `toolu_x`, `a result for no stored call`),
    assistant(at(35), `sub-3`, `claude-sonnet-5-5`, [{ type: `text`, text: `later` }]),
  ].join(``),
  [OTHER_PATH]: user(at(40), `the session starts now`, { cwd: `/srv/code/other` }),
}

/** A file under {@link STALE_MTIME}, by path. */
export const STALE_FILES: Record<string, string> = {
  [STALE_PATH]: user(at(0), `never read`),
}
