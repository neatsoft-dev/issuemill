import type { JSX } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { isolate } from "@spy4x/preact-ui/bdi"
import { Button } from "@spy4x/preact-ui/button"
import { Combobox, filterItems } from "@spy4x/preact-ui/combobox"
import { ConfirmDialog } from "@spy4x/preact-ui/confirm-dialog"
import { ErrorState } from "@spy4x/preact-ui/error-state"
import { Field } from "@spy4x/preact-ui/field"
import { Rich } from "@spy4x/preact-ui/i18n"
import { Stack } from "@spy4x/preact-ui/layout"
import { Notice } from "@spy4x/preact-ui/notice"
import { TOUCH_TARGET } from "@spy4x/preact-ui/page-header"
import { SettingGroup, SettingList, SettingRow } from "@spy4x/preact-ui/setting-row"
import { useFocusFallback } from "@spy4x/preact-ui/use-focus-after-removal"
import type {
  SlackChannel,
  SlackChannelsResponse,
  SlackInstallView,
  SlackOutcome,
} from "@domain/identity"
import { useAppText } from "../shell/i18n.ts"

/** One connected workspace as the card shows it. */
export interface SlackWorkspace extends SlackInstallView {
  /** Status snapshot that owns this install. A reinstall can reuse both its id and name. */
  generation: number
  /** Its public channels, or `null` until Slack has answered once. */
  channels: SlackChannelsResponse | null
  /** The channels are being read. */
  loading: boolean
  /** Why the last read of the channels failed: `refused` needs "Add to Slack" again. */
  failure: `failed` | `refused` | null
  /** A picked channel is being saved. */
  saving: boolean
  /** The last pick was not saved, so `channelId` is the one before it. */
  saveFailed: boolean
  /** The disconnect is in flight. */
  disconnecting: boolean
  /** The last disconnect did not work. */
  disconnectFailed: boolean
}

/** What {@link SlackCard} takes. */
export interface SlackCardProps {
  /** `null` until the status is known, and while the server has no Slack app. */
  workspaces: SlackWorkspace[] | null
  /** The status could not be read. */
  failed: boolean
  /** The status is being read. */
  loading: boolean
  /** How the install the person just came back from ended. */
  outcome: SlackOutcome | null
  /** "Try again" after a failed status. */
  onReload: () => void
  /** "Try again" or "Check again" under a workspace's picker. */
  onReadChannels: (id: string) => void
  /** The person picked a channel, which saves at once. */
  onPick: (id: string, channelId: string) => void
  /** The person confirmed "Disconnect" in its dialog. */
  onDisconnect: (id: string) => void
}

/** Where "Add to Slack" goes: a page of the API, which sends the browser on to Slack. */
const INSTALL_HREF = `/api/slack/install`

/** How many channels the picker draws at once: a workspace can have 2,000. Typing finds the rest. */
const DRAWN_CHANNELS = 100

const pickerId = (id: string) => `slack-channel-${id}`

/**
 * The profile's Slack group, under Notifications: "Add to Slack" for setup or recovery, and each
 * workspace's channel picker and "Disconnect", which asks first. Nothing is drawn before the
 * status is known or while the server has no Slack app.
 *
 * Focus: a person back from Slack lands on the picker, or on the notice that says why nothing was
 * connected. A retry that takes its own button away, and a disconnect, move focus to the control
 * that comes next.
 */
