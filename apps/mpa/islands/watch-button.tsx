import type { JSX } from "preact"
import { Button } from "@spy4x/preact-ui/button"

/** The id of the home page's demo `<video>`, the target of the "Watch how it works" link. */
export const WATCH_ID = `watch`

/**
 * The hero's "Watch how it works": a plain link to the video without JavaScript. Awake, a press
 * still follows the link, so the page scrolls to the video, and it also moves focus to the player
 * and starts it. The press is the gesture a browser needs before a video may play with sound.
 */
export default function WatchButton({ label }: { label: string }): JSX.Element {
  return (
    <Button
      href={`#${WATCH_ID}`}
      variant="secondary"
      size="lg"
      data-e2e="home-watch"
      data-umami-event="demo-play"
      onClick={() => {
        const video = document.querySelector(`#${WATCH_ID} video`)
        if (!(video instanceof HTMLVideoElement)) return
        video.play().catch(() => {})
        // After the jump: the browser's move to the link's target would take focus back.
        setTimeout(() => video.focus({ preventScroll: true }))
      }}
    >
      {label}
    </Button>
  )
}
