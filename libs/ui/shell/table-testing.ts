/**
 * What the shared table needs from happy-dom to keep only the rows near the viewport.
 *
 * @module
 */
/** Gives `window`'s table sections the standard `rows`, which happy-dom 21 lacks. */
export function addSectionRows(window: { HTMLTableSectionElement: { prototype: object } }): void {
  Object.defineProperty(window.HTMLTableSectionElement.prototype, `rows`, {
    configurable: true,
    get(this: HTMLElement) {
      return this.querySelectorAll(`:scope > tr`)
    },
  })
}