export function SlackCard(props: SlackCardProps): JSX.Element | null {
  const { workspaces, failed, loading, outcome } = props
  const [confirming, setConfirming] = useState<
    {
      id: string
      generation: number
      sent: boolean
    } | null
  >(null)
  const root = useRef<HTMLDivElement>(null)
  const previousRoot = root.current
  const t = useAppText()
  const focusOn = (selector: string) => root.current?.querySelector<HTMLElement>(selector)?.focus()
  const actions = `[data-e2e=slack-add], [data-e2e=slack-disconnect]`
  useFocusFallback(
    root,
    () =>
      root.current?.querySelector<HTMLElement>(`[aria-describedby=slack-changed]`) ??
        root.current?.querySelector<HTMLElement>(workspaces ? actions : `button, [role=status]`) ??
        previousRoot?.ownerDocument.querySelector<HTMLElement>(
          `[data-e2e=push-devices] button:not([disabled]), [data-e2e=digest-on] [role=switch]`,
        ),
  )

  const known = workspaces !== null
  useEffect(() => {
    if (!workspaces) return
    if (outcome) {
      const next = workspaces.find((workspace) => !workspace.channelId) ?? workspaces[0]
      if (outcome !== `installed`) focusOn(`[data-e2e=slack-outcome]`)
      else if (next) focusOn(`#${pickerId(next.id)}`)
      else focusOn(actions)
      root.current?.scrollIntoView({ block: `center` })
    }
  }, [known, outcome])

  const connected = workspaces?.length ?? 0
  if (!workspaces && !failed) {
    // Keep a focus target between losing the dialog and receiving the replacement status.
    return loading && confirming
      ? (
        <div ref={root}>
          <span role="status" tabIndex={-1}>{t.t(`ProfileNotifications.working`)}</span>
        </div>
      )
      : null
  }
  const nameOf = (workspace: SlackWorkspace) =>
    workspace.teamName ? isolate(workspace.teamName) : t.t(`ProfileSlack.unnamed`)
  const selected = workspaces?.find((workspace) => workspace.id === confirming?.id)
  const leaving = selected?.generation === confirming?.generation ? selected : undefined
  const replacement = leaving ? undefined : selected
  const add = (
    <Button
      href={INSTALL_HREF}
      variant="secondary"
      class={TOUCH_TARGET}
      data-e2e={connected ? "slack-add-again" : "slack-add"}
    >
      {t.t(`ProfileSlack.add`)}
    </Button>
  )
  return (
    <div ref={root}>
      <SettingGroup
        title={t.t(`ProfileSlack.title`)}
        description={t.t(`ProfileSlack.description`)}
        dataE2E="slack"
      >
        {!workspaces && (
          <Notice
            tone="danger"
            urgent
            title={t.t(`ProfileSlack.statusFailedTitle`)}
            data-e2e="slack-status-failed"
            action={
              <Button
                type="button"
                variant="secondary"
                size="sm"
                class={TOUCH_TARGET}
                busy={loading}
                busyLabel={t.t(`ProfileNotifications.working`)}
                onClick={props.onReload}
              >
                {t.t(`ProfileSlack.tryAgain`)}
              </Button>
            }
          >
            {t.t(`ProfileSlack.statusFailed`)}
          </Notice>
        )}
        {workspaces && (outcome === `cancelled` || outcome === `failed`) && (
          // Focus reads it out, so it is no live region.
          <div tabIndex={-1} class="outline-none" data-e2e="slack-outcome">
            <Notice
              tone={outcome === `failed` ? `danger` : `info`}
              live={false}
              title={t.t(
                outcome === `failed` ? `ProfileSlack.failedTitle` : `ProfileSlack.cancelledTitle`,
              )}
              action={outcome === `failed` && connected > 0 &&
                  !workspaces.some((workspace) => workspace.failure === `refused`)
                ? add
                : undefined}
            >
              {t.t(outcome === `failed` ? `ProfileSlack.failed` : `ProfileSlack.cancelled`)}
            </Notice>
          </div>
        )}
        {connected === 0 && workspaces && (
          <SettingList>
            <SettingRow
              label={t.t(`ProfileSlack.workspace`)}
              value={t.t(`ProfileSlack.notConnected`)}
              dataE2E="slack-workspace"
              action={add}
            />
          </SettingList>
        )}
        {workspaces?.map((workspace) => (
          <SettingList key={workspace.id}>
            <SettingRow
              label={t.t(`ProfileSlack.workspace`)}
              value={
                <>
                  <span class="wrap-anywhere">{nameOf(workspace)}</span>
                  {workspace === replacement && (
                    <Notice id="slack-changed" tone="info">{t.t(`ProfileSlack.changed`)}</Notice>
                  )}
                </>
              }
              dataE2E="slack-workspace"
              action={
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  class={TOUCH_TARGET}
                  data-e2e="slack-disconnect"
                  aria-describedby={workspace === replacement ? "slack-changed" : undefined}
                  onClick={() =>
                    setConfirming({
                      id: workspace.id,
                      generation: workspace.generation,
                      sent: false,
                    })}
                >
                  <Rich
                    parts={t.parts(`ProfileSlack.disconnectHidden`, {
                      workspace: nameOf(workspace),
                    })}
                    tags={{ hidden: (text) => <span class="sr-only">{text}</span> }}
                  />
                </Button>
              }
            />
            <SettingRow
              stack
              label={t.t(`ProfileSlack.channel`)}
              dataE2E="slack-channel"
              value={
                <ChannelPicker
                  workspace={workspace}
                  name={nameOf(workspace)}
                  onPick={(channelId) => props.onPick(workspace.id, channelId)}
                  onRead={() => props.onReadChannels(workspace.id)}
                />
              }
            />
          </SettingList>
        ))}
        {confirming && leaving && (
          <ConfirmDialog
            title={t.t(`ProfileSlack.disconnectTitle`)}
            tone="danger"
            confirmLabel={t.t(`ProfileSlack.disconnect`)}
            cancelLabel={t.t(`EmailScreen.cancel`)}
            busy={leaving.disconnecting}
            busyLabel={t.t(`ProfileSlack.disconnecting`)}
            onConfirm={() => {
              setConfirming({ ...confirming, sent: true })
              props.onDisconnect(leaving.id)
            }}
            onCancel={() => setConfirming(null)}
            dataE2E="slack-disconnect-dialog"
            confirmDataE2E="slack-disconnect-confirm"
          >
            <Stack>
              <p class="text-sm wrap-anywhere text-muted">
                {t.t(`ProfileSlack.disconnectText`, { workspace: nameOf(leaving) })}
              </p>
              <ErrorState
                focusOnAppear
                dataE2E="slack-disconnect-error"
                message={confirming.sent && leaving.disconnectFailed
                  ? t.t(`ProfileSlack.disconnectFailed`)
                  : null}
              />
            </Stack>
          </ConfirmDialog>
        )}
      </SettingGroup>
    </div>
  )
}

