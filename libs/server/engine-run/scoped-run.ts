import type { EngineRunPage, WaitingRow } from "@domain/engine"
import { issueScope, type ProjectGroupIds } from "@server/engine-overview/project-scope.ts"
import type { GroupScope } from "@server/engine-settings/groups.ts"

/**
 * `page`, a run's page read whole, as a reader of `scope` who sees the run may see it, by `groups`
 * and `names`, every project with a page ({@link issueScope}, the run's own project always seen).
 * An entry of a list that names an issue the reader does not see is dropped, such an issue in a
 * text is replaced, and a parent run's issue becomes `null`. "Needs you" keeps the rows of projects
 * the reader sees, each without an address or issue the reader does not see (an ask is answered by its
 * id), and its options' labels are cut by the row's own project, as `answerRow` cuts them.
 */
export function scopedRun(
  page: EngineRunPage,
  scope: GroupScope,
  groups: ProjectGroupIds,
  names: readonly string[],
): EngineRunPage {
  const { seesName, cutText } = issueScope(scope, groups, names, page.project)
  const cutLabel = (row: WaitingRow, label: string) =>
    issueScope(scope, groups, names, row.project).cutLabel(label)
  const cut = <T extends string | null>(text: T) => (text === null ? text : cutText(text)) as T
  const kept = (entry: string) => cutText(entry) === entry
  const keptOrNull = (entry: string | null) => entry !== null && kept(entry) ? entry : null
  const { report, parent } = page
  return {
    ...page,
    name: cutText(page.name),
    model: cut(page.model),
    title: cut(page.title),
    activity: cut(page.activity),
    report: report && {
      summary: cut(report.summary),
      prs: report.prs.filter(kept),
      needsOwner: cut(report.needsOwner),
      injection: cut(report.injection),
      noticed: report.noticed.map(cutText),
      alert: cut(report.alert),
      goodNews: cut(report.goodNews),
      handoff: cut(report.handoff),
      waitsOn: report.waitsOn.filter(kept),
      order: report.order.filter(kept),
      relations: report.relations
        .filter(({ from, to }) => kept(from) && kept(to))
        .map((one) => ({ ...one, kind: cutText(one.kind), reason: cutText(one.reason) })),
    },
    parent: parent && {
      ...parent,
      issue: keptOrNull(parent.issue),
    },
    events: page.events.map((event) => ({ ...event, detail: cutText(event.detail) })),
    lessons: page.lessons.map((lesson) => ({
      ...lesson,
      kind: cutText(lesson.kind),
      detail: cutText(lesson.detail),
    })),
    links: page.links.filter((link) => kept(link.issue)),
    needsYou: page.needsYou.filter((row) => seesName(row.project)).map((row) => ({
      ...row,
      title: cutText(row.title),
      url: keptOrNull(row.url),
      issue: keptOrNull(row.issue),
      reason: cutText(row.reason),
      context: cutText(row.context),
      options: row.options.map((option) => ({
        label: cutLabel(row, option.label),
        detail: cutText(option.detail),
      })),
      answer: row.answer && {
        ...row.answer,
        option: row.answer.option === null ? null : cutLabel(row, row.answer.option),
        note: cut(row.answer.note),
      },
    })),
    messages: page.messages.map((message) => ({ ...message, text: cutText(message.text) })),
  }
}
