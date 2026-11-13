import type { JSX } from "preact"
import { Button } from "@spy4x/preact-ui/button"
import { EmptyState } from "@spy4x/preact-ui/empty-state"
import { Stack } from "@spy4x/preact-ui/layout"
import { PageAction, PageHeader } from "@spy4x/preact-ui/page-header"
import { IconPlus } from "@spy4x/preact-icons"
import { TEXT } from "./engine-overview-text.ts"
import { type Navigate, PROJECT_NEW_PATH, RINGMASTER_PATHS } from "./progressive.tsx"
import { PROJECT_ADD_TEXT } from "./project-add-text.ts"

/** The pages of the rail that are not built yet, and what each will show. */
export const PLACEHOLDERS = {
  projects: {
    title: `Projects`,
    subtitle: `Each project's lead limit, queue and spend`,
    body:
      `This page will list every project with its lead limit, its queue and its spend. Until then, Now shows each project's runs and queue.`,
  },
  runs: {
    title: `Runs`,
    subtitle: `Every run, newest first`,
    body:
      `This page will list every run, with filters by status, project and period. Until then, Now shows the latest runs and links to each one.`,
  },
  spend: {
    title: `Spend`,
    subtitle: `What runs cost, by day and by project`,
    body:
      `This page will show what runs cost, by day and by project. Until then, Now shows today's spend.`,
  },
} as const

/** The empty state's heading on every page not built yet. */
const NOT_BUILT = `Not built yet`

/** Which page of {@link PLACEHOLDERS} to draw. */
export type PlaceholderPage = keyof typeof PLACEHOLDERS

/**
 * A rail page that is not built yet: its title and subtitle, as the finished page will have them,
 * and an honest empty state that says what will be here and links to Now, which shows the data
 * that exists today.
 */
export function PlaceholderScreen(
  { page, navigate }: { page: PlaceholderPage; navigate?: Navigate },
): JSX.Element {
  const { title, subtitle, body } = PLACEHOLDERS[page]
  return (
    <Stack gap="lg">
      <PageHeader
        title={title}
        subtitle={subtitle}
        titleDataE2E="page-title"
        navigate={navigate}
        action={page === `projects`
          ? (
            // `c` opens it too: the SPA's shortcut rows bind the key, so the action binds none.
            <PageAction
              label={PROJECT_ADD_TEXT.title}
              Icon={IconPlus}
              href={PROJECT_NEW_PATH}
              navigate={navigate}
              dataE2E="project-add-open"
            />
          )
          : undefined}
      />
      <div data-e2e={`placeholder-${page}`}>
        <EmptyState
          title={NOT_BUILT}
          headingLevel={2}
          description={body}
          action={
            <Button
              href={RINGMASTER_PATHS.now}
              navigate={navigate}
              variant="secondary"
              class="min-h-11 sm:min-h-9"
              data-e2e="placeholder-go-to-now"
            >
              {TEXT.goToNow}
            </Button>
          }
        />
      </div>
    </Stack>
  )
}
