import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { type } from "arktype"
import { renderToString } from "preact-render-to-string"
import { PLANS, PRO_PLAN_ID } from "@domain/billing"
import { formatMoney } from "@spy4x/platform/universal/money-core"
import { renderBlogBody } from "@server/blog/render.ts"
import { readSeedPosts } from "@server/blog/seed-posts.ts"
import { denoFileSystem } from "@spy4x/platform/server/deno-fs"
import {
  feedHtml,
  figureRegistry,
  islandProps,
  postFigures,
  readFigureFolder,
  resolveBody,
} from "./post-figures.tsx"
import { figureCatalog, siteTranslator } from "./languages.ts"
import {
  fallback as costFallback,
  monthlyCost,
  PRO_MAX_MEMBERS,
  PRO_PRICE,
} from "./islands/post/CostCalculator.tsx"
import HostingCost, {
  fallback as hostingFallback,
  managedMonthly,
  savings,
  seedMonthly,
  toEuro,
} from "./islands/post/HostingCost.tsx"
import MergedPrCost, {
  buckets,
  DOLLARS,
  fallback as mergedPrFallback,
  share,
} from "./islands/post/MergedPrCost.tsx"
import OfflineSyncDemo, {
  MAX_NOTES,
  reconnect,
  START,
  writeNote,
} from "./islands/post/OfflineSyncDemo.tsx"
import QueueOrder, {
  fallback as queueFallback,
  queueOrder,
  START as QUEUE_START,
  type ToyIssue,
} from "./islands/post/QueueOrder.tsx"
import WeeklyPace, {
  fallback as paceFallback,
  sentences as paceSentences,
  standing,
} from "./islands/post/WeeklyPace.tsx"

describe(`the figure folder`, () => {
  it(`finds a new file by its name, with no list to edit, and skips files that are no tag`, async () => {
    const modules = await readFigureFolder(new URL(`./testdata/post-figures/`, import.meta.url))
    const figures = figureRegistry(modules)

    expect([...figures.keys()]).toEqual([`Sample`])
  })

  it(`refuses a figure file without its props schema`, () => {
    expect(() => figureRegistry({ "./islands/post/Broken.tsx": { default: () => null } }))
      .toThrow(`Broken.tsx must export the island as default and its arktype props definition`)
  })

  it(`keeps arktype out of every island, which the browser loads with all its exports`, async () => {
    for await (const entry of Deno.readDir(new URL(`./islands/post/`, import.meta.url))) {
      if (!entry.name.endsWith(`.tsx`)) continue
      const source = await Deno.readTextFile(
        new URL(`./islands/post/${entry.name}`, import.meta.url),
      )
      expect(source).not.toMatch(/^import (?!type )[^\n]*from "arktype"/m)
    }
  })

  it(`compiles a file's props definition, so its tags are checked`, () => {
    const figures = figureRegistry({
      "Gauge.tsx": { default: () => null, props: { value: `0 <= number <= 100`, "+": `reject` } },
    })
    const check = figures.get(`Gauge`)!.props

    expect(check({ value: 40 })).toEqual({ value: 40 })
    expect(check({ value: 400 })).toBeInstanceOf(type.errors)
  })

  it(`holds every file of islands/post`, async () => {
    expect([...(await postFigures()).keys()]).toContain(`CostCalculator`)
  })
})

