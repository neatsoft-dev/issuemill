/**
 * Antigravity CLI (`agy --output-format stream-json`) output for the adapter's tests.
 *
 * {@link AGY_TRANSCRIPT} and {@link AGY_TOOL_STEP} are recorded: copied from the headless doc
 * (https://antigravity.google/docs/cli/headless/), ids shortened by the doc itself. The subagent
 * lines and {@link AGY_CHILD_TRANSCRIPT} are recorded from an `agy` run on the host, outside the
 * engine. {@link agyWorktreeLog} is recorded from an engine run, trimmed and rewritten. Everything
 * else here is built, not recorded. A module rather than a `.jsonl` file, so the tests that use it
 * need no read grant.
 *
 * @module
 */

/**
 * An engine run's log that names the worktree `tree` in a command's parameters: most lines dropped,
 * the tool list, commands and outputs cut, the unused `json_schema` removed, and paths rewritten to
 * `tree`, `/home/owner` and repository names the tests use. `quoted` is a worktree that only a
 * command's output names, so the run did not work there.
 */
export function agyWorktreeLog(tree: string, quoted: string): string {
  const conversation = `01eb3429-d26c-4a37-9b93-3db6fd12ff75`
  const tool = (index: number, state: string, name: string, info: Record<string, unknown>) => ({
    event: `step_update`,
    step_update: {
      conversation_id: conversation,
      step_index: index,
      state,
      step_type: `tool`,
      tool_name: name,
      tool_info: { name, ...info },
    },
  })
  const listing = { CommandLine: `git -C /home/owner/sync/code/shop worktree list` }
  const mine = {
    CommandLine: `/home/owner/sync/code/shop/scripts/pr-is-mine.sh acme/shop 1 ${tree}`,
  }
  return [
    {
      event: `init`,
      conversation_id: conversation,
      init: {
        model: `gemini-4-neon-medium`,
        cwd: `/home/owner/sync/code`,
        tools: [`run_command`],
        permission_mode: `always-proceed`,
      },
    },
    tool(5, `ERROR`, `read_file`, {
      parameters: { Path: `/home/owner/sync/code/shop/AGENTS.md` },
      error: { type: `TOOL_ERROR`, message: `file does not exist` },
    }),
    tool(9, `DONE`, `run_command`, {
      parameters: listing,
      output: `Command exited with code 0.\n\nCommand output:\n${quoted} 7302e1fc1 [fix/other]\r\n`,
    }),
    tool(11, `ACTIVE`, `run_command`, { parameters: mine }),
    tool(11, `DONE`, `run_command`, { parameters: mine, output: `Command exited with code 0.` }),
    {
      event: `step_update`,
      step_update: {
        conversation_id: conversation,
        step_index: 16,
        state: `DONE`,
        step_type: `agent_response`,
        text_delta: `Waiting for post-merge cleanup to finish.\n`,
      },
    },
    { event: `result`, result: { conversation_id: conversation, status: `SUCCESS` } },
  ].map((event) => JSON.stringify(event)).join(`\n`)
}

/** A one-answer run without a schema, recorded from the headless doc. */
export const AGY_TRANSCRIPT: readonly string[] = [
  `{"event":"init","conversation_id":"c3b66b04-872b-4fbe-a3a4-058a026ef20a","init":{"cwd":"/home/user/project","tools":["ask_permission","run_command","write_to_file","..."],"permission_mode":"request-review"}}`,
  `{"event":"step_update","step_update":{"conversation_id":"c3b66b04-...","step_index":0,"state":"DONE","step_type":"user_input"}}`,
  `{"event":"step_update","step_update":{"conversation_id":"c3b66b04-...","step_index":3,"state":"DONE","step_type":"agent_response","text_delta":"Git rebase ...\\n","duration_seconds":6.28,"usage":{"input_tokens":10302,"output_tokens":582,"thinking_tokens":551,"cache_read_tokens":8113,"total_tokens":10884}}}`,
  `{"event":"step_update","step_update":{"conversation_id":"c3b66b04-...","step_index":4,"state":"DONE","step_type":"checkpoint","duration_seconds":0.53,"usage":{"input_tokens":116,"output_tokens":7,"thinking_tokens":0,"cache_read_tokens":0,"total_tokens":123}}}`,
  `{"event":"result","result":{"conversation_id":"c3b66b04-...","status":"SUCCESS","response":"Git rebase ...\\n","duration_seconds":6.88,"num_turns":1,"usage":{"input_tokens":10418,"output_tokens":589,"thinking_tokens":551,"cache_read_tokens":8113,"total_tokens":11007}}}`,
]

/** A finished tool step that ran a command, recorded from the headless doc. */
export const AGY_TOOL_STEP =
  `{"event":"step_update","step_update":{"conversation_id":"edb1c8c1-50ba-4f3f-87eb-412d0e9d47c3","step_index":4,"state":"DONE","step_type":"tool","tool_name":"run_command","duration_seconds":0.07,"tool_info":{"name":"run_command","parameters":{"CommandLine":"echo hello_headless_demo"},"output":"hello_headless_demo\\r\\n"}}}`

/**
 * Built: a `result` line shaped like the recorded one, with `status` and a `structured_output`, as
 * the doc says a `--json-schema` run ends.
 */
