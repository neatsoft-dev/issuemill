# Ringmaster: design brief

What every screen of Ringmaster is for and how it should feel. The house style (type, spacing,
shell, components) is preact-components' `docs/design-language.md`; this page says only what is
Ringmaster's own.

## Who it is for

- **The owner today**: one developer whose Claude Code agents run headless on his own machine,
  each working through a GitHub issue. He is the only person who signs in; sign-up is closed. He
  opens the panel to see what runs now and what each run did.
- **Developers later**: people who run Claude Code agents headless and want the same panel
  without hosting it, through a paid cloud. Until sign-ups open, they meet Ringmaster on its
  public website, which shows a demo video, never a live demo, and links to the source.
- **The operator**: the owner again, in the admin panel, answering "what happened, and what can I
  do about it".

## Its job

Ringmaster is a realtime panel over headless Claude Code runs: every run, live, in one place, so
the owner never has to read a terminal to know what his agents are doing. The public website has
one job: say in five seconds what Ringmaster is, show it (the demo video, once it is recorded),
and offer the way to sign in and the source. It is free software under the AGPL-3.0.

## Voice

- Plain, calm and exact. Say what happened and what to do next; no "Oops", no exclamation marks, no
  jokes in errors.
- Honest about limits. What is not built yet, or not open to sign-up, the screen says so in one
  line; no invented numbers, features or quotes.
- Sentence case, digits for numbers, one wording per action across the app.
- On the website, Ringmaster speaks as one developer to another about agents and their runs. Inside
  the app it stays out of the way and speaks about the runs, not about itself.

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

- **Linear**: restraint, one accent, near-black dark mode, keyboard first.
- **GitHub Actions run view**: a live log and a status per step that a reader trusts at a glance.
  The bar for a run's page.
- **Plausible**: an open-source product with honest copy and a page a reader can skim in a
  minute. The bar for the public website's tone.
