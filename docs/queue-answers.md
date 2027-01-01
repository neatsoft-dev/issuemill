### Answers posted on GitHub

Every pass, before the answered decisions below and the tick's lock, posts each live
answer to Now's "Needs you" (`ask_answers`, [engine-asks.md](engine-asks.md#answers-to-needs-you))
once as a comment on its issue (`answer-comments.ts`), oldest first, so the issue keeps the owner's
choice. The issue is the ask's, from this instance's `asks` or else the mirrored `engine_asks`, or
a blocked item's own. A note on an ask with no issue is filed as an issue instead
([Notes filed as issues](#notes-filed-as-issues)); any other answer to such an ask stays unmarked.
The comment is the old engine's, with a marker:

```markdown
<!-- agent -->

The owner answered this question on the run dashboard.

> Ship v2?

Answer:

> Picked "Ship".

<!-- owner-answer <answer id> -->
```

Mark done says "The owner marked this done" and `Note:`; the question is left out for a blocked
item, and the label and quote when there is no note. Each answer takes one short transaction that
locks its row while it is live and not yet commented, reads the issue, posts and sets
`ask_answers.commented_at`. Undo waits for the transaction. When the issue's comments already
hold the owner's marker, the pass skips the post and still records publication.
Unlike the old engine, the comment goes on the issue, never on a run's
pull request.

- An `outside` or `injection` ask's answer is marked without a comment, so a stranger's or an
  injected text is never quoted as the owner's words.
- An issue the owner did not open gets no comment; the answer is marked and the line is
  `left the owner's answer unposted: <issue> is not the owner's`.
- The comment goes through the secret scan of pushes (`gitleaks`) first. When the scan refuses it,
  nothing is posted, the answer stays unmarked, and the line is
  `could not post the owner's answer on <issue>: the secret scan refused it`.
- When GitHub fails to show the issue or post, the line is
  `could not post the owner's answer on <issue>: <error>` (at most 300 characters of error),
  the answer stays unmarked, and the next pass tries again.
- After the post, an answer to a `decision` or `question` takes `needs-decision` off the issue,
  unless an open decision or question on that issue in `asks` or `engine_asks` still needs an
  answer. The pass locks the answer it posts against Undo. Another answer counts only once posted
  or applied, and never if undone. A GitHub question's own mirror (source
  `github:question:…`) does not count as a separate decision. If sync has opened a new question
  for a label reapplied after the latest pending answer, cleanup drops the old request and leaves
  the new label in place. The post records the labelled issue in
  `ask_answers.pending_decision_issue`. After all posts commit, the pass retries outstanding
  labels once per issue, including when Mark done settled the last question. A failed lookup or
  removal logs `could not remove needs-decision from <issue>: <error>`. Only cleanup retries.
  Undo stays unavailable.

### Notes filed as issues

Right after the answers are posted, each live answer whose ask (in `asks`, else `engine_asks`) has
no issue, is neither `outside` nor `injection` and carries a note that is not blank is filed once as
an issue in `<owner>/<the ask's project>`, oldest first (`owner-notes.ts`), so an idea the owner
typed on Now is not lost. The title is the question's first line without Markdown marks, at most 80
characters (`The owner's note` when it is empty). The body starts with `<!-- agent -->` and a hidden
`issue-origin` record. Next come
the date of the answer, the picked option and the note quoted, the question, the context when there
is one, and the marker `<!-- owner-note <answer id> -->`. The labels are `p2-high`, `enhancement`
and `origin-owner`, created first when the repository lacks one; if GitHub still refuses a label,
the origin label is dropped first and the rest only if that does not help.

Each note takes one short transaction that locks its row while it is live and not yet commented.
It first looks for an issue of the owner's whose body holds the marker: in the repository's newest
100 issues, open or closed, because GitHub's search lags behind an issue just created, then by a
search. Only the answer's id goes into that search, never the owner's text. A found issue means a
pass crashed after its create: it is taken and nothing is filed. Otherwise the title and body go
through the secret scan, then `gh issue create`. Then `ask_answers.commented_at` is set, so Undo
refuses it, as it does a posted answer: the issue is public.

- The line is `filed the owner's note <answer id> as <issue>`, or `found …` for a found one.
- When the scan refuses it, nothing is filed, the answer stays unmarked, and the line is
  `could not file the owner's note <answer id>: the secret scan refused it`.
- When GitHub fails, the line is `could not file the owner's note <answer id>: <error>`, the answer
  stays unmarked, and the next pass tries again.

Two departures from the old engine. The issue is not queued at rank 0: the plan offers the focus
project's un-milestoned `p2-high` issues from its backlog, so it is queued like any other there,
and one in another project waits until that project is the focus. And the issue is
not written onto the ask, because `engine_asks` is a mirror the old engine overwrites; the line and
the marker link the two.

### Answered decisions

A lead that ends `blocked` on a decision leaves its item blocked, with the run's id on the row, and
the decision on Now's "Needs you". Before its lock and with no transaction open, every tick reads
the issues with a live answer (not undone) to an open decision of a run whose item is still blocked
on that run. If another decision or question still needs an answer under the
[posting rule](#answers-posted-on-github), the tick leaves the label alone and keeps the item
blocked even if the label is absent. Otherwise it removes `needs-decision` if present, because the
plan refuses an issue with that label. If GitHub cannot show the issue or remove the label, the
item stays blocked and its ask stays open. The tick logs `decision answer waits: <issue>: <error>`
and tries again on the next pass.

Right after it expires claims and also while paused, the tick applies the answers of the issues
that are ready; an answer that arrived after that read waits for the next pass. One update sets the
item to queued at rank 0, clears its reason, `waits_on` and lease, keeps `attempts` and `run_id`,
and appends this section to its handoff:

```markdown
## The owner's decision

Question:

> Ship v2?

Answer:

> Picked "Ship".
>
> The note, when there is one.
```

The kept `run_id` marks the lead's `in-progress` label, still on the issue, as this item's own
claim, so the same pass does not drop the item; the next claim replaces it.

The ask then closes with the answer stored on it, and the tick logs one `decision answered: <issue>`
line. The next lead run reads the section in its brief. A handoff stays within 65,536 characters:
the old handoff is shortened, never the section. An item that is no longer blocked on that run is
left alone and its ask stays open. Undo works only until the tick has applied the answer; after
that it is refused as undone already, and an Undo that commits while a pass runs fails that pass,
so the next one reads the undone answer.
