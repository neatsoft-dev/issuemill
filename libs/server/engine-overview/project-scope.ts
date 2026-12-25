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
): { sees: (project: string) => boolean; seesAll: boolean } {
  return {
    sees: (project) => inScope(scope, groups.get(project)?.group.id ?? null),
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

/** What a viewer sees of the issues a row or a text names ({@link issueScope}). */
export interface IssueScope {
  /** Whether the viewer sees the project a repository's name, in any letter case, stands for. */
  seesName: (name: string) => boolean
  /** Whether the viewer sees the issue `owner/repo#n`, by its repository; the owner is ignored. */
  seesIssue: (issue: string) => boolean
  /** The text with each reference to an issue the viewer does not see as {@link HIDDEN_ISSUE}. */
  cutText: (text: string) => string
  /** An option's label as {@link IssueScope.cutText} cuts it, at most {@link LABEL_MAX} long. */
  cutLabel: (label: string) => string
}

/**
 * Which issues `scope` sees, by their repositories' names. GitHub ignores a name's letter case and
 * our projects do not, so the exact name of a project of a group is that project, and any other
 * name needs every known project it may mean to be seen: those of `names`, the projects with a
 * page, and of `groups`. A name no known project has is a project of no group. `own`, the project
 * of the run or row being read, is seen even when it has no group: the viewer sees the run through
 * its account's group. `repo#n`, its other spellings and a command's repository name an issue only
 * when a known project has that name, so `PR#12` stays; the punctuation before a name (`_shop#3_`)
 * is not part of it.
 */
export function issueScope(
  scope: GroupScope | null,
  groups: ProjectGroupIds,
  names: readonly string[],
  own: string | null = null,
): IssueScope {
  const { sees } = projectScope(scope, groups)
  const known = Map.groupBy(
    new Set([...names, ...groups.keys(), ...own === null ? [] : [own]]),
    (name) => name.toLowerCase(),
  )
  const seesOne = (name: string) => name === own || sees(name)
  const seesName = (name: string) =>
    groups.has(name) || name === own
      ? seesOne(name)
      : (known.get(name.toLowerCase()) ?? [name]).every(seesOne)
  const cutText = (text: string) =>
    text.replace(REFERENCE, (match, ...found: (string | undefined)[]) => {
      const [address, issue, command, short, after] = found
      const full = address ?? issue
      if (full !== undefined) return seesName(full) ? match : HIDDEN_ISSUE
      const bare = short?.replace(/^[_.-]+|_{1,2}$/g, ``)
      const isKnown = (name?: string) => name !== undefined && known.has(name.toLowerCase())
      const named = [command, isKnown(short) ? short : bare, after].filter(isKnown) as string[]
      return named.every(seesName) ? match : HIDDEN_ISSUE
    })
  return {
    seesName,
    seesIssue: (issue) => seesName(projectOf(issue, ``, ``)),
    cutText,
    cutLabel: (label) => cutText(label).slice(0, LABEL_MAX),
  }
}

/**
 * A "Needs you" row with each issue the viewer does not see replaced in its texts, and its address
 * or issue `null` when it is one. `cutLabel` must be that of the row's own project, as `answerRow`
 * cuts the label an answer posts.
 */
export function cutRow(
  row: WaitingRow,
  { cutText, cutLabel }: Pick<IssueScope, `cutText` | `cutLabel`>,
): WaitingRow {
  const keptOrNull = (entry: string | null) =>
    entry !== null && cutText(entry) === entry ? entry : null
  const { answer } = row
  return {
    ...row,
    title: cutText(row.title),
    url: keptOrNull(row.url),
    issue: keptOrNull(row.issue),
    reason: cutText(row.reason),
    context: cutText(row.context),
    options: row.options.map(({ label, detail }) => ({
      label: cutLabel(label),
      detail: cutText(detail),
    })),
    answer: answer && {
      ...answer,
      option: answer.option === null ? null : cutLabel(answer.option),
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
