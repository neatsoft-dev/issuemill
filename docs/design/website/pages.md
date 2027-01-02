# The Issuemill website: wireframes and copy

Part of the website requirements, `report.md` (not in the public copy), which say why each page
exists and which stage it belongs to.

**Read the owner's decisions of 2026-12-01 in `report.md` first: they override this file.** No page
shows a sign-in link ("Owner sign in" below is gone), there is no cloud stage and no cloud price,
the home page drawn here is now `/developers`, and the home page itself is written for business
readers with `/contact` as its one action.

This file is the build spec for the home page, pricing and the shared template of the new pages:
where things sit at 390 and 1440 px, every state, and the final English text. Stage 1 (closed) is
drawn, because that is what ships first; the differences for stages 2 and 3 follow each drawing.

Legend: `[Button]` is the one filled button of a view, `(Button)` an outline or text button,
`[ ____ ]` a field, `▒` a real screenshot, `·` muted small text, `▸` a closed disclosure.

## Home

The sections follow the order of a visitor's doubts: what is it, will it merge something bad or burn
my quota, how does it work, is the proof real, is it allowed, is it for me, who is behind it.

### Home at 390 px, stage 1

```
◼ Issuemill              ≡   [Email me when it opens]      sticky, 64 px; links in ≡
──────────────────────────────────────
Claude Code works through                h1, at most 3 lines
your GitHub issues while
you are away

Issuemill runs on your machine, on      subhead, muted
the Claude subscription you already
pay for. Code picks the next issue …
· Today it runs only on my machine.      stage 1 line
  The source opens next.

Email                                    label above the field
[ you@example.com                  ]     44 px tall
[      Email me when it opens      ]     full width, the one filled button
· One short email when something
  ships. You confirm first.
(See how it works →)
· 1,461 runs on 12 projects,             proof line, links to #numbers;
  6 Nov–1 Dec 2026 · How I counted       values from numbers.json
────────────── fold ≈ 844 ────────────
▒ Runs list, captured at 390 px   ▒      real screen, plain frame
▒ ● running  #164 …         $2.14 ▒
▒ ✓ done     #88  …         $4.85 ▒
(▶ Watch one run, 30 seconds)            poster kept; nothing loads until asked
▸ What the video shows                   transcript
──────────────────────────────────────
BUILT FOR RUNNING WITHOUT YOU            safeguards before output
▒ a reviewer sent a change back   ▒      each block: one cropped screen with
A reviewer before every merge            one highlight, two sentences, one link
▒ a day stopped at its limit      ▒
Daily limits per account
▒ weekly pace                     ▒
A weekly quota that lasts the week
▒ Needs you                       ▒
Needs you
──────────────────────────────────────
FROM ISSUE TO MERGED CHANGE
① You file the issue                     steps, stacked
② Code picks the next one
③ A lead run builds it
④ A reviewer passes it, or it asks you
(Read how it works →)
──────────────────────────────────────
MY OWN USE, 6 NOV TO 1 DEC 2026          id=numbers; 2 × 2 tiles
  1,461 runs        910 pull requests
  on 12 projects    merged
  417 of 907 passed $5.01 median cost
  review first time of a merged PR
· 21 stopped to ask me, 108 waited,
  7 failed. Not a benchmark.
  How I count these →
──────────────────────────────────────
Does this break Anthropic's terms?       two short answers, each with
Why not Claude Code's own Projects?      a link: their page, /compare/claude-code
──────────────────────────────────────
Who it is for                            two short paragraphs
Who it is not for
──────────────────────────────────────
◉ Why I built it                         portrait, name, four sentences
  Anton Shubin · About →
──────────────────────────────────────
Hear when it opens                       closing band, the same form
☑ Rebuilt on Seed   ☐ Clean install      the public checklist of gate 1
☐ Rules ship with the source   …
[ you@example.com                  ]
[      Email me when it opens      ]
· I also set it up for teams →           quiet, once
──────────────────────────────────────
footer: groups stacked, email form, languages, theme, Owner sign in
```

### Home at 1440 px, stage 1

