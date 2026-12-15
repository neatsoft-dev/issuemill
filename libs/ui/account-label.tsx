/**
 * An account as a picker names it: its name, then the coding agent it signs in to, then its group,
 * so moving a project to an account never changes its agent unseen (spy4x/issuemill#950).
 *
 * @module
 */
import { Fragment, type JSX } from "preact"
import { Provider } from "@domain/engine"

/** The coding agent an account signs in to, by its product name. Not translated: they are names. */
export const AGENT_NAMES: Readonly<Record<Provider, string>> = {
  [Provider.Claude]: `Claude Code`,
  [Provider.Codex]: `Codex`,
  [Provider.Antigravity]: `Antigravity`,
}

/**
 * "work · Codex · Personal": each part in its own `<bdi>`, so an Arabic page keeps each dot between
 * two parts, and the whole wraps inside a chip instead of overflowing it. A part left out (an
 * unknown agent, no group) drops with its dot.
 *
 * @param props.name The account's name.
 * @param props.agent Its coding agent; `undefined` while unknown.
 * @param props.group Its group's name; `undefined` or empty for none.
 */
export function AccountLabel(
  { name, agent, group }: { name: string; agent?: Provider; group?: string },
): JSX.Element {
  const parts = [name, agent === undefined ? `` : AGENT_NAMES[agent] ?? ``, group ?? ``]
    .filter((part) => part !== ``)
  return (
    <span class="min-w-0 whitespace-normal wrap-anywhere" translate={false}>
      {parts.map((part, index) => (
        <Fragment key={index}>
          {index === 0 ? null : ` · `}
          <bdi>{part}</bdi>
        </Fragment>
      ))}
    </span>
  )
}