describe(`feedHtml`, () => {
  const t = siteTranslator(`en`)
  const figures = figureRegistry({
    "Plain.tsx": { default: () => null, props: {} },
    "Told.tsx": {
      default: () => null,
      props: { text: `string` },
      fallback: ({ text }: { text: string }) => `Said: ${text} <b>`,
    },
  })

  it(`links a figure without its own text to its place on the post's page`, () => {
    const { parts } = resolveBody(
      [{ kind: `component`, tag: `Plain`, props: {}, line: 1 }],
      [],
      figures,
    )

    expect(feedHtml(parts, `https://www.example.com/blog/a`, t)).toBe(
      `<p>Try it on the website: <a href="https://www.example.com/blog/a#plain">` +
        `https://www.example.com/blog/a#plain</a></p>\n`,
    )
  })

  it(`escapes a figure's own text`, () => {
    const { parts } = resolveBody(
      [{ kind: `component`, tag: `Told`, props: { text: `<i>` }, line: 1 }],
      [],
      figures,
    )

    expect(feedHtml(parts, `https://www.example.com/blog/a`, t)).toBe(
      `<p>Said: &lt;i&gt; &lt;b&gt;</p>\n`,
    )
  })

  it(`makes both addresses of a linked picture absolute`, () => {
    const html = `<a href="/shots/a.png"><img src="/shots/a.png" alt="A"></a>`
    const { parts } = resolveBody([{ kind: `html`, html }], [], figures)

    expect(feedHtml(parts, `https://www.example.com/blog/a`, t)).toBe(
      `<a href="https://www.example.com/shots/a.png">` +
        `<img src="https://www.example.com/shots/a.png" alt="A"></a>`,
    )
  })

  it(`makes every relative link and image address absolute, and leaves the rest of the HTML alone (#416)`, () => {
    const html = `<p>See <a href="/docs/x" title="T">docs</a>, <a href="#part">this</a>, ` +
      `<a href="other-post">that</a>, <a href="https://example.org/a?b=1&amp;c=2">out</a> and ` +
      `<a href="mailto:hi@example.com">mail</a>.</p>\n<p><img src="/shots/a.png" alt="A"></p>\n` +
      `<p><code>href=&quot;/code&quot;</code></p>\n`
    const { parts } = resolveBody([{ kind: `html`, html }], [], figures)

    expect(feedHtml(parts, `https://www.example.com/blog/a`, t)).toBe(
      `<p>See <a href="https://www.example.com/docs/x" title="T">docs</a>, ` +
        `<a href="https://www.example.com/blog/a#part">this</a>, ` +
        `<a href="https://www.example.com/blog/other-post">that</a>, ` +
        `<a href="https://example.org/a?b=1&amp;c=2">out</a> and ` +
        `<a href="mailto:hi@example.com">mail</a>.</p>\n` +
        `<p><img src="https://www.example.com/shots/a.png" alt="A"></p>\n` +
        `<p><code>href=&quot;/code&quot;</code></p>\n`,
    )
  })
})

describe(`Seed's own posts`, () => {
  it(`hold at least one figure, every one draws, and each root is figure[data-live]`, async () => {
    const figures = await postFigures()
    let drawn = 0
    for (const { fields } of await readSeedPosts(denoFileSystem)) {
      const body = renderBlogBody(fields.bodyMd)
      const { parts, problems } = resolveBody(body.segments, body.headings, figures)

      expect({ file: fields.slug, problems: [...body.problems, ...problems] })
        .toEqual({ file: fields.slug, problems: [] })
      for (const part of parts) {
        if (part.kind !== `figure`) continue
        const Island = part.figure.default
        const html = renderToString(
          <Island {...islandProps(part, fields.language, figureCatalog(fields.language))} />,
        )
        expect(html).toMatch(new RegExp(`^<figure id="${part.id}"[^>]* data-live="false"`))
        drawn++
      }
    }
    expect(drawn).toBeGreaterThan(0)
  })
})

describe(`CostCalculator`, () => {
  it(`prices the figure and its feed sentence with Pro as PLANS sells it: per member, up to its most members`, () => {
    const pro = PLANS.find((plan) => plan.id === PRO_PLAN_ID)
    if (!pro) throw new Error(`PLANS has no Pro plan`)
    const money = (amount: number) => formatMoney(amount, pro.currency, `en`)

    expect(PRO_PRICE).toEqual({ amount: pro.amount, currency: pro.currency })
    expect(PRO_MAX_MEMBERS).toBe(pro.entitlements.limits.maxMembers)
    expect(monthlyCost(4)).toBe(4 * pro.amount)
    const sentence = costFallback({ members: 4 }, siteTranslator(`en`))
    expect(sentence).toContain(money(4 * pro.amount))
    expect(sentence).toContain(money(pro.amount))
  })
})

