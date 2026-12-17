import "./mock.css"
import { render } from "preact"
import type { ComponentChildren, JSX } from "preact"
import { useState } from "preact/hooks"
import {
  IconAdjustmentsHorizontal,
  IconFolder,
  IconPlayCircle,
  IconTrendingUp,
  IconZap,
} from "@spy4x/preact-icons"
import { AppShell } from "@spy4x/preact-system/app-shell"
import { Badge, type BadgeTone } from "@spy4x/preact-ui/badge"
import { Button } from "@spy4x/preact-ui/button"
import { DecisionCard } from "@spy4x/preact-ui/decision-card"
import { EmptyState } from "@spy4x/preact-ui/empty-state"
import { Link } from "@spy4x/preact-ui/link"
import { PageHeader } from "@spy4x/preact-ui/page-header"
import { PrevNext } from "@spy4x/preact-ui/prev-next"
import { Progress } from "@spy4x/preact-ui/progress"
import { SegmentedControl } from "@spy4x/preact-ui/segmented-control"
import { StatusMark } from "@spy4x/preact-ui/status-mark"
import { UsageMeter } from "@spy4x/preact-ui/usage-meter"
import { DashboardGrid, WidgetCard, WidgetStat } from "@spy4x/preact-ui/widget-card"
import { LineChart } from "@spy4x/preact-charts/line-chart"
import {
  BUSY_PROJECTS,
  CLAUDE,
  CLOSED,
  CODEX,
  DAY_PROJECTS,
  type DayProject,
  DAYS,
  DECISIONS,
  HOURS_CI,
  HOURS_LIMIT,
  HOURS_WAITING,
  OPENED,
  RUNNING,
  STALLED,
  STATUS_LABEL,
} from "./data.ts"

const money = (amount: number) => `$${Math.round(amount)}`
const none = () => {}
const WRAP = `max-w-full break-words`

/** The signed-in frame of the SPA: the rail at 1440 px, the tab bar at 390 px. */
function Shell(
  { path, wide, needsYou = 2, children }: {
    path: string
    wide?: boolean
    needsYou?: number
    children: ComponentChildren
  },
): JSX.Element {
  return (
    <AppShell
      items={[
        { key: `now`, label: `Now`, href: `/`, Icon: IconZap, counter: needsYou },
        { key: `projects`, label: `Projects`, href: `/projects`, Icon: IconFolder },
        { key: `runs`, label: `Runs`, href: `/runs`, Icon: IconPlayCircle },
        { key: `trends`, label: `Trends`, href: `/trends`, Icon: IconTrendingUp },
        { key: `limits`, label: `Limits`, href: `/limits`, Icon: IconAdjustmentsHorizontal },
      ]}
      currentPath={path}
      labels={{ counter: (count) => `${count} need you` }}
      account={{
        user: { name: `Ada Lovelace`, email: `ada@example.com` },
        headerHref: `/profile`,
        signOut: { label: `Sign out`, onClick: none },
      }}
      width={wide ? `wide` : `default`}
    >
      {children}
    </AppShell>
  )
}

function Rows({ children }: { children: ComponentChildren }): JSX.Element {
  return <ul class="divide-y divide-subtle">{children}</ul>
}

const CAUSE: Record<string, { label: string; tone: BadgeTone }> = {
  limit: { label: `Daily limit reached`, tone: `warning` },
  ci: { label: `CI failing`, tone: `danger` },
  waiting: { label: `Waiting on another issue`, tone: `neutral` },
}

function NeedsYou(): JSX.Element {
  const [first, ...rest] = DECISIONS
  return (
    <div class="space-y-3">
      <DecisionCard
        title={first.title}
        kind={first.project}
        meta={first.waiting}
        position="1 of 2"
        context={first.context}
        options={first.options}
        onChoose={none}
        onSend={none}
        hotkeys={false}
        notice="Sent with the option you pick. Send it alone and it becomes your answer."
      />
      <Rows>
        {rest.map((decision) => (
          <li key={decision.id}>
            <details class="group py-3">
              <summary class="flex cursor-pointer list-none items-center justify-between gap-3">
                <span class={`min-w-0 ${WRAP}`}>
                  <span class="text-sm text-muted">{decision.project} · {decision.waiting}</span>
                  <span class="block font-medium">{decision.title}</span>
                </span>
                <span aria-hidden="true" class="text-muted group-open:rotate-180">⌄</span>
              </summary>
              <p class="mt-2 text-sm text-muted">{decision.context}</p>
            </details>
          </li>
        ))}
      </Rows>
    </div>
  )
}

