/**
 * A run Anthropic refused at its usage limit, as the lines of its `events.jsonl`. It is a
 * reconstruction, not a recorded run: none of the ~1,400 runs on the engine's host (the old
 * engine's `~/.local/state/agent-run` and this engine's runs directory) was refused at its limit,
 * so no `rejected` event exists there. Its `rate_limit_event` lines copy the shape of the real
 * `allowed` and `allowed_warning` events those runs hold, with `status` set to `rejected`; its
 * result's words are the ones the Claude Code 2.1.331 binary carries for the limit ("You've hit
 * your session limit", with the reset after "·"), on an error result shaped like the real
 * API-error result one of those runs ended with (`subtype` `success`, `is_error` true).
 *
 * The events' own `uuid` field is left out: nothing reads it, and the repository's UUID guard
 * reads that key as an import of the npm package of the same name. A module rather than a `.jsonl` file, so the tests that use
 * it need no read grant.
 *
 * @module
 */

/** The refused run's events, one JSON object per line, in the order the run wrote them. */
export const LIMIT_REFUSAL_EVENTS: readonly string[] = [
  `{"type":"system","subtype":"init","cwd":"/work/seed","session_id":"019ac0d2-7a10-7c3e-9b2f-3f6a1d2e4b5c","model":"claude-opus-5-5","permissionMode":"bypassPermissions"}`,
  `{"type":"rate_limit_event","rate_limit_info":{"status":"allowed_warning","resetsAt":1793960400,"rateLimitType":"five_hour","overageStatus":"rejected","overageDisabledReason":"org_level_disabled","isUsingOverage":false,"unifiedWindows":{"five_hour":{"utilization":0.97,"resetsAt":1793960400},"seven_day":{"utilization":0.71,"resetsAt":1794337200}}},"session_id":"019ac0d2-7a10-7c3e-9b2f-3f6a1d2e4b5c"}`,
  `{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","resetsAt":1793960400,"rateLimitType":"five_hour","overageStatus":"rejected","overageDisabledReason":"org_level_disabled","isUsingOverage":false,"unifiedWindows":{"five_hour":{"utilization":1,"resetsAt":1793960400},"seven_day":{"utilization":0.72,"resetsAt":1794337200}}},"session_id":"019ac0d2-7a10-7c3e-9b2f-3f6a1d2e4b5c"}`,
  `{"type":"result","subtype":"success","is_error":true,"duration_ms":412,"duration_api_ms":0,"num_turns":1,"result":"You've hit your session limit · resets 3am (Europe/Berlin)","session_id":"019ac0d2-7a10-7c3e-9b2f-3f6a1d2e4b5c","total_cost_usd":0,"usage":{"input_tokens":0,"output_tokens":0}}`,
]

/**
 * A run Anthropic refused at its sign-in (HTTP 403, `oauth_org_not_allowed`: the account's
 * organization turned Claude Code access off), as the last two lines of a real run's `events.jsonl`
 * with the request id, session and event ids, and the usage and cost fields left out.
 */
export const SIGN_IN_REFUSAL_EVENTS: readonly string[] = [
  `{"type":"assistant","message":{"model":"<synthetic>","role":"assistant","stop_reason":"stop_sequence","type":"message","content":[{"type":"text","text":"Your organization has disabled Claude subscription access for Claude Code · Use an Anthropic API key instead, or ask your admin to enable access"}]},"error":"oauth_org_not_allowed","is_api_error_message":true,"api_error_status":403,"api_error_code":"oauth_not_allowed_for_organization","api_error_type":"permission_error","api_error_origin":"first_party"}`,
  `{"type":"result","subtype":"success","is_error":true,"api_error_status":403,"api_error_code":"oauth_not_allowed_for_organization","api_error_type":"permission_error","terminal_reason":"api_error","result":"Your organization has disabled Claude subscription access for Claude Code · Use an Anthropic API key instead, or ask your admin to enable access"}`,
]