describe(`HostingCost`, () => {
  it(`adds the server, its IPv4 address and the backup store to Seed's month`, () => {
    expect(seedMonthly(`cx23`)).toBe(549 + 50 + 649)
    expect(seedMonthly(`cpx32`)).toBe(3549 + 50 + 649)
  })

  it(`charges the managed stack a seat per developer on top of the database`, () => {
    expect(managedMonthly(1)).toBe(4500)
    expect(managedMonthly(3)).toBe(8500)
  })

  it(`turns dollars into euros at the dated ECB rate`, () => {
    expect(toEuro(4500)).toBe(4012)
  })

  it(`draws the post's server and team without JavaScript, and its feed sentence names both totals`, () => {
    const t = siteTranslator(`en`)
    const html = renderToString(
      <HostingCost
        server={`cpx32`}
        developers={3}
        figure={{ id: `hosting-cost`, language: `en`, messages: figureCatalog(`en`) }}
      />,
    )

    expect(html).toMatch(/value="cpx32"[^>]*checked/)
    expect(html).toContain(`€42.48`)
    expect(html).toContain(`$85.00`)
    expect(hostingFallback({ server: `cpx32`, developers: 3 }, t)).toBe(
      `On a Hetzner CPX32, Seed costs €42.48 a month with its IPv4 address and backup storage. ` +
        `Vercel Pro and Supabase Pro cost $85.00 a month, about €75.78. Developers with a Vercel seat: 3. ` +
        `Seed saves €33.30 a month, €399.60 a year.`,
    )
  })

  it(`names the cheaper side and its saving, never a negative amount`, () => {
    expect(savings(`cx23`, 1)).toEqual({ cheaper: `seed`, monthly: 2764 })
    expect(savings(`cpx42`, 1)).toEqual({ cheaper: `managed`, monthly: 3636 })

    const draw = (server: `cx23` | `cpx42`) =>
      renderToString(
        <HostingCost
          server={server}
          developers={1}
          figure={{ id: `hosting-cost`, language: `en`, messages: figureCatalog(`en`) }}
        />,
      )
    const seedWins = draw(`cx23`)
    expect(seedWins).toContain(`Seed saves you`)
    expect(seedWins).toContain(`€27.64 a month`)
    expect(seedWins).toContain(`€331.68 a year`)

    const managedWins = draw(`cpx42`)
    expect(managedWins).toContain(`The managed stack saves you`)
    expect(managedWins).toContain(`€36.36 a month`)
    expect(managedWins).toContain(`€436.32 a year`)
    expect(managedWins).not.toContain(`-€`)
    expect(hostingFallback({ server: `cpx42`, developers: 1 }, siteTranslator(`en`))).toContain(
      `The managed stack saves €36.36 a month, €436.32 a year.`,
    )
  })

  it(`puts its three sums side by side from its own width, not the screen's, so a narrow post column stacks them (#1476)`, () => {
    const html = renderToString(
      <HostingCost
        server={`cx23`}
        developers={1}
        figure={{ id: `hosting-cost`, language: `en`, messages: figureCatalog(`en`) }}
      />,
    )

    expect(html).toMatch(/<div class="@container">\s*<dl class="grid gap-4 @2xl:grid-cols-3">/)
    expect(html).not.toContain(`sm:grid-cols-3`)
  })
})

