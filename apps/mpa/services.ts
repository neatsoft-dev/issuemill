// The three services the owner sells, each on its own page under `/services`: their prices, the
// pilot switch, the third-party costs a client pays beside them (each with its source and the day
// it was read), and every string of the pages as a literal key of the `site` catalog.
import type { Formatters } from "@spy4x/time/format"
import type { ContactService } from "./contact-path.ts"
import { websiteNumber } from "./numbers.ts"

/**
 * Where the services live, in the default language. `/services` itself has no page: the site's
 * redirect map sends it to pricing.
 */
export const SERVICES_PATH = `/services`

/** The page above every service in the trail: pricing lists every offer. */
export const SERVICES_PARENT = `/pricing`

/** The day the service pages' content last changed. */
export const SERVICES_UPDATED = `2026-12-02`

/**
 * The pilot price is open: the setup page, the pricing page and the home page show the $900 line,
 * and the first two its badge and its `Offer`. Set it to `false` once five pilot customers have
 * paid; no page shows a count.
 */
export const PILOT_OPEN = true

/** Every service's slug, in the order the pages list them. */
export const SERVICE_SLUGS = [
  `setup`,
  `managed`,
  `team-workflow`,
] as const satisfies readonly ContactService[]

/** A service's page in the default language: `/services/setup`. */
export function servicePath(slug: ContactService): string {
  return `${SERVICES_PATH}/${slug}`
}

/** The owner's prices, in US cents. */
export const PRICES = {
  setup: 150_000,
  pilot: 90_000,
  managedFrom: 200_000,
  teamFrom: 600_000,
} as const

/** The memory one agent run may use: `MEMORY_MAX` in `libs/server/engine-runs/systemd-runner.ts`. */
export const RUN_MEMORY_GB = 8

/**
 * What a client pays others beside the owner, read on the vendors' own pages on {@link
 * THIRD_PARTY.checkedOn}. Anthropic's prices are in US cents, the server's in euro cents before
 * VAT. Recheck them, and the date, whenever a service page changes.
 */
export const THIRD_PARTY = {
  checkedOn: `2026-12-02`,
  claude: {
    source: `https://claude.com/pricing`,
    /** Anthropic's page that puts Free, Pro and Max under individual use, Team under commercial. */
    terms: `https://www.anthropic.com/legal`,
    teamPremiumMonthly: 12_500,
    teamPremiumYearly: 10_000,
    maxFrom: 10_000,
  },
  server: {
    name: `Hetzner AX42`,
    source: `https://www.hetzner.com/dedicated-rootserver/ax42/`,
    memoryGb: 64,
    monthly: 9_900,
    setupFee: 4_900,
  },
} as const

/** One amount in whole units of `currency`, as the page's language writes it: `$1,500`. */
export function money(format: Formatters, cents: number, currency: `USD` | `EUR` = `USD`): string {
  return format.number(cents / 100, {
    style: `currency`,
    currency,
    currencyDisplay: `narrowSymbol`,
    maximumFractionDigits: 0,
  })
}

/** Every price and fact a service page's strings fill in, written for the page's language. */
export function serviceValues(format: Formatters): Record<string, string> {
  const { claude, server } = THIRD_PARTY
  return {
    ...runValues(format),
    setup: money(format, PRICES.setup),
    pilot: money(format, PRICES.pilot),
    managed: money(format, PRICES.managedFrom),
    team: money(format, PRICES.teamFrom),
    claudeTeam: money(format, claude.teamPremiumMonthly),
    claudeTeamYearly: money(format, claude.teamPremiumYearly),
    claudeMax: money(format, claude.maxFrom),
    server: money(format, server.monthly, `EUR`),
    serverSetup: money(format, server.setupFee, `EUR`),
    serverName: server.name,
    serverMemory: `${format.number(server.memoryGb)} GB`,
    runMemory: `${format.number(RUN_MEMORY_GB)} GB`,
    checked: format.date(THIRD_PARTY.checkedOn),
  }
}

/** The catalog keys that quote the run numbers: a page leaves them out when a number is missing. */
export const RUN_NUMBER_KEYS: ReadonlySet<string> = new Set([
  `Service.trust2`,
  `Service.limitRuns`,
  `Service.setupProof`,
])

/**
 * The owner's own run numbers from `numbers.json`, written by `format`, with the dates they cover;
 * empty when any is missing, so no line quotes a number without its period.
 */
