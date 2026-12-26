/**
 * The "Add project" page (`/projects/new`), driven in a browser DOM (happy-dom): the field, what the
 * app receives, the refusals tied to the field, where focus goes, and the offline state.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render, type VNode } from "preact"
import { act } from "preact/test-utils"
import { Provider } from "@domain/engine"
import { ProjectAddScreen, type ProjectAddScreenProps } from "./project-add-screen.tsx"
import { projectAddedMessage } from "./project-add-text.ts"

const window = new Window({ url: "http://app.localhost/projects/new" })
const own = {
  document: globalThis.document,
  FormData: globalThis.FormData,
  location: globalThis.location,
  getComputedStyle: globalThis.getComputedStyle,
}

beforeAll(() => {
  // Preact draws into `document`; EnhancedForm reads a form with `new FormData(form)`, and a link
  // is routed only when it points at the page's own origin (`location`).
  Object.assign(globalThis, {
    document: window.document,
    FormData: window.FormData,
    location: window.location,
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

/** Renders `node`, into the same root when one is mounted already, as a prop change would. */
async function mount(node: VNode): Promise<void> {
  if (!root) {
    root = document.createElement("div")
    document.body.append(root)
  }
  await act(() => render(node, root!))
}

function find<T extends Element = HTMLElement>(selector: string): T {
  const element = document.querySelector(selector)
  if (!element) throw new Error(`nothing matches ${selector}`)
  return element as unknown as T
}

async function typeInto(selector: string, value: string): Promise<void> {
  const field = find<HTMLInputElement>(selector)
  field.value = value
  await act(() => {
    field.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event)
  })
}