describe(`MergedPrCost`, () => {
  it(`counts exactly the PRs of the CSV the post offers for download, per dollar and review rounds`, async () => {
    const csv = await Deno.readTextFile(
      new URL(
        `./static/blog/data/claude-code-cost-per-merged-pull-request.csv`,
        import.meta.url,
      ),
    )
    const counted: Record<string, number[]> = { "0": [], "1": [], "2": [], "3+": [] }
    const rows = csv.trim().split(`\n`).slice(1)
    for (const row of rows) {
      const [, cost, rounds] = row.split(`,`)
      const list = counted[Number(rounds) >= 3 ? `3+` : rounds]
      const dollar = Math.floor(Number(cost))
      while (list.length <= dollar) list.push(0)
      list[dollar]++
    }

    expect(rows.length).toBe(859)
    expect(counted).toEqual(DOLLARS)
  })

  it(`buckets every PR as the post's table does, and filters by review rounds`, () => {
    expect(buckets(`all`).map(({ count }) => count)).toEqual([22, 100, 270, 254, 172, 40, 1])
    expect(share(`all`, 10)).toEqual({ count: 646, total: 859 })
    expect(share(`all`, 5)).toEqual({ count: 392, total: 859 })
    expect(share(`0`, 10)).toEqual({ count: 423, total: 488 })
    expect(share(`3+`, 50)).toEqual({ count: 40, total: 40 })
  })

  it(`draws the post's bars, filter and line without JavaScript or inline styles, and its feed sentence says the same`, () => {
    const html = renderToString(
      <MergedPrCost
        rounds={`all`}
        under={10}
        figure={{ id: `merged-pr-cost`, language: `en`, messages: figureCatalog(`en`) }}
      />,
    )
    const sentence = `646 of 859 merged PRs (75%) cost under $10.`

    expect(html).toMatch(/value="all"[^>]*checked/)
    expect(html).toContain(sentence)
    expect(html).toContain(`$50 or more`)
    // The site's CSP blocks inline styles, so a bar drawn by one would not show.
    expect(html).not.toMatch(/\sstyle=/)
    expect(html).toContain(`<rect`)
    expect(mergedPrFallback({ rounds: `all`, under: 10 }, siteTranslator(`en`))).toBe(sentence)
  })
})

describe(`OfflineSyncDemo`, () => {
  it(`keeps a note written offline on the device, waiting, until the network is back`, () => {
    const offline = writeNote(START, false)

    expect(offline.map((note) => note.synced)).toEqual([true, false, false])
    expect(reconnect(offline).map((note) => note.synced)).toEqual([true, true, true])
  })

  it(`saves a note written online on the server at once`, () => {
    expect(writeNote(reconnect(START), true).at(-1)).toEqual({ id: 3, synced: true })
  })

  it(`stops adding notes once it holds MAX_NOTES`, () => {
    let notes = START
    for (let i = 0; i < MAX_NOTES + 2; i++) notes = writeNote(notes, false)

    expect(notes.length).toBe(MAX_NOTES)
  })

  it(`starts offline with one note on the server and one waiting, as the post says`, () => {
    const html = renderToString(
      <OfflineSyncDemo
        figure={{ id: `offline-sync-demo`, language: `en`, messages: figureCatalog(`en`) }}
      />,
    )

    expect(html.match(/Waiting to sync</g)?.length).toBe(1)
    expect(html).toContain(`Changes waiting to sync: 1`)
    expect(html).toMatch(/aria-checked="true"[^>]*>(?:<svg[\s\S]*?<\/svg>)?Offline/)
  })

  it(`tells a reader without JavaScript what it shows, in the post's language, not the shared note about numbers (#759)`, () => {
    const note = (language: `en` | `ru`) => {
      const html = renderToString(
        <OfflineSyncDemo
          figure={{ id: `offline-sync-demo`, language, messages: figureCatalog(language) }}
        />,
      )
      return html.match(/<noscript>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/)?.[1]
    }
    const t = (language: `en` | `ru`) => siteTranslator(language)

    expect(note(`en`)).toBe(t(`en`).t(`PostFigure.OfflineSyncDemo.noScript`))
    expect(note(`ru`)).toBe(t(`ru`).t(`PostFigure.OfflineSyncDemo.noScript`))
    expect(note(`ru`)).not.toBe(note(`en`))
    expect(note(`en`)).not.toBe(t(`en`).t(`PostFigure.noScript`))
  })
})

