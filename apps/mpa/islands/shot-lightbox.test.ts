import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { type ShotScreen, shotSrcset } from "../shots.ts"
import { widestSrc } from "./shot-lightbox.tsx"

/** A `<picture>`'s image as the browser has it: the dark `<source>` beside the light `<img>`. */
function pictureImage(screen: ShotScreen): HTMLImageElement {
  const source = { srcset: shotSrcset(screen, `desktop`, `dark`) }
  const image = {
    srcset: shotSrcset(screen, `desktop`, `light`),
    parentElement: { querySelector: () => source },
  }
  return image as unknown as HTMLImageElement
}

describe(`widestSrc`, () => {
  it(`opens the widest file of the theme the page shows`, () => {
    expect(widestSrc(pictureImage(`now`), false)).toBe(`/shots/now-desktop-light-1440.webp`)
    expect(widestSrc(pictureImage(`now`), true)).toBe(`/shots/now-desktop-dark-1440.webp`)
  })

  it(`falls back to the image's own files when the picture has no dark source`, () => {
    const image = { srcset: `/a-800.webp 800w, /a-400.webp 400w`, parentElement: null }
    expect(widestSrc(image as unknown as HTMLImageElement, true)).toBe(`/a-800.webp`)
  })

  it(`leaves an image without a srcset alone`, () => {
    const image = { srcset: ``, parentElement: null }
    expect(widestSrc(image as unknown as HTMLImageElement, false)).toBeUndefined()
  })
})