export function runValues(format: Formatters): Record<string, string> {
  const runs = websiteNumber((n) => n.runs?.total)
  const picked = [
    [`runs`, runs],
    [`projects`, websiteNumber((n) => n.projects)],
    [`done`, websiteNumber((n) => n.runs?.done)],
    [`parked`, websiteNumber((n) => n.runs?.parked)],
    [`waiting`, websiteNumber((n) => n.runs?.waiting)],
    [`blocked`, websiteNumber((n) => n.runs?.blocked)],
    [`failed`, websiteNumber((n) => n.runs?.failed)],
  ] as const
  const median = websiteNumber((n) => n.costPerMergedPr?.medianCents)
  if (!runs || !median || picked.some(([, number]) => !number)) return {}
  return {
    ...Object.fromEntries(picked.map(([key, number]) => [key, format.number(number?.value ?? 0)])),
    median: format.number(median.value / 100, { style: `currency`, currency: `USD` }),
    from: format.utc().date(runs.from),
    to: format.utc().date(runs.to),
  }
}

/** One offer of a service, as its `Offer` in the structured data. */
export interface ServiceOffer {
  /** Catalog key of the offer's name. */
  name: string
  /** US cents. */
  cents: number
  /** A fixed price, a lowest price, or a lowest price each month. */
  kind: `fixed` | `from` | `monthlyFrom`
}

/** One row of a page's cost table: what is paid, to whom and how much, as catalog keys. */
export interface CostRow {
  what: string
  who: string
  amount: string
}

/** The pilot's words, on the one page that sells it. */
export interface ServicePilot {
  offer: ServiceOffer
  lead: string
  hint: string
  inShort: string
  badge: string
  text: string
  question: string
  answer: string
}

/** Everything one service page says, as catalog keys, in the order the page shows it. */
export interface ServicePage {
  slug: ContactService
  title: string
  description: string
  crumb: string
  heading: string
  lead: string
  /** A line under the byline, such as the proof that the owner runs it himself. */
  note?: string
  /** The hero's cost facts: what the client pays me, Anthropic and the host. */
  fees: { me: string; claude: string; host: string }
  action: string
  bandTitle: string
  bandText: string
  inShort: readonly string[]
  costs: readonly CostRow[]
  totals: readonly string[]
  /** One more line under "What if I stop", for the page that needs it. */
  yoursExtra?: string
  provide: readonly string[]
  steps: readonly { title: string; text: string }[]
  resultTitle: string
  result: readonly string[]
  limits: readonly string[]
  questions: readonly { question: string; answer: string }[]
  readNext: readonly { label: string; path: string }[]
  offer: ServiceOffer
  pilot?: ServicePilot
}

const CLAUDE_ROW: CostRow = {
  what: `Service.costClaude`,
  who: `Service.costAnthropic`,
  amount: `Service.costClaudeAmount`,
}
const SERVER_ROW: CostRow = {
  what: `Service.costServer`,
  who: `Service.costHost`,
  amount: `Service.costServerAmount`,
}
const SITE_ROW: CostRow = {
  what: `Service.costSite`,
  who: `Service.costNobody`,
  amount: `Service.costSiteAmount`,
}
const DEVELOPERS = { label: `Service.readDevelopers`, path: `/developers` }

/** What every client pays others beside the owner, as the pricing page's table lists it. */
export const OTHERS_COSTS: readonly CostRow[] = [CLAUDE_ROW, SERVER_ROW, SITE_ROW]

