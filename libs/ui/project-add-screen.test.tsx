/**
 * The "Add project" page (`/projects/new`), driven in a browser DOM (happy-dom): the field, what the
 * app receives, the refusals tied to the field, where focus goes, and the offline state.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render, type VNode } from "preact"
import { act } from "preact/test-utils"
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
    expect(input.placeholder).toBe("financy")
    expect(input.getAttribute("autocomplete")).toBe("off")
    expect(descriptionOf(NAME)).toEqual([HINT])
    expect(document.querySelectorAll("form input:not([type=hidden])").length).toBe(1)
  })

  it("hands each keystroke to the app and submits through onAdd", async () => {
    const calls: unknown[][] = []
    await mount(<ProjectAddScreen {...pageProps(calls)} />)

    await typeInto(NAME, "financy")
    await submit()

    expect(calls).toEqual([["value", "financy"], ["add"]])
    expect(find("[data-e2e=project-add-submit]").textContent).toBe("Add project")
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
      [{ kind: "exists", name: "financy" }, "financy is already a project. Nothing changed."],
      [
        { kind: "no_checkout", name: "financy" },
        "There's no checkout of spy4x/financy on this machine. Check the name, or clone the repository first.",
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
    const error = { kind: "exists", name: "financy" } as const
    await mount(<ProjectAddScreen {...pageProps([], { value: "financy" })} />)
    await mount(<ProjectAddScreen {...pageProps([], { value: "financy", error, refusals: 1 })} />)
    expect(focused()).toBe("project-add-name")

    await click("[data-e2e=project-add-submit]")
    ;(document.activeElement as HTMLElement | null)?.blur()
    await mount(<ProjectAddScreen {...pageProps([], { value: "financy", error, refusals: 2 })} />)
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

  it("disables the form and says it is adding while the add is in flight", async () => {
    await mount(<ProjectAddScreen {...pageProps([], { value: "financy", pending: true })} />)
    expect(find("[data-e2e=project-add-submit]").textContent).toContain("Adding…")
    expect(find<HTMLFieldSetElement>("fieldset").disabled).toBe(true)
  })

  it("words the toast after an add as the spec does", () => {
    expect(projectAddedMessage("financy")).toBe(
      "Added financy. The lead starts no runs here until you raise its lead limit.",
    )
  })
})
