/**
 * Reads a subagent's `agent-<id>.meta.json`: its type, description and the tool call that
 * spawned it.
 *
 * @module
 */
import { type } from "arktype"
import type { TranscriptFiles } from "./files.ts"

/** A meta file larger than this is not read. Real ones hold a few hundred bytes. */
export const META_LIMIT = 64 * 1024

const metaSchema = type({
  "agentType?": `string | null`,
  "description?": `string | null`,
  "toolUseId?": `string | null`,
})

/** What a subagent's meta file says. */
export type AgentMeta = typeof metaSchema.infer

/**
 * The meta file at `path`, or undefined when it is missing, over {@link META_LIMIT}, not JSON, or
 * holds a field of the wrong type: such a subagent is imported without meta.
 */
export async function readMeta(
  files: TranscriptFiles,
  path: string,
): Promise<AgentMeta | undefined> {
  const bytes = await files.readFrom(path, 0, META_LIMIT + 1)
  if (bytes === null || bytes.length > META_LIMIT) return undefined
  try {
    const meta = metaSchema(JSON.parse(new TextDecoder().decode(bytes)))
    return meta instanceof type.errors ? undefined : meta
  } catch {
    return undefined
  }
}
