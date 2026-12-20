/**
 * The daily digests' history pages (docs/digest-pages.md): the list of
 * stored digests, newest first, and one digest's page. Only an administrator in every live group reads
 * them: the text holds every group's work, and is agent text that never went through the push's
 * secret scan.
 *
 * @module
 */
import { type } from "arktype"

/** How many digests one page of the list holds. */
export const DIGEST_PAGE_SIZE = 30

/** One digest in the list: never its text or facts. */
export interface DigestRow {
  id: string
  /** When it was made: the window's end, as an ISO time. */
  at: string
  /** The window's start, as an ISO time. */
  since: string
  /** How many issues it counts as merged; `null` when its facts hold no list of them. */
  done: number | null
}

/** One page of the list, and the id the next page starts after: `null` on the last page. */
export interface DigestList {
  digests: DigestRow[]
  next: string | null
}

/** One digest's page: its text and its older and newer neighbours. */
export interface DigestPage extends DigestRow {
  /** The whole report as printed. */
  text: string
  /** The model's few sentences on top of it; `null` when it wrote none. */
  summary: string | null
  /** The digest made just before it; `null` for the oldest. */
  previousId: string | null
  /** When {@link previousId} was made, for its link's name; `null` with it. */
  previousAt: string | null
  /** The digest made just after it; `null` for the newest. */
  nextId: string | null
  /** When {@link nextId} was made; `null` with it. */
  nextAt: string | null
}

/** The list's query: `before` is the id of the last digest the page before showed. */
export const DigestListQuery = type({ "before?": `string.uuid` })
