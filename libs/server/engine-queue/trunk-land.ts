/**
 * `engine:land` command: lands a reviewed branch onto a repository's `trunk` branch as a single
 * squashed commit carrying `Issuemill-*` trailers, after verifying the project's `trunk_check`
 * setting, the reviewer gate on the exact branch tip, a fail-closed secret scan, and the quick
 * check (docs/queue-trunk.md). Never force-pushes and never deletes the source branch.
 *
 * @module
 */
import { type } from "arktype"
import { TrunkCheckName } from "@domain/engine"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { checkoutOf, install } from "@server/engine-settings/install.ts"
import type { SecretScan } from "@server/engine-pushes/scan.ts"
import { gatePassedHead } from "./gate-sweep.ts"
import type { GitHub } from "./github.ts"
import type { CheckRule } from "./merge-green.ts"
import { GATE_PASSED, ISSUE_REF, projectOf, repoOf, TEXT_MAX } from "./refs.ts"
import {
  boundedStep,
  inScratchTree,
  pushHead,
  safeBranch,
  type ScratchPorts,
  stepsOf,
  tailOf,
} from "./scratch-tree.ts"
import {
  COMMIT_SHA,
  findActiveLanding,
  formatLandingMessage,
  readTrunkLandings,
  validateCommitTitle,
} from "./trunk-landings.ts"

/** Maximum number of attempts to land onto `trunk` when a concurrent push moves `origin/trunk`. */
export const MAX_LAND_ATTEMPTS = 3

/** Maximum time the configured quick check (`deno task <trunkCheck>`) may run: 10 minutes. */
export const TRUNK_CHECK_MS = 10 * 60_000

const USAGE =
  `usage: engine:land <owner/repo#n> <branch> <title> [--refs-only] [--reverts <commit>]`

/** Parsed arguments for {@link landOnTrunk}. */
export interface TrunkLandInput {
  issue: string
  branch: string
  title: string
  refsOnly?: boolean
  reverts?: string
}

/** Host dependencies for {@link landOnTrunk} and {@link trunkLandCli}. */
export interface TrunkLandDeps {
  github: GitHub
  checkRules(): Promise<Map<string, CheckRule>>
  ports: ScratchPorts
  scan: SecretScan
  /** Override the quick-check timeout in tests. */
  checkMs?: number
}

/** Structured result of {@link landOnTrunk}. */
export type TrunkLandResult =
  | { success: true; alreadyLanded: boolean; commit: string; reviewed: string }
  | { success: false; error: string }

/** Exit code and JSON body returned by {@link trunkLandCli}. */
export interface TrunkLandCliOutcome {
  code: number
  body: TrunkLandResult
}

type Comment = { author: { login: string } | null; body: string }

/**
 * Whether a newer owner `<!-- agent -->` comment revoked an earlier `<!-- gate-passed -->` marker.
 */
function gateRevoked(comments: readonly Comment[]): boolean {
  const owner = install().owner
  let sawRevocation = false
  for (const comment of [...comments].reverse()) {
    if (comment.author?.login !== owner) continue
    const cut = comment.body.slice(0, TEXT_MAX)
    if (!cut.trimStart().startsWith(`<!-- agent -->`)) continue
    if (GATE_PASSED.test(cut)) return sawRevocation
    if (
      /needs-fix/i.test(cut) ||
      cut.split(/[.\n]/).some((sentence) =>
        /\b(gate|review)\b/i.test(sentence) && /\bfail/i.test(sentence)
      )
    ) {
      sawRevocation = true
    }
  }
  return false
}

/** Validates a source branch name for landing onto `trunk`. */
function validSourceBranch(branch: string): boolean {
  return safeBranch(branch) && !branch.includes(`#`) && !branch.includes(`?`) &&
    branch !== `trunk` && branch !== `main`
}

/** Parses `engine:land` CLI arguments into {@link TrunkLandInput} or an error message. */
export function parseTrunkLandArgs(
  args: readonly string[],
): { ok: true; input: TrunkLandInput } | { ok: false; error: string } {
  const positional: string[] = []
  let refsOnly = false
  let reverts: string | undefined

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === `--refs-only`) {
      refsOnly = true
    } else if (arg === `--reverts`) {
      if (reverts !== undefined) return { ok: false, error: `duplicate --reverts flag` }
      const next = args[++i]
      if (!next) return { ok: false, error: `--reverts requires a 40-hex commit SHA` }
      reverts = next
    } else if (arg.startsWith(`-`)) {
      return { ok: false, error: `unknown flag: ${arg}` }
    } else {
      positional.push(arg)
    }
  }

  if (positional.length !== 3) return { ok: false, error: USAGE }
  const [issue, branch, title] = positional
  const inputError = validateInput({ issue, branch, title, refsOnly, reverts })
  if (inputError) return { ok: false, error: inputError }
  return {
    ok: true,
    input: {
      issue,
      branch,
      title,
      ...(refsOnly ? { refsOnly: true } : {}),
      ...(reverts ? { reverts } : {}),
    },
  }
}

