/**
 * Notes filed as issues (docs/queue-answers.md, "Notes filed as issues"): a note the owner gives on
 * Now's "Needs you" to an ask with no issue becomes an issue in the ask's project, once, so the
 * idea is not lost. The wording is the old engine's `ownerNoteTitle` and `ownerNoteBody`
 * (`src/asks.ts`).
 *
 * @module
 */
import type postgres from "postgres"
import { issueHeader, originLabel } from "./issue-origin.ts"
import type { SecretScan } from "@server/engine-pushes/+lib.ts"
import { sqlCommentStore, why } from "./answer-comments.ts"
import { composeAnswer, quote } from "./answered.ts"
import type { GitHub } from "./github.ts"
import { ownerRepo } from "@server/engine-settings/install.ts"

/** The labels a filed note's issue gets, so the plan offers it from the backlog. */
export const NOTE_LABELS: readonly string[] = [`p2-high`, `enhancement`, originLabel(`note`)]

/** The longest title a note's issue gets. */
const NOTE_TITLE_CHARS = 80

/** A live answer with a note, to an ask with no issue, not filed yet. */
export interface PendingNote {
  id: string
  /** The ask's project; its issue goes to `<owner>/<project>`. */
  project: string
  option: string | null
  note: string
  question: string
  context: string
  answeredAt: Date
}

/** What the pass needs from the database. */
export interface NoteStore {
  locked(id: string, file: () => Promise<boolean>): Promise<boolean>
  /** The live answers not filed yet whose ask has no issue and a note, oldest first. */
  pending(): Promise<PendingNote[]>
}

/** The marker in a filed note's issue body, so a crash after the create never files it twice. */
export const noteMarker = (id: string) => `<!-- owner-note ${id} -->`

/** The issue title for `question`: its first line without Markdown marks, at most 80 characters. */
export function noteTitle(question: string): string {
  const line = question.trim().split(`\n`)[0].replace(/[*_`#>]/g, ``).replace(/\s+/g, ` `)
    .trim() || `The owner's note`
  return line.length > NOTE_TITLE_CHARS ? `${line.slice(0, NOTE_TITLE_CHARS - 1).trimEnd()}…` : line
}

/** The issue body `note` files: `<!-- agent -->` first, the owner's words quoted. */
export function noteBody(note: PendingNote): string {
  return [
    issueHeader(`note`),
    `Asked for by the owner, ${note.answeredAt.toISOString().slice(0, 10)}, on the run dashboard.`,
    quote(composeAnswer(note.option, note.note)),
    `The question it answers:`,
    quote(note.question),
    ...(note.context.trim() ? [`Context:`, quote(note.context.trim())] : []),
    noteMarker(note.id),
  ].join(`\n\n`) + `\n`
}

/**
 * Files each of `store`'s pending notes as an issue in `<owner>/<project>`, labelled
 * {@link NOTE_LABELS}, one locked transaction each, and answers one line per note. Never throws.
 * An issue of the owner's whose body holds the note's marker is taken instead of a second one.
 * A note the secret scan refuses, or one GitHub fails on, stays unmarked and is tried again on the
 * next pass.
 */
export async function fileNotes(
  store: NoteStore,
  github: GitHub,
  scan: SecretScan,
): Promise<string[]> {
  const lines: string[] = []
  let pending: PendingNote[]
  try {
    pending = await store.pending()
  } catch (error) {
    return [`could not read the owner's notes: ${why(error)}`]
  }
  for (const note of pending) {
    const repo = ownerRepo(note.project)
    let done: string | null = null
    try {
      await store.locked(note.id, async () => {
        const found = await github.issueWithMarker(repo, noteMarker(note.id))
        if (found) {
          done = `found the owner's note ${note.id} as ${found}`
          return true
        }
        const title = noteTitle(note.question)
        const body = noteBody(note)
        if (!await scan(`${title}\n${body}`)) {
          lines.push(`could not file the owner's note ${note.id}: the secret scan refused it`)
          return false
        }
        done = `filed the owner's note ${note.id} as ${await github.createIssue(
          repo,
          title,
          body,
          NOTE_LABELS,
        )}`
        return true
      })
    } catch (error) {
      lines.push(`could not file the owner's note ${note.id}: ${why(error)}`)
      continue
    }
    if (done) lines.push(done)
  }
  return lines
}

/** {@link NoteStore} on Postgres: `ask_answers`, with the asks of `asks` and `engine_asks`. */
export const sqlNoteStore = (sql: postgres.Sql): NoteStore => ({
  async pending() {
    // An ask is in this instance's `asks`, else in the mirror, as `sqlCommentStore` reads it.
    return await sql<PendingNote[]>`
      SELECT ans.id, COALESCE(a.project, e.project) AS project, ans.option_label AS option,
        ans.note, COALESCE(a.question, e.question) AS question,
        COALESCE(a.context, e.context) AS context, ans.answered_at AS "answeredAt"
      FROM ask_answers ans
      LEFT JOIN asks a ON a.id = ans.ask_id
      LEFT JOIN engine_asks e ON e.id = ans.ask_id AND a.id IS NULL
      WHERE ans.undone_at IS NULL AND ans.commented_at IS NULL AND ans.ask_id IS NOT NULL
        AND COALESCE(a.id, e.id) IS NOT NULL AND COALESCE(a.issue, e.issue) IS NULL
        AND COALESCE(a.kind, e.kind) NOT IN ('outside', 'injection')
        AND btrim(COALESCE(ans.note, ''), ' ' || chr(9) || chr(10) || chr(13)) <> ''
      ORDER BY ans.answered_at, ans.id`
  },
  locked: sqlCommentStore(sql).locked,
})