describe(`PostFigure`, () => {
  it(`keeps the shared note about the post's numbers for a figure that names no note of its own (#759)`, () => {
    const html = renderToString(
      <HostingCost
        server={`cpx32`}
        developers={3}
        figure={{ id: `hosting-cost`, language: `en`, messages: figureCatalog(`en`) }}
      />,
    )

    expect(html).toMatch(/<noscript>[\s\S]*?<p[^>]*>Shown with the post's numbers\./)
  })
})

describe(`QueueOrder`, () => {
  const set = (number: number, patch: Partial<ToyIssue>) =>
    QUEUE_START.map((issue) => issue.number === number ? { ...issue, ...patch } : issue)
  const rows = (issues: readonly ToyIssue[]) =>
    queueOrder(issues).map(({ number, state }) => `${number} ${state}`)

  it(`starts p1-critical first, queues tooling after the milestone and leaves the backlog out, as the post says`, () => {
    expect(rows(QUEUE_START)).toEqual([
      `105 next`,
      `103 waits`,
      `104 queued`,
      `102 queued`,
      `101 out`,
    ])
  })

  it(`plans tooling first, then the backlog, oldest first, once no milestone issue could start`, () => {
    expect(rows(set(104, { blockedBy: 101 }))).toEqual([
      `105 next`,
      `102 queued`,
      `103 waits`,
      `104 waits`,
      `101 queued`,
    ])
    const noMilestone = set(103, { milestone: false }).map((issue) => ({
      ...issue,
      milestone: false,
    }))
    expect(rows(noMilestone)).toEqual([
      `105 next`,
      `102 queued`,
      `101 queued`,
      `103 waits`,
      `104 queued`,
    ])
  })

  it(`starts a tooling fix next when the whole milestone waits and nothing is critical`, () => {
    const issues = set(104, { blockedBy: 101 }).map((issue) =>
      issue.number === 105 ? { ...issue, label: `p4-low` as const } : issue
    )
    expect(rows(issues)).toEqual([`102 next`, `103 waits`, `104 waits`, `101 queued`, `105 queued`])
  })

  it(`puts a tooling fix the milestone needs first ahead of it, even when the milestone could start`, () => {
    expect(rows(set(104, { blockedBy: 102 }))).toEqual([
      `105 next`,
      `102 queued`,
      `103 waits`,
      `104 waits`,
      `101 queued`,
    ])
    expect(rows(set(103, { blockedBy: 102 }))).toEqual([
      `105 next`,
      `102 queued`,
      `103 waits`,
      `104 queued`,
      `101 out`,
    ])
  })

  it(`follows a chain of blockers through planned issues to the tooling fix`, () => {
    const chain = set(103, { blockedBy: 105 }).map((issue) =>
      issue.number === 105 ? { ...issue, blockedBy: 102 } : issue
    )
    expect(rows(chain)).toEqual([`105 waits`, `102 next`, `103 waits`, `104 queued`, `101 out`])
  })

  for (const blocked of [103, 104]) {
    it(`ends #${blocked}'s chain of blockers at an issue outside the plan`, () => {
      const chain = set(103, { blockedBy: null }).map((issue) => {
        if (issue.number === blocked) return { ...issue, blockedBy: 101 }
        return issue.number === 101 ? { ...issue, blockedBy: 102 } : issue
      })
      expect(queueOrder(chain).map((place) => place.number)).toEqual([105, 103, 104, 102, 101])
    })
  }

  it(`still gives an order when milestone issues block each other`, () => {
    expect(rows(set(104, { blockedBy: 103 }))).toEqual([
      `105 next`,
      `102 queued`,
      `103 waits`,
      `104 waits`,
      `101 queued`,
    ])
  })

  it(`keeps a blocked tooling fix after a milestone that could start`, () => {
    expect(rows(set(102, { blockedBy: 101 }))).toEqual([
      `105 next`,
      `103 waits`,
      `104 queued`,
      `102 waits`,
      `101 out`,
    ])
  })

  it(`counts a tooling fix in the milestone as milestone work, not behind it`, () => {
    expect(rows(set(102, { milestone: true }))).toEqual([
      `105 next`,
      `102 queued`,
      `103 waits`,
      `104 queued`,
      `101 out`,
    ])
  })

  /** The START case with some issues changed. */
  const patch = (changes: Record<number, Partial<ToyIssue>>) =>
    QUEUE_START.map((issue) => ({ ...issue, ...changes[issue.number] }))

  it(`plans p4-low in the milestone at its milestone place, by age`, () => {
    expect(rows(set(105, { label: `p4-low`, milestone: true }))).toEqual([
      `103 waits`,
      `104 next`,
      `105 queued`,
      `102 queued`,
      `101 out`,
    ])
  })

  it(`leaves p4-low out, after the other backlog, while the milestone has open work`, () => {
    const issues = patch({ 101: { label: `p4-low` }, 105: { label: `p3-medium` } })
    expect(rows(issues)).toEqual([`103 waits`, `104 next`, `102 queued`, `105 out`, `101 out`])
  })

  it(`plans p4-low after the rest of the backlog once the whole milestone waits`, () => {
    const issues = patch({
      101: { label: `p4-low` },
      104: { blockedBy: 101 },
      105: { label: `p3-medium` },
    })
    expect(rows(issues)).toEqual([
      `102 next`,
      `103 waits`,
      `104 waits`,
      `105 queued`,
      `101 queued`,
    ])
  })

  it(`plans p4-low after the rest of the backlog when there is no milestone`, () => {
    const issues = patch({ 101: { label: `p4-low` }, 105: { label: `p3-medium` } })
      .map((issue) => ({ ...issue, milestone: false }))
    expect(rows(issues)).toEqual([
      `102 next`,
      `103 waits`,
      `104 queued`,
      `105 queued`,
      `101 queued`,
    ])
  })

  it(`ranks a p1-tooling issue in the milestone ahead of an older sibling, behind p1-critical`, () => {
    const issues = patch({ 103: { blockedBy: null }, 104: { label: `p1-tooling` } })
    expect(rows(issues)).toEqual([
      `105 next`,
      `104 queued`,
      `103 queued`,
      `102 queued`,
      `101 out`,
    ])
  })

  it(`keeps a blocked p1-tooling issue first in a milestone with open work`, () => {
    const issues = patch({ 103: { blockedBy: null }, 104: { label: `p1-tooling`, blockedBy: 101 } })
    expect(rows(issues)).toEqual([
      `105 next`,
      `104 waits`,
      `103 queued`,
      `102 queued`,
      `101 out`,
    ])
  })

  it(`ranks a milestone's p1-tooling issue among all tooling by age once the whole milestone waits`, () => {
    const issues = patch({ 104: { label: `p1-tooling`, blockedBy: 101 } })
    expect(rows(issues)).toEqual([
      `105 next`,
      `102 queued`,
      `104 waits`,
      `103 waits`,
      `101 queued`,
    ])
  })

  it(`draws the post's order without JavaScript, and its feed sentence names it`, () => {
    const html = renderToString(
      <QueueOrder figure={{ id: `queue-order`, language: `en`, messages: figureCatalog(`en`) }} />,
    )

    expect(html).not.toMatch(/\sstyle=/)
    expect(html.match(/Starts next</g)?.length).toBe(1)
    expect(html).toContain(`Waits on #104`)
    expect(html).toContain(`Next to start: #105.`)
    expect(html.indexOf(`#105 Checkout`)).toBeLessThan(html.indexOf(`#101 Export`))
    expect(queueFallback({}, siteTranslator(`en`))).toContain(`#105 (p1-critical) starts next`)
  })
})

describe(`QueueOrder's pinned line`, () => {
  /** The pinned line of the figure drawn with `blockers` (issue → its blocker) set in its case. */
  const line = (blockers: Record<number, number> = {}, language: `en` | `ar` = `en`) => {
    const before = QUEUE_START.map((issue) => issue.blockedBy)
    // The figure starts from START's own objects, so a change to them is what a reader's pick is.
    for (const issue of QUEUE_START) issue.blockedBy = blockers[issue.number] ?? issue.blockedBy
    try {
      const html = renderToString(
        <QueueOrder
          figure={{ id: `queue-order`, language, messages: figureCatalog(language) }}
        />,
      )
      return html.match(/data-pinned-result[^>]*>([^<]*)</)?.[1]
    } finally {
      QUEUE_START.forEach((issue, index) => issue.blockedBy = before[index])
    }
  }

  it(`names the next issue and the whole order, and both of the post's suggestions change it`, () => {
    expect(line()).toBe(`Next to start: #105. Order: #105, #103, #104, #102.`)
    expect(line({ 104: 101 })).toBe(
      `Next to start: #105. Order: #105, #102, #103, #104, #101.`,
    )
    // The second suggestion: #104 is clear again and #103 waits on #102 instead.
    expect(line({ 103: 102 })).toBe(`Next to start: #105. Order: #105, #102, #103, #104.`)
  })

  it(`keeps the order right to left in Arabic, through the translator's isolate`, () => {
    expect(line({}, `ar`)).toContain(`\u2068\u200f#105, #103, #104, #102\u2069`)
    expect(line()).not.toContain(`\u200f`)
  })

  it(`gives the order when nothing can start`, () => {
    expect(line({ 101: 102, 102: 105, 104: 103, 105: 102 })).toBe(
      `Nothing can start: every planned issue waits. Order: #105, #102, #103, #104, #101.`,
    )
  })
})

describe(`WeeklyPace`, () => {
  it(`compares the quota used with an even pace, and asks a lagging account for the rest per hour, as the post's table says`, () => {
    const round = ({ even, gap, rate }: { even: number; gap: number; rate: number }) => ({
      even: Math.round(even * 10) / 10,
      gap: Math.round(gap * 10) / 10,
      rate: Math.round(rate * 100) / 100,
    })

    expect(round(standing(90, 4.7))).toEqual({ even: 32.9, gap: 57.1, rate: 0 })
    expect(round(standing(50, 3.5))).toEqual({ even: 50, gap: 0, rate: 0 })
    expect(round(standing(20, 2))).toEqual({ even: 71.4, gap: -51.4, rate: 1.67 })
    expect(round(standing(70, 1))).toEqual({ even: 85.7, gap: -15.7, rate: 1.25 })
    expect(round(standing(100, 0.5))).toEqual({ even: 92.9, gap: 7.1, rate: 0 })
  })

  it(`says a lagging account's projects go first, and an account ahead of pace loses only its head start`, () => {
    const t = siteTranslator(`en`)

    expect(paceSentences(20, 2, t).slice(2)).toEqual([
      `That is 51 points behind an even pace.`,
      `To use the rest before the reset, the account needs 1.7% of its quota an hour, so my rule starts its projects first when the queue is close to a tie.`,
    ])
    expect(paceSentences(50, 3.5, t)[2]).toBe(`That is right on an even pace.`)
    expect(paceSentences(100, 0.5, t)[3])
      .toBe(`My rule gives this account's projects no head start, and no run stops.`)
  })

  it(`never calls an account on pace while asking it for more an hour, when it lags by under half a point`, () => {
    const t = siteTranslator(`en`)
    // 71% used with 2 days left: an even pace is 71.4%, so the account is 0.4 points behind.
    const [, , verdict, rule] = paceSentences(71, 2, t)

    expect(verdict).toBe(`That is 0.4 points behind an even pace.`)
    // 72.4% used with 2 days left is 1 point ahead, and 72.8% rounds to 1 as well.
    expect(paceSentences(72.4, 2, t)[2]).toBe(`That is 1 point ahead of an even pace.`)
    expect(paceSentences(72.8, 2, t)[2]).toBe(`That is 1 point ahead of an even pace.`)
    expect(paceSentences(73.5, 2, t)[2]).toBe(`That is 2 points ahead of an even pace.`)
    expect(rule).toContain(`the account needs`)
    expect(paceSentences(50, 3.5, t).slice(2)).toEqual([
      `That is right on an even pace.`,
      `My rule gives this account's projects no head start, and no run stops.`,
    ])
  })

  it(`never asks an account for more an hour when it lags by under a twentieth of a point, which reads as on pace`, () => {
    const t = siteTranslator(`en`)
    // 49.97% used with 3.5 days left: an even pace is 50%, so the gap is -0.03 and the rate above 0.
    expect(standing(49.97, 3.5).rate).toBeGreaterThan(0)

    expect(paceSentences(49.97, 3.5, t).slice(2)).toEqual([
      `That is right on an even pace.`,
      `My rule gives this account's projects no head start, and no run stops.`,
    ])
  })

  it(`draws the post's starting point without JavaScript or inline styles, and its feed sentence says the same`, () => {
    const html = renderToString(
      <WeeklyPace
        used={90}
        daysLeft={4.7}
        figure={{ id: `weekly-pace`, language: `en`, messages: figureCatalog(`en`) }}
      />,
    )
    const sentence = `Days left until the reset: 4.7. ` +
      `90% of the weekly quota used. An even pace would have used 33% by now. ` +
      `That is 57 points ahead of an even pace. ` +
      `My rule gives this account's projects no head start, and no run stops.`

    expect(html).toContain(`That is 57 points ahead of an even pace.`)
    expect(html).toContain(`<rect`)
    // The bar fills from the reading start, so a right-to-left page mirrors it.
    expect(html).toMatch(/<svg[^>]*class="[^"]*\brtl:-scale-x-100\b[^"]*"[^>]*aria-hidden="true"/)
    // The site's CSP blocks inline styles, so a bar drawn by one would not show.
    expect(html).not.toMatch(/\sstyle=/)
    expect(paceFallback({ used: 90, daysLeft: 4.7 }, siteTranslator(`en`))).toBe(sentence)
  })

  it(`names the even-pace tick in words, running away from the nearer edge, on the mirrored side in Arabic`, () => {
    const label = (language: `en` | `ar`, daysLeft: number) => {
      const html = renderToString(
        <WeeklyPace
          used={90}
          daysLeft={daysLeft}
          figure={{ id: `weekly-pace`, language, messages: figureCatalog(language) }}
        />,
      )
      const [, x, anchor, text] =
        html.match(/<text[^>]*x="([\d.]+)%"[^>]*text-anchor="(\w+)"[^>]*>([^<]*)<\/text>/) ?? []
      return { x: Math.round(Number(x)), anchor, text }
    }

    // 4.7 days left: the tick is at 33% from the reading start, the label runs on into the bar.
    expect(label(`en`, 4.7)).toEqual({ x: 33, anchor: `start`, text: `Even pace` })
    // 0.5 days left: the tick is at 93%, near the end, so the label runs back from it.
    expect(label(`en`, 0.5)).toEqual({ x: 93, anchor: `end`, text: `Even pace` })
    // In Arabic the bar is mirrored: the tick at 33% from the right is 67% from the left, and
    // `start` is a right-to-left text's right edge, so the label runs leftwards, into the bar.
    expect(label(`ar`, 4.7)).toEqual({ x: 67, anchor: `start`, text: `الوتيرة المتساوية` })
    expect(label(`ar`, 0.5)).toEqual({ x: 7, anchor: `end`, text: `الوتيرة المتساوية` })
  })
})
