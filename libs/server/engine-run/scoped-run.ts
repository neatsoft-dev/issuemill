import type { EngineRunPage } from "@domain/engine"
import { cutRow, issueScope, type ProjectGroupIds } from "@server/engine-overview/project-scope.ts"
import type { GroupScope } from "@server/engine-settings/+lib.ts"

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
  ownerOf: (name: string) => string = (name) => name,
): EngineRunPage {
  const { seesName, cutText, keepsEntry: kept } = issueScope(
    scope,
    groups,
    names,
    page.project,
    ownerOf,
  )
  const cut = <T extends string | null>(text: T) => (text === null ? text : cutText(text)) as T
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
      issue: parent.issue !== null && kept(parent.issue) ? parent.issue : null,
    },
    events: page.events.map((event) => ({ ...event, detail: cutText(event.detail) })),
    lessons: page.lessons.map((lesson) => ({
      ...lesson,
      kind: cutText(lesson.kind),
      detail: cutText(lesson.detail),
    })),
    links: page.links.filter((link) => kept(link.issue)),
    needsYou: page.needsYou.filter((row) => seesName(row.project)).map((row) => {
      const { cutLabels } = issueScope(scope, groups, names, row.project, ownerOf)
      return cutRow(row, { cutText, keepsEntry: kept, cutLabels })
    }),
    messages: page.messages.map((message) => ({ ...message, text: cutText(message.text) })),
  }
}
