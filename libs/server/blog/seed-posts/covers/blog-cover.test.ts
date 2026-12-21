import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { FileSystemPort } from "@spy4x/platform/server"
import { denoFileSystem } from "@spy4x/platform/server/deno-fs"
import { SEED_COVERS_DIR } from "../../seed-posts.ts"
import {
  checkCoverSvg,
  type CoverDeps,
  CoverError,
  coverPrompt,
  HOUSE_STYLE,
  makeCover,
} from "./blog-cover.ts"

const DRAFT = `/covers/.hello.draft.svg`
const GOOD_SVG =
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900" width="1600" height="900">` +
  `<defs><linearGradient id="g"/></defs><rect fill="url(#g)" width="1600" height="900"/>` +
  `<use href="#g"/></svg>`

/**
 * How a stand-in CLI ends: not installed, a failed run, a failed run that leaves a partial draft,
 * a run that saves nothing, or a draft.
 */
type Outcome = `missing` | `fails` | `partial` | `nothing` | `draws`

/**
 * Stand-ins for the three CLIs and the file system, recording what the run asked of each. A CLI
 * not named in `outcomes` is missing, except `codex`, which draws by default.
 */
function deps(
  options: { outcomes?: Record<string, Outcome>; draft?: string; magick?: Outcome } = {},
) {
  const outcomes: Record<string, Outcome> = options.outcomes ?? { codex: `draws` }
  const calls = { run: [] as string[][], removed: [] as string[], renamed: [] as string[][] }
  let drawn = false
  const result: CoverDeps = {
    account: `team-2`,
    fs: {
      readText: (path: string) =>
        Promise.resolve(path === DRAFT && drawn ? (options.draft ?? GOOD_SVG) : null),
      rename: (from: string, to: string) => {
        calls.renamed.push([from, to])
        return Promise.resolve()
      },
      remove: (path: string) => {
        calls.removed.push(path)
        if (path === DRAFT) drawn = false
        return Promise.resolve()
      },
    } as unknown as FileSystemPort,
    run: (command) => {
      calls.run.push([...command])
      const outcome = command[0] === `magick`
        ? options.magick ?? `nothing`
        : outcomes[command[0]] ?? `missing`
      if (outcome === `draws` || outcome === `partial`) drawn = true
      const ran = outcome === `draws` || outcome === `nothing`
      return Promise.resolve(
        outcome === `missing`
          ? { success: false, code: -1, stdout: ``, stderr: `not found`, error: `not found` }
          : { success: ran, code: ran ? 0 : 1, stdout: ``, stderr: ran ? `` : `boom` },
      )
    },
    dir: `/covers`,
  }
  return { deps: result, calls }
}

