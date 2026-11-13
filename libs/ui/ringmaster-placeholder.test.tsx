import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { renderToString } from "preact-render-to-string"
import { type PlaceholderPage, PLACEHOLDERS, PlaceholderScreen } from "./ringmaster-placeholder.tsx"

const PAGES = Object.keys(PLACEHOLDERS) as PlaceholderPage[]

describe(`PlaceholderScreen`, () => {
  it(`titles each page in its own h1, with the spec's subtitle`, () => {
    const titles = { projects: `Projects`, runs: `Runs`, spend: `Spend` }
    for (const page of PAGES) {
      const html = renderToString(<PlaceholderScreen page={page} />)
      expect(html, page).toMatch(new RegExp(`<h1[^>]*><span[^>]*>${titles[page]}</span></h1>`))
      expect(html, page).toContain(PLACEHOLDERS[page].subtitle)
    }
  })

  it(`says the page is not built yet and links to Now`, () => {
    for (const page of PAGES) {
      const html = renderToString(<PlaceholderScreen page={page} />)
      expect(html, page).toContain(`Not built yet`)
      expect(html, page).toMatch(/<a [^>]*href="\/"[^>]*>Go to Now<\/a>/)
    }
  })

  it(`offers Add project as the projects page's primary action, and on no other page`, () => {
    for (const page of PAGES) {
      const html = renderToString(<PlaceholderScreen page={page} />)
      const link = /<a [^>]*href="\/projects\/new"[^>]*>.*?Add project.*?<\/a>/
      if (page === `projects`) expect(html).toMatch(link)
      else expect(html, page).not.toContain(`/projects/new`)
    }
  })
})
