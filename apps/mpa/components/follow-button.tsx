import type { JSX } from "preact"
import { Button } from "@spy4x/preact-ui/button"
import { BLOG_PATH } from "../blog.ts"
import { useSite } from "../use-site.tsx"
import type { State } from "../utils.ts"

/**
 * The one way to follow the product while nothing is open: the newsletter while the API takes
 * subscriptions, else the blog while it has a post, else nothing. Never a sign-up or a trial.
 * `from` names the page in the click's Umami event.
 */
export function FollowButton(
  { state, from }: { state: Pick<State, "newsletter" | "blog">; from: string },
): JSX.Element | null {
  const { t, href } = useSite()
  const follow = state.newsletter
    ? { to: `/subscribe`, label: t.t(`PricingNext.newsletter`), event: `newsletter` }
    : state.blog
    ? { to: BLOG_PATH, label: t.t(`PricingNext.blog`), event: `blog` }
    : undefined
  if (!follow) return null
  return (
    <div>
      <Button
        href={href(follow.to)}
        data-e2e={`${from}-follow`}
        data-umami-event={follow.event}
        data-umami-event-from={from}
      >
        {follow.label}
      </Button>
    </div>
  )
}