```
◼ Issuemill    How it works   Security   Pricing   Blog            🌐 English ▾   [Email me when it opens]
────────────────────────────────────────────────────────────────────────────────────────────────────────
 text column, 5 of 12                         │  media, 7 of 12, top-aligned
 Claude Code works through your               │  ▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒
 GitHub issues while you are away             │  ▒ Now screen, real runs, light or dark by theme ▒
                                              │  ▒ Running 2 · Needs you 1 · Limits ▓▓▓░ 62%     ▒
 Issuemill runs on your machine, on the      │  ▒ ● #164 Product screenshots     lead    $2.14  ▒
 Claude subscription you already pay for. …   │  ▒ ✓ #88  Import bank CSV         done    $4.85  ▒
 · Today it runs only on my machine.          │  ▒ ⏸ #97  Retry with backoff      parked  $0.95  ▒
   The source opens next.                     │  ▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒
                                              │  (▶ Watch one run, 30 seconds)   ▸ What it shows
 [ you@example.com    ] [Email me when it opens]
 · One short email when something ships. You confirm first.
 (See how it works →)
 · 1,461 runs on 12 projects, 6 Nov–1 Dec 2026 · How I counted
────────────────────────────────────────────────────────────────────────────────────────────────────────
 BUILT FOR RUNNING WITHOUT YOU                                                    grid, 4 columns
 ▒ reviewer verdict ▒     ▒ limit reached ▒      ▒ weekly pace ▒        ▒ Needs you ▒
 A reviewer before        Daily limits per       A weekly quota that    Needs you
 every merge              account                lasts the week
 two sentences. Security → two sentences. Read →  two sentences. Read →  two sentences. Read →
────────────────────────────────────────────────────────────────────────────────────────────────────────
 FROM ISSUE TO MERGED CHANGE
  ①──────────────────②──────────────────③──────────────────④
  You file           Code picks         A lead run         A reviewer passes it,
  the issue          the next one       builds it          or it asks you
  ▒ the selected step's real screen; the steps are tabs; without JavaScript all four are stacked ▒
────────────────────────────────────────────────────────────────────────────────────────────────────────
 MY OWN USE, 6 NOVEMBER TO 1 DECEMBER 2026                                        4 tiles across
  1,461 runs across      910 pull requests    417 of 907 passed     $5.01 median cost of a merged
  12 of my projects      merged               review first time     pull request, at API prices
 · 21 runs stopped to ask me, 108 waited and 7 failed. Not a benchmark. How I count these →
────────────────────────────────────────────────────────────────────────────────────────────────────────
 Does this break Anthropic's terms?   │   Why not Claude Code's own Projects?     two columns
────────────────────────────────────────────────────────────────────────────────────────────────────────
 Who it is for                        │   Who it is not for
────────────────────────────────────────────────────────────────────────────────────────────────────────
 ◉ Why I built it · four sentences · Anton Shubin · About →                       max-w-2xl
────────────────────────────────────────────────────────────────────────────────────────────────────────
 Hear when it opens      ☑ ☐ ☐ ☐ the opening checklist      [ you@example.com ] [Email me when it opens]
────────────────────────────────────────────────────────────────────────────────────────────────────────
 ◼ Issuemill · the tagline
 Product          Learn        The author            Legal       Email
 How it works     Blog         About                 Privacy     [ email    ] (Subscribe)
 Security         Docs         Setup for your team ↗ Terms
 Pricing          Glossary
 Compare
 Changelog
 🌐 English · Русский · Español · Deutsch · …            ◐ Theme            Owner sign in
```

**Stage 2:** the form becomes `[Install Issuemill]` with the one install command in a copy box
beside it, and `(Read the source on GitHub)`. A GitHub icon appears in the header. The closing band
becomes "Run it on your own backlog". The "today it runs only on my machine" line goes.

**Stage 3:** the button is `[Start a 14-day trial]` with `(Install it yourself, free)` and "No card.
Your runs stay on your machine." "Sign in" returns to the header as a quiet text link.

### Home: final text

**Page title:** Issuemill: Claude Code works through your GitHub issues

**Description:** Claude Code works through your GitHub issues on your own subscription. Code picks
the next issue, a reviewer passes each change, limits cap the spend.

**Headline:** Claude Code works through your GitHub issues while you are away

