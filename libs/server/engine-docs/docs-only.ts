/**
 * The check that keeps the nightly documentation run to documentation: a changed file passes only
 * when the prose of a Markdown document or the comments of a code file changed, and nothing else
 * (docs/engine-docs.md, "What it may change"). Pure: paths and texts in, a fault out. The job asks it about every file of the diff
 * before it pushes, so a brief the model ignored changes nothing.
 *
 * @module
 */
import { parse, type ParserOptions } from "@babel/parser"
import { dirname, join } from "@std/path/posix"
import { marked } from "marked"

/** One file of a diff. `null` stands for a file that is not there. */
export interface FileChange {
  path: string
  before: string | null
  after: string | null
}

/** The code files whose comments can be told from their code. */
const CODE = /\.(?:tsx?|jsx?|mjs)$/

/** Folders and files whose text instructs an agent. */
const INSTRUCTION_FOLDERS = /(?:^|\/)(?:\.[^/]+|harness|agents|skills|prompts?)\//
const INSTRUCTION_NAMES = /^(?:agents|claude|gemini|skill)\b|brief|prompt/i

/** Folders whose text is generated, or is the owner's own voice. */
const OTHER_FOLDERS = /(?:^|\/)(?:node_modules|vendor|content\/blog|seed-posts|lighthouse\/posts)\//

/** Legal texts and a release's record. */
const RECORD_NAMES = /^(?:licen[cs]e|notice|credits|sources|cla|changelog)\b/i

/** HTML whose content is a program's or raw text, so what stands between its tags is no prose. */
const RAW_HTML =
  /<(?:script|style|pre|textarea|title|template|noscript|noembed|noframes|xmp|plaintext|iframe|object|svg|math)\b/i

