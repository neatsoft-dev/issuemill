/**
 * Finds the transcripts under the Claude Code projects folder.
 *
 * @module
 */
import { join } from "@std/path"
import type { DirEntry, TranscriptFiles } from "./files.ts"

/** One transcript file to import, and the session it belongs to. */
export interface Transcript {
  path: string
  /** The project folder's name. */
  project: string
  /** A main session's id, or `<transcript session>:<agent id>` for a subagent. */
  sessionId: string
  /** The main session the file belongs to: the session itself, or a subagent's parent. */
  transcriptSession: string
  /** Set for a subagent: its sibling `agent-<id>.meta.json`. */
  metaPath?: string
}

const SUBAGENT = /^agent-(.+)\.jsonl$/

/**
 * A folder's entries by name, in UTF-16 code unit order. When the transcript a line was copied from
 * is gone, the order decides which of its copies stores the line, so it must not depend on the
 * runtime or the disk: `Deno.readDir` and the old engine list in disk order.
 */
async function sortedDir(files: TranscriptFiles, path: string): Promise<DirEntry[]> {
  return (await files.readDir(path)).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
}

/**
 * Every transcript under `root`, folders read in name order: `<root>/<project>/<id>.jsonl` is
 * main session `<id>`, and
 * `<root>/<project>/<id>/subagents/agent-<x>.jsonl` is subagent `<id>:<x>` of it.
 */
export async function listTranscripts(
  files: TranscriptFiles,
  root: string,
): Promise<Transcript[]> {
  const out: Transcript[] = []
  for (const project of await sortedDir(files, root)) {
    if (!project.isDirectory) continue
    const projectDir = join(root, project.name)
    for (const entry of await sortedDir(files, projectDir)) {
      if (entry.isFile && entry.name.endsWith(`.jsonl`)) {
        const id = entry.name.slice(0, -`.jsonl`.length)
        out.push({
          path: join(projectDir, entry.name),
          project: project.name,
          sessionId: id,
          transcriptSession: id,
        })
      } else if (entry.isDirectory) {
        const subagents = join(projectDir, entry.name, `subagents`)
        for (const file of await sortedDir(files, subagents)) {
          const match = file.isFile ? SUBAGENT.exec(file.name) : null
          if (!match) continue
          out.push({
            path: join(subagents, file.name),
            project: project.name,
            sessionId: `${entry.name}:${match[1]}`,
            transcriptSession: entry.name,
            metaPath: join(subagents, `agent-${match[1]}.meta.json`),
          })
        }
      }
    }
  }
  return out
}
