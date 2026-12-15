/**
 * The Limits page's Pushes group (spy4x/issuemill#905), for an administrator only: whether the
 * engine's pushes are on, as the dispatcher on the host last recorded it, where they go, and a
 * button that asks the engine for a test push, with what came of the latest one.
 *
 * @module
 */
import type { JSX } from "preact"
import { Button } from "@spy4x/preact-ui/button"
import { ErrorState } from "@spy4x/preact-ui/error-state"
import { When } from "@spy4x/preact-ui/format"
import { SettingList, SettingRow } from "@spy4x/preact-ui/setting-row"
import type { EnginePushStatus, TestPushRequest } from "@domain/engine"
import { LIMITS_TEXT as T } from "./limits-text.ts"

/** A button alone on its line: the house touch target (ui-layout rule 8). */
const TAP = `min-h-11 sm:min-h-9`

/** `data-e2e` of the "Send a test push" button, which `j` and `k` reach. */
export const PUSH_TEST_BUTTON = `limits-push-test`

/** What the Pushes group draws, and what it calls. */
export interface LimitsPushes {
  /** The last read: the push state and the latest test push; `null` while none has arrived. */
  status: EnginePushStatus | null
  /** Why the last read failed: refused, or unreachable; `null`: it did not. */
  failure: `refused` | `unreachable` | null
  onRetry: () => void
  /** Asks the engine for a test push. */
  onTest: () => void
  /** Whether an ask is on its way. */
  testPending: boolean
  /** Why the last ask was refused, or `null`. */
  testMessage: string | null
}

/**
 * The push state and, while pushes are on, "Send a test push". Never yet checked or off, there is no
 * button: no push could go out (ui-layout rule 3). The line under it says what came of the latest
 * test push, in a polite live region, so an outcome that a change hint brings in is read out. While
 * a request waits the button stays usable: the API answers the waiting request, so no second push
 * goes out. `lock` is why the page's controls are disabled (offline, or a saved copy), or `null`.
 */
export function PushesList(
  { status: { state, test }, lock, onTest, testPending, testMessage }:
    & Omit<LimitsPushes, `status` | `failure` | `onRetry`>
    & { status: EnginePushStatus; lock: string | null },
): JSX.Element {
  const messageId = `${PUSH_TEST_BUTTON}-message`
  const describedBy = [lock, testMessage ? messageId : null].filter(Boolean).join(` `) || undefined
  return (
    <SettingList>
      <SettingRow
        label={T.pushesLabel}
        value={
          <span class="flex flex-col gap-2">
            <span dir="auto" class="wrap-anywhere" data-e2e="limits-pushes-status">
              {state === null ? T.pushesUnknown : !state.on
                ? (
                  <>
                    <span class="block">{T.pushesOff(state.reason ?? ``)}</span>
                    {` `}
                    <span class="block">{T.pushesSetUp}</span>
                  </>
                )
                : (
                  <>
                    {`${T.pushesTo} `}
                    <span dir="ltr" class="wrap-anywhere" data-e2e="limits-pushes-target">
                      {`${state.host}/${state.topic}`}
                    </span>
                  </>
                )}
            </span>
            {state?.on && !state.live
              ? (
                <span dir="auto" class="text-sm text-muted" data-e2e="limits-pushes-test-topic">
                  {T.pushesTestTopic}
                </span>
              )
              : null}
            <span
              role="status"
              aria-live="polite"
              dir="auto"
              class="text-sm text-muted wrap-anywhere"
              data-e2e="limits-pushes-outcome"
            >
              {test ? <Outcome test={test} /> : null}
            </span>
            {testMessage
              ? (
                <span id={messageId}>
                  <ErrorState message={testMessage} dataE2E="limits-pushes-message" />
                </span>
              )
              : null}
          </span>
        }
        action={state?.on
          ? (
            <Button
              variant="secondary"
              class={TAP}
              disabled={lock !== null}
              busy={testPending}
              busyLabel={T.pushesSending}
              onClick={onTest}
              aria-describedby={describedBy}
              data-e2e={PUSH_TEST_BUTTON}
            >
              {T.pushesTest}
            </Button>
          )
          : undefined}
        dataE2E="limits-pushes-row"
      />
    </SettingList>
  )
}

/** What came of the latest test push: waiting, taken with no outcome, sent, or not sent and why. */
function Outcome({ test }: { test: TestPushRequest }): JSX.Element {
  if (test.doneAt === null) return <>{T.pushesWaiting}</>
  if (test.sent === null) return <>{T.pushesNoOutcome}</>
  if (test.sent) {
    return (
      <>
        {`${T.pushesSent} `}
        <When at={test.doneAt} />
      </>
    )
  }
  return <>{T.pushesNotSent(test.detail ?? ``)}</>
}
