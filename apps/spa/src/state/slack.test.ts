import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { SLACK_REFUSED, type SlackStatusResponse } from "@domain/identity"
import { createSlackStore, type SlackHttp } from "./slack.ts"

const ID = `01900000-0000-7000-8000-000000000001`
const CONNECTED: SlackStatusResponse = {
  enabled: true,
  installs: [{ id: ID, teamName: `Acme`, channelId: `C1` }],
}
const CHANNELS = {
  channels: [`C1`, `C2`, `C3`].map((id) => ({ id, name: id.toLowerCase(), isMember: false })),
  more: false,
}

const ok = <T>(data: T) => Promise.resolve({ ok: true as const, data })
const refuse = (error: { code?: string; reason?: string } = {}) =>
  Promise.resolve({ ok: false as const, ...error })

/** The store on a server that answers everything, except what `overrides` changes. */
function storeOn(overrides: Partial<SlackHttp> = {}) {
  return createSlackStore({
    status: () => ok(CONNECTED),
    channels: () => ok(CHANNELS),
    setChannel: (_id, channelId) => ok({ channelId }),
    disconnect: () => ok({ disconnected: true }),
    ...overrides,
  })
}

/** A `setChannel` that answers each request only when the test says so. */
function heldSaves() {
  const sent: string[] = []
  const answers: ((worked: boolean) => void)[] = []
  const setChannel: SlackHttp[`setChannel`] = (_id, channelId) => {
    sent.push(channelId)
    return new Promise((resolve) =>
      answers.push((worked) => resolve(worked ? { ok: true, data: { channelId } } : { ok: false }))
    )
  }
  return { sent, setChannel, answer: (index: number, worked: boolean) => answers[index](worked) }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
const first = (store: ReturnType<typeof createSlackStore>) => store.workspaces.value![0]

describe(`the profile's Slack store`, () => {
  it(`shows nothing while the server has no Slack app`, async () => {
    const store = storeOn({ status: () => ok({ enabled: false, installs: [] }) })
    await store.load()
    expect(store.workspaces.value).toBeNull()
    expect(store.failed.value).toBe(false)
  })

  it(`says a status that could not be read failed, and reads it again`, async () => {
    let up = false
    const store = storeOn({ status: () => up ? ok(CONNECTED) : refuse() })
    await store.load()
    expect(store.failed.value).toBe(true)
    up = true
    await store.load()
    expect(store.failed.value).toBe(false)
    expect(first(store).channels).toEqual(CHANNELS)
  })

  it(`keeps what it read when its section is shown again`, async () => {
    let reads = 0
    const store = storeOn({
      status: () => {
        reads++
        return ok(CONNECTED)
      },
    })
    await store.load()
    await store.load()
    expect(reads).toBe(1)
  })

  it(`shows a picked channel at once, and the last of several quick picks wins`, async () => {
    const saves = heldSaves()
    const store = storeOn({ setChannel: saves.setChannel })
    await store.load()

    const done = store.pick(ID, `C2`)
    expect(first(store)).toMatchObject({ channelId: `C2`, saving: true })
    void store.pick(ID, `C1`)
    void store.pick(ID, `C3`)
    expect(saves.sent).toEqual([`C2`])

    saves.answer(0, true)
    await settle()
    expect(saves.sent).toEqual([`C2`, `C3`])
    saves.answer(1, true)
    await done
    expect(first(store)).toMatchObject({ channelId: `C3`, saving: false, saveFailed: false })
  })

  it(`puts the last saved channel back when a save fails`, async () => {
    const saves = heldSaves()
    const store = storeOn({ setChannel: saves.setChannel })
    await store.load()

    const done = store.pick(ID, `C2`)
    void store.pick(ID, `C3`)
    saves.answer(0, true)
    await settle()
    saves.answer(1, false)
    await done
    expect(first(store)).toMatchObject({ channelId: `C2`, saving: false, saveFailed: true })
  })

  it(`tells a token Slack refuses from a list that could not be read`, async () => {
    let reason: string | undefined = SLACK_REFUSED
    const store = storeOn({ channels: () => refuse({ reason }) })
    await store.load()
    expect(first(store)).toMatchObject({ failure: `refused`, loading: false })
    reason = undefined
    await store.readChannels(ID)
    expect(first(store).failure).toBe(`failed`)
  })

  for (const action of [`readChannels`, `pick`, `disconnect`] as const) {
    for (const enabled of [true, false]) {
      it(`${action} refreshes a missing workspace when Slack is ${enabled ? "enabled" : "disabled"}`, async () => {
        let reads = 0
        const missing = () => refuse({ code: `not_found` })
        const store = storeOn({
          status: () => ok(reads++ ? { enabled, installs: [] } : CONNECTED),
          channels: () => action === `readChannels` ? missing() : ok(CHANNELS),
          setChannel: missing,
          disconnect: missing,
        })
        await store.load()
        if (action !== `readChannels`) await store[action](ID, `C2`)
        expect(reads).toBe(2)
        expect(store.workspaces.value).toEqual(enabled ? [] : null)
        expect(store.failed.value).toBe(false)
      })
    }
  }

  it(`retries a failed status refresh on request`, async () => {
    let reads = 0
    const store = storeOn({
      status: () => ++reads === 2 ? refuse() : ok(CONNECTED),
      disconnect: () => refuse({ code: `not_found` }),
    })
    await store.load()
    await store.disconnect(ID)
    expect(store.failed.value).toBe(true)
    expect(store.workspaces.value).toBeNull()
    await store.load()
    expect(first(store).channels).toEqual(CHANNELS)
    expect(store.failed.value).toBe(false)
  })

  it(`refreshes simultaneous misses once and leaves repeated misses retryable`, async () => {
    let reads = 0
    const store = storeOn({
      status: () => ok(++reads <= 2 ? CONNECTED : { enabled: true, installs: [] }),
      channels: () => reads === 1 ? ok(CHANNELS) : refuse({ code: `not_found` }),
      disconnect: () => refuse({ code: `not_found` }),
      setChannel: () => refuse({ code: `not_found` }),
    })
    await store.load()
    await Promise.all([store.pick(ID, `C2`), store.disconnect(ID)])
    expect(reads).toBe(2)
    expect(first(store)).toMatchObject({ loading: false, failure: `failed` })
    await store.readChannels(ID)
    expect(store.workspaces.value).toEqual([])
  })

  it(`refreshes a disconnect conflict without replaying it or stale picks`, async () => {
    let deletes = 0
    const sent: string[] = []
    const save = Promise.withResolvers<{ ok: false }>()
    const store = storeOn({
      status: () =>
        ok(
          deletes
            ? { enabled: true, installs: [{ id: ID, teamName: `New`, channelId: null }] }
            : CONNECTED,
        ),
      setChannel: (_, channel) => {
        sent.push(channel)
        return save.promise
      },
      disconnect: () => ++deletes === 1 ? refuse({ code: `conflict` }) : ok({ disconnected: true }),
    })
    await store.load()
    const saving = store.pick(ID, `C2`)
    await store.pick(ID, `C3`)
    const before = first(store).generation
    await store.disconnect(ID)
    save.resolve({ ok: false })
    await saving
    expect(sent).toEqual([`C2`])
    expect(deletes).toBe(1)
    expect(first(store).generation).not.toBe(before)
    expect(first(store)).toMatchObject({
      teamName: `New`,
      channelId: null,
      channels: CHANNELS,
      disconnectFailed: true,
    })
  })

  it(`ignores late channels and disconnects and flags an interrupted sibling save`, async () => {
    const sibling = `01900000-0000-7000-8000-000000000002`
    const saved = Promise.withResolvers<{ ok: true; data: { channelId: string } }>()
    const removed = Promise.withResolvers<{ ok: true; data: { disconnected: boolean } }>()
    const channels = Promise.withResolvers<{ ok: false }>()
    let reads = 0
    let lists = 0
    const store = storeOn({
      status: () =>
        ok({
          enabled: true,
          installs: [
            ...(++reads === 1 ? CONNECTED.installs : []),
            { id: sibling, teamName: `Other`, channelId: null },
          ],
        }),
      channels: (id) => id === sibling && ++lists === 2 ? channels.promise : ok(CHANNELS),
      disconnect: () => removed.promise,
      setChannel: (id) => id === sibling ? saved.promise : refuse({ code: `not_found` }),
    })
    await store.load()
    const pending = [
      store.pick(sibling, `C2`),
      store.readChannels(sibling),
      store.disconnect(sibling),
    ]
    await store.pick(ID, `C2`)
    saved.resolve({ ok: true, data: { channelId: `C2` } })
    channels.resolve({ ok: false })
    removed.resolve({ ok: true, data: { disconnected: true } })
    await Promise.all(pending)
    expect(first(store)).toMatchObject({
      id: sibling,
      failure: null,
      saveFailed: true,
      channelId: null,
    })
  })

  it(`removes a workspace once it is disconnected`, async () => {
    const store = storeOn()
    await store.load()
    await store.disconnect(ID)
    expect(store.workspaces.value).toEqual([])
  })

  it(`keeps a workspace whose disconnect failed, and says so`, async () => {
    const store = storeOn({ disconnect: () => refuse({ code: `internal` }) })
    await store.load()
    await store.disconnect(ID)
    expect(first(store)).toMatchObject({ disconnecting: false, disconnectFailed: true })
  })

  it(`forgets how the install ended once the person acts on the card`, async () => {
    const actions: ((store: ReturnType<typeof createSlackStore>) => Promise<void>)[] = [
      (store) => store.pick(ID, `C2`),
      (store) => store.readChannels(ID),
      (store) => store.disconnect(ID),
    ]
    for (const act of actions) {
      const store = storeOn()
      await store.load()
      store.outcome.value = `failed`
      await act(store)
      expect(store.outcome.value).toBeNull()
    }
  })
})
