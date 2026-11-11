import type { JSX } from "preact"
import type { Alternative } from "../compare-data.ts"
import { SITE_NAME } from "../brand.ts"
import { useSite } from "../use-site.tsx"

export interface CompareAlternativesProps {
  items: readonly Alternative[]
  /** The day the sources were read, as people read it, such as `11 Nov 2026`. */
  checkedOn: string
}

/**
 * One card per alternative to Ringmaster: for whom it is the better pick, its price, where it runs
 * and how work reaches it as a description list, and the pages each fact was read on, with the
 * day. Server-rendered, plain links.
 */
export function CompareAlternatives({ items, checkedOn }: CompareAlternativesProps): JSX.Element {
  const { t } = useSite()
  return (
    <ul class="grid gap-4 md:grid-cols-2 md:gap-6 lg:grid-cols-3">
      {items.map((item) => (
        <li key={item.id} class="flex">
          <article
            id={item.id}
            aria-labelledby={`${item.id}-title`}
            class="flex w-full scroll-mt-16 flex-col gap-4 rounded-card border border-subtle bg-canvas p-6"
            data-e2e="compare-alternative"
          >
            <h3 id={`${item.id}-title`} class="text-lg font-semibold">{item.name}</h3>
            <p class="text-pretty">{t.t(item.pickWhen, { site: SITE_NAME })}</p>
            <dl class="grid gap-1 text-sm">
              <dt class="text-muted">{t.t(`CompareAlt.price`)}</dt>
              <dd class="text-pretty">{t.t(item.price)}</dd>
              <dt class="text-muted mt-2">{t.t(`CompareAlt.runsOn`)}</dt>
              <dd class="text-pretty">{t.t(item.runsOn)}</dd>
              <dt class="text-muted mt-2">{t.t(`CompareAlt.startsFrom`)}</dt>
              <dd class="text-pretty">{t.t(item.startsFrom)}</dd>
            </dl>
            <div class="mt-auto flex flex-col gap-1 border-t border-subtle pt-4 text-sm">
              <p class="text-muted">{t.t(`CompareAlt.pagesRead`, { date: checkedOn })}</p>
              <ul class="flex flex-wrap gap-x-4">
                {item.sources.map((source) => (
                  <li key={source.href}>
                    <a
                      href={source.href}
                      class="inline-block py-2 text-primary underline"
                      rel="noopener"
                      data-umami-event="compare-source"
                      data-umami-event-product={item.name}
                    >
                      {t.t(source.label)}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          </article>
        </li>
      ))}
    </ul>
  )
}