describe(`blog cover script`, () => {
  it(`puts the house style before the post's scene`, () => {
    expect(coverPrompt(`  A seedling.  `)).toBe(`${HOUSE_STYLE}\n\nScene: A seedling.`)
  })

  it(`asks codex to hand-write an SVG of the prompt at the draft path`, async () => {
    const { deps: d, calls } = deps()
    await makeCover(`hello`, `A seedling.`, d)
    const codex = calls.run[0]
    expect(codex.slice(0, 5)).toEqual([
      `codex`,
      `exec`,
      `-s`,
      `workspace-write`,
      `--skip-git-repo-check`,
    ])
    const request = codex[5]
    expect(request).toContain(coverPrompt(`A seedling.`))
    expect(request).toContain(`Hand-write one SVG illustration as code`)
    expect(request).toContain(`at exactly this path: ${DRAFT}`)
  })

  it(`renames a valid draft to <slug>.svg, names codex as its author and removes the draft`, async () => {
    const { deps: d, calls } = deps()
    expect(await makeCover(`hello`, `A seedling.`, d)).toEqual({
      file: `/covers/hello.svg`,
      provider: `codex`,
    })
    expect(calls.run.map(([cli]) => cli)).toEqual([`codex`, `magick`])
    expect(calls.renamed).toEqual([[DRAFT, `/covers/hello.svg`]])
    expect(calls.removed.at(-1)).toBe(DRAFT)
  })

  it(`crops the accepted SVG into a 1200x630 JPEG card in ../og from the middle, without metadata`, async () => {
    const { deps: d, calls } = deps()
    await makeCover(`hello`, `A seedling.`, d)
    expect(calls.run.at(-1)).toEqual([
      `magick`,
      `/covers/hello.svg`,
      `-resize`,
      `1200x630^`,
      `-gravity`,
      `center`,
      `-extent`,
      `1200x630`,
      `-strip`,
      `-quality`,
      `80`,
      `/og/hello.jpg`,
    ])
  })

  it(`throws a CoverError when magick cannot make the card`, async () => {
    const { deps: d } = deps({ magick: `fails` })
    const error = await makeCover(`hello`, `A seedling.`, d).catch((error) => error)
    expect(error).toBeInstanceOf(CoverError)
    expect(error.message).toBe(`magick failed for /og/hello.jpg: boom`)
  })

  it(`makes no card from a draft that breaks a rule`, async () => {
    const { deps: d, calls } = deps({ draft: GOOD_SVG.replace(`<defs>`, `<script/><defs>`) })
    await makeCover(`hello`, `A seedling.`, d).catch(() => {})
    expect(calls.run.map(([cli]) => cli)).not.toContain(`magick`)
  })

  it(`keeps no cover from a draft that breaks a rule, tries no other CLI, and removes the draft`, async () => {
    const { deps: d, calls } = deps({ draft: GOOD_SVG.replace(`<defs>`, `<script/><defs>`) })
    await expect(makeCover(`hello`, `A seedling.`, d)).rejects.toThrow(`<script`)
    expect(calls.run.map(([cli]) => cli)).toEqual([`codex`])
    expect(calls.renamed).toEqual([])
    expect(calls.removed.at(-1)).toBe(DRAFT)
  })

  it(`falls back to claude on Opus, with the same request, when codex is missing`, async () => {
    const { deps: d, calls } = deps({ outcomes: { "claude-as": `draws` } })
    expect(await makeCover(`hello`, `A seedling.`, d)).toEqual({
      file: `/covers/hello.svg`,
      provider: `claude`,
    })
    const [codex, claude] = calls.run
    expect(claude).toEqual([
      `claude-as`,
      `team-2`,
      `-p`,
      codex[5],
      `--model`,
      `opus`,
      `--dangerously-skip-permissions`,
    ])
  })

  it(`falls back to agy on Gemini when codex fails and claude saves no draft`, async () => {
    const { deps: d, calls } = deps({
      outcomes: { codex: `fails`, "claude-as": `nothing`, agy: `draws` },
    })
    expect((await makeCover(`hello`, `A seedling.`, d)).provider).toBe(`agy`)
    expect(calls.run.map(([cli]) => cli)).toEqual([`codex`, `claude-as`, `agy`, `magick`])
    expect(calls.run[2]).toEqual([
      `agy`,
      `-p`,
      calls.run[0][5],
      `--model`,
      `Gemini 4 Neon (Medium)`,
      `--dangerously-skip-permissions`,
    ])
  })

  it(`never credits a partial draft left by a failed CLI to the next one`, async () => {
    const { deps: d, calls } = deps({ outcomes: { codex: `partial`, "claude-as": `nothing` } })
    const error = await makeCover(`hello`, `A seedling.`, d).catch((error) => error)
    expect(error).toBeInstanceOf(CoverError)
    expect(error.message).toContain(`claude saved no SVG`)
    expect(calls.renamed).toEqual([])
  })

  it(`reports each CLI's failure when none draws, and removes the draft`, async () => {
    const { deps: d, calls } = deps({
      outcomes: { codex: `fails`, "claude-as": `nothing`, agy: `missing` },
    })
    const error = await makeCover(`hello`, `A seedling.`, d).catch((error) => error)
    expect(error).toBeInstanceOf(CoverError)
    expect(error.message).toContain(`codex failed: boom`)
    expect(error.message).toContain(`claude saved no SVG`)
    expect(error.message).toContain(`agy failed: not found`)
    expect(calls.renamed).toEqual([])
    expect(calls.removed.at(-1)).toBe(DRAFT)
  })

  it(`refuses a slug that is no slug and an empty scene before running codex`, async () => {
    const { deps: d, calls } = deps()
    await expect(makeCover(`../hello`, `A seedling.`, d)).rejects.toThrow(CoverError)
    await expect(makeCover(`hello`, `  `, d)).rejects.toThrow(`Describe the scene`)
    expect(calls.run).toEqual([])
  })
})

