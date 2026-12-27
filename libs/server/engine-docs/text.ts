/**
 * What a docs run wrote, made safe to post on GitHub: its words come from a model that read pull
 * requests, so they may mention people, hide text or forge the engine's own markers.
 *
 * @module
 */

/** At most this many of a run's lines go into one comment or issue. */
const MAX_LINES = 20
const MAX_LINE = 600

const LINK = /\b(?:https?:\/\/(?!github\.com\/)|www\.)[^\s)\]>`"']+/gi

/** Puts each `@name` outside a code span in one, so GitHub notifies nobody. */
const quietMentions = (line: string): string =>
  line.split(/(`[^`]*`)/).map((part, at) =>
    at % 2 === 1 ? part : part.replace(/(?<![\w`])@[\w][\w./-]*/g, (name) => `\`${name}\``)
  ).join(``)

/**
 * One line without control or invisible characters, HTML comments, links to other sites or
 * mentions, at most 600 characters long.
 */
export function safeLine(text: string): string {
  const visible = text.replace(/\s+/g, ` `).replace(/\p{C}/gu, ``)
  const plain = visible.replace(/<!--/g, `<! --`).replace(LINK, `(link removed)`)
  return quietMentions(plain.trim().slice(0, MAX_LINE))
}

/** `texts` as Markdown bullets, one for each line that still says something. */
export function bullets(texts: readonly string[]): string[] {
  return texts.map((text) => safeLine(text.replace(/^\s*[-*]\s+/, ``))).filter(Boolean)
    .slice(0, MAX_LINES).map((line) => `- ${line}`)
}
