import type { ComponentChildren } from "preact"
import type { Language } from "@domain/identity"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { IconGitHub } from "@spy4x/preact-icons"
import { Button } from "@spy4x/preact-ui/button"
import { useFormat } from "@spy4x/preact-ui/format"
import { siteEnglishText } from "@ui/newsletter/site-text.ts"
import { REPOSITORY_URL } from "../../brand.ts"
import { InnerPage, innerPageJsonLd } from "../../components/inner-page.tsx"
import { stageActions } from "../../config.ts"
import CopyBlock from "../../islands/copy-block.tsx"
import { websiteNumber } from "../../numbers.ts"
import { NewsletterForm, SITE_NAME, SiteFrame } from "../../site.tsx"
import { code, useSite } from "../../use-site.tsx"
import { define } from "../../utils.ts"

/** The page's path in the default language. */
export const DEVELOPERS_PATH = `/developers`

/** The clone command shown in the hero when the repository is public. */
export const CLONE_COMMAND = `git clone ${REPOSITORY_URL}.git ~/issuemill`

/** The day the page's content last changed. */
export const DEVELOPERS_UPDATED = `2027-01-01`

/**
 * The properties every run's systemd unit gets, as `libs/server/engine-runs/systemd-runner.ts`
 * sets them, with a lead run's deadline from `libs/server/engine-queue/starter.ts`;
 * `RuntimeMaxSec` is that deadline plus the runner's backstop.
 * `developers.test.tsx` checks each value against those constants.
 */
export const UNIT_PROPERTIES = [
  { property: `RuntimeMaxSec=97200`, key: `Dev.unitDeadline` },
  { property: `KillMode=control-group`, key: `Dev.unitKill` },
  { property: `MemoryMax=8G`, key: `Dev.unitMemory` },
  { property: `TasksMax=4000`, key: `Dev.unitTasks` },
] as const

/** The MCP server's tools, as `docs/mcp.md` lists them. */
const MCP_TOOLS = [
  { tool: `list_runs`, key: `Dev.mcpListRuns` },
  { tool: `get_run`, key: `Dev.mcpGetRun` },
  { tool: `queue`, key: `Dev.mcpQueue` },
  { tool: `needs_me`, key: `Dev.mcpNeedsMe` },
  { tool: `spend`, key: `Dev.mcpSpend` },
] as const

/** The page's title and description in the language of `t`. */
export function developersHead(t: Translator<string>): { title: string; description: string } {
  return {
    title: t.t(`Dev.title`, { site: SITE_NAME }),
    description: t.t(`Dev.description`),
  }
}

/** The page's head in English, for the page list. */
export const DEVELOPERS_HEAD = developersHead(siteEnglishText())

/** The page's structured data: a `TechArticle` by the author, and its trail. */
function developersJsonLd(t: Translator<string>, origin: string, language: Language): unknown[] {
  return innerPageJsonLd({
    origin,
    language,
    path: DEVELOPERS_PATH,
    ...developersHead(t),
    title: t.t(`Dev.heading`),
    updated: DEVELOPERS_UPDATED,
    trail: [{ name: t.t(`Dev.crumb`) }],
    kind: `TechArticle`,
  })
}

const LIST = `flex list-disc flex-col gap-2 ps-6`

/** A paragraph of a section. */
function P({ children }: { children: ComponentChildren }) {
  return <p class="text-pretty">{children}</p>
}

/**
 * `/developers`: the technical deep dive a developer reads before trusting the software. How the
 * queue picks, the run and its systemd unit, the reviewer and merge on green, the limits, the real
 * numbers (when `numbers.json` has them), the MCP server, the stack, the install guide and
 * the email list. The only page with the list's form; it hides the footer's then.
 */
