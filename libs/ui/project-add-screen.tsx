import type { JSX } from "preact"
import { useEffect, useRef } from "preact/hooks"
import { Button } from "@spy4x/preact-ui/button"
import { ErrorState } from "@spy4x/preact-ui/error-state"
import { Field } from "@spy4x/preact-ui/field"
import { Input } from "@spy4x/preact-ui/input"
import { Stack } from "@spy4x/preact-ui/layout"
import { Notice } from "@spy4x/preact-ui/notice"
import { PageHeader } from "@spy4x/preact-ui/page-header"
import { type Navigate, RINGMASTER_PATHS, ScreenForm } from "./progressive.tsx"
import { FORM_WIDTH } from "./tag-editor-screen.tsx"
import {
  FIELD_ERRORS,
  PROJECT_ADD_TEXT as TEXT,
  type ProjectAddError,
  projectAddMessage,
} from "./project-add-text.ts"

export interface ProjectAddScreenProps {
  /** The repository name as typed. */
  value: string
  onValueChange: (value: string) => void
  /** Why the name was refused, or why the add did not go through; `null` for none. */
  error: ProjectAddError | null
  /**
   * How many submits were refused so far. Each one moves focus to the name field when the field
   * owns the error, so a second refusal of the same name lands there too.
   */
  refusals: number
  /** An add is in flight. */
  pending: boolean
  /** The device has no network: adding needs one, which the page says above the form. */
  offline?: boolean
  onAdd: () => void
  navigate?: Navigate
}

/**
 * `/projects/new`: registers a repository of the owner's as a project, at lead limit 0. One field,
 * the repository name, checked as it is typed; refusals are tied to the field and take focus there.
 */
export function ProjectAddScreen(props: ProjectAddScreenProps): JSX.Element {
  const { value, onValueChange, error, refusals, pending, offline = false, onAdd, navigate } = props
  const box = useRef<HTMLDivElement>(null)
  const fieldError = error && FIELD_ERRORS.includes(error.kind) ? projectAddMessage(error) : null
  const formError = error && !fieldError ? projectAddMessage(error) : null
  useEffect(() => {
    if (refusals > 0 && fieldError) box.current?.querySelector<HTMLElement>(`input`)?.focus()
  }, [refusals])

  return (
    <Stack gap="xl">
      <PageHeader
        title={TEXT.title}
        titleDataE2E="page-title"
        back={{ href: RINGMASTER_PATHS.projects, label: TEXT.back }}
        navigate={navigate}
      />
      {offline && (
        <div data-e2e="project-add-offline" class={FORM_WIDTH}>
          <Notice title={TEXT.offlineTitle}>{TEXT.offline}</Notice>
        </div>
      )}
      <ScreenForm pending={pending} onSubmit={onAdd}>
        <div ref={box} class={FORM_WIDTH}>
          <Stack>
            <Field id="project-add-name" label={TEXT.label} hint={TEXT.hint} error={fieldError}>
              <Input
                data-e2e="project-add-name"
                name="name"
                autocomplete="off"
                autocapitalize="none"
                spellcheck={false}
                placeholder={TEXT.placeholder}
                value={value}
                onInput={(e) => onValueChange(e.currentTarget.value)}
              />
            </Field>
            <ErrorState focusOnAppear message={formError} dataE2E="project-add-error" />
            {
              // On a phone the primary button is on top at full width, Cancel under it; from `sm`
              // up they are a row at the right, the primary button last.
            }
            <div class="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button
                href={RINGMASTER_PATHS.projects}
                navigate={navigate}
                variant="ghost"
                class="min-h-11 w-full sm:min-h-9 sm:w-auto"
                data-e2e="project-add-cancel"
              >
                {TEXT.cancel}
              </Button>
              <Button
                type="submit"
                class="min-h-11 w-full sm:min-h-9 sm:w-auto"
                data-e2e="project-add-submit"
                busy={pending}
                busyLabel={TEXT.submitting}
              >
                {TEXT.submit}
              </Button>
            </div>
          </Stack>
        </div>
      </ScreenForm>
    </Stack>
  )
}