**Subhead:** Issuemill runs on your machine, on the Claude subscription you already pay for. Code
picks the next issue, a separate reviewer agent passes every change before it merges, and daily
limits decide how much runs. You hear from it only when a decision is yours.

| Stage | Main button | Second action | Status line |
| --- | --- | --- | --- |
| 1 | Email me when it opens | See how it works | Not open yet. Issuemill runs on my machine only; the source opens under AGPL-3.0 next. |
| 2 | Install Issuemill | Read the source on GitHub | Free and open source under AGPL-3.0. You run it on your own Linux machine. |
| 3 | Start a 14-day trial | Install it yourself, free | Hosted panel, 14 days free with no card. Your runs stay on your machine. |

**Built for running without you**

- **A reviewer before every merge.** The agent that wrote the change never approves it. A separate
  reviewer checks it against your written rules, and a fix round gets a fresh review.
- **Daily limits per account.** You set a dollar limit for each account. Once the day's runs have
  spent it, no new run starts; a run already going finishes.
- **A weekly quota that lasts the week.** Issuemill ranks work by how fast each account is using its
  weekly quota, so one busy Monday does not leave you with nothing on Thursday.
- **Needs you.** A run that needs a decision parks and waits. You answer in the panel, and your
  answer goes back into the issue's next run.

**From issue to merged change**

1. **You file the issue.** Write it on GitHub as you would for a colleague. Labels, milestones and
   "blocked by" links set its place in line.
2. **Code picks the next one.** Not a model: urgent work first, then the milestone due first, then
   the backlog. A blocked issue waits until its blocker closes.
3. **A lead run builds it.** Each issue gets its own Claude Code session in its own worktree, with a
   3-hour deadline. It opens a pull request.
4. **A reviewer passes it, or it asks you.** A separate reviewer agent checks the change. It merges
   once CI is green; anything it cannot decide goes to "Needs you".

**My own use, 6 November to 1 December 2026.** These are my runs on my own projects, not a
benchmark.
The block reads every value and both dates from `apps/mpa/numbers.json`, which a weekly task
refreshes ([docs/website-numbers.md](../../website-numbers.md)); the values below are that file's on
2026-12-02. Never type a number into the page.

| Number | Label | Field |
| --- | --- | --- |
| 1,461 | runs, across 12 of my projects | `runs.total`, `projects` |
| 910 | pull requests merged | `mergedPrs.total` |
| 417 of 907 | passed review the first time | `mergedPrs.firstRoundPasses`, `mergedPrs.reviewed` |
| $5.01 | median cost of a merged pull request at API prices; I paid subscriptions instead | `costPerMergedPr.medianCents` |

Caption: 21 runs stopped to ask me, 108 waited on other issues, and 7 failed (`runs.blocked`,
`runs.waiting`, `runs.failed`). Link: "How I count these", to the section of the cost post that
explains the counting.

The block does not show `runs.done` (279) and `runs.parked` (1,046) as "finished" and "unfinished":
`runs.parked` mixes runs that handed their merge on with runs that handed off to a follow-up run,
and the file does not split them. Merged pull requests are the outcome a reader can check.

**Who it is for.** You already pay for Claude Code, you have more GitHub issues than time, and you
have tried `claude -p` in a loop or in GitHub Actions. You want the work done without watching it,
and without the weekly quota gone by Tuesday.

**Who it is not for.** Your issues are one line long, or you have no CI that can tell a good change
from a bad one. You work on GitLab, or with an agent other than Claude Code. You want nothing
running on a machine of your own. You want to read every pull request before it merges. Then one of
these tools fits you better. At stage 1, add: You need it today. Nobody but me can run it yet.

**Why I built it** (a draft for you to rewrite; the story in the first sentence is my guess). I'm
Anton. I ran Claude Code by hand on my own projects until reviewing and restarting runs took more of
my day than the code did. Issuemill is what I use now: it works through my issues, and most mornings
I only answer what it parked for me. It is still rough in places, and I write about what breaks on
the blog.

| Stage | Closing heading | Text | Button |
| --- | --- | --- | --- |
| 1 | Hear when it opens | One short email when the source opens, and nothing else unless you ask for it. | Email me when it opens |
| 2 | Run it on your own backlog | Install it on your machine, point it at one repository, and set the day's limit to a few dollars first. | Install Issuemill |
| 3 | Try the hosted panel | 14 days, no card. The runner stays on your machine with your own Claude login. | Start a 14-day trial |

