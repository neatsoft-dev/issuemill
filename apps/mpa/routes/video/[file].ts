import { HttpError } from "@spy4x/preact-server"
import {
  DEMO_VIDEO,
  DIGEST_VIDEO,
  HOW_IT_WORKS_VIDEO,
  LIMITS_VIDEO,
  NEEDS_YOU_VIDEO,
  QUEUE_VIDEO,
  REVIEWER_VIDEO,
  SECURITY_VIDEO,
} from "../../demo-video.ts"
import { FEATURE_LOOPS } from "../../feature-loops.ts"
import { define } from "../../utils.ts"
import { videoFiles, type VideoFolder } from "../../video-files.ts"

/**
 * A folder of screen demos at the repository root (`demo-video.ts`): `media/demo/` holds the home
 * page's video and its poster, `media/how-it-works/` the `/how-it-works` page's, and
 * `media/<slug>/` each topic page's (`/how-it-works/<slug>`), and `media/security/` the
 * `/security` page's. Their one copy stays there (`.dockerignore` lets in only the files listed in
 * {@link VIDEO_FILES}). Paths are seen from where this module runs: the source (`routes/video/`), or
 * the build, which bundles it into `dist/server/assets/`.
 */
const media = (name: string): VideoFolder => ({
  name: `media/${name}/`,
  paths: [`../../../../media/${name}/`, `../../../../../media/${name}/`],
})
const DEMO = media(`demo`)
const HOW_IT_WORKS = media(`how-it-works`)
const REVIEWER = media(`reviewer`)
const NEEDS_YOU = media(`needs-you`)
const LIMITS = media(`limits`)
const SECURITY = media(`security`)
const DIGEST = media(`digest`)
const QUEUE = media(`queue`)

/** `media/video/` in this app: the feature loops and their posters (`feature-loops.ts`). */
const LOOPS: VideoFolder = {
  name: `apps/mpa/media/video/`,
  paths: [`../../media/video/`, `../../../media/video/`],
}

/** Every file this route serves, by name, and its folder. */
const ENTRIES: (readonly [string, VideoFolder])[] = [
  ...([
    [DEMO_VIDEO, DEMO],
    [HOW_IT_WORKS_VIDEO, HOW_IT_WORKS],
    [REVIEWER_VIDEO, REVIEWER],
    [NEEDS_YOU_VIDEO, NEEDS_YOU],
    [LIMITS_VIDEO, LIMITS],
    [SECURITY_VIDEO, SECURITY],
    [DIGEST_VIDEO, DIGEST],
    [QUEUE_VIDEO, QUEUE],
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
export const VIDEO_FILES: Readonly<Record<string, VideoFolder>> = Object.fromEntries(ENTRIES)

const serve = videoFiles(VIDEO_FILES, import.meta.url)

/**
 * The website's videos and their posters. The server's static files (`@spy4x/preact-server`) ignore `Range`, and
 * Safari plays a video only from a server that answers byte ranges with 206; `serveFile` does, with
 * `ETag` and `If-None-Match`.
 */
export const handler = define.handlers({
  async GET(ctx) {
    const response = await serve(ctx.req, ctx.params.file)
    if (!response) throw new HttpError(404)
    return response
  },
})
