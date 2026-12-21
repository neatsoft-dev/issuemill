/** The project colour mark: a stable palette slot per name, and a decorative, textless square. */
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { render } from "preact-render-to-string"
import { CHART_PALETTE_CLASS } from "@spy4x/preact-charts/colors"
import { ProjectMark, projectSlot } from "./project-mark.tsx"

describe(`projectSlot`, () => {
  it(`gives the same slot to the same name every time`, () => {
    expect(projectSlot(`issuemill`)).toBe(projectSlot(`issuemill`))
  })

  it(`pins the slot of known names, so a changed hash is caught`, () => {
    expect(projectSlot(`shop`)).toBe(1)
    expect(projectSlot(`issuemill`)).toBe(2)
    expect(projectSlot(`blog`)).toBe(1)
  })

  it(`gives different names a slot in the palette, some of them apart`, () => {
    const names = [`shop`, `blog`, `issuemill`, `ringmaster`, `ts-libs`, `Ünï`, `проект`]
    const slots = names.map(projectSlot)
    for (const slot of slots) {
      expect(Number.isInteger(slot)).toBe(true)
      expect(slot).toBeGreaterThanOrEqual(0)
      expect(slot).toBeLessThan(8)
    }
    expect(projectSlot(`shop`)).not.toBe(projectSlot(`issuemill`))
  })

  it(`gives the empty name a valid slot`, () => {
    expect(projectSlot(``)).toBe(5)
  })
})

describe(`ProjectMark`, () => {
  it(`is hidden from assistive technology and holds no text`, () => {
    const html = render(<ProjectMark name={`shop`} />)
    expect(html).toContain(`aria-hidden="true"`)
    expect(html.replace(/<[^>]*>/g, ``)).toBe(``)
  })

  it(`colours itself from its name's palette slot`, () => {
    expect(render(<ProjectMark name={`shop`} />)).toContain(`var(--color-chart-2,`)
  })

  it(`has a size of its own, since it holds no text`, () => {
    const classes = render(<ProjectMark name={`shop`} />).match(/class="([^"]*)"/)![1].split(` `)
    expect(classes).toContain(`size-2.5`)
  })

  it(`carries the palette's classes, so the dark theme takes the dark steps`, () => {
    expect(render(<ProjectMark name={`shop`} />)).toContain(CHART_PALETTE_CLASS)
  })
})
