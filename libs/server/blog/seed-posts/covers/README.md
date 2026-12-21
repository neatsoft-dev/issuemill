# Covers of the blog's posts

Every post of the website's blog has one cover: an editorial illustration hand-written as SVG code
in one house style, so the blog list and link previews read as one set. Each post has one file,
`<slug>.svg`, with `viewBox="0 0 1600 900"` (16:9): sharp at every width, so the pages need no
smaller copies. Its link preview is a card, `../og/<slug>.jpg` (1200×630), that the same script
crops from the middle of the SVG.

Translations share their original's cover: a post with a `translationOf` slug uses the file of
the slug it translates and has no cover of its own, but has a card of its own in `og/` (a copy of
its original's).

The website serves a cover from its own origin, so an SVG opened at its address could run script.
Two locks stop it. `checkCoverSvg` in `blog-cover.ts` searches the text for what it refuses:
script, event attributes, `<foreignObject>`, `<image>`, `<text>`, `<meta>`, a namespace other
than SVG and xlink, `javascript:`, `@import`, an `href` or `url(` that does not start with `#`,
a `<!DOCTYPE`, numeric character references and backslash escapes. It is a list of patterns, not
a parser, so a reviewer still looks at each cover. `blog-cover.test.ts` runs it over every
committed cover, so a hand edit that adds one fails the check. The covers route sends each SVG
with a Content-Security-Policy that blocks script.

`webp-route-fixture.webp` is no post's cover: it is one white pixel that proves the covers route
still serves WebP, the format of covers that products drew before SVG.

## The house style

`HOUSE_STYLE` in `blog-cover.ts` is the source; the script sends it before every scene.

- Flat vector shapes in a gentle isometric view, soft paper grain, soft shadows and generous empty
  space, with a light visual joke that lands the post's point.
- The agents, when a scene has them, are small friendly faceless robots of simple shapes.
- One accent, the brand's deep teal (`#1F5F66`, near `oklch(0.45 0.07 200)` in
  `libs/ui/brand.css`), with its aqua tints, warm greys and charcoal, on a muted blue-grey
  background, so the picture sits well on the site's light and dark themes alike.
- Never text, letters or numbers, logos or brand marks, code, screenshots, interface mockups,
  real people, faces or photorealism.

## Making a cover for a new post

Read the post, pick one scene that shows its point as a metaphor, and run, from the repository
root, on a machine where the Codex CLI (`codex`) and ImageMagick (`magick`) are installed and
Codex is signed in:

```sh
deno task blog:cover <slug> "A small robot asleep in a hammock strung between two server racks, while a second robot keeps working at a desk below."
```

The script runs `codex exec` in this folder, where its sandbox lets it write, and asks it to
hand-write the house style and the scene as one SVG, with no image tool, no download and no
`<text>`, into `.<slug>.draft.svg`. It checks the draft with `checkCoverSvg`, keeps it as
`<slug>.svg` and removes the draft either way; a draft that breaks a rule fails the run and names
the rule. Then it makes the card with `magick`: the SVG filled to 1200×630, the overflow cropped
from the middle, metadata stripped, JPEG quality 80, written to `../og/<slug>.jpg`. A cover takes
three to five minutes, and each CLI stops after ten. The script prints the cover's path and which
CLI drew it.

When Codex cannot draw (it is not installed, its run fails, or it saves no draft), the script
tries Claude on Opus only if you passed `--account <name>` before the slug. It uses
`claude-as <name> -p … --model opus`. The final fallback is Gemini through
the Antigravity CLI (`agy -p … --model "Gemini 4 Neon (Medium)"`); one of the three must be
installed and signed in. A draft that breaks a rule is not handed on: the run fails with it.

Look at the result before you commit it, beside the other covers: open it in a browser, or
render it to a PNG at 1600×900. Run it again with a clearer scene when the picture is empty or
broken, shows a colour outside the palette, a style the set does not share, or not its scene.
Then add the post's alt text to the table below and set the post's `cover` (`covers/<slug>.svg`)
and `coverAlt`; each translation sets `coverAlt` in its own language, and its card in `../og/` is
a byte-identical copy of its original's.

