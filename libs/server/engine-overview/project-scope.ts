import { type EngineQueueItem, LABEL_MAX, prLink, projectOf, type WaitingRow } from "@domain/engine"
import { type GroupScope, inScope } from "@server/engine-settings/groups.ts"

/** Each project's group; a project absent from it belongs to none. */
export type ProjectGroupIds = ReadonlyMap<string, { group: { id: string } }>

/**
 * What `scope` sees of the projects, by their `groups` (a project absent from it belongs to no
 * group): `sees` a project when it sees its group, and `seesAll` when it sees every group and no
 * group, so nothing of any project is hidden from it. A `null` scope, the host's, sees all.
 */
export function projectScope(
  scope: GroupScope | null,
  groups: ProjectGroupIds,
  ownerOf: (name: string) => string = (name) => name,
): { sees: (project: string) => boolean; seesAll: boolean } {
  return {
    sees: (project) => inScope(scope, groups.get(ownerOf(project))?.group.id ?? null),
    seesAll: inScope(scope, null) &&
      [...groups.values()].every((one) => inScope(scope, one.group.id)),
  }
}

/** What a text says in place of an issue the viewer does not see. */
export const HIDDEN_ISSUE = `another group's issue`

const ADDRESS = String.raw`(?:https?:\/\/)?(?:(?:www|api)\.)?github\.com(?::\d{1,5})?\/`

/** A number, with or without the word before it: `#6`, `PR#6`, `issue 6`. */
const NUMBER = String.raw`(?:#|(?:issue|pr|pull request)(?:[ \\]{0,2}#| ))\d+`

/** ` in owner/repo` after a number, unless that name has a number of its own. */
const AFTER = String.raw`(?: (?:in|of|on|from) [^\w\n]{0,2}(?:[\w.-]+\/)?` +
  String.raw`(?<after>[\w.-]*\w)(?!\w|[./-]\w|[^\w\n.,;]{0,4}${NUMBER}))?`

/**
 * One reference to an issue, a pull request or a discussion, by its repository: a GitHub address
 * or API path with its anchor (`address`), `owner/repo#n` (`issue`), a command's
 * `--repo owner/repo` (`command`), or a number with a name before it (`short`: `repo#n`,
 * `**repo**: #n`, `owner/repo PR n`), after it (`after`: `#n in repo`) or both. The last branch
 * takes a whole name that starts none of them, up to a GitHub address, so no name is tried again
 * from its middle and a text is read in time linear in its length.
 */
const REFERENCE = new RegExp(
  [
    String
      .raw`(?:${ADDRESS}(?:repos\/)?|repos\/)[\w.-]+\/(?<address>[\w.-]+)\/(?:issues|pulls?|discussions)\/\d+(?:#[\w-]+)?`,
    String.raw`[\w.-]+\/(?<issue>[\w.-]+)#\d+`,
    String.raw`(?:--repo|-R)[ ="']{1,3}[\w.-]+\/(?<command>[\w.-]*\w)["']?`,
    String.raw`(?:(?:[\w.-]+\/)?(?<short>[\w.-]*\w)[^\w\n]{0,4})?${NUMBER}${AFTER}`,
    String.raw`(?:(?!${ADDRESS})[\w.-])+`,
  ].join(`|`),
  `gi`,
)

/** A byte of an ASCII character written as `%` and two hex digits, `%00` to `%7F`. */
const ENCODED = /%([0-7][\da-f])/gi

/** A file's name, by its extension. No `js`: repositories are often named like `next.js`. */
const SOURCE_FILE = /\.(?:ts|tsx|jsx|css|html|json|jsonc|md|sql|sh|yml|yaml|toml|py|go|rs)$/

/** A digit later on the line: a number that may belong to the name before it, however written. */
const DIGIT_LATER = /^[^\d\n]*\d/

