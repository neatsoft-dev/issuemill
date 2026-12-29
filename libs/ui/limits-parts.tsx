import type { JSX } from "preact"
import { useState } from "preact/hooks"
import { ConfirmDialog } from "@spy4x/preact-ui/confirm-dialog"
import { When } from "@spy4x/preact-ui/format"
import { projectLabel, type SettingChange } from "@domain/engine"
import { LIMITS_TEXT as T } from "./limits-text.ts"

/** The id of the offline line every control points at while offline. */
export const LIMITS_OFFLINE_ID = `limits-offline`

/** The id of the copy's notice every control points at while online over a saved copy. */
export const LIMITS_COPY_ID = `limits-copy-notice`

/** The id of a project's lead limit spinbutton, which focus returns to after its Undo. */
export const leadLimitId = (name: string): string => `limits-lead-${encodeURIComponent(name)}`

/** The id of a project's live switch. */
export const liveId = (name: string): string => `limits-live-${encodeURIComponent(name)}`

/**
 * "Changed by Ada Lovelace, 3 days ago" under a setting: `the engine` for its own change, `a deleted
 * account` when the person's account is gone. Nothing when the setting was never changed here.
 */
export function ChangedLine(
  { change, lead = T.changedBy, dataE2E }: {
    change: SettingChange | null | undefined
    lead?: string
    dataE2E: string
  },
): JSX.Element | null {
  if (!change) return null
  return (
    <span class="text-xs text-muted wrap-anywhere" data-e2e={dataE2E}>
      {lead}
      {` `}
      {change.engine
        ? T.byEngine
        : change.by === null
        ? T.byDeleted
        : <bdi translate={false}>{change.by}</bdi>}, <When at={change.at} />
    </span>
  )
}

/**
 * A confirm dialog that runs `onConfirm`, busy until it settles, then closes. Every way of
 * cancelling is refused while busy, as {@link ConfirmDialog} does: the request is already sent.
 */
export function useConfirm(onConfirm: () => Promise<void>, onClose: () => void) {
  const [busy, setBusy] = useState(false)
  return {
    busy,
    run: () => {
      if (busy) return
      setBusy(true)
      void onConfirm().finally(onClose)
    },
  }
}

/** "Resume the engine?" or "Set shop live?": no input, one confirm. */
export function ConfirmChange(
  { dialog, onConfirm, onClose }: {
    dialog: { kind: "resume" } | { kind: "accountResume"; name: string } | {
      kind: `live`
      name: string
      live: boolean
    }
    onConfirm: () => Promise<void>
    onClose: () => void
  },
): JSX.Element {
  const { busy, run } = useConfirm(onConfirm, onClose)
  const name = dialog.kind === `live` ? projectLabel(dialog.name) : ``
  const [title, message, confirm, e2e] = dialog.kind === `resume`
    ? [T.resumeTitle, T.resumeBody, T.resumeConfirm, `limits-resume-dialog`]
    : dialog.kind === `accountResume`
    ? [
      T.accountResumeTitle(dialog.name),
      T.accountResumeBody,
      T.resumeConfirm,
      `limits-account-resume-dialog`,
    ]
    : dialog.live
    ? [T.liveTitle(name), T.liveBody, T.liveConfirm, `limits-live-dialog`]
    : [T.liveOffTitle(name), T.liveOffBody, T.liveOffConfirm, `limits-live-dialog`]
  return (
    <ConfirmDialog
      title={title}
      message={message}
      confirmLabel={confirm}
      cancelLabel={T.cancel}
      busy={busy}
      onConfirm={run}
      onCancel={onClose}
      dataE2E={e2e}
      confirmDataE2E="limits-dialog-confirm"
      cancelDataE2E="limits-dialog-cancel"
    />
  )
}

/** The ids a control points at: why it is disabled, then its own message. */
export const describedBy = (lock: string | null, message: string | null, messageId: string) =>
  [lock, message ? messageId : null].filter(Boolean).join(` `) || undefined