export default define.page(function Developers({ state }) {
  const { t, language, href, rich } = useSite()
  const format = useFormat().utc()
  const count = new Intl.NumberFormat(language)
  const head = {
    ...developersHead(t),
    jsonLd: developersJsonLd(t, state.webAppOrigin, language),
  }
  const site = { site: SITE_NAME }
  const runs = websiteNumber((n) => n.runs?.total)
  const projects = websiteNumber((n) => n.projects)
  const merged = websiteNumber((n) => n.mergedPrs?.total)
  const numbers = runs && projects && merged
    ? [{
      id: `numbers`,
      title: t.t(`Dev.numbersTitle`),
      children: (
        <P>
          {t.t(`Dev.numbersText`, {
            ...site,
            from: format.date(runs.from),
            to: format.date(runs.to),
            runs: count.format(runs.value),
            projects: count.format(projects.value),
            merged: count.format(merged.value),
          })}
        </P>
      ),
    }]
    : []
  const ticket = state.formTicket
  const { source, install, subscribe } = stageActions()
  const link = (to?: string) => (text: ComponentChildren) =>
    to ? <a href={to} class="underline underline-offset-4">{text}</a> : text
  const guide = link(install && href(install))
  return (
    <SiteFrame
      state={state}
      path={DEVELOPERS_PATH}
      head={head}
      footerNewsletter={!ticket}
    >
      <InnerPage
        crumb={t.t(`Dev.crumb`)}
        title={t.t(`Dev.heading`)}
        lead={t.t(`Dev.lead`, site)}
        updated={DEVELOPERS_UPDATED}
        note={source && install
          ? undefined
          : rich(`Dev.note`, { source: link(source), install: guide })}
        hero={source && install
          ? (
            <div class="flex flex-col gap-4" data-e2e="developers-hero-actions">
              <div class="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
                <Button
                  href={href(install)}
                  size="lg"
                  class="w-full sm:w-auto"
                  data-e2e="developers-install-cta"
                >
                  {t.t(`Dev.installAction`)}
                </Button>
                <Button
                  href={source}
                  variant="secondary"
                  size="lg"
                  class="w-full sm:w-auto"
                  data-e2e="developers-source-cta"
                >
                  <IconGitHub class="size-5 shrink-0" aria-hidden="true" />
                  {t.t(`Dev.sourceAction`)}
                </Button>
              </div>
              <div data-e2e="developers-clone">
                <CopyBlock
                  text={CLONE_COMMAND}
                  singleLine
                  textLabel={t.t(`CopyBlock.textLabel`)}
                  copyLabel={t.t(`CopyBlock.copyLabel`)}
                  copiedLabel={t.t(`CopyButton.copiedLabel`)}
                  failedLabel={t.t(`CopyButton.failedLabel`)}
                />
              </div>
            </div>
          )
          : undefined}
        contact={source && install
          ? {
            title: t.t(`Dev.closeTitle`),
            text: t.t(`Dev.closeText`),
            action: t.t(`Dev.installAction`),
            href: install,
          }
          : undefined}
        from="developers"
        inShort={[
          t.t(`Dev.short1`),
          t.t(`Dev.short2`),
          t.t(`Dev.short3`),
          t.t(`Dev.short4`),
          t.t(`Dev.short5`),
        ]}
        sections={[
          {
            id: `queue`,
            title: t.t(`Dev.queueTitle`),
            children: (
              <>
                <P>{rich(`Dev.queueOrder`, { code })}</P>
                <P>{t.t(`Dev.queuePlan`)}</P>
                <P>{t.t(`Dev.queueBlocked`)}</P>
                <P>{t.t(`Dev.queueProjects`)}</P>
              </>
            ),
          },
          {
            id: `runs`,
            title: t.t(`Dev.runsTitle`),
            children: (
              <>
                <P>{t.t(`Dev.runsLead`)}</P>
                <P>{t.t(`Dev.runsOne`)}</P>
                <P>{t.t(`Dev.runsPark`)}</P>
                <P>{rich(`Dev.runsSweep`, { code })}</P>
              </>
            ),
          },
          {
            id: `unit`,
            title: t.t(`Dev.unitTitle`),
            children: (
              <>
                <P>{rich(`Dev.unitLead`, { code })}</P>
                <dl class="flex flex-col gap-4" data-e2e="developers-unit">
                  {UNIT_PROPERTIES.map(({ property, key }) => (
                    <div key={property} class="flex flex-col gap-1">
                      <dt class="font-semibold">{code(property)}</dt>
                      <dd class="text-pretty">{t.t(key)}</dd>
                    </div>
                  ))}
                </dl>
                <P>{t.t(`Dev.unitEnv`)}</P>
              </>
            ),
          },
          {
            id: `review`,
            title: t.t(`Dev.reviewTitle`),
            children: (
              <>
                <P>{t.t(`Dev.reviewAgent`)}</P>
                <P>{t.t(`Dev.reviewHead`, site)}</P>
                <P>{t.t(`Dev.reviewCi`)}</P>
                <P>{t.t(`Dev.reviewMain`)}</P>
              </>
            ),
          },
          {
            id: `limits`,
            title: t.t(`Dev.limitsTitle`),
            children: (
              <>
                <P>{t.t(`Dev.limitsDaily`)}</P>
                <P>{t.t(`Dev.limitsSpend`)}</P>
                <P>{t.t(`Dev.limitsPace`)}</P>
              </>
            ),
          },
          ...numbers,
          {
            id: `mcp`,
            title: t.t(`Dev.mcpTitle`),
            children: (
              <>
                <P>{t.t(`Dev.mcpLead`)}</P>
                <ul class={LIST}>
                  {MCP_TOOLS.map(({ tool, key }) => (
                    <li key={tool}>
                      {code(tool)}: {t.t(key)}
                    </li>
                  ))}
                </ul>
              </>
            ),
          },
          {
            id: `stack`,
            title: t.t(`Dev.stackTitle`),
            children: (
              <>
                <P>{t.t(`Dev.stackText`, site)}</P>
                <P>{t.t(`Dev.stackLicence`)}</P>
                <P>{rich(`Dev.stackNeeds`, { code })}</P>
              </>
            ),
          },
          {
            id: `install`,
            title: t.t(`Dev.installTitle`),
            children: (
              <div class="flex flex-col gap-4" data-e2e="developers-install">
                <P>{rich(`Dev.installText`, { install: guide })}</P>
                {ticket && (
                  <>
                    <P>{t.t(`Dev.installNews`, site)}</P>
                    <NewsletterForm id="developers" ticket={ticket} submit={t.t(subscribe)} />
                  </>
                )}
              </div>
            ),
          },
        ]}
        readNext={[
          { label: t.t(`Dev.readHow`), path: `/how-it-works` },
          { label: t.t(`Dev.readSecurity`), path: `/security` },
        ]}
      />
    </SiteFrame>
  )
})