/** What a viewer sees of the issues a row or a text names ({@link issueScope}). */
export interface IssueScope {
  /** Whether the viewer sees the project a repository's name, in any letter case, stands for. */
  seesName: (name: string) => boolean
  /** Whether the viewer sees the issue `owner/repo#n`, by its repository; the owner is ignored. */
  seesIssue: (issue: string) => boolean
  /** The text with each reference to an issue the viewer does not see as {@link HIDDEN_ISSUE}. */
  cutText: (text: string) => string
  /**
   * Whether a list entry or an address names no issue the viewer does not see. It is no prose, so
   * `owner/file.ts#12` is an issue in it.
   */
  keepsEntry: (entry: string) => boolean
  /**
   * The labels of one decision's options, each as {@link IssueScope.cutText} cuts it, at most
   * {@link LABEL_MAX} long. Different labels that come out the same are each numbered, as
   * in ` (2)`, by their place among all the full labels in code unit order: no two of a decision
   * share a number, and it follows its option when the order changes.
   */
  cutLabels: (labels: readonly string[]) => string[]
}

/**
 * Which issues `scope` sees, by their repositories' names. GitHub ignores a name's letter case and
 * our projects do not, so the exact name of a project of a group is that project, and any other
 * name needs every known project it may mean to be seen: those of `names`, the projects with a
 * page, and of `groups`. A name no known project has is a project of no group. `own`, the project
 * of the run or row being read, is seen even when it has no group: the viewer sees the run through
 * its account's group. `repo#n`, its other spellings and a command's repository name an issue only
 * when a known project has that name, so `PR#12` stays; the punctuation around a name (`_shop#3_`,
 * `#3 in _shop_`) is not part of it. A known name written against its number (`shop#5 from site`)
 * owns it, so a name after it does not count, unless a digit follows later on the line, which may
 * be that name's number (`shop#5 from site, PR **#8**`). `to/file.ts#12` stays in a text when no known project is named `file.ts`. A word with a percent-encoded ASCII byte is also read decoded, once (`%2569` becomes
 * `%69` and no more): when the decoded word names an unseen issue, its cut form takes the word's
 * place, else the word stays as written.
 */
export function issueScope(
  scope: GroupScope | null,
  groups: ProjectGroupIds,
  names: readonly string[],
  own: string | null = null,
  ownerOf: (name: string) => string = (name) => name,
): IssueScope {
  const { sees } = projectScope(scope, groups, ownerOf)
  const ownOwner = own === null ? null : ownerOf(own)
  const known = Map.groupBy(
    new Set([...names, ...groups.keys(), ...own === null ? [] : [own]]),
    (name) => name.toLowerCase(),
  )
  const seesOne = (name: string) => {
    if (name === own) return true
    if (groups.has(name)) return inScope(scope, groups.get(name)!.group.id)
    const resolved = ownerOf(name)
    return resolved === ownOwner || sees(resolved)
  }
  const seesName = (name: string) => {
    if (groups.has(name) || name === own) return seesOne(name)
    const resolved = ownerOf(name)
    return groups.has(resolved) || resolved === ownOwner
      ? seesOne(resolved)
      : (known.get(name.toLowerCase()) ?? [name]).every(seesOne)
  }
  const isKnown = (name?: string) =>
    name !== undefined &&
    (known.has(name.toLowerCase()) || known.has(ownerOf(name).toLowerCase()))
  const bare = (name?: string) => isKnown(name) ? name : name?.replace(/^[_.-]+|_{1,2}$/g, ``)
  const cutReferences = (text: string, files: boolean) =>
    text.replace(REFERENCE, (match, ...found) => {
      const [address, issue, command, short, after] = found as (string | undefined)[]
      const end = (found[5] as number) + match.length
      if (files && issue !== undefined && !isKnown(issue) && SOURCE_FILE.test(issue)) return match
      const full = address ?? issue
      if (full !== undefined) return seesName(full) ? match : HIDDEN_ISSUE
      const before = bare(short)
      const owns = isKnown(before) && /^\d/.test(match.split(`${short}#`)[1] ?? ``) &&
        !DIGIT_LATER.test(text.slice(end))
      const named = [command, before, owns ? undefined : bare(after)].filter(isKnown) as string[]
      return named.every(seesName) ? match : HIDDEN_ISSUE
    })
  // Word by word, so that reading a text stays linear in its length.
  const cut = (text: string, files: boolean) =>
    cutReferences(
      text.replace(/\S+/g, (word) => {
        const decoded = word.replace(
          ENCODED,
          (_, hex: string) => String.fromCharCode(parseInt(hex, 16)),
        )
        if (decoded === word) return word
        const shown = cutReferences(decoded, files)
        return shown === decoded ? word : shown
      }),
      files,
    )
  const cutText = (text: string) => cut(text, true)
  const cutLabels = (labels: readonly string[]) => {
    const shown = labels.map((label) => cutText(label).slice(0, LABEL_MAX))
    const sorted = [...new Set(labels)].sort()
    return labels.map((label, i) => {
      if (labels.every((one, j) => one === label || shown[j] !== shown[i])) return shown[i]
      const number = ` (${sorted.indexOf(label) + 1})`
      return shown[i].slice(0, LABEL_MAX - number.length) + number
    })
  }
  return {
    seesName,
    seesIssue: (issue) => seesName(projectOf(issue, ``, ``)),
    cutText,
    keepsEntry: (entry) => cut(entry, false) === entry,
    cutLabels,
  }
}