## Pricing

The page tells a business reader what each of the four offers costs, what they also pay others,
and what stays theirs. It names no cloud, sign-up, trial or live demo, and draws no stage. Every
price and date comes from `apps/mpa/services.ts`; the English text is the `Pricing.*` keys in
`i18n/site/en.ts`, which reuse the home page's offer names and the service pages' cost rows.
Payment terms, refunds, a cancellation notice and what raises a "from" price stay off the page until
the owner gives them.

### Pricing at 390 px

```
◼ Issuemill                ≡  [Write to me]
──────────────────────────────────────
Issuemill / Pricing                      breadcrumb
What it costs to have AI agents          h1
build your software
The software is free. You pay me only    lead
for the work you want done, and you
pay Anthropic and your host directly.
──────────────────────────────────────
The offers, step by step                 #offers; plan cards, none highlighted
┌ Run it yourself ───────────────────┐
  For a team with a developer, …         who it fits
  Free
  (Technical details for your developer) → /developers
└────────────────────────────────────┘
┌ Setup on your server ──────────────┐
  For a business that wants it running …
  $1,500 once
  [Ask about this]                       → /contact?service=setup
  (Pilot) $900 for the first five. …     only while PILOT_OPEN
  What's included →                      → the service page
└────────────────────────────────────┘
┌ I run it for you ──────────────────┐
  from $2,000 a month
  · I quote the exact price after we talk about your projects.
  [Ask about this]
  What's included →
└────────────────────────────────────┘
┌ AI workflow for your team ─────────┐   as above, from $6,000
└────────────────────────────────────┘
──────────────────────────────────────
What you also pay others                 #costs; a table with a caption
  Claude Team Premium · your server · the software (free)
  why Team and not Max · why that server
  I add nothing on top of these prices.
  · Checked on <date>: Claude, Anthropic's terms, the server (links)
──────────────────────────────────────
Who owns what                            #yours, three ticks
If you stop                              #stop, two ticks
──────────────────────────────────────
Questions                                #questions, five disclosures
▸ Why do I pay Anthropic myself?
▸ Can I start with the free version and buy setup later?
▸ What does the setup include?           + "The setup, step by step →"
▸ What raises a "from" price?
▸ Is there a cloud version?
──────────────────────────────────────
Not sure which fits?                     closing band
Tell me what you need built.
[          Write to me          ]
```

### Pricing at 1440 px

```
◼ Issuemill   How it works   Security   Pricing   Developers   Blog      🌐 ▾   [Write to me]
──────────────────────────────────────────────────────────────────────────────────────────────
 Issuemill / Pricing                                                   breadcrumb
 What it costs to have AI agents build your software                   h1; lead max-w-2xl
 The software is free. You pay me only for the work you want done, …
──────────────────────────────────────────────────────────────────────────────────────────────
 The offers, step by step                        four columns from xl, two from md; the rows
 ┌ Run it yourself ┐ ┌ Setup on your ──┐ ┌ I run it for ───┐ ┌ AI workflow ────┐  of every card
 │ who it fits     │ │ who it fits     │ │ who it fits     │ │ who it fits     │  line up (subgrid)
 │ Free            │ │ $1,500 once     │ │ from $2,000/mo  │ │ from $6,000     │
 │                 │ │                 │ │ · quote after … │ │ · quote after … │
 │ (Technical …)   │ │ [Ask about this]│ │ [Ask about this]│ │ [Ask about this]│
 │                 │ │ (Pilot) $900 …  │ │ What's included │ │ What's included │
 │                 │ │ What's included │ │                 │ │                 │
 └─────────────────┘ └─────────────────┘ └─────────────────┘ └─────────────────┘
──────────────────────────────────────────────────────────────────────────────────────────────
 What you also pay others             the table, its notes and sources, max-w-4xl
──────────────────────────────────────────────────────────────────────────────────────────────
 Who owns what                 │ If you stop                          two columns from lg
──────────────────────────────────────────────────────────────────────────────────────────────
 Questions                                                            max-w-3xl column
──────────────────────────────────────────────────────────────────────────────────────────────
 Not sure which fits? Tell me what you need built.                    [Write to me]
```

