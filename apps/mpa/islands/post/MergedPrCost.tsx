import type { JSX } from "preact"
import { useMemo, useState } from "preact/hooks"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { RadioChips } from "@spy4x/preact-ui/radio-chips"
import { Slider } from "@spy4x/preact-ui/slider"
import { type FigureFrame, figureTranslator, PostFigure } from "../../components/post-figure.tsx"

/**
 * The merged PRs of `static/blog/data/claude-code-cost-per-merged-pull-request.csv`, counted per
 * whole dollar of cost: `DOLLARS[rounds][n]` is how many PRs cost from $n up to, not including,
 * $n+1. `rounds` is the code reviewer's needs-fix verdicts on the PR's issue. The test recounts
 * them from that file, so the figure and the raw data cannot drift apart.
 */
// deno-fmt-ignore
export const DOLLARS = {
  "0": [21, 85, 69, 57, 60, 34, 39, 30, 18, 10, 12, 9, 9, 4, 8, 4, 5, 3, 2, 2, 1, 1, 1, 1, 0, 0, 0,
    1, 0, 1, 0, 0, 0, 0, 1],
  "1": [1, 15, 19, 18, 21, 17, 17, 13, 23, 6, 11, 21, 8, 12, 11, 4, 0, 3, 3, 2, 1, 3, 1, 3, 2, 1, 0,
    1, 1, 2, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 1],
  "2": [0, 0, 8, 4, 8, 8, 8, 4, 9, 6, 2, 4, 2, 3, 2, 4, 2, 1, 3, 1, 0, 0, 1, 1, 2, 0, 0, 0, 1, 0, 1,
    1, 0, 0, 0, 0, 0, 0, 0, 0, 1],
  "3+": [0, 0, 2, 4, 0, 1, 1, 0, 5, 5, 3, 5, 0, 1, 3, 1, 1, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0,
    2, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1],
} as const satisfies Record<string, readonly number[]>

/** The chart's rows: where each bucket starts, in dollars. The last one has no end. */
export const EDGES = [0, 1, 2, 5, 10, 20, 50] as const

/** The highest line the slider offers, in dollars. */
export const MAX_UNDER = 50

/** The filters: every PR, or the PRs whose issue got that many needs-fix verdicts. */
export const ROUNDS = [`all`, `0`, `1`, `2`, `3+`] as const
type Rounds = (typeof ROUNDS)[number]

/**
 * `<MergedPrCost rounds="all" under={10} />`: the filter and the line the figure starts at. An
 * arktype definition, not a type: the server compiles it, so arktype stays out of the island.
 */
export const props = {
  "rounds?": `'all' | '0' | '1' | '2' | '3+'`,
  "under?": `1 <= number.integer <= ${MAX_UNDER}`,
  "+": `reject`,
}

interface Props {
  rounds?: Rounds
  under?: number
}

/** The PRs per whole dollar for one filter; `all` adds the four groups up. */
export function perDollar(rounds: Rounds): number[] {
  if (rounds !== `all`) return [...DOLLARS[rounds]]
  const sum: number[] = []
  for (const list of Object.values(DOLLARS)) {
    list.forEach((count, dollar) => sum[dollar] = (sum[dollar] ?? 0) + count)
  }
  return sum
}

/** How many PRs of one filter cost under `under` dollars, and how many it holds. */
export function share(rounds: Rounds, under: number): { count: number; total: number } {
  const list = perDollar(rounds)
  const add = (part: number[]) => part.reduce((a, b) => a + b, 0)
  return { count: add(list.slice(0, under)), total: add(list) }
}

/** The chart's buckets for one filter: each one's first dollar and how many PRs it holds. */
export function buckets(rounds: Rounds): { from: number; count: number }[] {
  const list = perDollar(rounds)
  return EDGES.map((from, index) => ({
    from,
    count: list.slice(from, EDGES[index + 1] ?? list.length).reduce((a, b) => a + b, 0),
  }))
}

/** Whole dollars in the reader's language, such as "$10". */
function dollars(amount: number, language: string): string {
  return new Intl.NumberFormat(language, {
    style: `currency`,
    currency: `USD`,
    maximumFractionDigits: 0,
  }).format(amount)
}

