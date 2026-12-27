import { signal } from "@preact/signals"
import {
  SLACK_REFUSED,
  type SlackChannelsResponse,
  type SlackOutcome,
  type SlackStatusResponse,
} from "@domain/identity"
import type { SlackWorkspace } from "@ui/profile/profile-slack.tsx"
import { apiFetch } from "./api.ts"

/** An answer that worked, with what it carried, or one that did not, with the API's code. */
type Answer<T> = { ok: true; data: T } | { ok: false; code?: string; reason?: string }

/** The calls the Slack card makes. The store takes them, so a test passes its own. */
export interface SlackHttp {
  status(): Promise<Answer<SlackStatusResponse>>
  channels(id: string): Promise<Answer<SlackChannelsResponse>>
  setChannel(id: string, channelId: string): Promise<Answer<{ channelId: string }>>
  disconnect(id: string): Promise<Answer<{ disconnected: boolean }>>
}

async function call<T>(path: string, init?: RequestInit): Promise<Answer<T>> {
  try {
    const result = await apiFetch<T>(path, init)
    if (result.ok) return { ok: true, data: result.data }
    return { ok: false, code: result.error.code, reason: result.error.reason }
  } catch {
    return { ok: false }
  }
}

export const slackHttp: SlackHttp = {
  status: () => call(`/api/slack`),
  channels: (id) => call(`/api/slack/${id}/channels`),
  setChannel: (id, channelId) =>
    call(`/api/slack/${id}`, { method: `PATCH`, body: JSON.stringify({ channelId }) }),
  disconnect: (id) => call(`/api/slack/${id}`, { method: `DELETE` }),
}

/**
 * The profile's Slack card: the person's workspaces, each with its channels, its picked channel
 * and its disconnect. A pick shows at once and saves in order, one request at a time, so the last
 * pick wins; one that fails puts the last saved channel back.
 */
export function createSlackStore(http: SlackHttp = slackHttp) {
  /** `null` until the status is known, and while the server has no Slack app. */
  const workspaces = signal<SlackWorkspace[] | null>(null)
  const failed = signal(false)
  const loading = signal(false)
  /** How the install the person came back from ended; any action on the card clears it. */
  const outcome = signal<SlackOutcome | null>(null)
  /** The channel picked while an earlier pick is being saved, by workspace. */
  const waiting = new Map<string, string>()

  const find = (id: string) => workspaces.value?.find((workspace) => workspace.id === id)
  const change = (id: string, fields: Partial<SlackWorkspace>) => {
    workspaces.value =
      workspaces.value?.map((workspace) =>
        workspace.id === id ? { ...workspace, ...fields } : workspace
      ) ?? null
  }

  /** Reads the status, then every workspace's channels, unless they are already here. */
  async function load(): Promise<void> {
    if (loading.value || workspaces.value) return
    loading.value = true
    const answer = await http.status()
    loading.value = false
    failed.value = !answer.ok
    if (!answer.ok || !answer.data.enabled) return
    workspaces.value = answer.data.installs.map((install) => ({
      ...install,
      channels: null,
      loading: true,
      failure: null,
      saving: false,
      saveFailed: false,
      disconnecting: false,
      disconnectFailed: false,
    }))
    await Promise.all(answer.data.installs.map(({ id }) => fetchChannels(id)))
  }

  async function fetchChannels(id: string): Promise<void> {
    change(id, { loading: true })
    const answer = await http.channels(id)
    if (answer.ok) change(id, { loading: false, failure: null, channels: answer.data })
    else {
      const failure = answer.reason === SLACK_REFUSED ? `refused` : `failed`
      change(id, { loading: false, failure })
    }
  }

  /** The person asked for the channels again. */
  function readChannels(id: string): Promise<void> {
    outcome.value = null
    return fetchChannels(id)
  }

  async function pick(id: string, channelId: string): Promise<void> {
    const workspace = find(id)
    if (!workspace) return
    outcome.value = null
    const same = workspace.channelId === channelId
    change(id, { channelId, saveFailed: false })
    if (same) return
    waiting.set(id, channelId)
    if (workspace.saving) return
    let saved = workspace.channelId
    let saveFailed = false
    change(id, { saving: true })
    for (let next = waiting.get(id); next !== undefined; next = waiting.get(id)) {
      waiting.delete(id)
      const answer = await http.setChannel(id, next)
      saveFailed = !answer.ok
      if (answer.ok) saved = next
    }
    change(id, { saving: false, saveFailed, ...(saveFailed ? { channelId: saved } : {}) })
  }

  async function disconnect(id: string): Promise<void> {
    outcome.value = null
    change(id, { disconnecting: true, disconnectFailed: false })
    const answer = await http.disconnect(id)
    // Already gone, such as from another tab, is what the person asked for.
    if (answer.ok || answer.code === `not_found`) {
      workspaces.value = workspaces.value?.filter((workspace) => workspace.id !== id) ?? null
    } else change(id, { disconnecting: false, disconnectFailed: true })
  }

  return { workspaces, failed, loading, outcome, load, readChannels, pick, disconnect }
}

export type SlackStore = ReturnType<typeof createSlackStore>
