/**
 * Whether two SQL migrations that never ran together can be told apart from their text: they
 * overlap when either changes an object the other names. Indirect effects, such as a trigger that
 * fires on another table's rows, are not followed. Whatever is not understood overlaps.
 *
 * @module
 */

/** The migrations one side added: their `paths`, read at `commit`. */
export interface AddedMigrations {
  commit: string
  paths: string[]
}

/** What one migration changes and what it names, both lower-cased. */
interface Touched {
  changes: Set<string>
  names: Set<string>
}

interface Token {
  kind: `word` | `quoted` | `mark`
  text: string
}

/** A longer file is not understood. */
const MAX_CHARS = 200_000
/** With more files added by both sides together, all overlap and none is read. */
const MAX_FILES = 50
/** A file named after its UTC time; counter-named files have an order rule of their own. */
const TIMED = /^(t_)?\d{4}_\d{2}_\d{2}_\d{6}_/

/**
 * One token at `lastIndex`: a string, a dollar quote's opening tag, a quoted identifier, a word or
 * any other character. No repeat is nested or ambiguous, so the cost stays linear.
 */
const LEX =
  /[ \t\n\r\f\v]+|--[^\n\r]*|(e'[^'\\]*(?:(?:\\[^]|'')[^'\\]*)*'|'[^']*(?:''[^']*)*')|(\$(?:[a-z_]\w*)?\$)|"([^"]*)"|((?!e')[a-z_\u0080-\uffff][\w$\u0080-\uffff]*)|\d[\w.]*|(?!e')[^'"$]/iy