function NowView({ state }: { state: string }): JSX.Element {
  const clear = state === `clear`
  const needs = clear ? 0 : DECISIONS.length
  const stalled = clear ? 0 : STALLED.length
  const items = [
    {
      id: `needs`,
      size: `full` as const,
      content: (
        <WidgetCard
          title={`Needs you · ${needs}`}
          size={clear ? `stat` : `full`}
          status={clear ? `empty` : `ready`}
          loadingLabel="Loading decisions"
          emptyLabel="Nothing needs you."
        >
          <NeedsYou />
        </WidgetCard>
      ),
    },
    ...(stalled
      ? [{
        id: `stalled`,
        size: `full` as const,
        content: (
          <WidgetCard
            title={`Stalled · ${stalled}`}
            size="full"
            status="ready"
            loadingLabel="Loading stalled items"
          >
            <Rows>
              {STALLED.map((item) => (
                <li key={item.id} class="space-y-1.5 py-3">
                  <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <Badge tone={CAUSE[item.cause].tone}>{CAUSE[item.cause].label}</Badge>
                    <span class={`font-medium ${WRAP}`}>{item.title}</span>
                  </div>
                  <p class="text-sm text-muted">{item.text}</p>
                  <Link href="#">{item.link}</Link>
                </li>
              ))}
            </Rows>
          </WidgetCard>
        ),
      }]
      : []),
    {
      id: `running`,
      size: `full` as const,
      content: (
        <WidgetCard
          title={`Running now · ${RUNNING.length}`}
          size="full"
          status="ready"
          loadingLabel="Loading runs"
        >
          <Rows>
            {RUNNING.map((run) => (
              <li key={run.id} class="flex items-start gap-3 py-3">
                <StatusMark status="running" />
                <a href="#" class="min-w-0 flex-1 hover:underline">
                  <span class={`block font-medium ${WRAP}`}>{run.title}</span>
                  <span class="text-sm text-muted">{run.project} · {run.time}</span>
                </a>
              </li>
            ))}
          </Rows>
        </WidgetCard>
      ),
    },
  ]
  return (
    <Shell path="/" needsYou={needs}>
      <PageHeader
        title="Now"
        subtitle={clear
          ? `Nothing needs you. 3 runs working.`
          : `${needs} need you · ${stalled} stalled · 3 running`}
      />
      <DashboardGrid label="Now" items={items} />
    </Shell>
  )
}

type Range = `30 days` | `12 weeks` | `12 months`
const point = (values: number[]) => values.map((y, i) => ({ x: DAYS[i], y }))
const dateFormat = new Intl.DateTimeFormat(`en`, {
  day: `numeric`,
  month: `short`,
  timeZone: `UTC`,
})

function Chart(
  { title, series, ...rest }: {
    title: string
    series: { name: string; points: ReturnType<typeof point> }[]
  } & Partial<Parameters<typeof LineChart>[0]>,
): JSX.Element {
  return (
    <LineChart
      series={series}
      xAxis="time"
      height={220}
      ariaLabel={title}
      xFormat={(x) => dateFormat.format(new Date(x))}
      timeZone="UTC"
      {...rest}
    />
  )
}