export function agyResultLine(status: string, structuredOutput?: unknown): string {
  return JSON.stringify({
    event: `result`,
    result: {
      conversation_id: `c3b66b04-...`,
      status,
      num_turns: 2,
      usage: {
        input_tokens: 1_000_000,
        output_tokens: 100_000,
        thinking_tokens: 0,
        cache_read_tokens: 500_000,
        total_tokens: 1_100_000,
      },
      ...(structuredOutput === undefined ? {} : { structured_output: structuredOutput }),
    },
  })
}

/**
 * Built, not recorded: the stderr line a run refused at its quota most likely ends with. The
 * changelog documents only that an exit-3 failure prints `AGY_ERROR: {...}` with a canonical
 * status, an HTTP or gRPC code, retryability and an error id; these field names and this text are
 * guesses in that shape. `RESOURCE_EXHAUSTED` is the canonical status Google APIs use for quota.
 */
export const AGY_QUOTA_ERROR =
  `AGY_ERROR: {"canonical_status":"RESOURCE_EXHAUSTED","code":429,"retryable":false,"error_id":"0193d2f0-7c1a-7b3e-9a10-5c2f4e8b1d22","message":"You have reached the usage limit for your plan. Your quota refreshes in 3h12m."}`

/** The conversation of the subagent in {@link AGY_SUBAGENT_DONE}. */
export const AGY_CHILD_ID = `d7553c2a-95d1-43a7-8de6-d89705f1a4a1`

/**
 * Recorded from `agy` 1.5.31 on the host, asked to invoke one subagent: the subagent step as it
 * starts, before the child has a conversation. Paths are rewritten to `/home/owner`.
 */
export const AGY_SUBAGENT_ACTIVE =
  `{"event":"step_update","step_update":{"conversation_id":"ff2ba2c0-ad4b-4d97-b064-4969bdb2862f","step_index":3,"state":"ACTIVE","step_type":"subagent","tool_name":"invoke_subagent","subagent_info":{"subagents":[{"type_name":"self","role":"Ping Responder","initial_prompt":"Reply with the single word PONG."}]}}}`

/** Recorded with {@link AGY_SUBAGENT_ACTIVE}: the same step done, naming the child's conversation. */
export const AGY_SUBAGENT_DONE =
  `{"event":"step_update","step_update":{"conversation_id":"ff2ba2c0-ad4b-4d97-b064-4969bdb2862f","step_index":3,"state":"DONE","step_type":"subagent","tool_name":"invoke_subagent","duration_seconds":1.670192475,"subagent_info":{"subagents":[{"type_name":"self","role":"Ping Responder","initial_prompt":"Reply with the single word PONG.","conversation_id":"d7553c2a-95d1-43a7-8de6-d89705f1a4a1","log_uri":"file:///home/owner/.gemini/antigravity-cli/brain/d7553c2a-95d1-43a7-8de6-d89705f1a4a1/.system_generated/logs/transcript.jsonl","workspace_uris":["file:///home/owner/project"]}]}}}`

/**
 * Recorded with {@link AGY_SUBAGENT_DONE}: the child's `transcript.jsonl`. The two system
 * messages' content is replaced by a placeholder; the rest is as written. Its usage is on the two
 * `PLANNER_RESPONSE` lines.
 */
export const AGY_CHILD_TRANSCRIPT: readonly string[] = [
  `{"step_index":0,"source":"SYSTEM_SDK","type":"SYSTEM_MESSAGE","status":"DONE","created_at":"2026-12-15T12:30:39Z","content":"(system prompt)"}`,
  `{"step_index":1,"source":"SYSTEM","type":"SYSTEM_MESSAGE","status":"DONE","created_at":"2026-12-15T12:30:39Z","content":"(system message)"}`,
  `{"step_index":2,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","created_at":"2026-12-15T12:30:39Z","model":"gemini-4-hydrogen-medium","input_tokens":21879,"cache_read_tokens":0,"output_tokens":185,"tool_calls":[{"name":"send_message","args":{"Message":"\\"PONG\\"","Recipient":"\\"ff2ba2c0-ad4b-4d97-b064-4969bdb2862f\\""}}]}`,
  `{"step_index":3,"source":"MODEL","type":"GENERIC","status":"DONE","created_at":"2026-12-15T12:30:42Z","content":"Created At: 2026-12-15T19:30:42+07:00\\nCompleted At: 2026-12-15T19:30:42+07:00\\nMessage sent to \\"ff2ba2c0-ad4b-4d97-b064-4969bdb2862f\\"."}`,
  `{"step_index":4,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","created_at":"2026-12-15T12:30:42Z","model":"gemini-4-hydrogen-medium","input_tokens":2298,"cache_read_tokens":19822,"output_tokens":11,"content":"Sent PONG."}`,
]

/** Built, in the same guessed shape: a model API failure that is no quota refusal. */
export const AGY_UNAVAILABLE_ERROR =
  `AGY_ERROR: {"canonical_status":"UNAVAILABLE","code":503,"retryable":true,"error_id":"0193d2f0-7c1a-7b3e-9a10-5c2f4e8b1d23","message":"The model is overloaded. Try again later."}`
