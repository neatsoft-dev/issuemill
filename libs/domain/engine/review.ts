/**
 * The daily product review's per-project switch (docs/engine-review.md): whether a project gets
 * one review run a day. What the review reads is set in the project's own checkout.
 *
 * @module
 */
import { type } from "arktype"

/** The audit kind of a review switched on or off; its details are `{ project, old, new }`. */
export const PROJECT_REVIEW_SET_EVENT = `project.review_set`

/** The payload of `engine.project.review` without its `name`. Any other key is refused. */
export const ProjectReviewBody = type({
  "+": `reject`,
  on: `boolean`,
})

/** {@link ProjectReviewBody} as data. */
export type ProjectReviewBody = typeof ProjectReviewBody.infer

/** What a review switch answers: whether the review is on now, and whether it was before. */
export interface ProjectReviewChange {
  name: string
  on: boolean
  /** Whether it was on before this call; the same as `on` when the call changed nothing. */
  previous: boolean
}

/** Why a review switch was refused, besides `name`: a body that is no {@link ProjectReviewBody}. */
export type ProjectReviewErrorCode = `PROJECT_REVIEW_INVALID`