/**
 * A workspace's channel picker, the line under it and what went wrong with the list. The picker
 * stays mounted whatever happens to the list, so focus is never lost.
 */
function ChannelPicker(
  { workspace, name, onPick, onRead }: {
    workspace: SlackWorkspace
    name: string
    onPick: (channelId: string) => void
    onRead: () => void
  },
): JSX.Element {
  const { channelId, channels, loading, failure } = workspace
  const t = useAppText()
  const root = useRef<HTMLDivElement>(null)
  const retry = useRef<HTMLButtonElement>(null)
  const retried = useRef(false)
  useEffect(() => {
    if (loading || !retried.current) return
    retried.current = false
    // A retry that worked, or that Slack refused for good, took its button away.
    if (!retry.current) root.current?.querySelector(`input`)?.focus()
  }, [loading])

  const items = channels?.channels ?? []
  const chosen = items.find((channel) => channel.id === channelId) ?? null
  const label = (channel: SlackChannel) => isolate(`#${channel.name}`)
  /** The one line under the picker. */
  const line = () => {
    if (workspace.saving) return t.t(`ProfileSlack.saving`)
    if (chosen) {
      const key = chosen.isMember ? `ProfileSlack.member` : `ProfileSlack.notMember`
      return t.t(key, { channel: label(chosen) })
    }
    if (items.length === 0 && channels?.more) return t.t(`ProfileSlack.partialEmpty`)
    if (items.length > 0 && channelId) return t.t(`ProfileSlack.channelMissing`)
    if (channels?.more) {
      return t.t(`ProfileSlack.firstOnly`, { count: items.length })
    }
    return t.t(`ProfileSlack.publicOnly`)
  }
  const empty = channels !== null && !channels.more && items.length === 0
  const again = (key: `ProfileSlack.tryAgain` | `ProfileSlack.checkAgain`) => (
    <Button
      ref={retry}
      type="button"
      variant="secondary"
      size="sm"
      class={TOUCH_TARGET}
      busy={loading}
      busyLabel={t.t(`ProfileNotifications.working`)}
      data-e2e="slack-channels-again"
      onClick={() => {
        retried.current = true
        onRead()
      }}
    >
      {t.t(key)}
    </Button>
  )
  return (
    <div ref={root} class="flex max-w-md flex-col gap-3">
      <Field
        id={pickerId(workspace.id)}
        hint={
          <>
            <span role="status" class="wrap-anywhere" data-e2e="slack-line">{line()}</span>
            {items.length > DRAWN_CHANNELS && (
              <span class="mt-1 block" data-e2e="slack-capped">
                {t.t(`ProfileSlack.channelsCapped`, { count: DRAWN_CHANNELS })}
              </span>
            )}
          </>
        }
        error={workspace.saveFailed ? t.t(`ProfileSlack.saveFailed`) : undefined}
      >
        <Combobox<SlackChannel>
          ariaLabel={t.t(`ProfileSlack.channelNamed`, { workspace: name })}
          items={items}
          value={chosen}
          getLabel={label}
          filter={(all, query) => {
            const matches = filterItems(all, query, label)
            const name = query.trim().replace(/^#/, "")
            // Fuzzy search treats hyphens and underscores alike. Enter picks the first match.
            const exact = name && all.find((channel) => channel.name === name)
            const visible = matches.slice(0, DRAWN_CHANNELS)
            if (exact) {
              return [exact, ...visible.filter((item) => item !== exact)].slice(0, DRAWN_CHANNELS)
            }
            if (!name && chosen && matches.indexOf(chosen) >= DRAWN_CHANNELS) {
              visible[DRAWN_CHANNELS - 1] = chosen
            }
            return visible
          }}
          onChange={(channel) => channel && onPick(channel.id)}
          loading={loading}
          loadingMessage={t.t(`ProfileSlack.channelsLoading`)}
          placeholder={t.t(
            loading ? `ProfileSlack.channelsLoading` : `ProfileSlack.channelPlaceholder`,
          )}
          emptyMessage={(query) =>
            items.length > 0 && query
              ? t.t(`ProfileSlack.channelNoMatch`, { query })
              : t.t(`ProfileSlack.channelsNone`)}
          renderOption={(channel) => <span class="wrap-anywhere">{label(channel)}</span>}
          showClearButton={false}
          // In a right-to-left language too, a long name keeps its start and loses its end.
          inputClass="text-ellipsis [unicode-bidi:plaintext] rtl:text-right"
          listboxClass="max-h-60"
        />
      </Field>
      {failure === `failed` && (
        <Notice
          tone="danger"
          urgent
          title={t.t(`ProfileSlack.channelsFailedTitle`)}
          action={again(`ProfileSlack.tryAgain`)}
          data-e2e="slack-channels-failed"
        >
          {t.t(`ProfileSlack.channelsFailed`)}
        </Notice>
      )}
      {failure === `refused` && (
        <Notice
          tone="danger"
          urgent
          title={t.t(`ProfileSlack.refusedTitle`)}
          action={
            <Button
              href={INSTALL_HREF}
              variant="secondary"
              size="sm"
              class={TOUCH_TARGET}
              data-e2e="slack-add-again"
            >
              {t.t(`ProfileSlack.add`)}
            </Button>
          }
          data-e2e="slack-refused"
        >
          <span class="wrap-anywhere">{t.t(`ProfileSlack.refused`, { workspace: name })}</span>
        </Notice>
      )}
      {!failure && empty && (
        <Notice
          urgent
          title={t.t(`ProfileSlack.channelsEmptyTitle`)}
          action={again(`ProfileSlack.checkAgain`)}
          data-e2e="slack-channels-empty"
        >
          {t.t(`ProfileSlack.channelsEmpty`)}
        </Notice>
      )}
    </div>
  )
}