The structured data is the `WebPage`, an `OfferCatalog` with one `Offer` per card (and the pilot's
only while `PILOT_OPEN`), the `FAQPage` of the five questions and the breadcrumbs, dated by
`SERVICES_UPDATED`.


## The shared template for the new pages

How it works, Security, About, the Claude Code comparison, Install and the glossary share one
template, so they read as one site and each is built once.

```
390                                  1440
──────────────────────────────       ───────────────────────────────────────────────────────────
header                               header
──────────────────────────────       ───────────────────────────────────────────────────────────
Issuemill › Security                Issuemill › Security
Is unattended Claude Code            Is unattended Claude Code safe?                 h1
safe?                                lead, max-w-2xl
lead                                 By Anton Shubin · Updated 1 Dec 2026
By Anton Shubin · Updated            · stage note, such as "Not open yet"
· stage note                         ───────────────────────────────────┬───────────────────────
──────────────────────────────       ┌ In short ───────────────────────┐ │ On this page
┌ In short ──────────────────┐       │ at most 5 points, answer first  │ │ What a run can touch
  at most 5 points                   └─────────────────────────────────┘ │ How a run is stopped
└────────────────────────────┘       ## What a run can touch             │ What the reviewer misses
▸ On this page                       label | value and a hint, in rows   │ Questions
## What a run can touch              ## How a run is stopped             │ (sticky, from 1280 px)
rows, stacked                        text and ▒ a real screen ▒          │
## How a run is stopped              ## What the reviewer misses         │
▒ a real screen ▒                    text, max-w-2xl                     │
## Questions                         ## Questions                        │
▸ …  ▸ …                             ───────────────────────────────────┴───────────────────────
──────────────────────────────       closing band, by stage: [Email me when it opens]
closing band, by stage               ───────────────────────────────────────────────────────────
Read next: 2 links                   Read next: How it works → · Compare →
──────────────────────────────       ───────────────────────────────────────────────────────────
footer                               footer
```

**What fills the body on each page:**

- **How it works:** the four steps with a real screen each, then one section per mechanism, each
  linking to its own page.
- **Security:** "What a run can touch", "How a run is stopped", "What the reviewer misses", "Where
  your login and code stay".
- **Claude Code comparison:** a table in a scrolling region that takes keyboard focus, then "When
  Anthropic's own is the better pick".
- **About:** a portrait beside the heading, how you earn, what happens to the project if you stop,
  how to reach you.
- **Install** (from stage 2): a requirements checklist, numbered steps with a copy box each, "Check
  it works", "Something went wrong".
- **Glossary:** a list of definitions with one link target per term.

**The opening paragraph of each page**

**How it works** (title: How Issuemill works: from GitHub issue to merged change). Issuemill reads
your open GitHub issues, orders them in code and starts one Claude Code lead run per issue on your
machine. The lead opens a pull request, a separate reviewer agent checks it, and it merges when CI
is green. A run that needs you parks with a handoff, and the next run starts from it. Below is each
step, with the limits and deadlines that hold it in place.

**Security** (title: Issuemill security: what runs where, and what it can touch). Every run happens
on your machine, with your Claude login and your GitHub access, so a run can do what you could do
in that repository. Issuemill limits that from outside the run: each one has a deadline and caps on
memory and processes, no change merges before a separate reviewer passes it, and nothing merges on a
red CI. Your Claude login never leaves your machine.

**About** (title: About Issuemill and the developer who builds it). I'm Anton Shubin, a developer
who builds software with AI agents under written rules. I built Issuemill for my own projects, and
it has run them since November 2026. It is free software under AGPL-3.0, built on Seed, my open SaaS
starter. This page says who I am, how it is funded, and how to reach me.

**Comparison** (title: Issuemill or Claude Code Projects and scheduled tasks). Claude Code's own
Projects, cloud scheduled tasks and auto-fix come with your plan and run on Anthropic's cloud. If
they cover your work, use them: there is nothing to install. Issuemill differs in four places: code
picks the next issue from your labels, milestones and blocked-by links; a separate reviewer must
pass each change; a dollar limit holds each account each day; and runs use your own machine, tools
and CI. I build Issuemill, so I am not neutral; every fact about Anthropic's tools links to its
page, with the date I checked it.

