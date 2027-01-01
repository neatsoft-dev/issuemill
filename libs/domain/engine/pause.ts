import { type } from "arktype"
import { AccountName } from "./account.ts"

/** The audit kind of a pause set from the API; its details are `{ old, new, oldUntil, until }`. */
export const PAUSE_SET_EVENT = `engine.pause_set`

/**
 * The audit kind of one group paused or resumed; details `{ group, old, new, oldUntil, until }`,
 * the group id, the reasons and the ends.
 */
export const GROUP_PAUSE_SET_EVENT = `group.pause_set`

/** The longest reason a pause can carry, counted after the trim. */
export const PAUSE_REASON_MAX = 300

/** How far ahead a pause may end, in days after the server's clock. */
export const PAUSE_UNTIL_MAX_DAYS = 366

/** Text Postgres stores as it was sent: no NUL, which it refuses, and no broken surrogate pair. */
export const storable = (text: string) => !text.includes(`\0`) && text.isWellFormed()

/** An ISO 8601 date-time with `Z` or an explicit offset; seconds and their fraction are optional. */
const ZONED =
  /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,9})?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/

/** Whether `text` is a zoned date-time naming a real day: `Date.parse` rolls February 30 over. */
const zoned = (text: string) => {
  const match = ZONED.exec(text)
  if (!match) return false
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

/**
 * A reason to hold work, the pause's or a project stop's: trimmed to 1 to {@link PAUSE_REASON_MAX}
 * characters that Postgres stores as sent.
 */
export const HoldReason = type(`string.trim`)
  .to(type(`string`).atLeastLength(1).atMostLength(PAUSE_REASON_MAX).narrow(storable))

/**
 * The payload of `engine.pause.set` (docs/engine-pause.md): `value` is the reason to pause for,
 * trimmed to 1 to {@link PAUSE_REASON_MAX} characters, or `null` to resume. `expected` is the reason
 * the caller last saw, `null` for none, compared exactly, and `expectedUntil` the end it saw, absent
 * or `null` for none; it may have passed, and none goes with `expected: null`. `until` is when the
 * pause ends, a zoned ISO date-time read as a `Date`; absent or `null` is no end, and a resume
 * carries none. Whether it lies ahead is the handler's check, since it needs the clock. Any other
 * key is refused.
 */
export const PauseBody = type({
  "+": `reject`,
  value: HoldReason.or(`null`),
  expected: `string | null`,
  "expectedUntil?": type(`string`).narrow(zoned).pipe((text) => new Date(text)).or(`null`),
  "until?": type(`string`).narrow(zoned).pipe((text) => new Date(text)).or(`null`),
}).narrow((body) =>
  (body.value !== null || body.until == null) &&
  (body.expected !== null || body.expectedUntil == null)
)

/**
 * The payload of `engine.account_pause.set`: {@link PauseBody} plus the account name.
 */
export const AccountPauseBody = type({
  "+": `reject`,
  account: AccountName,
  value: HoldReason.or(`null`),
  expected: `string | null`,
  "expectedUntil?": type(`string`).narrow(zoned).pipe((text) => new Date(text)).or(`null`),
  "until?": type(`string`).narrow(zoned).pipe((text) => new Date(text)).or(`null`),
}).narrow((body) =>
  (body.value !== null || body.until == null) &&
  (body.expected !== null || body.expectedUntil == null)
)

/**
 * The payload of `engine.group_pause.set`: {@link PauseBody} plus the group id.
 */
export const GroupPauseBody = type({
  "+": `reject`,
  group: `string.uuid`,
  value: HoldReason.or(`null`),
  expected: `string | null`,
  "expectedUntil?": type(`string`).narrow(zoned).pipe((text) => new Date(text)).or(`null`),
  "until?": type(`string`).narrow(zoned).pipe((text) => new Date(text)).or(`null`),
}).narrow((body) =>
  (body.value !== null || body.until == null) &&
  (body.expected !== null || body.expectedUntil == null)
)

/** The pause a body's caller saw, `null` for none: its `expected` reason and `expectedUntil` end. */
export const pauseSeen = (body: { expected: string | null; expectedUntil?: Date | null }) =>
  body.expected === null ? null : { reason: body.expected, until: body.expectedUntil ?? null }

/** What a pause set answers: the reason now and the one before, `null` when not paused. */
export interface PauseChange {
  /** Why the engine is paused now; `null` when it runs. */
  reason: string | null
  /** The reason before this call; the same as `reason` when the call changed nothing. */
  previous: string | null
  /** When the pause now ends, as an ISO time; `null` when not paused or with no end. */
  until: string | null
}

/**
 * Why a pause set was refused: a body that is no {@link PauseBody} or an end not ahead within
 * {@link PAUSE_UNTIL_MAX_DAYS} days, or a reason or end that is not the expected one any more
 * (`details.current` holds it, `null` when the engine is not paused).
 */
export type PauseErrorCode = `PAUSE_INVALID` | `PAUSE_CHANGED`
