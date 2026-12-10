import { HttpError } from "@spy4x/preact-server"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { serveFile } from "@spy4x/server/static"
import { fromFileUrl } from "@std/path"
import {
  DEMO_VIDEO,
  DIGEST_VIDEO,
  HOW_IT_WORKS_VIDEO,
  LIMITS_VIDEO,
  NEEDS_YOU_VIDEO,
  REVIEWER_VIDEO,
  SECURITY_VIDEO,
} from "../../demo-video.ts"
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
 * A folder of screen demos at the repository root (`demo-video.ts`): `media/demo/` holds the home
 * page's video and its poster, `media/how-it-works/` the `/how-it-works` page's, and
 * `media/reviewer/`, `media/needs-you/`, `media/limits/` and `media/digest/` the topic pages
 * `/how-it-works/reviewer`, `/how-it-works/needs-you`, `/how-it-works/limits` and
 * `/how-it-works/digest`, and `media/security/` the `/security` page's. Their one copy stays
 * there (`.dockerignore` lets in only the files listed in {@link VIDEO_FILES}).
 */
const media = (name: string) =>
  folder([`../../../../media/${name}/`, `../../../../../media/${name}/`], `media/${name}/`)
const DEMO = await media(`demo`)
const HOW_IT_WORKS = await media(`how-it-works`)
const REVIEWER = await media(`reviewer`)
const NEEDS_YOU = await media(`needs-you`)
const LIMITS = await media(`limits`)
const SECURITY = await media(`security`)
const DIGEST = await media(`digest`)

/** `media/video/` in this app: the feature loops and their posters (`feature-loops.ts`). */
const LOOPS = await folder([`../../media/video/`, `../../../media/video/`], `media/video/`)

/** Every file this route serves, by name, and its folder. */
const ENTRIES: (readonly [string, URL])[] = [
  ...([
    [DEMO_VIDEO, DEMO],
    [HOW_IT_WORKS_VIDEO, HOW_IT_WORKS],
    [REVIEWER_VIDEO, REVIEWER],
    [NEEDS_YOU_VIDEO, NEEDS_YOU],
    [LIMITS_VIDEO, LIMITS],
    [SECURITY_VIDEO, SECURITY],
    [DIGEST_VIDEO, DIGEST],
  ] as const).flatMap(([video, dir]) =>
    [video.webm, video.mp4, video.poster, ...(`posterSmall` in video ? [video.posterSmall] : [])]
      .map((path) => [path.slice(`/video/`.length), dir] as const)
  ),
  ...FEATURE_LOOPS.flatMap((loop) =>
    [loop.webm, loop.mp4, loop.poster].map((path) => [path.slice(`/video/`.length), LOOPS] as const)
  ),
]
const duplicate = ENTRIES.map(([name]) => name).find((name, i, names) => names.indexOf(name) !== i)
// Two videos with one file name would serve only the later one's file under both.
if (duplicate) throw new Error(`two videos serve /video/${duplicate}`)

/** The files this route serves, by name, and their folder; any other name is a 404. */
export const VIDEO_FILES: Readonly<Record<string, URL>> = Object.fromEntries(ENTRIES)

/**
 * A week in caches, then a check against the file's ETag, so a re-recorded video reaches visitors
 * within days without a new name.
 */
const CACHE_CONTROL = `public, max-age=604800, must-revalidate`

/**
 * The website's videos and their posters. The server's static files (`@spy4x/preact-server`) ignore `Range`, and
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
