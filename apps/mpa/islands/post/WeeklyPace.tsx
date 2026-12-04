import type { JSX } from "preact"
import { useMemo, useState } from "preact/hooks"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { Slider } from "@spy4x/preact-ui/slider"
import { weeklyPace } from "../../../../libs/domain/engine/pace.ts"
import { type FigureFrame, figureTranslator, PostFigure } from "../../components/post-figure.tsx"

/** The days of the weekly window. */
const WEEK_DAYS = 7
const DAY_MS = 24 * 3600_000

/**
 * `<WeeklyPace used={90} daysLeft={4.7} />`: the share of the week's quota used, in percent, and
 * the days left until the reset. An arktype definition, not a type: the server compiles it, so
 * arktype stays out of the island.
 */
export const props = {
  "used?": `0 <= number.integer <= 100`,
  "daysLeft?": `0.1 <= number <= 7`,
  "+": `reject`,
}

interface Props {
  used?: number
  daysLeft?: number
}

/** Where one account stands in its week, and what the engine's ranking makes of it. */
export interface Standing {
  /** The percent an even pace would have used by now. */
  even: number
  /** `used - even`, in percentage points: above 0 is ahead of an even pace. */
  gap: number
  /** The percent per hour the account must use to spend the rest before the reset; 0 when ahead. */
  rate: number
}

/**
 * The standing of an account that used `used` percent with `daysLeft` days left, through the
 * engine's own `weeklyPace` (`libs/domain/engine/pace.ts`), so the figure and the ranking cannot
 * drift apart.
 */
export function standing(used: number, daysLeft: number): Standing {
  const now = new Date(0)
  const even = (1 - daysLeft / WEEK_DAYS) * 100
  return {
    even,
    gap: used - even,
    rate: weeklyPace(used, new Date(daysLeft * DAY_MS), now),
  }
}

/**
 * The figure's sentences: the days left, where the account stands against an even pace, how far
 * ahead or behind it is, and what the ranking does with that. Both the verdict and the rule follow
 * one number, the gap in tenths of a point, so "right on an even pace" never sits next to "needs
 * X% an hour". A gap under one point shows its tenth ("0.4 points behind").
 */
export function sentences(used: number, daysLeft: number, t: Translator<string>): string[] {
  const { even, gap, rate } = standing(used, daysLeft)
  const percent = (value: number, digits = 0) =>
    new Intl.NumberFormat(t.language, { style: `percent`, maximumFractionDigits: digits })
      .format(value / 100)
  const number = (value: number, digits: number) =>
    new Intl.NumberFormat(t.language, { maximumFractionDigits: digits }).format(value)
  const tenths = Math.round(gap * 10) / 10
  // The plural form follows the number shown, so 1.4 reads "1 point", not "1 points".
  const size = Math.abs(tenths) < 1 ? Math.abs(tenths) : Math.round(Math.abs(tenths))
  const points = number(size, 1)
  return [
    t.t(`PostFigure.WeeklyPace.daysLine`, { days: number(daysLeft, 1) }),
    t.t(`PostFigure.WeeklyPace.state`, { used: percent(used), even: percent(even) }),
    tenths === 0
      ? t.t(`PostFigure.WeeklyPace.onPace`)
      : t.t(tenths > 0 ? `PostFigure.WeeklyPace.ahead` : `PostFigure.WeeklyPace.behind`, {
        count: size,
        points,
      }),
    tenths < 0 && rate > 0
      ? t.t(`PostFigure.WeeklyPace.ruleBehind`, { rate: percent(rate, 1) })
      : t.t(`PostFigure.WeeklyPace.ruleAhead`),
  ]
}

/** The RSS feed's sentences, for the post's starting point. */
export function fallback({ used = 90, daysLeft = 4.7 }: Props, t: Translator<string>): string {
  return sentences(used, daysLeft, t).join(` `)
}

/**
 * The even-pace tick's name, in a row of its own under the bar. The bar is mirrored in a
 * right-to-left language, so this row puts the label on the mirrored side itself and keeps the
 * text readable. The label runs away from the nearer edge, so it never leaves the figure.
 */
function EvenTick(
  { even, dir, label }: { even: number; dir: `ltr` | `rtl`; label: string },
): JSX.Element {
  const x = dir === `rtl` ? 100 - even : even
  const toRight = x < 50
  // The tick is 2 px wide and starts at x, so its middle is 1 px further along the reading order.
  const middle = dir === `rtl` ? -1 : 1
  return (
    <svg class="block h-5 w-full" aria-hidden="true">
      <text
        x={`${x}%`}
        y="14"
        dx={middle + (toRight ? 5 : -5)}
        // In a right-to-left text, `start` is the right edge.
        text-anchor={toRight === (dir === `ltr`) ? `start` : `end`}
        class="fill-current text-xs text-muted"
      >
        {label}
      </text>
    </svg>
  )
}

/**
 * Weekly pace: two sliders, a bar of the quota used with a mark where an even pace would be, and
 * what the ranking does with that. Drawn by the server with the post's numbers; the sliders work
 * once the page has hydrated. Nothing the reader picks leaves the page.
 */
export default function WeeklyPace(
  { used = 90, daysLeft = 4.7, figure }: Props & { figure: FigureFrame },
): JSX.Element {
  const t = useMemo(() => figureTranslator(figure), [figure])
  const [share, setShare] = useState(used)
  const [days, setDays] = useState(daysLeft)
  const { even } = standing(share, days)
  const [, state, verdict, rule] = sentences(share, days, t)
  const percent = (value: number) =>
    new Intl.NumberFormat(figure.language, { style: `percent` }).format(value / 100)
  return (
    <PostFigure
      frame={figure}
      t={t}
      title={t.t(`PostFigure.WeeklyPace.title`)}
      lead={t.t(`PostFigure.WeeklyPace.lead`)}
      caption={t.t(`PostFigure.WeeklyPace.caption`)}
      controls={
        <div class="flex flex-col gap-4">
          <Slider
            label={t.t(`PostFigure.WeeklyPace.used`)}
            value={share}
            min={0}
            max={100}
            step={1}
            onInput={setShare}
            format={percent}
          />
          <Slider
            label={t.t(`PostFigure.WeeklyPace.daysLeft`)}
            value={days}
            min={0.1}
            max={WEEK_DAYS}
            step={0.1}
            onInput={(value) => setDays(Math.round(value * 10) / 10)}
            format={(value) => new Intl.NumberFormat(figure.language).format(value)}
          />
        </div>
      }
    >
      <div class="flex flex-col gap-3">
        {/* Widths are SVG attributes, never inline styles: the site's CSP blocks those. */}
        {/* The sentence under the bar says the same, so a screen reader skips the bar. */}
        <div>
          <svg class="block h-6 w-full rtl:-scale-x-100" aria-hidden="true">
            <rect width="100%" height="100%" rx="2" class="fill-[var(--color-track)]" />
            <rect
              width={`${share}%`}
              height="100%"
              rx="2"
              class="fill-[var(--color-primary-muted)]"
            />
            <rect x={`${even}%`} width="2" height="100%" class="fill-current text-foreground" />
          </svg>
          <EvenTick even={even} dir={t.dir} label={t.t(`PostFigure.WeeklyPace.evenTick`)} />
        </div>
        <p class="text-sm text-muted">{state}</p>
        <p class="text-base font-semibold text-foreground" aria-live="polite">
          {verdict} {rule}
        </p>
      </div>
    </PostFigure>
  )
}
