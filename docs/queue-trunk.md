# Trunk-based landings

Projects with a long pull-request check pipeline can land reviewed work onto a `trunk` branch first,
using a fast per-project check, and let a later snapshot pull request carry the accumulated work to
`main`.

## Project setting

Enable trunk-based landings on a project by setting `trunk_check` on its `queue_projects` row (see
`deno task engine:settings`). The value must be a valid `deno task` name matching `TrunkCheckName`
(1–64 ASCII characters, starting with a letter or digit). When `trunk_check` is unset, `engine:land`
refuses to land for that project.

## `deno task engine:land`

From a host shell, set `DB_HOST` and `DB_PORT` so Deno can build the network permission before
loading the env file:

```sh
DB_HOST=127.0.0.1 DB_PORT=5442 deno task engine:land <owner/repo#n> <branch> <title> [--refs-only] [--reverts <commit>]
```

- `<owner/repo#n>` — the issue the reviewed branch implements.
- `<branch>` — the pushed branch name on GitHub (never `main`, the default branch, or `trunk`).
- `<title>` — a single-line commit subject with no control characters and no GitHub closing keyword
  (`closes #n`, `fixes owner/repo#n`, `resolves https://github.com/.../issues/n`, etc.) so a trunk
  commit cannot close an issue before the snapshot reaches `main`.
- `--refs-only` — adds `Issuemill-Refs-Only: true` so the later snapshot pull request references
  the issue instead of closing it.
- `--reverts <commit>` — adds `Issuemill-Reverts: <40-hex sha>` naming an earlier trunk commit this
  landing reverts.

The command prints one JSON line (`{ "success": true, "alreadyLanded": boolean, "commit": "<sha>",
"reviewed": "<sha>" }` or `{ "success": false, "error": "..." }`) and exits 0 on success or 1 on
refusal.

## Steps

1. **Check project rule.** Read `queue_projects.trunk_check` from Postgres and verify it is set and
   valid.
2. **Verify branch tip and reviewer gate.** Read `branch`'s tip SHA from GitHub and verify that
   `gatePassedHead` on `<owner/repo#n>` matches that exact SHA.
3. **Check idempotency and squash in a scratch worktree.** Compare `defaultBranch...trunk` via
   GitHub's paginated compare endpoint and parse active landings with `readTrunkLandings`. If an
   active (non-reverted) landing already carries the reviewed SHA, return success without adding a
   commit. Otherwise fetch `origin/trunk` (or `origin/<defaultBranch>` when `trunk` does not exist
   yet) and `<branch>` into private refs, confirm the fetched head still equals the verified SHA,
   squash that exact SHA onto the base, and commit with the formatted trailers.
4. **Fail-closed secret scan.** Scan the commit message and added diff lines with `gitleaks detect
   --no-git` on a private file in `/tmp` using built-in rules. Any finding, missing binary or
   scanner error refuses the landing without printing any matched value.
5. **Run the quick check.** Run `deno task <trunk_check>` in the scratch worktree under a 10-minute
   deadline with the scrubbed environment (`scrubbedRun` — no database login or GitHub token).
6. **Push without force.** Push `HEAD` to `refs/heads/trunk` with `--no-verify` (never forced). If
   another landing moved `origin/trunk` meanwhile (non-fast-forward), retry from step 3 up to 3
   attempts total.

The source branch is never deleted by `engine:land`: `rescue.ts` would push it back if deleted
early, and the snapshot step removes it after the work reaches `main`.

## Commit trailers and reader semantics

Every commit `engine:land` creates ends with a trailer block after a blank line:

```text
<title>

Issuemill-Issue: owner/repo#n
Issuemill-Reviewed: <40-hex sha>
Issuemill-Branch: <branch>
Issuemill-Refs-Only: true
Issuemill-Reverts: <40-hex sha>
```

`readTrunkLandings` (`libs/server/engine-queue/trunk-landings.ts`) reads the commits `trunk` has
and `main` lacks (oldest-first from GitHub's compare endpoint) by walking **newest first**:

- A commit whose trailing trailer block is missing required trailers or has malformed values is
  recorded in `withoutTrailers` and not treated as a landing.
- If a commit's SHA is in the `reverted` set, it is dropped from `landings` and its own
  `Issuemill-Reverts` trailer is ignored (so a reverted revert restores the original landing).
- Otherwise, if it carries `Issuemill-Reverts`, that target SHA is added to `reverted`, and the
  commit stays in `landings`.

Both `landings` and `withoutTrailers` are returned in chronological (oldest-first) order.

## Refusals

- **Missing or invalid arguments / title / flags** — refuses before touching GitHub or git.
- **No `trunk_check` configured** — refuses for projects not opted into trunk-based landings.
- **Invalid `trunk_check` or unreadable check rules** — refuses when `trunk_check` fails
  `TrunkCheckName` validation or reading project check rules fails.
- **Missing branch or unmatched gate** — refuses when the branch does not exist, has no passed
  gate, has a newer commit than the gated SHA, or had its gate revoked by a newer `<!-- agent -->`
  comment.
- **Default branch** — refuses to land the repository's default branch onto `trunk`.
- **Branch moved after gate check (TOCTOU)** — refuses if the fetched branch head differs from the
  verified SHA.
- **Nothing to commit** — refuses when the branch introduces no changes onto the base branch.
- **Squash conflict or red quick check** — refuses and instructs the lead to merge `origin/trunk`
  into the branch and have it reviewed again.
- **Secret finding or scanner error** — refuses without printing any secret value, tells the caller
  to run `gitleaks git --redact --verbose` locally, and says to treat any matched value as exposed.
- **Truncated compare response** — `GitHub.compareCommits` fails closed if pagination stops before
  reaching `total_commits`.
- **Repeated push race** — refuses after 3 failed non-fast-forward attempts.
