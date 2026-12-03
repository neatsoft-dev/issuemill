/**
 * The daily review switch of a project's page (docs/engine-review.md): `engine.project.review`,
 * sent once per press, its answer written into the page's read so the section shows it at once.
 *
 * @module
 */
import { signal } from "@preact/signals"
import type { ProjectReviewChange } from "@domain/engine"
import { RealtimeRequestError } from "@spy4x/realtime"
import { PROJECT_TEXT } from "@ui/project-text.ts"
import { callCommand } from "../modules.ts"
import { engineOverviewStore } from "./engine-overview.ts"

export interface ProjectReviewDependencies {
  /** The command `engine.project.review`; a refusal rejects with `RealtimeRequestError`. */
  setReview: (project: string, on: boolean) => Promise<ProjectReviewChange>
  /** The state the API confirmed, for the page's own read to show. */
  applied: (project: string, on: boolean) => void
}

export const projectReviewHttp: ProjectReviewDependencies = {
  setReview: (project, on) => callCommand(`engine.project.review`, { name: project, on }),
  applied: (project, on) => {
    const store = engineOverviewStore
    const overview = store.overview.peek()
    if (store.scope.peek() !== project || !overview) return
    store.overview.value = { ...overview, review: on }
  },
}

/**
 * The daily review of one project's page, made when the page opens and disposed when it closes.
 * `set` sends the change, shows it pending, and refuses a second one while the first is on its
 * way. A refusal shows the API's words, or `failed` when it gave none. Once disposed, a change
 * still on its way reports nothing.
 */
export function createProjectReview(
  project: string,
  dependencies: ProjectReviewDependencies = projectReviewHttp,
  failed: string = PROJECT_TEXT.reviewFailed,
) {
  /** A change is on its way. */
  const pending = signal(false)
  /** Why the last change was not saved, or `null`. */
  const message = signal<string | null>(null)
  let disposed = false

  /** Turns the review on or off; resolves with what landed, or `null` when nothing did. */
  async function set(on: boolean): Promise<ProjectReviewChange | null> {
    if (pending.peek()) return null
    message.value = null
    pending.value = true
    try {
      const change = await dependencies.setReview(project, on)
      dependencies.applied(project, change.on)
      return disposed ? null : change
    } catch (cause) {
      if (!disposed) {
        message.value = (cause instanceof RealtimeRequestError && cause.message) || failed
      }
      return null
    } finally {
      pending.value = false
    }
  }

  /** Closes the page's review switch: a change still on its way reports nothing. */
  function dispose(): void {
    disposed = true
  }

  return { pending, message, set, dispose }
}

export type ProjectReview = ReturnType<typeof createProjectReview>