async function submit(): Promise<void> {
  const form = find(NAME).closest("form")!
  await act(async () => {
    form.dispatchEvent(
      new window.SubmitEvent("submit", { bubbles: true, cancelable: true }) as unknown as Event,
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

async function click(selector: string): Promise<void> {
  await act(() => {
    find(selector).dispatchEvent(
      new window.MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        button: 0,
      }) as unknown as Event,
    )
  })
}

function focused(): string | null | undefined {
  const element = document.activeElement
  return element?.getAttribute("data-e2e") ?? element?.tagName
}

/** The text of every element that describes the field `selector` finds. */
function descriptionOf(selector: string): (string | null | undefined)[] {
  const describedBy = find(selector).getAttribute("aria-describedby") ?? ""
  return describedBy.split(" ").map((id) => document.getElementById(id)?.textContent)
}

const NAME = "[data-e2e=project-add-name]"
const HINT =
  "A GitHub repository with a checkout on this machine. It starts with lead limit 0, so the lead does nothing there until you raise it."

function pageProps(
  calls: unknown[][],
  props: Partial<ProjectAddScreenProps> = {},
): ProjectAddScreenProps {
  return {
    value: "",
    onValueChange: (value) => void calls.push(["value", value]),
    error: null,
    refusals: 0,
    pending: false,
    onAdd: () => void calls.push(["add"]),
    navigate: (to) => void calls.push(["navigate", to]),
    ...props,
  }
}

describe("ProjectAddScreen", () => {
  it("is a page titled Add project with a way back to Projects, never a dialog", async () => {
    await mount(<ProjectAddScreen {...pageProps([])} />)

    expect(find("h1").textContent).toBe("Add project")
    expect(find("[data-e2e=page-back]").getAttribute("href")).toBe("/projects")
    expect(document.querySelectorAll("dialog").length).toBe(0)
  })

  it("has one labelled field with the spec's placeholder and help tied to it", async () => {
    await mount(<ProjectAddScreen {...pageProps([])} />)

    const input = find<HTMLInputElement>(NAME)
    expect(document.querySelector(`label[for=${input.id}]`)?.textContent).toContain(
      "Repository name",
    )
    expect(input.placeholder).toBe("shop")
    expect(input.getAttribute("autocomplete")).toBe("off")
    expect(descriptionOf(NAME)).toEqual([HINT])
    expect(document.querySelectorAll("form input:not([type=hidden])").length).toBe(1)
  })

  it("hands each keystroke to the app and submits through onAdd", async () => {
    const calls: unknown[][] = []
    await mount(<ProjectAddScreen {...pageProps(calls)} />)

    await typeInto(NAME, "shop")
    await submit()

    expect(calls).toEqual([["value", "shop"], ["add"]])
    expect(find("[data-e2e=project-add-submit]").textContent).toBe("Add project")
  })

  it("offers one chip per signed-in account and hands the pick to the app", async () => {
    const calls: unknown[][] = []
    await mount(
      <ProjectAddScreen
        {...pageProps(calls, {
          accounts: ["neatsoft", "personal"],
          account: "",
          onAccountChange: (account) => void calls.push(["account", account]),
        })}
      />,
    )
    const chips = [...document.querySelectorAll<HTMLInputElement>("input[name=account]")]
    expect(chips.map((chip) => [chip.value, chip.checked])).toEqual([
      ["neatsoft", false],
      ["personal", false],
    ])
    await click("[data-e2e=project-add-account-neatsoft]")
    expect(calls).toEqual([["account", "neatsoft"]])
  })

  it("names each account's group and says the project joins it", async () => {
    await mount(
      <ProjectAddScreen
        {...pageProps([], {
          accounts: ["client", "neatsoft"],
          groupOf: { client: "Client", neatsoft: "Personal" },
          account: "",
          onAccountChange: () => {},
        })}
      />,
    )
    const labels = [...document.querySelectorAll("input[name=account]")]
      .map((chip) => chip.closest("label")?.textContent?.trim())
    expect(labels).toEqual(["client · Client", "neatsoft · Personal"])
    expect(document.body.textContent).toContain(
      "The project joins the account's group, and is offered only that group's accounts.",
    )
  })

  it("names each account's agent before its group, and leaves it out when unknown", async () => {
    await mount(
      <ProjectAddScreen
        {...pageProps([], {
          accounts: ["chatgpt", "google", "old", "personal"],
          agents: {
            chatgpt: Provider.Codex,
            google: Provider.Antigravity,
            personal: Provider.Claude,
          },
          groupOf: { chatgpt: "Work", google: "Work", old: "Work", personal: "Home" },
          account: "",
          onAccountChange: () => {},
        })}
      />,
    )
    const labels = [...document.querySelectorAll("input[name=account]")]
      .map((chip) => chip.closest("label")?.textContent?.replace(/\s+/g, " ").trim())
    expect(labels).toEqual([
      "chatgpt · Codex · Work",
      "google · Antigravity · Work",
      "old · Work",
      "personal · Claude Code · Home",
    ])
    // Each part sits in its own isolate, so an Arabic page keeps each dot between two parts.
    const parts = [...document.querySelector("input[value=chatgpt]")!.closest("label")!
      .querySelectorAll("bdi")]
    expect(parts.map((part) => part.textContent)).toEqual(["chatgpt", "Codex", "Work"])
  })

  it("says how to sign in when the host has no account", async () => {
    await mount(<ProjectAddScreen {...pageProps([], { accounts: [] })} />)
    expect(document.body.textContent).toContain(
      "No account of your groups has a sign-in on this machine.",
    )
    expect(document.querySelectorAll("input[name=account]").length).toBe(0)
  })

  it("asks for an account when none was picked", async () => {
    await mount(
      <ProjectAddScreen
        {...pageProps([], {
          accounts: ["personal"],
          error: { kind: "no_account", name: "shop" },
          refusals: 1,
        })}
      />,
    )
    expect(find("[data-e2e=project-add-error]").textContent).toContain(
      "Choose the account its runs sign in as.",
    )
  })

  it("ties a refused pick to every chip and moves focus to the first one", async () => {
    await mount(
      <ProjectAddScreen
        {...pageProps([], {
          accounts: ["neatsoft", "personal"],
          error: { kind: "no_account", name: "shop" },
          refusals: 1,
        })}
      />,
    )
    for (const name of ["neatsoft", "personal"]) {
      expect(descriptionOf(`[data-e2e=project-add-account-${name}]`)).toContain(
        "Choose the account its runs sign in as.",
      )
    }
    expect(focused()).toBe("project-add-account-neatsoft")
  })

  it("moves focus to the first chip when an account was refused before the chips were drawn", async () => {
    const refused = { error: { kind: "no_account", name: "shop" } as const, refusals: 1 }
    await mount(<ProjectAddScreen {...pageProps([], { accounts: null, ...refused })} />)
    expect(focused()).toBe("project-add-error")
    await mount(
      <ProjectAddScreen {...pageProps([], { accounts: ["neatsoft", "personal"], ...refused })} />,
    )
    expect(focused()).toBe("project-add-account-neatsoft")
    // A later read that draws the chips again leaves focus where the person moved it.
    find<HTMLInputElement>(NAME).focus()
    await mount(
      <ProjectAddScreen {...pageProps([], { accounts: ["neatsoft", "personal"], ...refused })} />,
    )
    expect(focused()).toBe("project-add-name")
  })

  it("says the accounts were not read instead of reading forever, and retries", async () => {
    const calls: unknown[][] = []
    await mount(
      <ProjectAddScreen
        {...pageProps(calls, {
          accounts: null,
          accountsFailure: "unreachable",
          onAccountsRetry: () => void calls.push(["retry"]),
        })}
      />,
    )
    expect(document.body.textContent).not.toContain("Reading the accounts on this machine")
    // The box spans the column, its text at the start edge, with Try again right under it.
    const alert = find("[data-e2e=project-add-accounts-error] [role=alert]")
    expect(alert.className).toContain("self-stretch")
    expect(alert.className).toContain("text-start")
    expect(alert.nextElementSibling?.getAttribute("data-e2e")).toBe("project-add-accounts-retry")
    expect(alert.nextElementSibling?.className).toContain("min-h-11")
    await click("[data-e2e=project-add-accounts-retry]")
    expect(calls).toEqual([["retry"]])
  })

  // Each says why, and none says "Try again": the button alone does.
  const failures: [
    string,
    Pick<ProjectAddScreenProps, "accountsFailure" | "offline">,
    string,
  ][] = [
    [
      "the server refused, online",
      { accountsFailure: "refused", offline: false },
      "The accounts on this machine were not read: the server refused to show them.",
    ],
    [
      "the server refused, offline",
      { accountsFailure: "refused", offline: true },
      "The accounts on this machine were not read: the server refused to show them.",
    ],
    [
      "unreachable while offline",
      { accountsFailure: "unreachable", offline: true },
      "The accounts on this machine were not read: this device is offline.",
    ],
    [
      "unreachable while online",
      { accountsFailure: "unreachable", offline: false },
      "The accounts on this machine were not read: the server could not be reached, or it failed.",
    ],
  ]
  for (const [when, props, message] of failures) {
    it(`says why the accounts were not read when ${when}, and Try again once`, async () => {
      await mount(
        <ProjectAddScreen
          {...pageProps([], { accounts: null, ...props, onAccountsRetry: () => {} })}
        />,
      )
      const box = find("[data-e2e=project-add-accounts-error]").textContent ?? ""
      expect(box).toContain(message)
      expect(box.split("Try again").length - 1).toBe(1)
    })
  }

  it("shows no error box while the accounts are read and none failed", async () => {
    await mount(
      <ProjectAddScreen {...pageProps([], { accounts: null, accountsFailure: null })} />,
    )
    expect(document.querySelector("[data-e2e=project-add-accounts-error]")).toBeNull()
    expect(document.body.textContent).toContain("Reading the accounts on this machine")
  })

  it("moves focus to the checked chip once the accounts arrive after Try again", async () => {
    const failed = {
      accounts: null,
      accountsFailure: "unreachable" as const,
      onAccountsRetry: () => {},
    }
    await mount(<ProjectAddScreen {...pageProps([], failed)} />)
    await click("[data-e2e=project-add-accounts-retry]")
    await mount(
      <ProjectAddScreen
        {...pageProps([], { ...failed, accounts: ["neatsoft", "personal"], account: "personal" })}
      />,
    )
    expect(focused()).toBe("project-add-account-personal")
  })

  it("moves focus to the first chip after Try again when none is checked", async () => {
    const failed = {
      accounts: null,
      accountsFailure: "unreachable" as const,
      onAccountsRetry: () => {},
    }
    await mount(<ProjectAddScreen {...pageProps([], failed)} />)
    await click("[data-e2e=project-add-accounts-retry]")
    await mount(
      <ProjectAddScreen {...pageProps([], { ...failed, accounts: ["neatsoft", "personal"] })} />,
    )
    expect(focused()).toBe("project-add-account-neatsoft")
  })

  it("says the host has no account when Try again reads none, with no error box", async () => {
    const failed = {
      accounts: null,
      accountsFailure: "unreachable" as const,
      onAccountsRetry: () => {},
    }
    await mount(<ProjectAddScreen {...pageProps([], failed)} />)
    await click("[data-e2e=project-add-accounts-retry]")
    await mount(<ProjectAddScreen {...pageProps([], { ...failed, accounts: [] })} />)
    expect(document.querySelector("[data-e2e=project-add-accounts-error]")).toBeNull()
    expect(document.querySelector("[data-e2e=project-add-account]")).toBeNull()
    expect(document.body.textContent).toContain("No account of your groups has a sign-in")
  })

  it("keeps the error box and focus on Try again when it fails again, then moves to a chip", async () => {
    const calls: unknown[][] = []
    const failed = {
      accounts: null,
      accountsFailure: "unreachable" as const,
      onAccountsRetry: () => void calls.push(["retry"]),
    }
    await mount(<ProjectAddScreen {...pageProps(calls, failed)} />)
    // A person's click focuses the button first.
    find<HTMLButtonElement>("[data-e2e=project-add-accounts-retry]").focus()
    await click("[data-e2e=project-add-accounts-retry]")
    await mount(
      <ProjectAddScreen {...pageProps(calls, { ...failed, accountsFailure: "refused" })} />,
    )
    expect(find("[data-e2e=project-add-accounts-error]").textContent).toContain(
      "the server refused to show them",
    )
    expect(focused()).toBe("project-add-accounts-retry")
    // The failure did not use up Try again: the accounts that arrive later still take focus.
    expect(calls).toEqual([["retry"]])
    await mount(<ProjectAddScreen {...pageProps(calls, { ...failed, accounts: ["neatsoft"] })} />)
    expect(focused()).toBe("project-add-account-neatsoft")
  })

  it("leaves focus alone when the accounts arrive on the first read, with no Try again", async () => {
    await mount(<ProjectAddScreen {...pageProps([], { accounts: null })} />)
    find<HTMLInputElement>(NAME).focus()
    await mount(
      <ProjectAddScreen
        {...pageProps([], { accounts: ["neatsoft", "personal"], account: "personal" })}
      />,
    )
    expect(focused()).toBe("project-add-name")
  })

  it("hides the account refusal once a chip is picked, and shows the next refusal with focus", async () => {
    const calls: unknown[][] = []
    const refused = (refusals: number) =>
      pageProps(calls, {
        accounts: ["neatsoft", "personal"],
        account: "",
        onAccountChange: (next) => void calls.push(["account", next]),
        error: { kind: "no_account", name: "shop" },
        refusals,
      })
    await mount(<ProjectAddScreen {...refused(1)} />)
    expect(find("[data-e2e=project-add-error]").textContent).toContain("Choose the account")
    await click("[data-e2e=project-add-account-personal]")
    expect(calls).toContainEqual(["account", "personal"])
    expect(document.querySelector("[data-e2e=project-add-error]")?.textContent ?? "").toBe("")
    expect(find("[data-e2e=project-add-account-neatsoft]").getAttribute("aria-describedby"))
      .toBe("project-add-account-hint")
    find<HTMLInputElement>(NAME).focus()
    await mount(<ProjectAddScreen {...refused(2)} />)
    expect(find("[data-e2e=project-add-error]").textContent).toContain("Choose the account")
    expect(focused()).toBe("project-add-account-neatsoft")
  })

  it("leaves through Cancel to Projects without adding anything", async () => {
    const calls: unknown[][] = []
    await mount(<ProjectAddScreen {...pageProps(calls)} />)

    await click("[data-e2e=project-add-cancel]")
    expect(calls).toEqual([["navigate", "/projects"]])
  })

  it("ties each refusal of the name to the field, in the spec's words", async () => {
    const cases = [
      [
        { kind: "invalid", name: "a/b" },
        "Use the repository name only: letters, digits, dots, dashes and underscores, up to 100 characters.",
      ],
      [{ kind: "exists", name: "shop" }, "shop is already a project. Nothing changed."],
      [
        { kind: "no_checkout", name: "shop" },
        "There's no checkout of shop on this machine. Check the name, or clone the repository first.",
      ],
    ] as const
    for (const [error, message] of cases) {
      await mount(<ProjectAddScreen {...pageProps([], { value: error.name, error })} />)
      expect(descriptionOf(NAME), error.kind).toEqual([message, HINT])
      expect(find(NAME).getAttribute("aria-invalid"), error.kind).toBe("true")
      expect(document.querySelector("[data-e2e=project-add-error]"), error.kind).toBeNull()
    }
  })

  it("moves focus to the field on every refused submit, the same refusal again included", async () => {
    const error = { kind: "exists", name: "shop" } as const
    await mount(<ProjectAddScreen {...pageProps([], { value: "shop" })} />)
    await mount(<ProjectAddScreen {...pageProps([], { value: "shop", error, refusals: 1 })} />)
    expect(focused()).toBe("project-add-name")

    await click("[data-e2e=project-add-submit]")
    ;(document.activeElement as HTMLElement | null)?.blur()
    await mount(<ProjectAddScreen {...pageProps([], { value: "shop", error, refusals: 2 })} />)
    expect(focused()).toBe("project-add-name")
  })

  it("leaves focus where it is while a refusal shows as the name is typed", async () => {
    const error = { kind: "invalid", name: "a b" } as const
    await mount(<ProjectAddScreen {...pageProps([], { value: "a b", error })} />)
    expect(focused()).not.toBe("project-add-name")
  })

  it("says it is offline above the form, and under it when a submit was refused", async () => {
    await mount(<ProjectAddScreen {...pageProps([], { offline: true })} />)
    expect(find("[data-e2e=project-add-offline]").textContent).toContain(
      "Connect to add a project.",
    )
    expect(document.querySelector("[data-e2e=project-add-error]")).toBeNull()

    await mount(
      <ProjectAddScreen
        {...pageProps([], { offline: true, error: { kind: "offline", name: "x" }, refusals: 1 })}
      />,
    )
    expect(find("[data-e2e=project-add-error]").textContent).toContain(
      "Connect to add a project.",
    )
    expect(descriptionOf(NAME)).toEqual([HINT])
  })

  it("shows a failed add under the form, not on the field", async () => {
    await mount(
      <ProjectAddScreen
        {...pageProps([], { error: { kind: "failed", name: "x" }, refusals: 1 })}
      />,
    )
    expect(find("[data-e2e=project-add-error]").textContent).toContain(
      "The project was not added. Try again.",
    )
    expect(find(NAME).getAttribute("aria-invalid")).toBeNull()
  })

  for (
    const { kind, message, label, href } of [
      {
        kind: "added",
        message: "The server's answer didn't arrive, but shop is a project now.",
        label: "Open shop",
        href: "/projects/shop",
      },
      {
        kind: "unknown",
        message:
          "The server's answer didn't arrive, so shop may have been added. Check Projects before you try again.",
        label: "Open Projects",
        href: "/projects",
      },
    ] as const
  ) {
    it(`says an add is ${kind} under the form, takes focus there and links on`, async () => {
      const calls: unknown[][] = []
      await mount(<ProjectAddScreen {...pageProps(calls, { value: "shop" })} />)
      await mount(
        <ProjectAddScreen
          {...pageProps(calls, {
            value: "shop",
            error: { kind, name: "shop" },
            refusals: 1,
          })}
        />,
      )

      const box = find("[data-e2e=project-add-error]")
      expect(box.textContent).toBe(message)
      expect(box.getAttribute("role")).toBe("alert")
      expect(document.activeElement === box).toBe(true)
      expect(find(NAME).getAttribute("aria-invalid")).toBeNull()
      const link = find<HTMLAnchorElement>("[data-e2e=project-add-error-link]")
      expect(link.textContent).toBe(label)
      expect(link.getAttribute("href")).toBe(href)
      expect(link.className.split(" ")).toEqual(
        expect.arrayContaining(["min-h-11", "sm:min-h-9"]),
      )
      await act(() => link.click())
      expect(calls).toEqual([["navigate", href]])
    })
  }

  it("disables the form and says it is adding while the add is in flight", async () => {
    await mount(<ProjectAddScreen {...pageProps([], { value: "shop", pending: true })} />)
    expect(find("[data-e2e=project-add-submit]").textContent).toContain("Adding…")
    expect(find<HTMLFieldSetElement>("fieldset").disabled).toBe(true)
  })

  it("words the toast after an add as the spec does", () => {
    expect(projectAddedMessage("shop")).toBe(
      "Added shop. The lead starts no runs here until you raise its lead limit.",
    )
  })
})
