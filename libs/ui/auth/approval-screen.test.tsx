/**
 * The approval page as the API sends it: server-rendered HTML that never gets a script, parsed in
 * a browser DOM (happy-dom).
 */
import { expect } from "@std/expect"
import { afterAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import type { VNode } from "preact"
import { render } from "preact-render-to-string"
import { I18nContext } from "@spy4x/preact-ui/i18n"
import {
  APPROVAL_DEAD_ENDS,
  ApprovalDeadEnd,
  type ApprovalDeadEndKind,
  ApprovalScreen,
  type ApprovalScreenProps,
} from "./approval-screen.tsx"
import { englishLeft, PSEUDO } from "../shell/i18n-testing.ts"

const window = new Window()
afterAll(() => window.happyDOM.close())

const PROPS: ApprovalScreenProps = {
  action: "/authorize?state=1",
  consentId: "c1",
  app: "claude.ai",
  selfName: "Claude",
  signedInAs: "ada@example.com",
  redirectHost: "claude.ai",
  loopback: false,
  accessEnds: "Mar 1",
  needsCode: true,
  readsUnassigned: false,
}

/** What the page shows as it is: the brand, the names people and the app chose, an address. */
const DATA = ["Issuemill", "claude.ai", "Claude", "ada@example.com"]

/** The page `node` renders to, read as a browser without scripts reads it. */
function page(node: VNode) {
  const root = window.document.createElement("div")
  root.innerHTML = render(node)
  return root
}

const screen = (props: Partial<ApprovalScreenProps> = {}) =>
  page(<ApprovalScreen {...PROPS} {...props} />)

describe("the approval page", () => {
  it("asks for the password and the code, then approves before it cancels", () => {
    const controls = [...screen().querySelectorAll("form input:not([type=hidden]), form button")]
    const order = controls.map((control) =>
      control.getAttribute("value") === "deny" || control.getAttribute("value") === "approve"
        ? control.getAttribute("value")
        : control.getAttribute("name")
    )
    expect(order).toEqual(["password", "code", "approve", "deny"])
  })

  it("says when the person created the credentials, in place of the name an app gives itself", () => {
    const text = (props: Partial<ApprovalScreenProps>) => screen(props).textContent
    expect(text({})).toContain("calls itself “Claude”")
    const own = text({ app: "My bot", selfName: "My bot", credentialsCreated: "Jan 28, 2027" })
    expect(own).toContain("You created these credentials on Jan 28, 2027")
    expect(own).not.toContain("calls itself")
  })

  it("lets Cancel through with nothing filled in, and Approve only with both fields filled in", () => {
    const root = screen()
    expect(root.querySelector("[value=deny]")!.hasAttribute("formnovalidate")).toBe(true)
    expect(root.querySelector("[value=approve]")!.hasAttribute("formnovalidate")).toBe(false)
    for (const name of ["password", "code"]) {
      expect([name, root.querySelector(`[name=${name}]`)!.hasAttribute("required")])
        .toEqual([name, true])
    }
  })

  it("lists everything the app will read, and that groups joined later are included", () => {
    const reads = screen().querySelector("[data-e2e=approval-reads]")!
    expect([...reads.querySelectorAll("li")].map((read) => read.textContent)).toEqual([
      "Runs, their summaries and what they cost",
      "The queue, and what needs you",
      "Issue titles, private repositories included",
      "Spend by day and by project",
    ])
    expect(screen().textContent).toContain("Groups you join later are included too.")
  })

  it("says that the app also reads projects of no group, only when it does", () => {
    const said = (props: Partial<ApprovalScreenProps>) =>
      screen(props).querySelector("[data-e2e=approval-unassigned]")?.textContent
    expect(said({})).toBe(undefined)
    expect(said({ readsUnassigned: true }))
      .toBe("You're an administrator, so it also reads projects that belong to no group.")
  })

  it("dates the earlier approval it replaces, only when there is one", () => {
    const said = (props: Partial<ApprovalScreenProps>) =>
      screen(props).querySelector("[data-e2e=approval-replaces]")?.textContent
    expect(said({})).toBe(undefined)
    expect(said({ replaces: "Jan 1" })).toContain("Jan 1")
  })

  it("moves focus to the first wrong field, says why and gives no secret back", () => {
    const focused = (props: Partial<ApprovalScreenProps>) =>
      [...screen(props).querySelectorAll("[autofocus]")].map((field) => field.getAttribute("name"))
    expect(focused({})).toEqual([])
    expect(focused({ error: "passwordInvalid" })).toEqual(["password"])
    expect(focused({ error: "codeMissing" })).toEqual(["code"])
    expect(focused({ error: "codeInvalid" })).toEqual(["code"])

    const root = screen({ error: "passwordInvalid" })
    const password = root.querySelector("[name=password]")!
    expect(password.hasAttribute("value")).toBe(false)
    const said = password.getAttribute("aria-describedby")!.split(" ")
      .map((id) => root.querySelector(`#${id}`)?.textContent)
    expect(said.some((text) => text)).toBe(true)
  })

  it("shows an error no field owns above the form, and gives it the focus", () => {
    for (const error of ["locked", "failed"] as const) {
      const root = screen({ error })
      const focused = [...root.querySelectorAll("[autofocus]")]
      expect(focused.map((element) => element.getAttribute("data-e2e"))).toEqual(["approval-error"])
      const [notice] = focused
      expect(notice.getAttribute("tabindex")).toBe("-1")
      expect(notice.textContent).not.toBe("")
      expect(notice.closest("form")).toBe(null)
      const position = notice.compareDocumentPosition(root.querySelector("form")!)
      expect(position & window.Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
    }
  })

  it("warns only when the code goes to a program on the person's own computer", () => {
    const warning = "ApprovalPage.loopbackTitle"
    const pseudo = (loopback: boolean) =>
      page(
        <I18nContext.Provider value={PSEUDO}>
          <ApprovalScreen {...PROPS} loopback={loopback} />
        </I18nContext.Provider>,
      ).textContent
    const title = PSEUDO.t(warning)
    expect(pseudo(true)).toContain(title)
    expect(pseudo(false)).not.toContain(title)
  })

  it("leads to the person's credentials from each dead end that new ones would fix", () => {
    const leads = Object.keys(APPROVAL_DEAD_ENDS).filter((kind) => {
      const link = page(<ApprovalDeadEnd kind={kind as ApprovalDeadEndKind} app="claude.ai" />)
        .querySelector("a[href='/profile/api-tokens']")
      return link?.textContent?.trim() === "Open app credentials"
    })
    expect(leads).toEqual(["unknown", "redirectOwn", "notYours"])
  })

  it("leaves no English outside the catalog, on the form and on every dead end", () => {
    const nodes = [
      <ApprovalScreen key="loopback" {...PROPS} loopback error="locked" />,
      <ApprovalScreen
        key="replaces"
        {...PROPS}
        replaces="Jan 1"
        readsUnassigned
        error="codeInvalid"
      />,
      <ApprovalScreen key="own" {...PROPS} credentialsCreated="Jan 2" />,
      ...Object.keys(APPROVAL_DEAD_ENDS).map((kind) => (
        <ApprovalDeadEnd kind={kind as ApprovalDeadEndKind} app="claude.ai" />
      )),
    ]
    for (const node of nodes) {
      const root = page(<I18nContext.Provider value={PSEUDO}>{node}</I18nContext.Provider>)
      expect(englishLeft(root as unknown as Element, DATA)).toEqual([])
    }
  })
})