function TrendsView({ state }: { state: string }): JSX.Element {
  const [range, setRange] = useState<Range>(`30 days`)
  const empty = state === `empty`
  const dayRows = DAYS.slice(-15, -1).reverse().map((day) => {
    const i = DAYS.indexOf(day)
    return { day, closed: CLOSED[i], spent: CLAUDE[i] + CODEX[i] }
  })
  const dayFormat = new Intl.DateTimeFormat(`en-GB`, {
    weekday: `short`,
    day: `numeric`,
    month: `short`,
    timeZone: `UTC`,
  })
  // The same control twice: in the header from `sm` up, on its own row under it on a phone.
  const rangeControl = (
    <SegmentedControl<Range>
      ariaLabel="Range"
      value={range}
      onChange={setRange}
      options={[`30 days`, `12 weeks`, `12 months`].map((value) => ({
        value: value as Range,
        label: value,
      }))}
    />
  )
  const widget = (id: string, title: string, caption: string, chart: JSX.Element) => ({
    id,
    size: `full` as const,
    content: (
      <WidgetCard title={title} size="full" status="ready" caption={caption} loadingLabel="Loading">
        {chart}
      </WidgetCard>
    ),
  })
  const items = [
    widget(
      `issues`,
      `Issues closed and opened`,
      `41 closed, 6 more than opened`,
      <Chart
        title="Issues closed and opened"
        series={[{ name: `Closed`, points: point(CLOSED) }, {
          name: `Opened`,
          points: point(OPENED),
        }]}
      />,
    ),
    widget(
      `spend`,
      `Spend by provider`,
      `$412 · $3.10 per closed issue, down from $4.40`,
      <Chart
        title="Spend by provider"
        series={[{ name: `Claude Code`, points: point(CLAUDE) }, {
          name: `Codex`,
          points: point(CODEX),
        }]}
        valueFormat={money}
        yFormat={money}
        referenceValue={40}
        referenceLabel="Daily limit"
      />,
    ),
    widget(
      `stalled`,
      `Hours stalled, by cause`,
      `18 h, mostly the daily limit`,
      <Chart
        title="Hours stalled, by cause"
        series={[
          { name: `Daily limit reached`, points: point(HOURS_LIMIT) },
          { name: `CI failing`, points: point(HOURS_CI) },
          { name: `Waiting on another issue`, points: point(HOURS_WAITING) },
        ]}
        valueFormat={(h) => `${h} h`}
        yFormat={(h) => `${h} h`}
      />,
    ),
    {
      id: `days`,
      size: `full` as const,
      content: (
        <WidgetCard title="Days" size="full" status="ready" loadingLabel="Loading days">
          <Rows>
            {dayRows.map(({ day, closed, spent }) => (
              <li key={day.toISOString()}>
                <a href="#" class="flex items-center gap-3 py-3 hover:underline">
                  <span>
                    <span class="font-medium">{dayFormat.format(day).replace(`,`, ``)}</span>
                    <span class="text-muted">&nbsp;· {closed} closed · ${spent}</span>
                  </span>
                  {day.getUTCDate() === 16 && <Badge tone="warning">Held</Badge>}
                </a>
              </li>
            ))}
          </Rows>
          <div class="pt-3">
            <Button variant="secondary" type="button">Show 30 more days</Button>
          </div>
        </WidgetCard>
      ),
    },
  ]
  return (
    <Shell path="/trends" wide>
      <PageHeader title="Trends" action={<div class="hidden sm:block">{rangeControl}</div>} />
      <div class="mb-4 sm:hidden">{rangeControl}</div>
      {empty
        ? <EmptyState title="No trends yet" description="Charts fill in once the first run ends." />
        : <DashboardGrid label="Trends" items={items} />}
    </Shell>
  )
}

function ProjectRuns({ project }: { project: DayProject }): JSX.Element {
  const shown = project.runs.slice(0, 3)
  return (
    <div class="py-3">
      <h4 class="mb-1 font-medium">{project.name}</h4>
      <Rows>
        {shown.map((run) => (
          <li
            key={run.title}
            class="grid grid-cols-[6rem_1fr] gap-x-3 py-2 sm:grid-cols-[6rem_1fr_auto]"
          >
            <StatusMark status={run.status} label={STATUS_LABEL[run.status]} />
            <span class={`min-w-0 ${WRAP}`}>{run.title}</span>
            <span class="col-start-2 text-sm text-muted sm:col-start-auto">
              {run.cost} · {run.minutes} min
            </span>
          </li>
        ))}
      </Rows>
      {project.runs.length > 3 && (
        <Link href="#" class="text-sm">Show all {project.runs.length} runs</Link>
      )}
    </div>
  )
}