/** The sentence under the chart: how many PRs of the filter cost under the line. */
function shareText(rounds: Rounds, under: number, t: Translator<string>): string {
  const { count, total } = share(rounds, under)
  const percent = new Intl.NumberFormat(t.language, { style: `percent` }).format(count / total)
  return t.t(`PostFigure.MergedPrCost.share`, {
    count,
    total,
    percent,
    amount: dollars(under, t.language),
  })
}

/** The RSS feed's sentence: the share under the post's line, for the post's filter. */
export function fallback({ rounds = `all`, under = 10 }: Props, t: Translator<string>): string {
  return shareText(rounds, under, t)
}

/**
 * The spread of cost per merged PR: a bar per cost bucket, a filter by review rounds, and a line
 * the reader moves to see how many PRs cost less. Drawn by the server with the post's choices;
 * the controls work once the page has hydrated. Nothing the reader picks leaves the page.
 */
export default function MergedPrCost(
  { rounds = `all`, under = 10, figure }: Props & { figure: FigureFrame },
): JSX.Element {
  const t = useMemo(() => figureTranslator(figure), [figure])
  const [group, setGroup] = useState<Rounds>(rounds)
  const [line, setLine] = useState(under)
  const money = (amount: number) => dollars(amount, figure.language)
  const number = (count: number) => new Intl.NumberFormat(figure.language).format(count)
  const rows = buckets(group)
  const top = Math.max(1, ...rows.map(({ count }) => count))
  const label = (from: number, index: number) => {
    const to = EDGES[index + 1]
    if (from === 0) return t.t(`PostFigure.MergedPrCost.below`, { amount: money(to) })
    if (to === undefined) return t.t(`PostFigure.MergedPrCost.above`, { amount: money(from) })
    return t.t(`PostFigure.MergedPrCost.range`, { from: money(from), to: money(to) })
  }
  return (
    <PostFigure
      frame={figure}
      t={t}
      title={t.t(`PostFigure.MergedPrCost.title`)}
      lead={t.t(`PostFigure.MergedPrCost.lead`)}
      caption={t.t(`PostFigure.MergedPrCost.caption`)}
      controls={
        <div class="flex flex-col gap-4">
          <RadioChips
            legend={t.t(`PostFigure.MergedPrCost.rounds`)}
            name={`${figure.id}-rounds`}
            value={group}
            onChange={(next) => setGroup(next as Rounds)}
            options={ROUNDS.map((value) => ({
              value,
              label: value === `all`
                ? t.t(`PostFigure.MergedPrCost.roundsAll`)
                : value === `3+`
                ? t.t(`PostFigure.MergedPrCost.roundsMore`)
                : value,
            }))}
          />
          <Slider
            label={t.t(`PostFigure.MergedPrCost.under`)}
            value={line}
            min={1}
            max={MAX_UNDER}
            step={1}
            onInput={setLine}
            format={money}
          />
        </div>
      }
    >
      <div class="flex flex-col gap-3">
        <table class="w-full text-sm" aria-label={t.t(`PostFigure.MergedPrCost.chart`)}>
          <tbody>
            {rows.map(({ from, count }, index) => (
              <tr key={from}>
                <th scope="row" class="w-28 whitespace-nowrap py-1 pe-3 text-start font-normal">
                  {label(from, index)}
                </th>
                <td class="py-1">
                  {/* Widths are SVG attributes, never inline styles: the site's CSP blocks those. */}
                  <svg class="block h-4 w-full rtl:-scale-x-100" aria-hidden="true">
                    <rect
                      width="100%"
                      height="100%"
                      rx="2"
                      class="fill-[var(--color-track)]"
                    />
                    <rect
                      width={`${(count / top) * 100}%`}
                      height="100%"
                      rx="2"
                      class="fill-[var(--color-primary-muted)]"
                    />
                  </svg>
                </td>
                <td class="w-12 py-1 ps-3 text-end tabular-nums">{number(count)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p class="text-base font-semibold tabular-nums text-foreground" aria-live="polite">
          {shareText(group, line, t)}
        </p>
      </div>
    </PostFigure>
  )
}
