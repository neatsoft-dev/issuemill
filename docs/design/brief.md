# Ringmaster: design brief

What every screen of Ringmaster is for and how it should feel. The house style (type, spacing,
shell, components) is preact-components' `docs/design-language.md`; this page says only what is
Ringmaster's own. The website's positioning, offers and stages come from
[website/report.md](website/report.md); where the two differ, the report's "Decided by the owner"
list wins.

## Who it is for

- **The owner today**: one developer whose coding agents work through his GitHub issues on his own
  machine, headless. He is the only person who signs in; sign-up is closed. He opens the app to see
  what runs now, answer what waits on him, and set the limits.
- **Developers who self-host it later**: a developer or small-team lead who already pays for
  Claude Code, has more written GitHub issues than time, and has CI that tells a good change from a
  bad one. Ringmaster is free and AGPL-3.0, with every feature; they install it once the source
  opens.
- **Business people on the website**: a founder or an operations lead with little or no technical
  background, who wants software built or a company automated and wants the owner to run it for
  them. The home page speaks to them; the `/developers` page is the deep dive for the developers
  above.
- **The operator**: the owner again, in the admin panel, answering "what happened, and what can I
  do about it".

## Its job

Ringmaster works through your GitHub issues with Claude Code, on your own machine and the
subscription you already pay for. Code picks the next issue, a separate reviewer agent passes every
change before it merges, and no new run starts once the day's limit is spent. The product runs the
work; the app is the window onto it, so the owner never reads a terminal to know what his agents
do and is asked only for the decisions that are his.

The public website has one job: say in five seconds what Ringmaster does, show it working (a video
on every main page, real screens and the owner's own dated numbers), and give a way to reach the
owner and order a setup or a managed service. It shows no sign-in link and no cloud price: there is
no cloud. It says only what is true at its current stage (closed, source open), as the report's
"Stages" section sets out.

## Voice

- Plain, calm and exact. Say what happened and what to do next; no "Oops", no exclamation marks, no
  jokes in errors.
- Lead with what stops it, then what it does: the reviewer, the limits and "Needs you" come before
  the count of finished issues.
- Honest about limits. What is not built yet, or not open, the screen says in one line; no invented
  numbers, features or quotes. A daily limit stops new runs, not a run already going, so no copy
  promises a day never ends above its limit. Runs that stopped to ask are shown, not hidden.
- Inside Anthropic's terms: nothing reads as a way around a plan's limits, and wherever logins come
  up, one line says runs use the person's own Claude login, which the owner never sees or stores.
- Sentence case, digits for numbers, one wording per action across the app.
- On the home page, no developer word goes unexplained. On `/developers` and the blog, Ringmaster
  speaks as one developer to another. Inside the app it stays out of the way and speaks about the
  runs, not about itself.
- Pair the name with what it is in titles ("Ringmaster: Claude Code works through your GitHub
  issues"), since other tools share the name. The name may change, so the website writes it only
  through its one config value.

## Brand

- Hue: teal, 200°. Accent `oklch(0.45 0.07 200)` (`#156165`), set as `--color-primary` and
  `--color-accent` in `libs/ui/brand.css`; a white label reads at 7:1 on it. Dark mode is the
  house ink palette with the same hue.
- The brand mark is the house construction: a rounded square in the brand hue with a white glyph,
  then "Ringmaster" in Geist 500. It appears on the public website and the signed-out screens; a
  signed-in page carries no brand, because the frame is the library's `AppShell`, the same in every
  app of the house.
- The admin panel is told apart by a neutral gray "Admin" badge beside the mark, never by a second
  accent.
- The accent marks the one primary action and "current". Status colours are never teal.

## Reference products

- **Linear**: restraint, one accent, near-black dark mode, keyboard first. The bar for the app.
- **GitHub Actions run view**: a live log and a status per step that a reader trusts at a glance.
  The bar for a run's page.
- **Plausible**: an open-source product with honest copy, its own numbers in public and a page a
  reader can skim in a minute. The bar for the public website's tone.
