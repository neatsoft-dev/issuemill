/**
 * Slack: a person connects their workspace and picks the public channel Issuemill posts in. The
 * rules every app shares live here; the routes and the stored install are in docs/slack.md.
 *
 * @module
 */

import { type } from "arktype"

/** Most channels the picker lists: ten pages of `conversations.list`. */
export const SLACK_CHANNELS_MAX = 2000

/** Why a workspace's channels cannot be read until the person adds the app again. */
export const SLACK_REFUSED = `SLACK_REFUSED`

/** How an install ended: the value of `?slack=` on the profile. */
export const SLACK_OUTCOMES = [`installed`, `cancelled`, `failed`] as const
export type SlackOutcome = (typeof SLACK_OUTCOMES)[number]

/** One connected workspace, without its token. */
export interface SlackInstallView {
  id: string
  /** `null` when Slack gave no name. */
  teamName: string | null
  /** The channel to post in, or `null` until the person picks one. */
  channelId: string | null
}

/** The answer of `GET /api/slack`; `enabled` is false while the server has no Slack app. */
export interface SlackStatusResponse {
  enabled: boolean
  /** The person's workspaces, oldest first. */
  installs: SlackInstallView[]
}

/** One public channel of a workspace. */
export interface SlackChannel {
  id: string
  /** Without the `#`. */
  name: string
  /** Issuemill was added to the channel, so it can post there. */
  isMember: boolean
}

/** The answer of `GET /api/slack/:id/channels`. */
export interface SlackChannelsResponse {
  /** Sorted by name, at most {@link SLACK_CHANNELS_MAX}. */
  channels: SlackChannel[]
  /** The workspace has more channels than the list. */
  more: boolean
}

/** The body of `PATCH /api/slack/:id`. Only a `C…` id: the picker lists public channels only. */
export const slackChannelSchema = type({ channelId: /^C[A-Z0-9]{1,31}$/ })