function validateInput(input: TrunkLandInput): string | null {
  if (!ISSUE_REF.test(input.issue)) {
    return `invalid issue reference: ${input.issue} (expected owner/repo#n)`
  }
  if (!validSourceBranch(input.branch)) {
    return `invalid branch name: ${input.branch}`
  }
  const titleError = validateCommitTitle(input.title)
  if (titleError) return titleError
  if (input.reverts !== undefined && !COMMIT_SHA.test(input.reverts)) {
    return `invalid --reverts commit SHA: ${input.reverts}`
  }
  return null
}

/** Extracts the commit message plus added diff lines (excluding `+++ ` headers) for scanning. */
function extractAddedText(message: string, diffStdout: string): string {
  const added = diffStdout
    .split(`\n`)
    .filter((line) => line.startsWith(`+`) && !line.startsWith(`+++ `))
    .map((line) => line.slice(1))
  return added.length > 0 ? `${message}\n${added.join(`\n`)}` : message
}

/** Whether a push failure indicates another writer moved `origin/trunk` concurrently. */
function isNonFastForward(error: string): boolean {
  return /non-fast-forward|\[rejected\]|fetch first|cannot lock ref|reference already exists|updates were rejected|tip is behind|fast-forwards/i
    .test(error)
}

/**
 * Lands a reviewed branch onto `origin/trunk` as a single squashed commit with `Issuemill-*`
 * trailers, returning a structured result without throwing.
 */
