import type { Translator } from "@spy4x/platform/universal/i18n"
import { SITE_NAME } from "./brand.ts"
import type { InnerVideo, InnerVideoGraph } from "./components/inner-page.tsx"

/**
 * A translated page's video, as `demo-video.ts` describes it: its files from the site's root, its
 * size, length and upload date, and its title and transcript as `site` catalog keys.
 */
export interface PageVideoFiles {
  webm: string
  mp4: string
  poster: string
  /** The poster 640 px wide, which a narrow screen loads instead. */
  posterSmall?: string
  width: number
  height: number
  seconds: number
  uploadDate: string
  title: string
  transcript: readonly string[]
}

/**
 * How wide an inner page draws its video: its column, 48rem once the screen fits it and its 1.5rem
 * margins, else the screen less its margins (1rem on a phone, the larger guess).
 */
const POSTER_SIZES = `(min-width: 51rem) 48rem, calc(100vw - 2rem)`

/** The page's player and transcript in the language of `t`. */
export function innerVideo(video: PageVideoFiles, t: Translator<string>): InnerVideo {
  const values = { site: SITE_NAME }
  return {
    title: t.t(video.title, values),
    poster: {
      src: video.poster,
      width: video.width,
      height: video.height,
      ...video.posterSmall && {
        srcset: `${video.posterSmall} 640w, ${video.poster} ${video.width}w`,
        sizes: POSTER_SIZES,
      },
    },
    sources: [
      { src: video.webm, type: `video/webm; codecs="vp9, opus"` },
      { src: video.mp4, type: `video/mp4` },
    ],
    transcript: video.transcript.map((key) => t.t(key, values)),
  }
}

/** The page's video for `innerPageJsonLd`, named `name`, with its transcript in the language of `t`. */
export function videoGraph(
  video: PageVideoFiles,
  name: string,
  t: Translator<string>,
): InnerVideoGraph {
  return {
    name,
    poster: video.poster,
    mp4: video.mp4,
    uploadDate: video.uploadDate,
    seconds: video.seconds,
    width: video.width,
    height: video.height,
    transcript: innerVideo(video, t).transcript,
  }
}