const WORDS = /[a-z_\u0080-\uffff][\w$\u0080-\uffff]*/g
/** The start of a Unicode-escaped name or string, whose escapes can hide a name. */
const UNICODE = /\bu&["']/i
const PLAIN = /^[a-z_][a-z0-9_]*$/i

/**
 * The top-level tokens of `sql`, comments left out, and the text of each string and dollar-quoted
 * body. A string's token is a quote mark, `e'` for an E string with a backslash. Null on an
 * unterminated or nested comment, an unterminated quote, a quoted identifier that is not plain, a
 * Unicode-escaped name or string and any character it cannot read.
 */
function lex(sql: string): { tokens: Token[]; bodies: string[] } | null {
  const tokens: Token[] = []
  const bodies: string[] = []
  let at = 0
  while (at < sql.length) {
    if (sql.startsWith(`/*`, at)) {
      const end = sql.indexOf(`*/`, at + 2)
      if (end < 0 || sql.slice(at + 2, end + 1).includes(`/*`)) return null
      at = end + 2
      continue
    }
    if (UNICODE.test(sql.slice(at, at + 3))) return null
    LEX.lastIndex = at
    const hit = LEX.exec(sql)
    if (!hit) return null
    at = LEX.lastIndex
    const [text, string, tag, quoted, word] = hit
    if (string !== undefined) {
      bodies.push(string)
      tokens.push({ kind: `mark`, text: /^e.*\\/is.test(string) ? `e'` : `'` })
    } else if (tag !== undefined) {
      const end = sql.indexOf(tag, at)
      if (end < 0) return null
      bodies.push(sql.slice(at, end))
      tokens.push({ kind: `mark`, text: `$` })
      at = end + tag.length
    } else if (quoted !== undefined) {
      // A `"` right after is an escaped quote inside the identifier.
      if (!PLAIN.test(quoted) || sql[at] === `"`) return null
      tokens.push({ kind: `quoted`, text: quoted.toLowerCase() })
    } else if (word !== undefined) {
      tokens.push({ kind: `word`, text: word.toLowerCase() })
    } else if (!/^([ \t\n\r\f\v]|--)/.test(text)) {
      tokens.push({ kind: `mark`, text })
    }
  }
  return { tokens, bodies }
}

/** Whether `words` holds a `cascade` other than a foreign key's `on delete` / `on update` one. */
const cascades = (words: string[]) =>
  words.some((word, i) =>
    word === `cascade` &&
    !(words[i - 2] === `on` && (words[i - 1] === `delete` || words[i - 1] === `update`))
  )

/** A name, with or without a schema; each group of a form below is one changed object. */
const NAME = `((?:[^ ]+ \\. )?[^ (),;.]+)`
/** The understood statements, matched against a statement's tokens, each followed by a space. */
const FORMS = [
  `create (?:unlogged )?table (?:if not exists )?${NAME} `,
  `create (?:unique )?index (?:concurrently )?(?:if not exists )?(?!on )${NAME} on (?:only )?${NAME} `,
  `create (?:or replace )?(?:constraint )?trigger ${NAME} .*? on ${NAME} `,
  `create (?:or replace )?(?:materialized )?view (?:if not exists )?${NAME} `,
  `create (?:or replace )?(?:function|procedure) ${NAME} `,
  `create (?:sequence|type|domain) (?:if not exists )?${NAME} `,
  `alter (?:table|view|sequence|type) (?:if exists )?(?:only )?${NAME} (?:(?:.* )?rename to ${NAME} )?`,
  `drop trigger (?:if exists )?${NAME} on ${NAME} `,
  `insert into ${NAME} `,
  `update (?:only )?${NAME} `,
  `delete from (?:only )?${NAME} `,
  `comment on (?:table|view|function) ${NAME} `,
  `comment on column (?:([^ ]+) \\. [^ ]+ )is `,
  `(?:grant|revoke) [a-z, ()_]+ on (?:table )?${NAME} (?:to|from) `,
].map((form) => new RegExp(`^${form}`))
/** A `drop` of a list of objects, which every one of them changes. */
const DROP = /^drop (?:table|view|function|sequence|type) (?:if exists )?(.*)$/

/** Statements a form may match although they change more than it reads, or hide a name. */
const DOUBTFUL =
  /^(?:create (?:unlogged )?table .*?partition of |alter table .*?(?:attach|detach) partition |alter table all in |create (?:or replace )?(?:function|procedure) .*? e' )/
/** A constraint's name in any statement, and the name it is renamed to. */
const CONSTRAINT = /(?<= constraint )(?:if exists )?([^ (),;.]+)(?: to ([^ (),;.]+))?/g

/**
 * The objects `statement` changes, the constraints it names among them, or null when its form is
 * unknown or in doubt. A quoted name comes in with its quotes, so it is never read as a keyword.
 */
function changedBy(statement: string): string[] | null {
  if (DOUBTFUL.test(statement)) return null
  const drop = DROP.exec(statement)
  let names: (string | undefined)[]
  if (drop) {
    // A function's argument list is no name; whatever else is left over is not understood.
    names = drop[1].replace(/ restrict $/, ` `).replace(/\([^()]*\) /g, ``).split(`, `)
      .map((item) => /^(?:[^ ]+ \. )?([^ (),.]+) $/.exec(item)?.[1])
    if (names.includes(undefined)) return null
  } else {
    const hit = FORMS.map((form) => form.exec(statement)).find(Boolean)
    if (!hit) return null
    names = hit.slice(1)
    for (const [, name, renamed] of statement.matchAll(CONSTRAINT)) names.push(name, renamed)
  }
  return names.flatMap((name) => name ? [name.split(` . `).at(-1)!.replaceAll(`"`, ``)] : [])
}

/** What `sql` changes and names, or null when it is not understood. */
function touched(sql: string): Touched | null {
  if (sql.length > MAX_CHARS) return null
  const read = lex(sql)
  if (!read) return null
  const { tokens, bodies } = read
  const identifier = (i: number) => tokens[i] !== undefined && tokens[i].kind !== `mark`
  const threeParts = tokens.some(({ text }, i) =>
    text === `.` && tokens[i + 2]?.text === `.` && identifier(i - 1) && identifier(i + 1) &&
    identifier(i + 3)
  )
  if (threeParts || cascades(tokens.map(({ text }) => text))) return null
  const names = new Set(tokens.filter(({ kind }) => kind !== `mark`).map(({ text }) => text))
  for (const body of bodies) {
    if (UNICODE.test(body)) return null
    // `$` may belong to a name or end one before a nested dollar quote, so both readings count.
    const words = (body.toLowerCase().match(WORDS) ?? []).flatMap((word) =>
      word.includes(`$`) ? [word, ...word.split(`$`)] : [word]
    )
    if (words.includes(`execute`) || cascades(words)) return null
    for (const word of words) names.add(word)
  }
  const statements: string[] = [``]
  for (const { kind, text } of tokens) {
    if (text === `;`) statements.push(``)
    else statements[statements.length - 1] += kind === `quoted` ? `"${text}" ` : `${text} `
  }
  const changes = new Set<string>()
  for (const statement of statements) {
    if (!statement) continue
    const changed = changedBy(statement)
    if (!changed) return null
    for (const name of changed) changes.add(name)
  }
  return { changes, names }
}

const timed = (path: string) => TIMED.test(path.slice(path.lastIndexOf(`/`) + 1))
const changesWhatIsNamed = (one: Touched, other: Touched) =>
  [...one.changes].some((name) => other.names.has(name))

/**
 * The paths of `gained` that overlap with any migration of `added`, in `gained`'s order; all of
 * them when an added file is counter-named or not understood, when both sides added one path, or
 * when they added more than {@link MAX_FILES} together. A counter-named or not understood gained
 * file overlaps. `read` answers a file's text at a commit; its failure is thrown on.
 */
export async function overlappingMigrations(
  added: AddedMigrations,
  gained: AddedMigrations,
  read: (commit: string, path: string) => Promise<string>,
): Promise<string[]> {
  if (added.paths.length === 0) return []
  const mine = new Set(added.paths)
  if (
    added.paths.length + gained.paths.length > MAX_FILES || !added.paths.every(timed) ||
    !gained.paths.some(timed) || gained.paths.some((path) => mine.has(path))
  ) return gained.paths
  const ours: Touched[] = []
  for (const path of added.paths) {
    const file = touched(await read(added.commit, path))
    if (!file) return gained.paths
    ours.push(file)
  }
  const overlapping: string[] = []
  for (const path of gained.paths) {
    const theirs = timed(path) ? touched(await read(gained.commit, path)) : null
    const apart = theirs &&
      !ours.some((file) => changesWhatIsNamed(file, theirs) || changesWhatIsNamed(theirs, file))
    if (!apart) overlapping.push(path)
  }
  return overlapping
}
