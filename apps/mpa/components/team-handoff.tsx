import type { JSX } from "preact"
import { Button } from "@spy4x/preact-ui/button"
import { IconExternalLink } from "@spy4x/preact-icons"
import { HIRE_PAGE_URL } from "../hire.ts"
import { useSite } from "../use-site.tsx"
import { Band } from "./band.tsx"

/**
 * The band for team leads who want Ringmaster's way of working on their own repositories, set up
 * by Anton: it sends them to his contact page on antonshubin.com. `from` names the page in the
 * click's Umami event.
 */
export function TeamHandoff({ from = `home` }: { from?: string }): JSX.Element {
  const { t } = useSite()
  return (
    <Band tone="accent" labelledBy="team-title">
      <div class="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
        <div class="flex max-w-3xl flex-col gap-3">
          <h2 id="team-title" class="text-2xl font-semibold tracking-tight text-balance">
            {t.t(`TeamHandoff.title`)}
          </h2>
          <p class="text-muted text-pretty">{t.t(`TeamHandoff.text`)}</p>
        </div>
        <Button
          href={HIRE_PAGE_URL}
          variant="secondary"
          size="lg"
          class="shrink-0"
          data-e2e="home-team"
          data-umami-event="hire-me"
          data-umami-event-from={from}
        >
          {t.t(`TeamHandoff.cta`)} <IconExternalLink class="size-5" aria-hidden="true" />
          <span class="sr-only">{t.t(`SiteNav.hireHint`)}</span>
        </Button>
      </div>
    </Band>
  )
}
