/**
 * happy-dom for the interaction tests, with every node printed as a short line of markup.
 *
 * A failing `expect(element).toBeNull()` or `toBe(element)` prints the values it compared. Without
 * this, the printer walks the node's whole object graph, its document and its window included,
 * calling every getter on the way: the test fails after minutes with "Maximum call stack size
 * exceeded" instead of its own message (spy4x/ringmaster#538). `deno.json` maps `happy-dom` here,
 * so every test that imports it gets the short form.
 */
import { Node } from "npm:happy-dom@20.14.5"

export * from "npm:happy-dom@20.14.5"

/** The longest markup a printed node shows before it is cut. */
const LIMIT = 200

const cut = (text: string) => text.length > LIMIT ? `${text.slice(0, LIMIT)}…` : text

/** A node as a failed assertion shows it: an element as its markup, any other by name and text. */
function print(this: Node): string {
  const markup = (this as Node & { outerHTML?: string }).outerHTML
  return typeof markup === `string`
    ? cut(markup)
    : `${this.nodeName} ${JSON.stringify(cut(this.textContent ?? ``))}`
}

for (const key of [`Deno.customInspect`, `nodejs.util.inspect.custom`]) {
  Object.defineProperty(Node.prototype, Symbol.for(key), { value: print, configurable: true })
}
