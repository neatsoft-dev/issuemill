/**
 * Antigravity CLI (`agy -p --output-format stream-json`) output for the adapter's tests.
 *
 * {@link AGY_TRANSCRIPT} and {@link AGY_TOOL_STEP} are recorded: copied from the headless doc
 * (https://antigravity.google/docs/cli/headless/), ids shortened by the doc itself. Everything else
 * here is built, not recorded: no `agy` run exists on the engine's host yet. A module rather than a
 * `.jsonl` file, so the tests that use it need no read grant.
 *
 * @module
 */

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

/** Built, in the same guessed shape: a model API failure that is no quota refusal. */
export const AGY_UNAVAILABLE_ERROR =
  `AGY_ERROR: {"canonical_status":"UNAVAILABLE","code":503,"retryable":true,"error_id":"0193d2f0-7c1a-7b3e-9a10-5c2f4e8b1d23","message":"The model is overloaded. Try again later."}`
