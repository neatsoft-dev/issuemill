/**
 * What a viewer reads of a run the MCP tools answer (docs/mcp.md, "Who gets in"), cut by the
 * {@link IssueScope} of the run's own project. The run's `issue`, `project` and `parent`, a run's
 * id, are its own and stay.
 *
 * @module
 */
import type { IssueScope } from "@server/engine-overview/project-scope.ts"
import type { RunDetail, RunRow } from "./read.ts"

/** A run in a list, with each issue the viewer does not see replaced in its name and title. */
export function cutRunRow<T extends RunRow>(run: T, { cutText }: IssueScope): T {
  return { ...run, name: cutText(run.name), title: run.title && cutText(run.title) }
}

/**
 * A run with each issue the viewer does not see replaced in every text, and each of its result's
 * `prs` that names one dropped, as a run's page drops it (`scopedRun`).
 */
export function cutRunDetail(run: RunDetail, own: IssueScope): RunDetail {
  const { cutText, keepsEntry, cutLabels } = own
  const { result } = run
  const decision = result && result.decision
  const labels = cutLabels(decision?.options.map((choice) => choice.label) ?? [])
  return {
    ...cutRunRow(run, own),
    model: cutText(run.model),
    result: result && {
      summary: result.summary && cutText(result.summary),
      needsOwner: result.needsOwner && cutText(result.needsOwner),
      prs: result.prs.filter(keepsEntry),
      decision: decision && {
        question: cutText(decision.question),
        options: decision.options.map(({ detail }, i) => ({
          label: labels[i],
          detail: cutText(detail),
        })),
        context: cutText(decision.context),
      },
    },
    events: run.events.map((event) => ({ ...event, detail: cutText(event.detail) })),
  }
}