/**
 * A "Needs you" row with each issue the viewer does not see replaced in its texts, and its address
 * or issue `null` when it is one. `cutLabels` must be that of the row's own project, as `answerRow`
 * cuts the label an answer posts.
 */
export function cutRow(
  row: WaitingRow,
  { cutText, keepsEntry, cutLabels }: Pick<IssueScope, `cutText` | `keepsEntry` | `cutLabels`>,
): WaitingRow {
  const keptOrNull = (entry: string | null) => entry !== null && keepsEntry(entry) ? entry : null
  const { answer } = row
  const full = row.options.map((choice) => choice.label)
  const shown = cutLabels(full)
  return {
    ...row,
    title: cutText(row.title),
    url: keptOrNull(row.url),
    issue: keptOrNull(row.issue),
    reason: cutText(row.reason),
    context: cutText(row.context),
    options: row.options.map(({ detail }, i) => ({ label: shown[i], detail: cutText(detail) })),
    answer: answer && {
      ...answer,
      option: answer.option === null
        ? null
        : shown[full.indexOf(answer.option)] ?? cutLabels([answer.option])[0],
      note: answer.note === null ? null : cutText(answer.note),
    },
  }
}

/**
 * A queue item as a viewer may read it, by `own`, the {@link issueScope} of the item's own project:
 * such an issue is replaced in its texts, leaves what it waits on and its blockers, and a source
 * that frees it (`unblock:<issue>`) becomes empty. Its `prs` keep only the GitHub pull request
 * addresses in a repository the viewer sees.
 */
export function cutQueueItem(item: EngineQueueItem, own: IssueScope): EngineQueueItem {
  const cutOrNull = (text: string | null) => text === null ? null : own.cutText(text)
  return {
    ...item,
    title: own.cutText(item.title),
    source: item.source.startsWith(`unblock:`) && !own.seesIssue(item.source.slice(8))
      ? ``
      : own.cutText(item.source),
    reason: cutOrNull(item.reason),
    skipped: cutOrNull(item.skipped),
    waitsOn: item.waitsOn.filter(own.seesIssue),
    blockers: item.blockers.filter(({ issue }) => own.seesIssue(issue))
      .map(({ issue, title }) => ({ issue, title: cutOrNull(title) })),
    prs: item.prs.filter((url) => {
      const pr = prLink(url)
      return pr !== null && own.seesName(pr.label.split(`#`)[0])
    }),
  }
}
