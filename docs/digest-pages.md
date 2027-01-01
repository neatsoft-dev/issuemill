# Daily digest pages

The digest is not pushed to the phone. The SPA keeps every
stored digest (`digests`, [Engine report](engine-report.md#what-is-stored)) readable:

- `/digests` lists them, newest first by `(at, id)`, 30 at a time with "Show more". Each row shows
  the date, the window and how many issues merged. `j`/`k` move through the rows and Enter opens
  one.
- `/digests/:id` shows one digest's summary first, when it has one
  ([engine-report.md](engine-report.md#the-summary)), as plain agent text with no label, then its
  whole text, "Copy text", and links to the older and newer digest; `[` opens the older and `]`
  the newer.

Now's "Today" strip ends with a "Daily digests" link, and the palette has "Go to daily digests".
The rail has no entry ([ui-layout rule 12](design/ui-layout.md)).

## Who may read them

Only a signed-in operator (or above) with the second factor: the API serves them on the engine
route (`apps/api/routes/engine.ts`), which answers 404 to anyone else. A stored digest is one text
for the whole host, with every live group's section and every project's items, so it is cut by no
group: only an administrator who is a member of every live group (one with no project too) reads
it, as `seesEveryGroup` decides. Anyone else gets an empty list (`{ digests: [], next: null }`; a
`before` is 400, as for a digest that does not exist) and a 404 "Digest not found" on a page, the
same answers as when none is stored. Per-group digests do not exist yet. The text and the facts are
agent text that never went through the push's gitleaks scan, so no other route, cache, WebSocket
message or log carries them, and the SPA drops them on sign-out.

- `GET /api/engine/digests?before=<id>` answers `{ digests, next }`: rows of
  `{ id, at, since, done }`, never the text or the facts. `done` is the length of the facts'
  `done` list, `null` when there is none. `next` is the id to pass as `before`, `null` on the last
  page. A `before` that is no UUID or names no digest is 400.
- `GET /api/engine/digests/:id` answers `{ id, at, since, done, text, summary, previousId,
  previousAt, nextId, nextAt }`; `summary` is `null` when the digest has none. An id that is no UUID or names no digest is 404 "Digest not found".

## The text

The text renders as escaped text on its own lines. Only an address
`https://github.com/<owner>/<repo>/issues/<n>`, or of a pull request
(`https://github.com/<owner>/<repo>/pull/<n>`), becomes a link, with the address as its text
(`libs/ui/digests-screen.tsx`, `digestSegments`).
The summary above it, a few sentences, shows bold and inline code formatted, never as HTML, and links
only a pull request address, as `repo#n` (`AgentText`, `libs/ui/engine-parts.tsx`).