/** A link's address that starts with a scheme other than a page's or a mail's, or may hide one. */
const ODD_ADDRESS = /^(?!https?:|mailto:)[^/#?]*[:&]/i

/** Markdown a person reads. A `.md` file elsewhere may be a text a program sends or shows. */
const DOCUMENT = /^[^/]+$|(?:^|\/)README[^/]*$|(?:^|\/)docs\//

/** Characters that hide text or change the order it is read in, and so hide a change. */
const HIDDEN = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g

/** Comments a tool obeys: changing one changes what the tool does with the code. */
const DIRECTIVE =
  /^[\s*/]*(?:@?deno-|@ts-|[#@]__|eslint|biome-|prettier-|tslint|istanbul |[cv]8 |webpack|[#@]\s*source(?:Mapping)?URL|!|<(?:reference|amd))|@(?:jsx|vite-|license|preserve)/i

const nameOf = (path: string): string => path.slice(path.lastIndexOf(`/`) + 1)

/** Whether the Markdown file at `path` tells agents how to work. */
export const isInstruction = (path: string): boolean =>
  !OTHER_FOLDERS.test(path) &&
  (INSTRUCTION_NAMES.test(nameOf(path)) || INSTRUCTION_FOLDERS.test(path))

/** A document's name as the instructions for agents write it, also escaped or percent-encoded. */
export const DOCUMENT_NAME = `[A-Za-z0-9_./%\\-]+([.]|%2[eE])(m|%6[dD])(d|%64)`

/** The paths a document that the file `from` calls `name` may have in the repository. */
export function namedDocuments(from: string, name: string): string[] {
  const plain = name.replaceAll(`\\`, ``)
    .replace(/%([0-9a-f]{2})/gi, (_, code) => String.fromCharCode(parseInt(code, 16)))
  return [``, dirname(from), `docs`].map((folder) =>
    join(folder, `./${plain}`).replace(/^(?:\.\.\/)+/, ``)
  )
}

/** Why no change to this path is documentation, or null when its content decides. */
export function pathFault(path: string): string | null {
  // deno-lint-ignore no-control-regex
  if (/[\u0000-\u001F\\]|^\/|(?:^|\/)\.{1,2}(?:\/|$)/.test(path)) return `is no plain path`
  const name = nameOf(path)
  if (!name.endsWith(`.md`)) {
    return CODE.test(name) ? folderFault(path) : `is neither Markdown nor code`
  }
  // An instruction could name such a document in a way that DOCUMENT_NAME does not read.
  if (/[^\w./-]/.test(path)) return `has a name with unusual characters`
  if (INSTRUCTION_NAMES.test(name) || RECORD_NAMES.test(name)) {
    return `is a text this run must leave alone`
  }
  return DOCUMENT.test(path) ? folderFault(path) : `is Markdown outside the documentation`
}

function folderFault(path: string): string | null {
  return INSTRUCTION_FOLDERS.test(path) || OTHER_FOLDERS.test(path)
    ? `is in a folder this run must leave alone`
    : null
}

/** Why `change` is more than documentation, as the end of a sentence that starts with its path. */
export function docsOnlyFault({ path, before, after }: FileChange): string | null {
  const fault = pathFault(path)
  if (fault !== null) return fault
  if (before === null) return `adds a file`
  if (after === null) return `deletes a file`
  if ((after.match(HIDDEN)?.length ?? 0) > (before.match(HIDDEN)?.length ?? 0)) {
    return `adds hidden characters`
  }
  const known = new Set([`github.com`, ...hosts(before)])
  const added = hosts(after).find((host) => !known.has(host))
  if (added !== undefined) return `adds a link to ${added}, a site the file did not name`
  return path.endsWith(`.md`) ? markdownFault(before, after) : codeFault(path, before, after)
}

/** The sites `text` links to, also as `www.…`, behind a user name or with escaped slashes. */
function hosts(text: string): string[] {
  const sites = text.replaceAll(`\\`, ``).matchAll(/(?:\/\/|\b(?=www\.))([^\s/?#<>()[\]"'`]+)/gi)
  return [...sites].map(([, site = ``]) =>
    site.slice(site.lastIndexOf(`@`) + 1).replace(/[^\p{L}\d]+$/u, ``).replace(/:\d+$/, ``)
      .toLowerCase()
  ).filter((host) => host.includes(`.`))
}

function markdownFault(before: string, after: string): string | null {
  const [old, now] = [frontMatter(before), frontMatter(after)]
  if (old !== now) return `changes the front matter`
  const [oldFixed, nowFixed] = [before, after].map((text) => fixedParts(text.slice(old.length)))
  if (oldFixed.code !== nowFixed.code) return `changes a code block`
  if ((oldFixed.raw || nowFixed.raw) && before !== after) {
    return `holds HTML or a link that is no prose`
  }
  return oldFixed.html === nowFixed.html ? null : `changes HTML or an HTML comment`
}

/**
 * What a program may obey in a Markdown text: its code blocks, and its HTML with the comments.
 * `raw` says that it holds {@link RAW_HTML} or an odd address, so nothing in it is surely prose.
 */
function fixedParts(text: string): { code: string; html: string; raw: boolean } {
  const code: string[] = []
  const html: string[] = []
  let raw = false
  marked.walkTokens(marked.lexer(text), (token) => {
    if (token.type === `code`) code.push(token.raw)
    if (token.type === `html`) {
      html.push(token.raw)
      if (RAW_HTML.test(token.raw)) raw = true
      // Marked leaves HTML anchors intact. Skip quoted values before looking for a real href.
      for (const [tag] of token.raw.matchAll(/<a(?=\s)(?:[^<>"']|"[^"]*"|'[^']*')*>/gi)) {
        const attrs = /"[^"]*"|'[^']*'|\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi
        for (const [, double, single, bare] of tag.matchAll(attrs)) {
          const href = double ?? single ?? bare
          if (href && ODD_ADDRESS.test(href.trimStart())) raw = true
        }
      }
    }
    if (`href` in token && ODD_ADDRESS.test(token.href)) raw = true
  })
  return { code: JSON.stringify(code), html: JSON.stringify(html), raw }
}

function frontMatter(text: string): string {
  return /^---\r?\n[\s\S]*?\n---(?:\r?\n|$)/.exec(text)?.[0] ?? ``
}

function codeFault(path: string, before: string, after: string): string | null {
  const [old, now] = [read(path, before), read(path, after)]
  if (old === null || now === null) return `does not parse, so its comments cannot be told apart`
  if (old.code !== now.code) return `changes code, not only comments`
  return old.directives === now.directives ? null : `changes a comment that a tool obeys`
}

/** A code file as two comparable texts: its syntax tree without comments, and its directives. */
function read(path: string, text: string): { code: string; directives: string } | null {
  const plugins: ParserOptions["plugins"] = [
    `typescript`,
    `decoratorAutoAccessors`,
    `explicitResourceManagement`,
  ]
  if (!path.endsWith(`.ts`)) plugins.push(`jsx`)
  try {
    const file = parse(text, { sourceType: `module`, plugins, tokens: true })
    const code = (file.tokens ?? []).filter((token) =>
      token.type !== `CommentBlock` && token.type !== `CommentLine`
    )
    return {
      code: JSON.stringify(file.program, (key, value) => PLACES.has(key) ? undefined : value),
      // A directive holds for the code after it, so its place among the tokens counts too.
      directives: JSON.stringify(
        (file.comments ?? []).filter((comment) => DIRECTIVE.test(comment.value)).map((comment) => [
          code.findIndex((token) => token.start >= (comment.start ?? 0)),
          comment.type,
          comment.value,
        ]),
      ),
    }
  } catch {
    return null
  }
}

/** The keys of a syntax tree that say where code stands or which comments are near it. */
const PLACES = new Set([
  `start`,
  `end`,
  `loc`,
  `range`,
  `leadingComments`,
  `trailingComments`,
  `innerComments`,
  `parenStart`,
  `trailingComma`,
  `trailingCommaLoc`,
])