describe(`checkCoverSvg`, () => {
  it(`accepts a self-contained SVG, also with an XML declaration, the xlink namespace or metadata`, () => {
    expect(() => checkCoverSvg(GOOD_SVG)).not.toThrow()
    const xlink = GOOD_SVG.replace(`<svg `, `<svg xmlns:xlink="http://www.w3.org/1999/xlink" `)
    expect(() => checkCoverSvg(xlink)).not.toThrow()
    expect(() => checkCoverSvg(GOOD_SVG.replace(`<defs>`, `<metadata/><defs>`))).not.toThrow()
    expect(() => checkCoverSvg(`<?xml version="1.0" encoding="UTF-8"?>\n${GOOD_SVG}`)).not
      .toThrow()
  })

  it(`names the rule each unsafe or malformed draft breaks`, () => {
    const inside = (markup: string) => GOOD_SVG.replace(`<defs>`, `${markup}<defs>`)
    const cases: [string, string][] = [
      [`<!DOCTYPE svg>${GOOD_SVG}`, `starts with <svg`],
      [`<p>${GOOD_SVG}</p>`, `starts with <svg`],
      [GOOD_SVG.replace(`0 0 1600 900`, `0 0 800 450`), `viewBox="0 0 1600 900"`],
      [inside(`<!--${`x`.repeat(80 * 1024)}-->`), `under 80 KB`],
      [inside(`<script>alert(1)</script>`), `<script`],
      [inside(`<h:script xmlns:h="http://www.w3.org/1999/xhtml"/>`), `<script`],
      [GOOD_SVG.replace(`<rect `, `<rect onclick="alert(1)" `), `event attribute`],
      [GOOD_SVG.replace(`<svg `, `<svg/onload=alert(1) `), `event attribute`],
      [inside(`<foreignObject/>`), `<foreignObject`],
      [inside(`<image href="#g"/>`), `<image`],
      [inside(`<text>Hi</text>`), `<text`],
      [inside(`<a href="#g"><animate to="javascript:alert(1)"/></a>`), `javascript:`],
      [inside(`<use href="https://example.com/a.svg#x"/>`), `href`],
      [inside(`<use xlink:href='data:image/svg+xml,x'/>`), `href`],
      [GOOD_SVG.replace(`url(#g)`, `url(https://example.com/a.png)`), `url(`],
      [inside(`<style>rect{fill:url( 'https://example.com/a.png')}</style>`), `url(`],
      [inside(`<style>@import "https://example.com/a.css";</style>`), `@import`],
      [inside(`<meta http-equiv="refresh" content="0;url=https://example.com/"/>`), `<meta`],
      [inside(`<g xmlns="http://www.w3.org/1999/xhtml"/>`), `xmlns`],
      [inside(`<g xmlns:h='http://www.w3.org/1999/xhtml'/>`), `xmlns`],
      [inside(`<a href="#g"><animate to="&#106;avascript:x"/></a>`), `&#`],
      [inside(`<style>rect{fill:u\\72l(https://example.com/a.png)}</style>`), `backslash`],
    ]
    for (const [svg, rule] of cases) {
      expect(() => checkCoverSvg(svg), rule).toThrow(CoverError)
      expect(() => checkCoverSvg(svg), rule).toThrow(rule)
    }
  })

  it(`passes every committed cover, so a hand edit that breaks a rule fails`, async () => {
    const names = (await denoFileSystem.readDir(SEED_COVERS_DIR))
      .map(({ name }) => name).filter((name) => name.endsWith(`.svg`))
    // A test that finds no cover proves nothing.
    expect(names.length).toBeGreaterThan(0)
    for (const name of names) {
      const svg = (await denoFileSystem.readText(`${SEED_COVERS_DIR}/${name}`))!
      expect(() => checkCoverSvg(svg), name).not.toThrow()
    }
  })
})

Deno.test(`a cover without a named account skips Claude`, async () => {
  const { deps: d, calls } = deps({ outcomes: { agy: `draws` } })
  await makeCover(`hello`, `A seedling.`, { ...d, account: undefined })
  expect(calls.run.map(([cli]) => cli)).toEqual([`codex`, `agy`, `magick`])
})
