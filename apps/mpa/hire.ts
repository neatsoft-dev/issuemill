import { AUTHOR_URL } from "./brand.ts"

/** Tags a link to antonshubin.com with where the visitor came from, for its lead log. */
const FROM_RINGMASTER = `utm_source=ringmaster&utm_medium=referral&utm_campaign=team-ai-workflow`

/**
 * antonshubin.com's contact and booking page, where a team asks Anton to set up Ringmaster's way of
 * working on its own repositories. Every "work with Anton" link on this site goes there.
 */
export const HIRE_PAGE_URL = `${AUTHOR_URL}/book?${FROM_RINGMASTER}`
