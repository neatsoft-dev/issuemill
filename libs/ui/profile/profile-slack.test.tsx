/** The profile's Slack card in a browser DOM (happy-dom): its states, its picker and its focus. */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import { SlackCard, type SlackCardProps, type SlackWorkspace } from "./profile-slack.tsx"

const window = new Window({ url: "http://app.localhost/" })
const own = {
  document: globalThis.document,
  FormData: globalThis.FormData,
  getComputedStyle: globalThis.getComputedStyle,
}

beforeAll(() => {
  Object.assign(globalThis, {
    document: window.document,
    FormData: window.FormData,
    getComputedStyle: window.getComputedStyle.bind(window),
  })
})

afterAll(async () => {
  Object.assign(globalThis, own)
  await window.happyDOM.close()
})

let root: HTMLElement | null = null

afterEach(async () => {
  if (root) await act(() => render(null, root!))
  document.body.innerHTML = ""
  root = null
})

function find<T extends Element = HTMLElement>(selector: string): T {
  const element = document.querySelector(selector)
  if (!element) throw new Error(`nothing matches ${selector}`)
  return element as unknown as T
}

const has = (selector: string) => document.querySelector(selector) !== null

/** Text as a person reads it, without the marks that isolate a name's direction. */
const text = (selector: string) => find(selector).textContent!.replace(/[\u2066-\u2069]/g, "")

/** What has focus, by its `data-e2e` hook or id: an element would not print in an assertion. */
const focused = () =>
  document.activeElement?.getAttribute("data-e2e") || document.activeElement?.id ||
  document.activeElement?.tagName

async function click(selector: string): Promise<void> {
  await act(() => {
    find(selector).dispatchEvent(
      new window.MouseEvent("click", { bubbles: true, cancelable: true }) as unknown as Event,
    )
  })
}

const ACME: SlackWorkspace = {
  id: "w1",
  teamName: "Acme",
  channelId: null,
  channels: {
    channels: [
      { id: "C1", name: "general", isMember: true },
      { id: "C2", name: "random", isMember: false },
    ],
    more: false,
  },
  loading: false,
  failure: null,
  saving: false,
  saveFailed: false,
  disconnecting: false,
  disconnectFailed: false,
  generation: 1,
}

/** Draws the card, or draws it again with other props; `calls` says what it asked for. */
const calls: string[] = []
async function draw(props: Partial<SlackCardProps>): Promise<void> {
  if (!root) {
    calls.length = 0
    root = document.createElement("div")
    document.body.append(root)
  }
  await act(() =>
    render(
      <SlackCard
        workspaces={null}
        failed={false}
        loading={false}
        outcome={null}
        onReload={() => calls.push("reload")}
        onReadChannels={(id) => calls.push(`read ${id}`)}
        onPick={(id, channelId) => calls.push(`pick ${id} ${channelId}`)}
        onDisconnect={(id) => calls.push(`disconnect ${id}`)}
        {...props}
      />,
      root!,
    )
  )
}

const acme = (fields: Partial<SlackWorkspace> = {}) => ({ workspaces: [{ ...ACME, ...fields }] })

