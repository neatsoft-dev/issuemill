/**
 * Makes the cover of one of the blog's posts: `deno task blog:cover [--account <name>] <slug> <scene>`. It asks the
 * Codex CLI (`codex`) to hand-write one SVG in the house style below plus the scene, checks it with
 * {@link checkCoverSvg} and writes `<slug>.svg` (viewBox 1600×900) beside this file, then the
 * link-preview card `../og/<slug>.jpg` (1200×630, cropped from the middle). When Codex
 * cannot run, `claude-as <name>` (when named) and then `agy` are asked instead ({@link PROVIDERS}); one of them must be
 * installed and signed in. How to use it and the alt text of every cover: README.md.
 */
import { fromFileUrl, join } from "@std/path"
import type { FileSystemPort, RunCommandResult } from "@spy4x/platform/server"
import { claudeCommand } from "@domain/engine"
import { processArgs, processEnv, runCommand, runtimeFileSystem } from "@spy4x/platform/server"

/** What every cover looks like, so the set reads as one. The scene is added after it. */
export const HOUSE_STYLE = [
  `An editorial illustration for the blog of a tool that runs AI coding agents unattended.`,
  `Style: flat vector shapes in a gentle isometric perspective, clean geometric forms, subtle`,
  `soft shadows, no feTurbulence grain, generous empty space, modern and calm with a light visual`,
  `joke, like the cover art of a premium technology magazine. One clear subject, slightly right`,
  `of centre, in a wide 16:9 framing, with nothing important near the top or bottom edge.`,
  `The agents, when the scene has them, are small friendly faceless robots of simple shapes.`,
  `Palette: one accent hue, deep teal (#1F5F66), with its lighter aqua tints, on a calm muted`,
  `blue-grey background, plus warm neutral greys and charcoal. No other saturated colour.`,
  `Never: text, letters, numbers, words, labels, signs, logos, brand marks, code, screenshots,`,
  `user-interface mockups, real people, faces, photorealism.`,
].join(` `)

/** The full prompt for one cover: the house style, then the post's scene. */
export function coverPrompt(scene: string): string {
  return `${HOUSE_STYLE}\n\nScene: ${scene.trim()}`
}

/** What the drawing CLI is told: hand-write the prompt as one SVG and save it at `path`. */
export function coverRequest(scene: string, path: string): string {
  return [
    `Hand-write one SVG illustration as code. Do not use any image generation tool, do not`,
    `download anything, and do not embed raster images. Requirements: a single self-contained SVG`,
    `file, viewBox="0 0 1600 900" with width="1600" height="900", no <text> elements, no external`,
    `references, under 80 KB, valid XML. Gradients, clip paths and light filters are fine. Make it`,
    `as polished and detailed as you can. The illustration brief: ${coverPrompt(scene)}`,
    `Save the file at exactly this path: ${path}. Do nothing else.`,
  ].join(` `)
}

/** The largest cover, in bytes. */
const MAX_BYTES = 80 * 1024

/**
 * What a cover must not hold, with the rule's name. The site serves covers from its own origin, so
 * an SVG opened at its address could run script: anything that runs code, loads another file or
 * draws text is refused. An element may carry a namespace prefix (`<h:script>`).
 */
