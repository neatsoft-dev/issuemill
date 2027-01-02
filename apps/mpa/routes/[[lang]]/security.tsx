import type { ComponentChildren } from "preact"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { useFormat } from "@spy4x/preact-ui/format"
import { siteEnglishText } from "@ui/newsletter/site-text.ts"
import { InnerPage, innerPageJsonLd } from "../../components/inner-page.tsx"
import { contactPath } from "../../contact-path.ts"
import { SECURITY_VIDEO } from "../../demo-video.ts"
import { innerVideo, videoGraph } from "../../page-video.ts"
import { glossaryPath, type GlossaryTermId } from "../../glossary.ts"
import { stageActions } from "../../config.ts"
import { SITE_NAME, SiteFrame } from "../../site.tsx"
import { useSite } from "../../use-site.tsx"
import { define } from "../../utils.ts"

/** The page's address in the default language. */
export const SECURITY_PATH = `/security`

/** The day the page's content last changed. */
export const SECURITY_UPDATED = `2026-12-27`

/** The day Anthropic's terms below were read; the page shows it next to their links. */
export const TERMS_READ_ON = `2026-12-02`

/** Anthropic's pages the terms section quotes and sums up. */
export const ANTHROPIC_TERMS = {
  legal: `https://code.claude.com/docs/en/legal-and-compliance`,
  consumer: `https://www.anthropic.com/legal/consumer-terms`,
  commercial: `https://www.anthropic.com/legal/commercial-terms`,
} as const

/** The page's title and description in the language of `t`. */
export function securityHead(t: Translator<string>): { title: string; description: string } {
  return {
    title: t.t(`Security.title`, { site: SITE_NAME }),
    description: t.t(`Security.description`),
  }
}

/** The page's head in English, for the page list. */
export const SECURITY_HEAD = securityHead(siteEnglishText())

const LINK = `underline underline-offset-4`

/**
 * `/security`: what an agent run can reach on the reader's server, what limits it, whose logins it
 * uses, what Anthropic's terms say about it, and how to report a hole. Every claim matches the
 * engine's docs (`docs/engine-runs.md`, `docs/engine-queue.md`, `docs/engine-budget.md`,
 * `docs/engine-pause.md`) and the repository's `SECURITY.md`.
 */
