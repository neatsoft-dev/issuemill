// The parts the comparison pages share: the sourced facts, drawn as cards that each name the page
// the fact was read on and the day, and the glossary links of their wording.
import type { ComponentChildren, JSX } from "preact"
import { useFormat } from "@spy4x/preact-ui/format"
import type { CompareFact } from "../compare-data.ts"
import { glossaryPath, type GlossaryTermId } from "../glossary.ts"
import { serviceValues } from "../services.ts"
import { SITE_NAME } from "../site.tsx"
import { useSite } from "../use-site.tsx"
import { useWebsiteNumbers } from "../use-website-values.ts"

/** Each tag the comparison wording uses, and the glossary term its first use links to. */
const TERMS: Readonly<Record<string, GlossaryTermId>> = {
  agent: `agent`,
  agpl: `agpl`,
  ci: `ci`,
  issue: `github-issue`,
  limit: `daily-limit`,
  parked: `parked-run`,
  pr: `pull-request`,
  repo: `repository`,
  reviewer: `reviewer-agent`,
  run: `run`,
  selfhosted: `self-hosted`,
  server: `server`,
  sub: `claude-subscription`,
}

/**
 * The text of `key` with {site}, the prices and the run numbers filled in and each tagged term
 * linked to its glossary entry, for a reader who does not know the word.
 */
export function useCompareText(): (key: string) => JSX.Element {
  const { href, rich } = useSite()
  const values = { ...serviceValues(useFormat(), useWebsiteNumbers()), site: SITE_NAME }
  const tags = Object.fromEntries(
    Object.entries(TERMS).map(([tag, id]) => [
      tag,
      (text: string): ComponentChildren => (
        <a href={href(glossaryPath(id))} class="underline underline-offset-4">{text}</a>
      ),
    ]),
  )
  return (key) => rich(key, tags, values)
}

/**
 * The sourced facts of one section: one card per product, each fact a line followed by the
 * vendor's page it was read on, as a link named by its host, and the day.
 */
export function CompareFacts({ facts }: { facts: readonly CompareFact[] }): JSX.Element {
  const { t, rich } = useSite()
  const format = useFormat().utc()
  const products = [...new Set(facts.map(({ product }) => product))]
  return (
    <div class="flex flex-col gap-4" data-e2e="compare-facts">
      {products.map((product) => (
        <section
          key={product}
          aria-label={product}
          class="flex flex-col gap-3 rounded-card border border-subtle bg-canvas p-6"
        >
          <h3 class="font-semibold">{product}</h3>
          <ul class="flex flex-col gap-3">
            {facts.filter((fact) => fact.product === product).map((fact) => (
              <li key={fact.text} class="flex flex-col gap-1" data-e2e="compare-fact">
                <p class="text-pretty">{t.t(fact.text, { site: SITE_NAME })}</p>
                <p class="text-sm text-muted">
                  {rich(`CmpFacts.source`, {
                    link: (host) => (
                      <a href={fact.source} class="underline underline-offset-4" rel="noopener">
                        {host}
                      </a>
                    ),
                    time: (date) => <time dateTime={fact.checkedOn}>{date}</time>,
                  }, {
                    host: new URL(fact.source).host.replace(/^www\./, ``),
                    date: format.date(fact.checkedOn),
                  })}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