function DayView({ state }: { state: string }): JSX.Element {
  const busy = state === `busy`
  const empty = state === `empty`
  const projects = busy ? BUSY_PROJECTS : DAY_PROJECTS
  const runCount = projects.reduce((n, p) => n + p.runs.length, 0)
  const merged = projects.reduce((n, p) => n + p.runs.filter((r) => r.status === `done`).length, 0)
  const shown = projects.slice(0, 6)
  const card = (id: string, title: string, size: `stat` | `full`, body: JSX.Element) => ({
    id,
    size,
    // Not a chart: the card takes a number's height, as the overview's empty chart does.
    content: (
      <WidgetCard title={title} size="stat" status="ready" loadingLabel="Loading">
        {body}
      </WidgetCard>
    ),
  })
  const items = [
    card(
      `spend`,
      `Spend and daily limit`,
      `full`,
      <div class="space-y-3">
        <UsageMeter
          used={43}
          limit={40}
          format={money}
          label="Daily limit"
          labels={{
            valueOver: (used, limit) => `${used} of ${limit} daily limit`,
            over: (over) =>
              `${over} over the daily limit. Runs already going when it was reached finished.`,
          }}
        />
        <p class="text-sm text-muted">$27 more than yesterday</p>
        <p class="text-sm text-muted">ledger group held from 16:40</p>
      </div>,
    ),
    card(
      `claude`,
      `Claude Code`,
      `stat`,
      <WidgetStat value="$43" lines={[`${runCount} runs · ${merged} issues closed`]} />,
    ),
    card(
      `codex`,
      `Codex`,
      `stat`,
      <WidgetStat value="$0" lines={[`Connected. No runs on this day.`]} />,
    ),
    card(
      `projects`,
      `Projects`,
      `full`,
      <div class="space-y-4">
        {shown.map((project) => {
          const closed = project.runs.filter((r) => r.status === `done`).length
          return (
            <div key={project.name} class="space-y-1.5">
              <p class="text-sm">
                {project.name}: {closed} closed, {project.open} still open
              </p>
              <Progress
                ariaLabel={`${project.name}: ${closed} closed, ${project.open} still open`}
                value={closed}
                max={Math.max(closed + project.open, 1)}
                tone="success"
                showValue={false}
              />
            </div>
          )
        })}
        {projects.length > 6 && (
          <Button variant="secondary" type="button">
            Show {projects.length - 6} more projects
          </Button>
        )}
      </div>,
    ),
    card(
      `runs`,
      `Finished runs`,
      `full`,
      <div class="divide-y divide-subtle">
        {shown.map((project) => <ProjectRuns key={project.name} project={project} />)}
        {projects.length > 6 && (
          <div class="pt-3">
            <Button variant="secondary" type="button">
              Show runs of {projects.length - 6} more projects
            </Button>
          </div>
        )}
      </div>,
    ),
  ]
  return (
    <Shell path="/trends" wide>
      <PageHeader title={empty ? `Saturday, 15 November` : `Tuesday, 16 December`} />
      <div class="mb-4">
        <PrevNext
          previous={{ href: `#`, title: empty ? `Friday, 14 November` : `Monday, 15 December` }}
          next={{ href: `#`, title: empty ? `Sunday, 16 November` : `Wednesday, 17 December` }}
        />
      </div>
      {empty
        ? <EmptyState title="Nothing ran on 15 Nov" />
        : <DashboardGrid label="Tuesday, 16 December" items={items} />}
    </Shell>
  )
}

function App(): JSX.Element {
  const query = new URLSearchParams(location.search)
  const view = query.get(`view`)
  const state = query.get(`state`) ?? `main`
  return view === `trends`
    ? <TrendsView state={state} />
    : view === `day`
    ? <DayView state={state} />
    : <NowView state={state} />
}

const theme = new URLSearchParams(location.search).get(`theme`)
document.documentElement.classList.toggle(`dark`, theme === `dark`)
render(<App />, document.getElementById(`app`)!)
document.getElementById(`app`)!.dataset.ready = ``