export default define.page(function Security({ state }) {
  const { t, language, href, rich } = useSite()
  const { source } = stageActions()
  const format = useFormat().utc()
  const site = { site: SITE_NAME }
  const head = {
    ...securityHead(t),
    jsonLd: innerPageJsonLd({
      origin: state.webAppOrigin,
      language,
      path: SECURITY_PATH,
      ...securityHead(t),
      updated: SECURITY_UPDATED,
      kind: `TechArticle`,
      trail: [{ name: t.t(`Security.crumb`) }],
      video: videoGraph(SECURITY_VIDEO, t.t(`Security.heading`), t),
    }),
  }
  /** A link to a term's entry in the glossary, for the term's first use on the page. */
  const term = (id: GlossaryTermId) => (text: string) => (
    <a href={href(glossaryPath(id))} class={LINK}>{text}</a>
  )
  const outside = (url: string) => (text: string) => (
    <a href={url} class={LINK} rel="noopener">{text}</a>
  )
  const bold = (text: string) => <strong class="font-semibold">{text}</strong>
  const p = (children: ComponentChildren) => <p class="text-pretty">{children}</p>
  const list = (keys: readonly string[]) => (
    <ul class="flex list-disc flex-col gap-2 ps-6">
      {keys.map((key) => <li key={key} class="text-pretty">{t.t(key, site)}</li>)}
    </ul>
  )
  return (
    <SiteFrame state={state} path={SECURITY_PATH} head={head}>
      <InnerPage
        crumb={t.t(`Security.crumb`)}
        title={t.t(`Security.heading`)}
        lead={rich(`Security.lead`, { run: term(`run`), server: term(`server`) }, site)}
        updated={SECURITY_UPDATED}
        from="security"
        contact={{
          title: t.t(`Security.contactTitle`),
          text: t.t(`Security.contactText`),
          action: t.t(`Security.contactAction`),
        }}
        video={innerVideo(SECURITY_VIDEO, t)}
        inShort={[
          t.t(`Security.short1`),
          t.t(`Security.short2`),
          t.t(`Security.short3`),
          t.t(`Security.short4`),
          t.t(`Security.short5`),
        ]}
        sections={[
          {
            id: `where`,
            title: t.t(`Security.whereTitle`),
            children: (
              <>
                {p(rich(`Security.whereText1`, { agent: term(`agent`) }, site))}
                {p(t.t(`Security.whereText2`))}
              </>
            ),
          },
          {
            id: `touch`,
            title: t.t(`Security.touchTitle`),
            children: (
              <>
                {p(rich(`Security.touchText`, {
                  issue: term(`github-issue`),
                  repository: term(`repository`),
                }))}
                <div class="grid gap-6 sm:grid-cols-2" data-e2e="security-touch">
                  <div class="flex flex-col gap-2">
                    <h3 class="font-semibold">{t.t(`Security.canTitle`)}</h3>
                    {list([
                      `Security.can1`,
                      `Security.can2`,
                      `Security.can3`,
                      `Security.can4`,
                      `Security.can5`,
                    ])}
                  </div>
                  <div class="flex flex-col gap-2">
                    <h3 class="font-semibold">{t.t(`Security.cannotTitle`)}</h3>
                    {list([
                      `Security.cannot1`,
                      `Security.cannot2`,
                      `Security.cannot3`,
                    ])}
                  </div>
                </div>
                {p(t.t(`Security.touchAdvice`, site))}
              </>
            ),
          },
          {
            id: `logins`,
            title: t.t(`Security.loginsTitle`),
            children: (
              <>
                {p(
                  rich(`Security.loginsText1`, { subscription: term(`claude-subscription`) }, site),
                )}
                {p(t.t(`Security.loginsText2`, site))}
              </>
            ),
          },
          {
            id: `terms`,
            title: t.t(`Security.termsTitle`),
            children: (
              <>
                {p(rich(`Security.termsText1`, {
                  quote: (text) => <q cite={ANTHROPIC_TERMS.legal} lang="en">{text}</q>,
                }, site))}
                {p(t.t(`Security.termsText2`))}
                {p(t.t(`Security.termsText3`))}
                <p class="text-sm text-muted text-pretty" data-e2e="security-terms-source">
                  {rich(`Security.termsSource`, {
                    legal: outside(ANTHROPIC_TERMS.legal),
                    consumer: outside(ANTHROPIC_TERMS.consumer),
                    commercial: outside(ANTHROPIC_TERMS.commercial),
                  }, { date: format.date(TERMS_READ_ON) })}
                </p>
              </>
            ),
          },
          {
            id: `stop`,
            title: t.t(`Security.stopTitle`),
            children: (
              <ul class="flex flex-col gap-3">
                <li class="text-pretty">{rich(`Security.stopDeadline`, { b: bold })}</li>
                <li class="text-pretty">{rich(`Security.stopSpend`, { b: bold })}</li>
                <li class="text-pretty">
                  {rich(`Security.stopLimit`, { b: bold, limit: term(`daily-limit`) })}
                </li>
                <li class="text-pretty">{rich(`Security.stopPause`, { b: bold }, site)}</li>
                <li class="text-pretty">{rich(`Security.stopNow`, { b: bold })}</li>
              </ul>
            ),
          },
          {
            id: `review`,
            title: t.t(`Security.reviewTitle`),
            children: (
              <>
                {p(rich(`Security.reviewText1`, {
                  reviewer: term(`reviewer-agent`),
                  merge: term(`merge`),
                  pr: term(`pull-request`),
                  ci: term(`ci`),
                }, site))}
                {p(t.t(`Security.reviewText2`, site))}
                {p(t.t(`Security.reviewText3`))}
              </>
            ),
          },
          {
            id: `report`,
            title: t.t(`Security.reportTitle`),
            children: (
              <>
                {p(t.t(`Security.reportText1`))}
                {p(rich(`Security.reportText2`, {
                  github: (text) =>
                    source ? <a href={`${source}/security`} class={LINK}>{text}</a> : text,
                  contact: (text) => (
                    <a
                      href={href(contactPath())}
                      class={LINK}
                      data-umami-event="contact"
                      data-umami-event-from="security-report"
                    >
                      {text}
                    </a>
                  ),
                }))}
                {p(t.t(`Security.reportText3`))}
              </>
            ),
          },
        ]}
        readNext={[
          { label: t.t(`Security.readHow`, site), path: `/how-it-works` },
          { label: t.t(`Security.readDevelopers`), path: `/developers` },
        ]}
      />
    </SiteFrame>
  )
})