const FORBIDDEN: [RegExp, string][] = [
  [/<([\w.-]+:)?script/i, `no <script`],
  [/[\s"'/:]on[a-z]+\s*=/i, `no on… event attribute`],
  [/<([\w.-]+:)?foreignObject/i, `no <foreignObject`],
  [/<([\w.-]+:)?image/i, `no <image`],
  [/<([\w.-]+:)?text/i, `no <text`],
  [/javascript:/i, `no javascript:`],
  [/href\s*=(?!\s*["']?#)/i, `no href that does not start with #`],
  [/url\((?!\s*["']?#)/i, `no url( that does not point to #…`],
  [/@import/i, `no @import`],
  [/<([\w.-]+:)?meta\b/i, `no <meta`],
  [
    /xmlns(:[\w.-]+)?\s*=\s*(?!["']http:\/\/www\.w3\.org\/(2000\/svg|1999\/xlink)["'])/i,
    `no xmlns but the SVG and xlink namespaces`,
  ],
  [/&#/, `no &# character reference`],
  [/\\/, `no backslash escape`],
]

/**
 * Throws a {@link CoverError} naming the first rule `svg` breaks: it starts (after an optional XML
 * declaration) with `<svg`, has `viewBox="0 0 1600 900"`, is under 80 KB and holds nothing of
 * {@link FORBIDDEN}. A deny-list, not a parser: a draft that hides a rule from it is refused at
 * review, and the covers route's Content-Security-Policy blocks script as a second lock.
 */
export function checkCoverSvg(svg: string): void {
  const broken = (rule: string) => new CoverError(`The SVG breaks a rule: ${rule}`)
  if (!/^\s*(<\?xml[^>]*\?>\s*)?<svg[\s/>]/.test(svg)) throw broken(`starts with <svg`)
  if (!svg.includes(`viewBox="0 0 1600 900"`)) throw broken(`viewBox="0 0 1600 900"`)
  if (new TextEncoder().encode(svg).length >= MAX_BYTES) throw broken(`under 80 KB`)
  for (const [pattern, rule] of FORBIDDEN) if (pattern.test(svg)) throw broken(rule)
}

/** What a run needs from the outside world, so a test can stand in for each part. */
export interface CoverDeps {
  account?: string
  fs: FileSystemPort
  run: (command: readonly string[]) => Promise<RunCommandResult>
  /** The folder the covers are written to. */
  dir: string
}

/** Thrown for a run that cannot make a cover: bad input, no CLI that drew one, or a bad SVG. */
export class CoverError extends Error {}

/**
 * The CLIs that may draw a cover, in the order they are tried, each with the command that sends
 * it the request: Codex first, whose covers the owner liked best, then Claude on Opus and Gemini
 * through Antigravity when Codex cannot run.
 */
const PROVIDERS: [string, (request: string) => string[]][] = [
  [
    `codex`,
    (request) => [`codex`, `exec`, `-s`, `workspace-write`, `--skip-git-repo-check`, request],
  ],
  [`claude`, (request) => [
    `-p`,
    request,
    `--model`,
    `opus`,
    `--dangerously-skip-permissions`,
  ]],
  [`agy`, (request) => [
    `agy`,
    `-p`,
    request,
    `--model`,
    `Gemini 4 Neon (Medium)`,
    `--dangerously-skip-permissions`,
  ]],
]

/**
 * Draws the cover of `slug` from `scene` and writes `<slug>.svg` into `deps.dir`; answers its
 * path and the CLI that drew it. The CLI writes a draft, `.<slug>.draft.svg`, in the same folder,
 * removed before each CLI runs and at the end. A CLI that is missing, fails or saves no draft hands over to the next of
 * {@link PROVIDERS}; a draft that breaks a rule of {@link checkCoverSvg} ends the run. An accepted
 * SVG then gets its card `../og/<slug>.jpg` from `magick`, whose failure is a {@link CoverError}.
 */
export async function makeCover(
  slug: string,
  scene: string,
  deps: CoverDeps,
): Promise<{ file: string; provider: string }> {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) {
    throw new CoverError(`The slug must be lowercase words joined by hyphens: ${slug}`)
  }
  if (!scene.trim()) throw new CoverError(`Describe the scene after the slug.`)

  const draft = `${deps.dir}/.${slug}.draft.svg`
  const file = `${deps.dir}/${slug}.svg`
  const request = coverRequest(scene, draft)
  const failures: string[] = []
  try {
    for (const [provider, command] of PROVIDERS) {
      if (provider === `claude` && !deps.account) continue
      await deps.fs.remove(draft)
      const prefix = provider === `claude` ? claudeCommand(deps.account) : []
      const result = await deps.run([...prefix, ...command(request)])
      if (!result.success) {
        failures.push(`${provider} failed: ${result.stderr || result.stdout}`)
        continue
      }
      const svg = await deps.fs.readText(draft)
      if (svg === null) {
        failures.push(`${provider} saved no SVG: ${result.stdout}`)
        continue
      }
      checkCoverSvg(svg)
      await deps.fs.rename(draft, file)
      // The link-preview card: fill 1200×630, crop the overflow from the middle, drop metadata.
      const card = join(deps.dir, `../og/${slug}.jpg`)
      const magick = await deps.run([
        `magick`,
        file,
        `-resize`,
        `1200x630^`,
        `-gravity`,
        `center`,
        `-extent`,
        `1200x630`,
        `-strip`,
        `-quality`,
        `80`,
        card,
      ])
      if (!magick.success) throw new CoverError(`magick failed for ${card}: ${magick.stderr}`)
      return { file, provider }
    }
  } finally {
    await deps.fs.remove(draft)
  }
  throw new CoverError(`No CLI drew the cover:\n${failures.join(`\n`)}`)
}

// `import.meta.main` is set on Deno, Bun and Node 24; this library's types leave it out.
if ((import.meta as ImportMeta & { main?: boolean }).main) {
  const args = processArgs()
  const named = args[0] === `--account`
  const account = named ? args[1] : undefined
  if (named) claudeCommand(account)
  const [slug = ``, ...scene] = args.slice(named ? 2 : 0)
  const dir = fromFileUrl(new URL(`.`, import.meta.url)).replace(/\/$/, ``)
  const { file, provider } = await makeCover(slug, scene.join(` `), {
    account,
    fs: runtimeFileSystem,
    // Codex may write only in its working directory, the covers folder; a cover takes 3–5 minutes.
    // Each CLI tried gets its own ten minutes.
    run: (command) =>
      runCommand(command, {
        cwd: dir,
        ...(command[0] === `claude-as`
          ? {
            clearEnv: true,
            env: {
              HOME: processEnv.get(`HOME`) ?? ``,
              PATH: processEnv.get(`PATH`) ?? `/usr/bin:/bin`,
            },
          }
          : {}),
        signal: AbortSignal.timeout(600_000),
      }),
    dir,
  })
  console.log(`${file} (drawn by ${provider})`)
}
