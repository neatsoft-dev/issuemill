// What the pages that sell share: the words with their links and prices filled in, and the table
// of what a client pays. Used by every service page and by pricing.
import type { ComponentChildren, JSX } from "preact"
import { IconCheck } from "@spy4x/preact-icons"
import { useFormat } from "@spy4x/preact-ui/format"
import { GLOSSARY_TERMS, glossaryPath, type GlossaryTermId } from "../glossary.ts"
import { type CostRow, servicePath, serviceValues, THIRD_PARTY } from "../services.ts"
import { SITE_NAME } from "../site.tsx"
import { useSite } from "../use-site.tsx"
import { useWebsiteNumbers } from "../use-website-values.ts"

/** A text link inside a sentence. */
export const TEXT_LINK = `font-medium text-primary underline underline-offset-4`

/** What {@link useServiceText} gives a page. */
export interface ServiceText {
  /** A catalog key, its links drawn and its prices written in the page's language. */
  say: (key: string) => JSX.Element
  /** Every price and fact the strings fill in, and the site's name. */
  values: Record<string, string>
}

/**
 * The words of a page that sells: every glossary term is a tag of its own id, so a string links a
 * term's first use by its anchor, and the vendors' prices and terms link their own pages.
 */
export function useServiceText(): ServiceText {
  const { href, rich } = useSite()
  const values = { ...serviceValues(useFormat(), useWebsiteNumbers()), site: SITE_NAME }
  const term = (id: GlossaryTermId) => (text: string) => (
    <a href={href(glossaryPath(id))} class={TEXT_LINK}>{text}</a>
  )
  const out = (url: string) => (text: string) => (
    <a href={url} class={TEXT_LINK} rel="noopener">{text}</a>
  )
  const tags = {
    ...Object.fromEntries(GLOSSARY_TERMS.map(({ id }) => [id, term(id as GlossaryTermId)])),
    strong: (text: string) => <strong class="font-semibold">{text}</strong>,
    managed: (text: string) => <a href={href(servicePath(`managed`))} class={TEXT_LINK}>{text}</a>,
    "claude-pricing": out(THIRD_PARTY.claude.source),
    "claude-terms": out(THIRD_PARTY.claude.terms),
    "server-pricing": out(THIRD_PARTY.server.source),
  }
  return { say: (key: string) => rich(key, tags, values), values }
}

/** A list whose items may hold links, each marked with a tick. */
export function Ticks({ items }: { items: readonly ComponentChildren[] }): JSX.Element {
  return (
    <ul class="flex flex-col gap-3">
      {items.map((item, index) => (
        <li key={index} class="flex items-start gap-2">
          <IconCheck class="mt-1 size-4 shrink-0 text-primary" aria-hidden="true" />
          <span class="text-pretty">{item}</span>
        </li>
      ))}
    </ul>
  )
}

/**
 * Everything the client pays, in a real table: what, to whom and how much. On a phone "to whom"
 * moves under "what", so two columns stay readable at 390 px. `e2e` names it for the tests.
 */
export function CostTable(
  { rows, say, e2e }: {
    rows: readonly CostRow[]
    say: ServiceText[`say`]
    e2e: string
  },
): JSX.Element {
  const { t } = useSite()
  const cell = `px-4 py-3 align-top text-start`
  return (
    <div class="overflow-x-auto rounded-card border border-subtle" data-e2e={e2e}>
      <table class="w-full text-sm">
        <caption class="sr-only">{t.t(`Service.costsCaption`)}</caption>
        <thead class="bg-canvas">
          <tr>
            <th scope="col" class={`${cell} font-medium`}>{t.t(`Service.costsWhat`)}</th>
            <th scope="col" class={`${cell} hidden font-medium sm:table-cell`}>
              {t.t(`Service.costsWho`)}
            </th>
            <th scope="col" class={`${cell} font-medium`}>{t.t(`Service.costsAmount`)}</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-subtle bg-surface">
          {rows.map(({ what, who, amount }) => (
            <tr key={what}>
              <th scope="row" class={`${cell} w-1/3 font-medium`}>
                {say(what)}
                <span class="mt-1 block font-normal text-muted sm:hidden">{say(who)}</span>
              </th>
              <td class={`${cell} hidden text-muted sm:table-cell`}>{say(who)}</td>
              <td class={`${cell} text-pretty`}>{say(amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
