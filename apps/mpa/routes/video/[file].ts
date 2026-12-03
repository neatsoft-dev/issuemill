import { HttpError } from "@spy4x/preact-server"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { serveFile } from "@spy4x/server/static"
import { fromFileUrl } from "@std/path"
import { FEATURE_LOOPS } from "../../feature-loops.ts"
import { define } from "../../utils.ts"

/**
 * The first of `paths` that exists, seen from where this module runs: the source
 * (`routes/video/`), or the build, which bundles it into `dist/server/assets/`.
 */
async function folder(paths: readonly string[], name: string): Promise<URL> {
  for (const path of paths) {
    const url = new URL(path, import.meta.url)
    if (await runtimeFileSystem.exists(fromFileUrl(url))) return url
  }
  throw new Error(`${name} is missing`)
}

/**
 * `media/demo/` at the repository root: Ringmaster's demo video, which the home page plays, and
 * its poster (`demo-video.ts`). Their one copy stays there (`.dockerignore` lets in only these
 * three files).
 */
const DEMO = await folder([`../../../../media/demo/`, `../../../../../media/demo/`], `media/demo/`)

/** `media/video/` in this app: the feature loops and their posters (`feature-loops.ts`). */
const LOOPS = await folder([`../../media/video/`, `../../../media/video/`], `media/video/`)

/** The files this route serves, by name, and their folder; any other name is a 404. */
export const VIDEO_FILES: Readonly<Record<string, URL>> = Object.fromEntries([
  ...[`demo.webm`, `demo.mp4`, `poster.webp`].map((name) => [name, DEMO]),
  ...FEATURE_LOOPS.flatMap((loop) =>
    [loop.webm, loop.mp4, loop.poster].map((path) => [path.slice(`/video/`.length), LOOPS])
  ),
])

/**
 * A week in caches, then a check against the file's ETag, so a re-recorded video reaches visitors
 * within days without a new name.
 */
const CACHE_CONTROL = `public, max-age=604800, must-revalidate`

/**
 * The website's videos and the demo's poster. The server's static files (`@spy4x/preact-server`) ignore `Range`, and
 * Safari plays a video only from a server that answers byte ranges with 206; `serveFile` does, with
 * `ETag` and `If-None-Match`.
 */
export const handler = define.handlers({
  async GET(ctx) {
    const name = ctx.params.file
    const dir = Object.hasOwn(VIDEO_FILES, name) ? VIDEO_FILES[name] : undefined
    if (!dir) throw new HttpError(404)
    const path = fromFileUrl(new URL(name, dir))
    const response = await serveFile(ctx.req, path, { cacheControl: CACHE_CONTROL })
    if (!response) throw new HttpError(404)
    return response
  },
})
