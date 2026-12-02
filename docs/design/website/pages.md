# The Ringmaster website: wireframes and copy

Part of [the website requirements](report.md), which say why each page exists and which stage it belongs to.

**Read [the owner's decisions of 2026-12-01](report.md#decided-by-the-owner-on-2026-12-01) first: they override this file.** No page shows a sign-in link ("Owner sign in" below is gone), there is no cloud stage and no cloud price, the home page drawn here is now `/developers`, and the home page itself is written for business readers with `/contact` as its one action.

This file is the build spec for the home page, pricing and the shared template of the new pages: where things sit at 390 and 1440 px, every state, and the final English text. Stage 1 (closed) is drawn, because that is what ships first; the differences for stages 2 and 3 follow each drawing.

Legend: `[Button]` is the one filled button of a view, `(Button)` an outline or text button, `[ ____ ]` a field, `▒` a real screenshot, `·` muted small text, `▸` a closed disclosure.

## Home

The sections follow the order of a visitor's doubts: what is it, will it merge something bad or burn my quota, how does it work, is the proof real, is it allowed, is it for me, who is behind it.

### Home at 390 px, stage 1

```
◼ Ringmaster              ≡   [Email me when it opens]      sticky, 64 px; links in ≡
──────────────────────────────────────
Claude Code works through                h1, at most 3 lines
your GitHub issues while
you are away

Ringmaster runs on your machine, on      subhead, muted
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
Daily limits per Claude account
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
· 108 stopped to ask me, 21 blocked,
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
◼ Ringmaster    How it works   Security   Pricing   Blog            🌐 English ▾   [Email me when it opens]
────────────────────────────────────────────────────────────────────────────────────────────────────────
 text column, 5 of 12                         │  media, 7 of 12, top-aligned
 Claude Code works through your               │  ▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒
 GitHub issues while you are away             │  ▒ Now screen, real runs, light or dark by theme ▒
                                              │  ▒ Running 2 · Needs you 1 · Limits ▓▓▓░ 62%     ▒
 Ringmaster runs on your machine, on the      │  ▒ ● #164 Product screenshots     lead    $2.14  ▒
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
 every merge              Claude account         lasts the week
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
 · 108 runs stopped to ask me, 21 were blocked and 7 failed. Not a benchmark. How I count these →
────────────────────────────────────────────────────────────────────────────────────────────────────────
 Does this break Anthropic's terms?   │   Why not Claude Code's own Projects?     two columns
────────────────────────────────────────────────────────────────────────────────────────────────────────
 Who it is for                        │   Who it is not for
────────────────────────────────────────────────────────────────────────────────────────────────────────
 ◉ Why I built it · four sentences · Anton Shubin · About →                       max-w-2xl
────────────────────────────────────────────────────────────────────────────────────────────────────────
 Hear when it opens      ☑ ☐ ☐ ☐ the opening checklist      [ you@example.com ] [Email me when it opens]
────────────────────────────────────────────────────────────────────────────────────────────────────────
 ◼ Ringmaster · the tagline
 Product          Learn        The author            Legal       Email
 How it works     Blog         About                 Privacy     [ email    ] (Subscribe)
 Security         Docs         Setup for your team ↗ Terms
 Pricing          Glossary
 Compare
 Changelog
 🌐 English · Русский · Español · Deutsch · …            ◐ Theme            Owner sign in
```

**Stage 2:** the form becomes `[Install Ringmaster]` with the one install command in a copy box beside it, and `(Read the source on GitHub)`. A GitHub icon appears in the header. The closing band becomes "Run it on your own backlog". The "today it runs only on my machine" line goes.

**Stage 3:** the button is `[Start a 14-day trial]` with `(Install it yourself, free)` and "No card. Your runs stay on your machine." "Sign in" returns to the header as a quiet text link.

### Home: final text

**Page title:** Ringmaster: Claude Code works through your GitHub issues

**Description:** Claude Code works through your GitHub issues on your own subscription. Code picks the next issue, a reviewer passes each change, limits cap the spend.

**Headline:** Claude Code works through your GitHub issues while you are away

**Subhead:** Ringmaster runs on your machine, on the Claude subscription you already pay for. Code picks the next issue, a separate reviewer agent passes every change before it merges, and daily limits decide how much runs. You hear from it only when a decision is yours.

| Stage | Main button | Second action | Status line |
| --- | --- | --- | --- |
| 1 | Email me when it opens | See how it works | Not open yet. Ringmaster runs on my machine only; the source opens under AGPL-3.0 next. |
| 2 | Install Ringmaster | Read the source on GitHub | Free and open source under AGPL-3.0. You run it on your own Linux machine. |
| 3 | Start a 14-day trial | Install it yourself, free | Hosted panel, 14 days free with no card. Your runs stay on your machine. |

**Built for running without you**

- **A reviewer before every merge.** The agent that wrote the change never approves it. A separate reviewer checks it against your written rules, and a fix round gets a fresh review.
- **Daily limits per Claude account.** You set a dollar limit for each account. Once the day's runs have spent it, no new run starts; a run already going finishes.
- **A weekly quota that lasts the week.** Ringmaster ranks work by how fast each account is using its weekly quota, so one busy Monday does not leave you with nothing on Thursday.
- **Needs you.** A run that needs a decision parks and waits. You answer in the panel, and your answer goes back into the issue's next run.

**From issue to merged change**

1. **You file the issue.** Write it on GitHub as you would for a colleague. Labels, milestones and "blocked by" links set its place in line.
2. **Code picks the next one.** Not a model: urgent work first, then the milestone due first, then the backlog. A blocked issue waits until its blocker closes.
3. **A lead run builds it.** Each issue gets its own Claude Code session in its own worktree, with a 3-hour deadline. It opens a pull request.
4. **A reviewer passes it, or it asks you.** A separate reviewer agent checks the change. It merges once CI is green; anything it cannot decide goes to "Needs you".

**My own use, 6 November to 1 December 2026.** These are my runs on my own projects, not a benchmark.
The block reads every value and both dates from `apps/mpa/numbers.json`, which a weekly task
refreshes ([docs/website-numbers.md](../../website-numbers.md)); the values below are that file's on
2026-12-02. Never type a number into the page.

| Number | Label | Field |
| --- | --- | --- |
| 1,461 | runs, across 12 of my projects | `runs.total`, `projects` |
| 910 | pull requests merged | `mergedPrs.total` |
| 417 of 907 | passed review the first time | `mergedPrs.firstRoundPasses`, `mergedPrs.reviewed` |
| $5.01 | median cost of a merged pull request at API prices; I paid subscriptions instead | `costPerMergedPr.medianCents` |

Caption: 108 runs stopped to ask me, 21 were blocked by something outside the run, and 7 failed
(`runs.waiting`, `runs.blocked`, `runs.failed`). Link: See how I count these.

The block does not show `runs.done` (279) and `runs.parked` (1,046) as "finished" and "unfinished":
`runs.parked` mixes runs that handed their merge on with runs that handed off to a follow-up run,
and the file does not split them. Merged pull requests are the outcome a reader can check.

**Who it is for.** You already pay for Claude Code, you have more GitHub issues than time, and you have tried `claude -p` in a loop or in GitHub Actions. You want the work done without watching it, and without the weekly quota gone by Tuesday.

**Who it is not for.** Your issues are one line long, or you have no CI that can tell a good change from a bad one. You work on GitLab, or with an agent other than Claude Code. You want nothing running on a machine of your own. You want to read every pull request before it merges. Then one of these tools fits you better. At stage 1, add: You need it today. Nobody but me can run it yet.

**Why I built it** (a draft for you to rewrite; the story in the first sentence is my guess). I'm Anton. I ran Claude Code by hand on my own projects until reviewing and restarting runs took more of my day than the code did. Ringmaster is what I use now: it works through my issues, and most mornings I only answer what it parked for me. It is still rough in places, and I write about what breaks on the blog.

| Stage | Closing heading | Text | Button |
| --- | --- | --- | --- |
| 1 | Hear when it opens | One short email when the source opens, and nothing else unless you ask for it. | Email me when it opens |
| 2 | Run it on your own backlog | Install it on your machine, point it at one repository, and set the day's limit to a few dollars first. | Install Ringmaster |
| 3 | Try the hosted panel | 14 days, no card. The runner stays on your machine with your own Claude login. | Start a 14-day trial |

## Pricing

### Pricing at 390 px, stage 1

```
◼ Ringmaster              ≡   [Email me when it opens]
──────────────────────────────────────
PRICING                                  eyebrow
Free to run yourself.                    h1
Pay only if you want it set up.
Your Claude subscription stays yours.    lead
· Nothing here can be bought today.      stage note
──────────────────────────────────────
┌ Self-hosted          (Not open yet) ┐  card 1
  Free · AGPL-3.0                        no large price figure
  ✓ Every feature, any number of runs
  ✓ Your machine, your subscription
  ✓ You keep it running and updated
  (Email me when it opens)               outline, full width
└──────────────────────────────────────┘
┌ Setup by me           (Five pilots) ┐  card 2
  $900 fixed
  ✓ Installed on your Linux machine
  ✓ Reviewer rules for your codebase
  ✓ Limits and priorities tuned
  ✓ First week of runs read together
  (Book a call ↗)
└──────────────────────────────────────┘
· Cloud: a hosted panel may come later,  one quiet row, not a card
  with runs still on your machine.
  Tell me if you would pay for it →
──────────────────────────────────────
What you pay Anthropic                   h2
┌ On your machine ────────────────────┐  two boxes, stacked
  the runner · claude · your login
  worktrees · your code
└──────────────────────────────────────┘
   Your Claude plan is billed by Anthropic.
   Ringmaster's price is never for Claude usage.
──────────────────────────────────────
Questions                                five, each a disclosure
▸ Does this break Anthropic's terms?
▸ What does a run cost?
▸ Why is self-hosting free?
▸ Does it merge without me?
▸ What happens when my weekly quota runs low?
──────────────────────────────────────
Hear when it opens                       the page's one filled button
[ you@example.com                  ]
[      Email me when it opens      ]
```

### Pricing at 1440 px, stage 2

```
◼ Ringmaster    How it works   Security   Pricing   Blog        🌐 ▾   GitHub   [Install Ringmaster]
────────────────────────────────────────────────────────────────────────────────────────────────────
 PRICING
 Free to run yourself. Pay only if you want it set up.                      h1; lead max-w-2xl
 Your Claude usage is always your own subscription; I never sell it.
────────────────────────────────────────────────────────────────────────────────────────────────────
 ╔ Self-hosted ═══════════════════╗   ┌ Setup by me ───────────────────┐   two cards, rows aligned
 ║ The whole product,             ║   │ I install it and tune it to    │   (taglines, prices, lists
 ║ on your machine                ║   │ your repositories              │   and buttons line up)
 ║ Free · AGPL-3.0                ║   │ $1,500 fixed                   │
 ║ ✓ Every feature, no limits     ║   │ ✓ Installed, up to 5 repos     │
 ║ ✓ Queue, reviewer, limits,     ║   │ ✓ Reviewer rules written       │
 ║   weekly pace, Needs you       ║   │   with you for your codebase   │
 ║ ✓ Digest, retro, chat, MCP     ║   │ ✓ Limits and priorities set    │
 ║ ✓ Your own Claude subscription ║   │ ✓ First week read together     │
 ║ [Install Ringmaster]           ║   │ ✓ 30 days of email help        │
 ║ · Needs Linux and Docker       ║   │ (Book the setup)               │
 ╚════════════════════════════════╝   └────────────────────────────────┘
 · Cloud: a hosted panel may come later, with runs still on your machine. Tell me if you would pay for it →
 · For a team: I set up the whole AI workflow, from $6,000 after a free call →
────────────────────────────────────────────────────────────────────────────────────────────────────
 What you pay Anthropic
 ┌ On your machine ───────────────────┐                    Stage 3 adds the second box:
 │ the runner · claude · your login   │   ⇄ queue, results  ┌ On my server (cloud only) ──────┐
 │ worktrees · your code              │                    │ queue · limits · panel · digest  │
 └────────────────────────────────────┘                    │ never your Claude login or code  │
                                                           └──────────────────────────────────┘
────────────────────────────────────────────────────────────────────────────────────────────────────
 Questions                                                                  max-w-2xl column
```

**Stage 3** adds a third card, Cloud, between the two and highlights it: the price for each runner, `[Start a 14-day trial]`, "No card. Nothing is charged automatically." A table under the cards then compares the three on where runs happen, who hosts the panel, updates, backups and help.

### Pricing: final text

**Page title:** Ringmaster pricing: free to self-host (stages 1 and 2); with the cloud price added at stage 3.

**Intro, stage 1:** Nothing is for sale yet except five pilot setups. When the source opens, the whole product is free to run on your own machine. Your Claude usage is always your own subscription; I never sell it.

**Intro, stage 2:** Ringmaster is free to run yourself: the whole product, under AGPL-3.0. If you would rather I set it up for you, that is a fixed price. Your Claude usage is always your own subscription; I never sell it.

**Intro, stage 3:** Run it yourself for free, or let me host the panel. Either way your runs stay on your machine and use your own Claude subscription.

**Small print, every stage:** Ringmaster never pays for, resells or routes your Claude usage. Runs draw on your own subscription and its limits. **Stage 2 adds:** Self-hosted is free under AGPL-3.0. If you change it and offer it to others over a network, you share your changes under the same licence.

**Does this break Anthropic's terms?** Ringmaster starts the unmodified `claude` command on your machine, signed in by you through Anthropic's own login. Anthropic's Claude Code docs name that case as allowed, and Ringmaster never collects or stores your Claude login. Those docs also say plan limits assume ordinary individual use, so heavy around-the-clock use is where Anthropic may step in. The daily limits are there partly for that. Read Anthropic's page yourself; it is the one that counts.

**What does a run cost?** On a subscription, nothing extra: it uses your plan's quota, like any Claude Code session. At API prices my lead runs averaged under $5 each in November, and a single lead run stops at $100 or 3 hours. The panel shows each run's cost at API prices, so you see what the quota bought.

**Why is self-hosting free?** Because the runs happen on your machine, on your subscription, and cost me nothing. I would rather many developers use it and tell me what breaks. The setup pays for my time; the product itself stays whole and free.

**Does it merge without me?** Only if you turn that on for a project. Then a change merges once the reviewer agent has passed it and CI is green. It asks you instead when a choice is yours, when a step cannot be undone, or when an issue came from someone else.

**What happens when my weekly quota runs low?** Work moves to the account with the most room left, so no account runs dry early. If Claude refuses a run for a usage limit, Ringmaster holds that account until the limit resets.

## The shared template for the new pages

How it works, Security, About, the Claude Code comparison, Install and the glossary share one template, so they read as one site and each is built once.

```
390                                  1440
──────────────────────────────       ───────────────────────────────────────────────────────────
header                               header
──────────────────────────────       ───────────────────────────────────────────────────────────
Ringmaster › Security                Ringmaster › Security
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

- **How it works:** the four steps with a real screen each, then one section per mechanism, each linking to its own page.
- **Security:** "What a run can touch", "How a run is stopped", "What the reviewer misses", "Where your login and code stay".
- **Claude Code comparison:** a table in a scrolling region that takes keyboard focus, then "When Anthropic's own is the better pick".
- **About:** a portrait beside the heading, how you earn, what happens to the project if you stop, how to reach you.
- **Install** (from stage 2): a requirements checklist, numbered steps with a copy box each, "Check it works", "Something went wrong".
- **Glossary:** a list of definitions with one link target per term.

**The opening paragraph of each page**

**How it works** (title: How Ringmaster works: from GitHub issue to merged change). Ringmaster reads your open GitHub issues, orders them in code and starts one Claude Code lead run per issue on your machine. The lead opens a pull request, a separate reviewer agent checks it, and it merges when CI is green. A run that needs you parks with a handoff, and the next run starts from it. Below is each step, with the limits and deadlines that hold it in place.

**Security** (title: Ringmaster security: what runs where, and what it can touch). Every run happens on your machine, with your Claude login and your GitHub access, so a run can do what you could do in that repository. Ringmaster limits that from outside the run: each one has a deadline and caps on memory and processes, no change merges before a separate reviewer passes it, and nothing merges on a red CI. Your Claude login never leaves your machine.

**About** (title: About Ringmaster and the developer who builds it). I'm Anton Shubin, a developer who builds software with AI agents under written rules. I built Ringmaster for my own projects, and it has run them since November 2026. It is free software under AGPL-3.0, built on Seed, my open SaaS starter. This page says who I am, how it is funded, and how to reach me.

**Comparison** (title: Ringmaster or Claude Code Projects and scheduled tasks). Claude Code's own Projects, cloud scheduled tasks and auto-fix come with your plan and run on Anthropic's cloud. If they cover your work, use them: there is nothing to install. Ringmaster differs in four places: code picks the next issue from your labels, milestones and blocked-by links; a separate reviewer must pass each change; a dollar limit holds each account each day; and runs use your own machine, tools and CI. I build Ringmaster, so I am not neutral; every fact about Anthropic's tools links to its page, with the date I checked it.

**Install** (title: Install Ringmaster on your own Linux machine). You need a Linux machine that stays on, Docker, Claude Code signed in to your account, and the GitHub CLI signed in to yours. Start with one repository and a day's limit of a few dollars, watch the first runs, then add more. The time it takes is filled in from the pilots, not guessed.

## The email form

One form, used in the hero, the closing band and the footer.

| String | Text |
| --- | --- |
| Label | Email |
| Placeholder | you@example.com |
| Button | Email me when it opens (stage 1) · Subscribe (stages 2 and 3) |
| Note under the field | One short email when something ships. You confirm first, and every email has an unsubscribe link. |
| While sending | Sending… |
| Success, heading | Check your inbox |
| Success, text | I sent a link to confirm your address. It works for three days. |
| Invalid address | Enter an email address, like name@example.com. |
| Server error | Couldn't send the link. Your address was not saved, so try again in a minute. |

**States:**

- **Without JavaScript,** it is a real form post; the page comes back scrolled to the form with the result in place.
- **On an error,** the typed address is kept, the message is tied to the field and focus moves to the field.
- **On success,** the form is replaced by the "Check your inbox" message.
- **An address already on the list** gets the same success message, so the form never tells a stranger whether someone's address is subscribed.
- **A hidden field** catches bots; no captcha.

## States every page draws

- **No JavaScript:** every link and form works; the step tabs become four stacked steps; the video is a poster with a link.
- **Long text:** German and Russian strings at 320 px and at 200% zoom; the header button may wrap to two lines but never truncates.
- **Right to left:** Arabic mirrors the layout; code, email addresses and numbers stay left to right.
- **Dark theme:** every screenshot has a dark capture, swapped by theme without a flash.
- **No posts yet:** the Blog link and the "From the blog" section are not drawn. An English post shown in another language carries an "English" badge.
- **The video fails or is slow:** the poster and the transcript remain; nothing loads until the visitor asks.
- **Focus:** visible on every control; the tab order follows the page.

## Components

From preact-components as it is: the page hero for inner pages, breadcrumbs, the "In short" box, steps, the screen tour, the window frame, number tiles, plan cards, the comparison table, the question list, the fact list, notices, badges, the copy box, post lists, the checklist.

**Added to the library first, in their own pull request with a design-language entry:**

- **A home hero** with a media slot: heading, subhead, an action slot, a proof line, and a screen beside the text from 1024 px and under it on a phone, mirrored right to left. Today every site draws its own.
- **The email form** with the states above. It lives only in Seed's own screens today, so every product built on Seed would copy it.

The "what you pay Anthropic" figure is two plain cards for now; it moves to the library only when a second product needs it.

## Words

| Use | Avoid | Why |
| --- | --- | --- |
| run, lead run | job, task | One word for one Claude Code start |
| it runs Claude Code | watches, monitors | It does the work; the panel is the window |
| daily limit | budget, cap | The product calls it a limit; "budget" is the removed feature |
| weekly quota | weekly limit, usage cap | Anthropic's allowance, kept apart from your dollar limit |
| weekly pace | throttling | It ranks work; it stops nothing |
| Claude account | key, token, credentials | Never suggest Ringmaster holds a login |
| Now, Limits, Runs, Spend | dashboard | The screens' real names |
| Needs you | inbox, approvals | One name for the panel and the push |
| parks, parked | paused, stuck | A parked run continues from its handoff |
| blocked | failed, for a blocked issue | Different outcomes, counted apart |
| reviewer agent | AI review, guardrails | A separate agent that must pass the change |
| merges when CI is green | auto-merge | Avoids GitHub's own feature name |
| the source opens | launch, go live | Matches the stage |
| I | we, our team | One person builds it |

Seed's leftover strings break this list today: the blog intro, the subscribe form and the unsubscribe page say "we", and the features pages and the share images (`apps/mpa/og-images.ts`) say "daily budget".