## Alt text

What each cover shows, in one sentence; a post's `coverAlt` takes it. The last row is the figure
inside a post's text, which has no `cover` line.

| Slug                                               | Alt text                                                                                                                                                                                                                                                             |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ai-coding-agents-on-your-servers-day-by-day`      | A small robot carries a moving box into an open server rack as if moving into a new flat, while a person holds the rack door and a potted plant sits on top.                                                                                                         |
| `ai-reviewer-as-merge-gate`                        | Behind a lowered barrier at the start of a bridge, a small robot hands a parcel back to a courier robot, who hangs its head, while three other parcels ride a conveyor across the gorge.                                                                             |
| `claude-code-cost-per-merged-pull-request`         | A conveyor belt of small paper boats, each carrying one coin, ends in a boat that sinks under a tall wobbling tower of coins while a small robot with a clipboard scratches its head.                                                                                |
| `claude-code-github-actions-vs-own-server`         | A small robot works in a rented glass booth on a conveyor belt while an attendant robot holds up an hourglass; beside it, another robot sweeps out its own garden shed.                                                                                              |
| `claude-code-github-actions-vs-own-server-handoff` | On the left, a crane claw lifts a small robot off its half-built tower of blocks; on the right, a robot slips a bookmark into its notebook while a fresh robot arrives to carry on.                                                                                  |
| `claude-code-weekly-limit-pacing`                  | A small robot naps in a deck chair next to a battery that is still almost full, while parcels pile up behind it at the end of a stopped conveyor belt.                                                                                                               |
| `code-picks-the-next-issue-not-the-model`          | A robot fortune-teller beside its crystal ball holds out a paper slip to a turnstile that lets parcels through one at a time, while a parcel chained to an unfinished box waits beside it.                                                                           |
| `daily-retro-for-ai-agent-workflow`                | At night, a small robot at a desk reads a long paper list and pins notes to a board of machine parts while the other robots sleep in bunk beds behind it.                                                                                                            |
| `headless-claude-code-run-never-exits`             | A robot types at a desk while its paper scroll spills across the floor and a large hourglass runs low; a second robot slips a bookmark into the scroll and a third holds out a fresh blank page.                                                                     |
| `managed-ai-development-week-by-week`              | In a greenhouse, small robots tend four raised beds whose plants grow taller from left to right, one robot naps in a hammock above the third bed, and a person with a clipboard walks along the rows.                                                                |
| `non-technical-founder-ai-agents`                  | A person sketches a simple house on a large sheet of paper at a desk, while small robots build the real house from blocks behind them, and one robot turns around holding up two different doors for the person to choose from.                                      |
| `run-ai-coding-agents-yourself-or-hire-someone`    | Two identical workshops, each with a small robot building at a workbench: in the left one a person lies under the bench fixing a leaking pipe with a wrench, in the right one a person reads in an armchair while a helper robot with a toolbox fixes the same leak. |
| `running-claude-code-unattended-on-github-issues`  | At night, a small robot writes at a desk beside a tall stack of paper, while a second robot checks a finished box with a magnifying glass before it rolls out on a conveyor belt.                                                                                    |
| `what-ai-agents-cost-to-build-your-software`       | On a balance scale, a small robot stacking toy blocks into a little house rides high on the light pan, while the heavy pan sinks under a big hourglass and an empty office chair with a coffee mug on its seat.                                                      |
| `what-ai-agents-ship-unattended`                   | A small robot pushes a cart of finished parcels out through an open door on its own, while a second robot waits politely beside a locked door and a person walks over with the key.                                                                                  |
| `what-ai-agents-should-ask-a-human`                | A small robot holding a parcel rings the doorbell of a closed door, a spider web between its arm and the parcel, while the robots behind it keep a conveyor belt busy.                                                                                               |
| `worst-week-of-unattended-claude-code`             | A small robot on a stepladder sets one more block on top of a leaning tower whose bottom block is cracked, while a second robot kneels and pushes a tiny wooden wedge under it.                                                                                      |