**Install** (title: Install Issuemill on your own Linux machine). You need a Linux machine that
stays on, Docker, Claude Code signed in to your account, and the GitHub CLI signed in to yours.
Start with one repository and a day's limit of a few dollars, watch the first runs, then add more.
The time it takes is filled in from the pilots, not guessed.

## The email form

One form, used in the hero, the closing band and the footer.

| String | Text |
| --- | --- |
| Label | Email |
| Placeholder | you@example.com |
| Button | Email me new posts (the footer and the blog) · on `/developers`, by stage: Email me when it opens (stage 1) · Subscribe (stages 2 and 3) |
| Note under the field | One short email when something ships. You confirm first, and every email has an unsubscribe link. |
| While sending | Sending… |
| Success, heading | Check your inbox |
| Success, text | I sent a link to confirm your address. It works for three days. |
| Invalid address | Enter an email address, like name@example.com. |
| Server error | Couldn't send the link. Your address was not saved, so try again in a minute. |

**States:**

- **Without JavaScript,** it is a real form post; the page comes back scrolled to the form with the
  result in place.
- **On an error,** the typed address is kept, the message is tied to the field and focus moves to
  the field.
- **On success,** the form is replaced by the "Check your inbox" message.
- **An address already on the list** gets the same success message, so the form never tells a
  stranger whether someone's address is subscribed.
- **A hidden field** catches bots; no captcha.

## States every page draws

- **No JavaScript:** every link and form works; the step tabs become four stacked steps; the video
  is a poster with a link.
- **Long text:** German and Russian strings at 320 px and at 200% zoom; the header button may wrap
  to two lines but never truncates.
- **Right to left:** Arabic mirrors the layout; code, email addresses and numbers stay left to
  right.
- **Dark theme:** every screenshot has a dark capture, swapped by theme without a flash.
- **No posts yet:** the Blog link and the "From the blog" section are not drawn. An English post
  shown in another language carries an "English" badge.
- **The video fails or is slow:** the poster and the transcript remain; nothing loads until the
  visitor asks.
- **Focus:** visible on every control; the tab order follows the page.

## Components

From preact-components as it is: the page hero for inner pages, breadcrumbs, the "In short" box,
steps, the screen tour, the window frame, number tiles, plan cards, the comparison table, the
question list, the fact list, notices, badges, the copy box, post lists, the checklist.

**Added to the library first, in their own pull request with a design-language entry:**

- **A home hero** with a media slot: heading, subhead, an action slot, a proof line, and a screen
  beside the text from 1024 px and under it on a phone, mirrored right to left. Today every site
  draws its own.
- **The email form** with the states above. It lives only in Seed's own screens today, so every
  product built on Seed would copy it.

The "what you pay Anthropic" figure is two plain cards for now; it moves to the library only when a
second product needs it.

## Words

| Use | Avoid | Why |
| --- | --- | --- |
| run, lead run | job, task | One word for one Claude Code start |
| it runs Claude Code | watches, monitors | It does the work; the panel is the window |
| daily limit | budget, cap | The product calls it a limit; "budget" is the removed feature |
| weekly quota | weekly limit, usage cap | Anthropic's allowance, kept apart from your dollar limit |
| weekly pace | throttling | It ranks work; it stops nothing |
| account        | key, token, credentials | Never suggest Issuemill holds a login |
| Now, Limits, Runs, Spend | dashboard | The screens' real names |
| Needs you | inbox, approvals | One name for the panel and the push |
| parks, parked | paused, stuck | A parked run continues from its handoff |
| blocked | failed, for a blocked issue | Different outcomes, counted apart |
| reviewer agent | AI review, guardrails | A separate agent that must pass the change |
| merges when CI is green | auto-merge | Avoids GitHub's own feature name |
| the source opens | launch, go live | Matches the stage |
| I | we, our team | One person builds it |

Seed's leftover strings break this list today: the blog intro, the blog's share image
(`apps/mpa/og-images.ts`), the subscribe form and the unsubscribe page say "we".