describe("the profile's Slack card", () => {
  it("draws nothing before the status is known", async () => {
    await draw({ loading: true })
    expect(has("[data-e2e=slack]")).toBe(false)
  })

  it("offers Add to Slack as a plain link the browser follows", async () => {
    await draw({ workspaces: [] })
    expect(text("[data-e2e=slack-workspace]")).toContain("Not connected")
    expect(find("a[data-e2e=slack-add]").getAttribute("href")).toBe("/api/slack/install")
  })

  it("moves focus to the first control once a failed status is read", async () => {
    await draw({ failed: true })
    find("[data-e2e=slack-status-failed] button").focus()
    await click("[data-e2e=slack-status-failed] button")
    expect(calls).toEqual(["reload"])
    await draw({ workspaces: [] })
    expect(focused()).toBe("slack-add")
  })

  for (const moved of [false, true]) {
    it(`a disabled Slack retry ${moved ? "keeps outside focus" : "returns to push devices"}`, async () => {
      const push = document.createElement("div")
      push.dataset.e2e = "push-devices"
      push.innerHTML = '<button id="register"></button><button id="outside"></button>'
      document.body.append(push)
      await draw({ failed: true })
      const retry = "[data-e2e=slack-status-failed] button"
      find(retry).focus()
      await click(retry)
      await draw({ failed: true, loading: true })
      if (moved) find("#outside").focus()
      await draw({})
      expect(focused()).toBe(moved ? "outside" : "register")
    })
  }

  it("returns to the digest switch when no push action is available", async () => {
    const digest = document.createElement("div")
    digest.dataset.e2e = "digest-on"
    digest.innerHTML = '<button role="switch" id="digest"></button>'
    document.body.append(digest)
    await draw({ failed: true })
    const retry = "[data-e2e=slack-status-failed] button"
    find(retry).focus()
    await click(retry)
    await draw({})
    expect(focused()).toBe("digest")
  })

  it("keeps outside focus when a delayed retry finds a workspace", async () => {
    await draw({ failed: true })
    await click("[data-e2e=slack-status-failed] button")
    const outside = document.createElement("button")
    document.body.append(outside)
    outside.focus()
    await draw(acme())
    expect(document.activeElement === outside).toBe(true)
  })

  it("lands a person back from Slack on the picker that needs a channel", async () => {
    await draw({ outcome: "installed" })
    await draw({
      outcome: "installed",
      workspaces: [{ ...ACME, id: "w0", channelId: "C1" }, ACME],
    })
    expect(focused()).toBe("slack-channel-w1")
  })

  it("lands on Add to Slack when the workspace is already gone again", async () => {
    await draw({ outcome: "installed", workspaces: [] })
    expect(focused()).toBe("slack-add")
  })

  it("lands a person whose install did not work on the notice that says so", async () => {
    await draw({ outcome: "cancelled", workspaces: [] })
    expect(focused()).toBe("slack-outcome")
    expect(text("[data-e2e=slack-outcome]")).toContain("Slack was not connected")
    await draw({ outcome: "failed", workspaces: [] })
    expect(text("[data-e2e=slack-outcome]")).toContain("Could not connect Slack")
    expect(document.querySelectorAll('a[href="/api/slack/install"]')).toHaveLength(1)
  })

  it("offers Add to Slack in the focused failure notice when already connected", async () => {
    await draw({ ...acme(), outcome: "failed" })
    expect(focused()).toBe("slack-outcome")
    expect(text('[data-e2e=slack-outcome] a[href="/api/slack/install"]')).toBe("Add to Slack")
  })

  it("uses the refused workspace's existing Add to Slack link after a failed install", async () => {
    await draw({
      outcome: "failed",
      workspaces: [ACME, { ...ACME, id: "w2", channels: null, failure: "refused" }],
    })
    expect(document.querySelectorAll('a[href="/api/slack/install"]')).toHaveLength(1)
    expect(has('[data-e2e=slack-refused] a[href="/api/slack/install"]')).toBe(true)
  })

  it("leaves connected workspaces without an install link on a normal or cancelled visit", async () => {
    await draw(acme())
    expect(has('a[href="/api/slack/install"]')).toBe(false)
    await draw({ ...acme(), outcome: "cancelled" })
    expect(has('a[href="/api/slack/install"]')).toBe(false)
  })

  it("filters by what is typed, with or without the #, and picks a channel", async () => {
    await draw(acme())
    const input = find<HTMLInputElement>("#slack-channel-w1")
    expect(input.getAttribute("aria-label")?.replace(/[\u2066-\u2069]/g, ""))
      .toBe("Channel in Acme")
    for (const query of ["ran", "#ran"]) {
      await act(() => {
        input.focus()
        input.value = query
        input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event)
      })
      const options = [...document.querySelectorAll("[role=option]")]
        .map((option) => option.textContent!.replace(/[\u2066-\u2069]/g, ""))
      expect(options).toEqual(["#random"])
    }
    await click("[role=option]")
    expect(calls).toEqual(["pick w1 C2"])
  })

  describe("with a long list of channels", () => {
    const many = (count: number) => ({
      channels: Array.from({ length: count }, (_, index) => ({
        id: `C${index + 1}`,
        name: `team-${index + 1}`,
        isMember: false,
      })),
      more: false,
    })
    const options = () => document.querySelectorAll("[role=option]")
    const describedBy = () =>
      find("#slack-channel-w1").getAttribute("aria-describedby")!.split(" ")
        .map((id) => document.getElementById(id)?.textContent).join(" ")

    it("draws 100 channels and says so, and typing finds one past them", async () => {
      await draw(acme({ channels: many(150) }))
      // The picker draws its options once it is open.
      await click("#slack-channel-w1")
      expect(options().length).toBe(100)
      expect(text("[data-e2e=slack-capped]"))
        .toBe("The list shows up to 100 channels at a time. Type to find others.")
      expect(text("[data-e2e=slack-line]")).toBe("Only public channels are listed.")
      expect(describedBy()).toContain("Type to find others.")

      const input = find<HTMLInputElement>("#slack-channel-w1")
      await act(() => {
        input.focus()
        input.value = "team-150"
        input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event)
      })
      expect(text("[role=option]")).toBe("#team-150")
      await click("[role=option]")
      expect(calls).toEqual(["pick w1 C150"])
    })

    it("draws a list of 100 whole, without that hint", async () => {
      await draw(acme({ channels: many(100) }))
      // The picker draws its options once it is open.
      await click("#slack-channel-w1")
      expect(options().length).toBe(100)
      expect(has("[data-e2e=slack-capped]")).toBe(false)
    })

    const enter = (input: HTMLInputElement) =>
      act(() => {
        const event = new window.KeyboardEvent("keydown", { key: "Enter" })
        input.dispatchEvent(event as unknown as Event)
      })

    it("keeps the saved channel past the first 100 active on open and Enter", async () => {
      await draw(acme({ channels: many(150), channelId: "C120" }))
      const input = find<HTMLInputElement>("#slack-channel-w1")
      expect(input.value.replace(/[\u2066-\u2069]/g, "")).toBe("#team-120")
      await click("#slack-channel-w1")
      expect(options().length).toBe(100)
      const active = document.getElementById(input.getAttribute("aria-activedescendant")!)
      await enter(input)
      expect(calls).toEqual(["pick w1 C120"])
      expect(active?.getAttribute("aria-selected")).toBe("true")
      expect(active?.textContent).toContain("#team-120")
    })

    it("puts every exact channel name ahead of punctuation variants for Enter", async () => {
      const list = many(128)
      // Seven separators give 128 names that tie in fuzzy search.
      list.channels.forEach((channel, index) => {
        channel.name = index.toString(2).padStart(7, "0").replaceAll("0", "a-")
          .replaceAll("1", "a_") + "a"
      })
      await draw(acme({ channels: list, channelId: "C1" }))
      const input = find<HTMLInputElement>("#slack-channel-w1")
      input.focus()
      for (const [index, channel] of list.channels.entries()) {
        await act(() => {
          input.value = index % 2 ? channel.name : "#" + channel.name
          input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event)
        })
        expect(options().length).toBe(100)
        expect(text("[role=option]")).toBe("#" + channel.name)
        expect(input.getAttribute("aria-activedescendant")).toBe(options()[0].id)
      }
      await enter(input)
      expect(calls).toEqual(["pick w1 C128"])
    })
  })

  it("says under the picker whether Issuemill can post in the channel", async () => {
    const line = () => text("[data-e2e=slack-line]")
    await draw(acme())
    expect(line()).toBe("Only public channels are listed.")
    await draw(acme({ saving: true, channelId: "C1" }))
    expect(line()).toBe("Saving…")
    await draw(acme({ channelId: "C1" }))
    expect(line()).toBe("Issuemill can post in #general.")
    await draw(acme({ channelId: "C2" }))
    expect(line()).toContain("isn't in #random yet")
    await draw(acme({ channelId: "C9" }))
    expect(line()).toContain("isn't in this list")
    await draw(acme({ channels: { ...ACME.channels!, more: true } }))
    expect(line()).toBe("Only the first 2 public channels are listed.")
  })

  for (const channelId of [null, "C9"]) {
    const state = channelId ? "with a saved channel" : "without a saved channel"
    it(`offers creation and Check again for a complete empty list ${state}`, async () => {
      await draw(acme({ channelId, channels: { channels: [], more: false } }))
      expect(text("[data-e2e=slack-channels-empty]")).toContain("Create a public channel")
      expect(text("[data-e2e=slack-line]")).not.toContain("choose another")
      await click("[data-e2e=slack-channels-again]")
      expect(calls).toEqual(["read w1"])
    })

    it(`explains a partial empty list ${state} without suggesting a retry`, async () => {
      await draw(acme({ channelId, channels: { channels: [], more: true } }))
      expect(has("[data-e2e=slack-channels-empty]")).toBe(false)
      expect(has("[data-e2e=slack-channels-again]")).toBe(false)
      expect(text("[data-e2e=slack-line]")).toBe(
        "No public channels in the part of the list we loaded. There may be more.",
      )
    })
  }

  it("ties a channel that was not saved to the picker, for a screen reader too", async () => {
    await draw(acme({ saveFailed: true }))
    const input = find("#slack-channel-w1")
    expect(input.getAttribute("aria-invalid")).toBe("true")
    const described = input.getAttribute("aria-describedby")!.split(" ")
      .map((id) => document.getElementById(id)?.textContent).join(" ")
    expect(described).toContain("Could not save the channel.")
  })

  it("moves focus from a retry that worked to the picker, and keeps it on one that failed", async () => {
    const again = "[data-e2e=slack-channels-again]"
    await draw(acme({ channels: null, failure: "failed" }))
    find(again).focus()
    await click(again)
    expect(calls).toEqual(["read w1"])
    await draw(acme({ channels: null, failure: "failed", loading: true }))
    await draw(acme({ channels: null, failure: "failed" }))
    expect(focused()).toBe("slack-channels-again")

    await click(again)
    await draw(acme({ channels: null, failure: "failed", loading: true }))
    await draw(acme())
    expect(has(again)).toBe(false)
    expect(focused()).toBe("slack-channel-w1")
  })

  it("asks to add Slack again when Slack refuses the connection", async () => {
    await draw(acme({ channels: null, failure: "refused" }))
    expect(find("a[data-e2e=slack-add-again]").getAttribute("href")).toBe("/api/slack/install")
  })

  it("requires a fresh confirmation for the same id and name in a batched refresh", async () => {
    await draw(acme())
    await click("[data-e2e=slack-disconnect]")
    await click("[data-e2e=slack-disconnect-confirm]")
    await draw(acme({ generation: 2, disconnectFailed: true }))
    expect(has("[data-e2e=slack-disconnect-dialog]")).toBe(false)
    await click("[data-e2e=slack-disconnect]")
    expect(has("[data-e2e=slack-disconnect-confirm]")).toBe(true)
    expect(has("[data-e2e=slack-disconnect-error]")).toBe(false)
    expect(calls).toEqual(["disconnect w1"])
  })

  it("explains a replacement after a failed refresh on the new Disconnect button", async () => {
    await draw(acme())
    await click("[data-e2e=slack-disconnect]")
    find("[data-e2e=slack-disconnect-confirm]").focus()
    await click("[data-e2e=slack-disconnect-confirm]")
    await draw({ loading: true })
    await draw({ failed: true })
    expect(document.activeElement === find("[data-e2e=slack-status-failed] button")).toBe(true)
    await click("[data-e2e=slack-status-failed] button")
    await draw({
      workspaces: [{ ...ACME, id: "w2", generation: 3 }, { ...ACME, generation: 3 }],
    })
    const replacement = find("[data-e2e=slack-disconnect][aria-describedby]")
    expect(document.activeElement === replacement).toBe(true)
    const id = replacement.getAttribute("aria-describedby")
    expect(text(`#${id}`)).toContain("The Slack connection changed.")
    expect(find("#slack-changed").closest("dd")).not.toBeNull()
    expect(has("[data-e2e=slack-disconnect-dialog]")).toBe(false)
  })

  for (const remaining of [false, true]) {
    it(`a delayed removal focuses ${remaining ? "another Disconnect" : "Add to Slack"}`, async () => {
      await draw(acme())
      await click("[data-e2e=slack-disconnect]")
      find("[data-e2e=slack-disconnect-confirm]").focus()
      await click("[data-e2e=slack-disconnect-confirm]")
      await draw({ loading: true })
      await draw({ workspaces: remaining ? [{ ...ACME, id: "w2", generation: 2 }] : [] })
      expect(focused()).toBe(remaining ? "slack-disconnect" : "slack-add")
    })
  }

  it("asks before it disconnects, keeps the dialog on a failure, then lands on Add to Slack", async () => {
    const dialog = "[data-e2e=slack-disconnect-dialog]"
    const connected = { ...acme({ channelId: "C1" }) }
    await draw(connected)
    expect(text("[data-e2e=slack-disconnect]")).toBe("Disconnect Acme")
    await click("[data-e2e=slack-disconnect]")
    expect(calls).toEqual([])
    expect(text(dialog)).toContain("Acme")
    await click("[data-e2e=slack-disconnect-confirm]")
    expect(calls).toEqual(["disconnect w1"])

    await draw(acme({ channelId: "C1", disconnectFailed: true }))
    expect(has(dialog)).toBe(true)
    expect(text("[data-e2e=slack-disconnect-error]")).toContain("Could not disconnect")

    find("[data-e2e=slack-disconnect-confirm]").focus()
    await draw({ workspaces: [] })
    expect(has(dialog)).toBe(false)
    expect(focused()).toBe("slack-add")
  })
})
