/**
 * A failed assertion on a node Preact rendered into happy-dom fails at once, with its own message.
 */
import { expect } from "@std/expect"
import { Window } from "happy-dom"
import { render } from "preact"
import { useState } from "preact/hooks"
import { act } from "preact/test-utils"

/** A form with state and a handler, so the node carries Preact's render tree as a screen's does. */
function Form() {
  const [text, setText] = useState(``)
  return (
    <form data-e2e="chat-form" onSubmit={(event) => event.preventDefault()}>
      <textarea value={text} onInput={(event) => setText(event.currentTarget.value)} />
    </form>
  )
}

Deno.test(`a rendered element that should be missing fails its assertion within seconds`, async () => {
  const window = new Window({ url: `http://app.localhost/` })
  const own = globalThis.document
  Object.assign(globalThis, { document: window.document })
  try {
    const root = window.document.createElement(`div`)
    window.document.body.append(root)
    await act(() => render(<Form />, root as unknown as Element))
    const start = performance.now()
    const error = (() => {
      try {
        expect(window.document.querySelector(`[data-e2e="chat-form"]`)).toBeNull()
      } catch (thrown) {
        return thrown as Error
      }
    })()
    expect(performance.now() - start).toBeLessThan(5_000)
    expect(Deno.inspect(root).length).toBeLessThan(300)
    expect(error?.name).toBe(`AssertionError`)
    expect(error?.message).toContain(`to be null`)
    await act(() => render(null, root as unknown as Element))
  } finally {
    Object.assign(globalThis, { document: own })
    await window.happyDOM.close()
  }
})