export async function landOnTrunk(
  input: TrunkLandInput,
  deps: TrunkLandDeps,
): Promise<TrunkLandResult> {
  const inputError = validateInput(input)
  if (inputError) return { success: false, error: inputError }

  const repo = repoOf(input.issue)
  const project = projectOf(input.issue)

  // Step 1: verify project has a valid trunk_check configured.
  let trunkCheck: string
  try {
    const rules = await deps.checkRules()
    const configured = rules.get(project)?.trunkCheck
    if (!configured) {
      return { success: false, error: `project ${project} has no trunk_check configured` }
    }
    if (TrunkCheckName(configured) instanceof type.errors) {
      return { success: false, error: `project ${project} has an invalid trunk_check` }
    }
    trunkCheck = configured
  } catch (error) {
    return {
      success: false,
      error: `could not read project check rules: ${
        error instanceof Error ? error.message : String(error)
      }`,
    }
  }

  // Step 2: verify branch tip and reviewer gate on the exact branch tip.
  let branchTip: string
  let defaultBranch: string
  try {
    const tip = await deps.github.branchTip(repo, input.branch)
    if (tip === null) {
      return { success: false, error: `branch ${input.branch} does not exist on ${repo}` }
    }
    branchTip = tip

    const view = await deps.github.viewIssue(input.issue)
    const gated = gatePassedHead(view.comments)
    if (gated === null) {
      if (gateRevoked(view.comments)) {
        return {
          success: false,
          error: `reviewer gate on ${input.issue} was revoked by a newer agent comment`,
        }
      }
      return { success: false, error: `no passed reviewer gate found on ${input.issue}` }
    }
    if (gated !== branchTip) {
      return {
        success: false,
        error:
          `branch ${input.branch} is at ${branchTip}, which is newer than or differs from the gated commit ${gated} on ${input.issue}`,
      }
    }

    defaultBranch = await deps.github.defaultBranch(repo)
    if (input.branch === defaultBranch) {
      return {
        success: false,
        error: `refusing to land the default branch ${defaultBranch} onto trunk`,
      }
    }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) }
  }

  const checkAlreadyLanded = async (): Promise<TrunkLandResult | null> => {
    const compared = await deps.github.compareCommits(repo, defaultBranch, `trunk`)
    if (compared === null) return null
    const { landings } = readTrunkLandings(compared)
    const existing = findActiveLanding(landings, branchTip)
    if (!existing) return null
    return {
      success: true,
      alreadyLanded: true,
      commit: existing.sha,
      reviewed: branchTip,
    }
  }

  const main = checkoutOf(repo)

  // Steps 3–6: retry up to MAX_LAND_ATTEMPTS on non-fast-forward race.
  for (let attempt = 1; attempt <= MAX_LAND_ATTEMPTS; attempt++) {
    let existing: TrunkLandResult | null
    try {
      existing = await checkAlreadyLanded()
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
    if (existing) return existing

    const steps = stepsOf(deps.ports.run)
    let baseBranch: string
    try {
      const lsOut = await steps.step(
        `checking origin/trunk`,
        [`git`, `-C`, main, `ls-remote`, `--heads`, `origin`, `refs/heads/trunk`],
      )
      baseBranch = lsOut.trim().length > 0 ? `trunk` : defaultBranch
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }

    const id = uuidV7()
    const baseRef = `refs/issuemill/land-${id}-base`
    const headRef = `refs/issuemill/land-${id}-head`

    let outcome: { retry: boolean; result: TrunkLandResult }
    try {
      outcome = await inScratchTree(
        deps.ports,
        steps,
        {
          repo,
          fetch: [
            `+refs/heads/${baseBranch}:${baseRef}`,
            `+refs/heads/${input.branch}:${headRef}`,
          ],
          refs: [baseRef, headRef],
          at: baseRef,
          fetchStep: `fetching ${baseBranch} and ${input.branch}`,
        },
        async (tree) => {
          // Verify the fetched head is still the exact reviewed SHA (prevents TOCTOU).
          const fetchedSha = (
            await steps.step(`verifying branch head`, tree.git(`rev-parse`, headRef))
          ).trim()
          if (fetchedSha !== branchTip) {
            return {
              retry: false,
              result: {
                success: false,
                error:
                  `branch ${input.branch} moved to ${fetchedSha} after gate verification of ${branchTip}`,
              },
            }
          }

          // Squash the exact verified SHA onto base.
          const merged = await steps.attempt(
            `squashing branch onto ${baseBranch}`,
            tree.git(`merge`, `--squash`, branchTip),
          )
          if (!merged.success) {
            return {
              retry: false,
              result: {
                success: false,
                error:
                  `conflict while squashing ${input.branch} onto ${baseBranch}: merge origin/trunk into ${input.branch} and have it reviewed again (${
                    tailOf(merged)
                  })`,
              },
            }
          }

          const unchanged = await steps.attempt(
            `checking staged changes`,
            tree.git(`diff`, `--cached`, `--quiet`),
          )
          if (unchanged.success) {
            return {
              retry: false,
              result: {
                success: false,
                error:
                  `nothing to commit: ${input.branch} introduces no changes onto ${baseBranch}`,
              },
            }
          }

          const message = formatLandingMessage({
            title: input.title,
            issue: input.issue,
            reviewed: branchTip,
            branch: input.branch,
            refsOnly: input.refsOnly,
            reverts: input.reverts,
          })
          await steps.step(`committing squashed landing`, tree.git(`commit`, `-m`, message))

          // Step 4: fail-closed secret scan of commit message and added lines.
          const diffOut = await steps.step(
            `reading squashed diff`,
            tree.git(
              `show`,
              `--text`,
              `--no-ext-diff`,
              `--no-textconv`,
              `--no-color`,
              `--format=`,
              `-U0`,
              `HEAD`,
            ),
          )
          const scanText = extractAddedText(message, diffOut)
          let clean = false
          try {
            clean = await deps.scan(scanText)
          } catch {
            clean = false
          }
          if (!clean) {
            return {
              retry: false,
              result: {
                success: false,
                error:
                  `secret scan refused landing (finding or scanner error): run \`gitleaks git --redact --verbose\` locally and treat any matched value as exposed`,
              },
            }
          }

          // Step 5: run the project's configured quick check in the scratch tree.
          try {
            await boundedStep(
              steps,
              `running ${trunkCheck}`,
              [`deno`, `task`, trunkCheck],
              deps.checkMs ?? TRUNK_CHECK_MS,
              tree.dir,
            )
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error)
            return {
              retry: false,
              result: {
                success: false,
                error:
                  `quick check \`deno task ${trunkCheck}\` failed: merge origin/trunk into ${input.branch} and have it reviewed again (${detail})`,
              },
            }
          }

          // Step 6: push HEAD to refs/heads/trunk without force.
          try {
            await pushHead(deps.ports, steps, tree, `trunk`, `pushing trunk`, { noVerify: true })
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error)
            return {
              retry: isNonFastForward(detail),
              result: { success: false, error: `pushing trunk failed: ${detail}` },
            }
          }

          const landedSha = (
            await steps.step(`reading landed commit`, tree.git(`rev-parse`, `HEAD`))
          ).trim()
          return {
            retry: false,
            result: {
              success: true,
              alreadyLanded: false,
              commit: landedSha,
              reviewed: branchTip,
            },
          }
        },
      )
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }

    if (!outcome.retry || attempt === MAX_LAND_ATTEMPTS) return outcome.result
  }

  return { success: false, error: `pushing trunk failed after ${MAX_LAND_ATTEMPTS} attempts` }
}

/** CLI entry point for `deno task engine:land`. */
export async function trunkLandCli(
  args: readonly string[],
  deps: TrunkLandDeps,
): Promise<TrunkLandCliOutcome> {
  const parsed = parseTrunkLandArgs(args)
  if (!parsed.ok) return { code: 1, body: { success: false, error: parsed.error } }
  const result = await landOnTrunk(parsed.input, deps)
  return { code: result.success ? 0 : 1, body: result }
}