/** The three service pages, by slug. */
export const SERVICE_PAGES: Readonly<Record<ContactService, ServicePage>> = {
  setup: {
    slug: `setup`,
    title: `Service.setupTitle`,
    description: `Service.setupDescription`,
    crumb: `Service.setupCrumb`,
    heading: `Service.setupHeading`,
    lead: `Service.setupLead`,
    note: `Service.setupProof`,
    fees: { me: `Service.setupFeeMe`, claude: `Service.feeClaude`, host: `Service.feeHost` },
    action: `Service.setupAction`,
    bandTitle: `Service.setupBandTitle`,
    bandText: `Service.setupBandText`,
    inShort: [
      `Service.setupShort1`,
      `Service.setupShort2`,
      `Service.setupShort3`,
      `Service.setupShort4`,
    ],
    costs: [
      { what: `Service.setupCost`, who: `Service.costMe`, amount: `Service.setupCostAmount` },
      CLAUDE_ROW,
      SERVER_ROW,
      SITE_ROW,
    ],
    totals: [`Service.setupFirstMonth`, `Service.setupEachMonth`],
    provide: [
      `Service.setupProvide1`,
      `Service.setupProvide2`,
      `Service.setupProvide3`,
      `Service.setupProvide4`,
      `Service.setupProvide5`,
    ],
    steps: [
      { title: `Service.setupStep1Title`, text: `Service.setupStep1Text` },
      { title: `Service.setupStep2Title`, text: `Service.setupStep2Text` },
      { title: `Service.setupStep3Title`, text: `Service.setupStep3Text` },
      { title: `Service.setupStep4Title`, text: `Service.setupStep4Text` },
      { title: `Service.setupStep5Title`, text: `Service.setupStep5Text` },
    ],
    resultTitle: `Service.resultEnd`,
    result: [
      `Service.setupResult1`,
      `Service.setupResult2`,
      `Service.setupResult3`,
      `Service.setupResult4`,
      `Service.setupResult5`,
    ],
    limits: [
      `Service.limitRuns`,
      `Service.setupLimit1`,
      `Service.setupLimit2`,
      `Service.limitTerms`,
      `Service.setupLimit3`,
      `Service.limitAgents`,
    ],
    questions: [
      { question: `Service.setupQ1`, answer: `Service.setupA1` },
      { question: `Service.setupQ2`, answer: `Service.setupA2` },
      { question: `Service.setupQ3`, answer: `Service.setupA3` },
      { question: `Service.setupQ4`, answer: `Service.setupA4` },
    ],
    readNext: [
      { label: `Service.readManaged`, path: servicePath(`managed`) },
      { label: `Service.readHowItWorks`, path: `/how-it-works` },
      DEVELOPERS,
    ],
    offer: { name: `Service.setupOffer`, cents: PRICES.setup, kind: `fixed` },
    pilot: {
      offer: { name: `Service.pilotOffer`, cents: PRICES.pilot, kind: `fixed` },
      lead: `Service.pilotLead`,
      hint: `Service.pilotHint`,
      inShort: `Service.pilotLead`,
      badge: `Service.pilotBadge`,
      text: `Service.pilotText`,
      question: `Service.pilotQuestion`,
      answer: `Service.pilotAnswer`,
    },
  },
  managed: {
    slug: `managed`,
    title: `Service.managedTitle`,
    description: `Service.managedDescription`,
    crumb: `Service.managedCrumb`,
    heading: `Service.managedHeading`,
    lead: `Service.managedLead`,
    fees: { me: `Service.managedFeeMe`, claude: `Service.feeClaude`, host: `Service.feeHost` },
    action: `Service.managedAction`,
    bandTitle: `Service.managedBandTitle`,
    bandText: `Service.managedBandText`,
    inShort: [
      `Service.managedShort1`,
      `Service.managedShort2`,
      `Service.managedShort3`,
      `Service.managedShort4`,
      `Service.managedShort5`,
    ],
    costs: [
      { what: `Service.managedCost`, who: `Service.costMe`, amount: `Service.managedCostAmount` },
      CLAUDE_ROW,
      SERVER_ROW,
      SITE_ROW,
    ],
    totals: [`Service.managedEachMonth`, `Service.quoteAfterCall`],
    yoursExtra: `Service.managedYours`,
    provide: [`Service.managedProvide1`, `Service.managedProvide2`, `Service.managedProvide3`],
    steps: [
      { title: `Service.managedStep1Title`, text: `Service.managedStep1Text` },
      { title: `Service.managedStep2Title`, text: `Service.managedStep2Text` },
      { title: `Service.managedStep3Title`, text: `Service.managedStep3Text` },
      { title: `Service.managedStep4Title`, text: `Service.managedStep4Text` },
    ],
    resultTitle: `Service.resultMonth`,
    result: [
      `Service.managedResult1`,
      `Service.managedResult2`,
      `Service.managedResult3`,
      `Service.managedResult4`,
    ],
    limits: [
      `Service.limitRuns`,
      `Service.managedLimit1`,
      `Service.managedLimit2`,
      `Service.limitTerms`,
      `Service.limitAgents`,
    ],
    questions: [
      { question: `Service.managedQ1`, answer: `Service.managedA1` },
      { question: `Service.managedQ2`, answer: `Service.managedA2` },
      { question: `Service.managedQ3`, answer: `Service.managedA3` },
      { question: `Service.managedQ4`, answer: `Service.managedA4` },
      { question: `Service.managedQ5`, answer: `Service.quoteAfterCall` },
    ],
    readNext: [
      { label: `Service.readSetup`, path: servicePath(`setup`) },
      { label: `Service.readHowItWorks`, path: `/how-it-works` },
      DEVELOPERS,
    ],
    offer: { name: `Service.managedOffer`, cents: PRICES.managedFrom, kind: `monthlyFrom` },
  },
  "team-workflow": {
    slug: `team-workflow`,
    title: `Service.teamTitle`,
    description: `Service.teamDescription`,
    crumb: `Service.teamCrumb`,
    heading: `Service.teamHeading`,
    lead: `Service.teamLead`,
    fees: { me: `Service.teamFeeMe`, claude: `Service.teamFeeClaude`, host: `Service.teamFeeHost` },
    action: `Service.teamAction`,
    bandTitle: `Service.teamBandTitle`,
    bandText: `Service.teamBandText`,
    inShort: [`Service.teamShort1`, `Service.teamShort2`, `Service.teamShort3`],
    costs: [
      { what: `Service.teamCost`, who: `Service.costMe`, amount: `Service.teamCostAmount` },
      { what: `Service.teamCostCall`, who: `Service.costNobody`, amount: `Service.costFree` },
      {
        what: `Service.teamCostClaude`,
        who: `Service.costAnthropic`,
        amount: `Service.teamCostClaudeAmount`,
      },
      {
        what: `Service.teamCostServer`,
        who: `Service.costHost`,
        amount: `Service.costServerAmount`,
      },
      SITE_ROW,
    ],
    totals: [`Service.quoteAfterCall`],
    provide: [`Service.teamProvide1`, `Service.teamProvide2`, `Service.teamProvide3`],
    steps: [
      { title: `Service.teamStep1Title`, text: `Service.teamStep1Text` },
      { title: `Service.teamStep2Title`, text: `Service.teamStep2Text` },
      { title: `Service.teamStep3Title`, text: `Service.teamStep3Text` },
      { title: `Service.teamStep4Title`, text: `Service.teamStep4Text` },
      { title: `Service.teamStep5Title`, text: `Service.teamStep5Text` },
    ],
    resultTitle: `Service.resultEnd`,
    result: [
      `Service.teamResult1`,
      `Service.teamResult2`,
      `Service.teamResult3`,
      `Service.teamResult4`,
    ],
    limits: [
      `Service.teamLimit1`,
      `Service.teamLimit2`,
      `Service.limitTerms`,
      `Service.limitAgents`,
    ],
    questions: [
      { question: `Service.teamQ1`, answer: `Service.teamA1` },
      { question: `Service.teamQ2`, answer: `Service.quoteAfterCall` },
      { question: `Service.teamQ3`, answer: `Service.teamA3` },
      { question: `Service.teamQ4`, answer: `Service.teamA4` },
      { question: `Service.teamQ5`, answer: `Service.teamA5` },
    ],
    readNext: [
      { label: `Service.readSetup`, path: servicePath(`setup`) },
      { label: `Service.readManagedFrom`, path: servicePath(`managed`) },
      DEVELOPERS,
    ],
    offer: { name: `Service.teamOffer`, cents: PRICES.teamFrom, kind: `from` },
  },
}

/** The service page of `slug`, or nothing for an address with none, `constructor` too. */
export function servicePage(slug: string): ServicePage | undefined {
  return (SERVICE_SLUGS as readonly string[]).includes(slug)
    ? SERVICE_PAGES[slug as ContactService]
    : undefined
}

/** A page's offers: its own, then the pilot's while the pilot is open. */
export function serviceOffers(page: ServicePage, pilotOpen: boolean): ServiceOffer[] {
  return pilotOpen && page.pilot ? [page.offer, page.pilot.offer] : [page.offer]
}

/** The "Not the right fit?" cards: every service, then running it yourself. */
export const SERVICE_CARDS = [
  { slug: `setup`, title: `Service.cardSetup`, text: `Service.cardSetupText` },
  { slug: `managed`, title: `Service.cardManaged`, text: `Service.cardManagedText` },
  { slug: `team-workflow`, title: `Service.cardTeam`, text: `Service.cardTeamText` },
] as const satisfies readonly { slug: ContactService; title: string; text: string }[]
