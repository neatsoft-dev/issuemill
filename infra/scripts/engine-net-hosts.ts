/**
 * Prints `,<host>` for the host of the ntfy server the pushes go to (`ntfyHost`,
 * docs/engine-pushes.md): `ENGINE_NTFY_URL`, or without it the `NTFY_URL` of the account tokens
 * file (`ENGINE_ACCOUNTS_FILE`, or `infra/envs/.env.accounts`); and of `ENGINE_WOODPECKER_URL`
 * (docs/engine-runs.md, "The installation"); each only when it is set and valid, or nothing.
 * The `engine:tick`, `engine:dispatch`, `engine:docs`, `engine:review` and
 * `engine:direction-review` tasks append it to their network permission, which a `deno task`
 * command cannot read from `infra/envs/.env` itself. With `--woodpecker` it prints only
 * `--allow-net=<host>` for a valid `ENGINE_WOODPECKER_URL`, or nothing: the `engine:update` task's
 * network permission ({@link woodpeckerNet}).
 *
 * @module
 */
import { type EnvReader, processArgs, processEnv } from "@spy4x/platform/server/process"
import { isHexKey } from "@spy4x/server/crypto"
import { ntfyHost } from "../../libs/server/engine-pushes/+lib.ts"
import { readWoodpeckerUrl } from "../../libs/server/engine-settings/install.ts"
import { hostReadAccounts } from "./engine-run.ts"

/** The host of a valid `ENGINE_WOODPECKER_URL`, with its port when it names one; else `null`. */
function woodpeckerHost(env: EnvReader): string | null {
  try {
    const origin = readWoodpeckerUrl(env)
    return origin && new URL(origin).host
  } catch {
    return null
  }
}

/**
 * `,<host>` for each distinct host of {@link ntfyHost} and {@link woodpeckerHost} in `env`, with
 * `accounts` the account tokens file's text, or `null` when it could not be read.
 */
export function netHosts(env: EnvReader, accounts: string | null): string {
  const hosts = new Set(
    [ntfyHost(env, accounts), woodpeckerHost(env)].filter((host) => host !== null),
  )
  return [...hosts].map((host) => `,${host}`).join(``)
}

/**
 * {@link netHosts}, reading the account tokens file through `read` only when `ENGINE_NTFY_URL` is
 * unset; a file that is missing or cannot be read adds no host. Only `--dispatch` can read
 * the Slack key and add the HTTPS endpoint.
 */
export async function readNetHosts(
  env: EnvReader,
  read: () => Promise<string>,
  args: readonly string[] = [],
): Promise<string> {
  const accounts = env.get(`ENGINE_NTFY_URL`)?.trim() ? null : await read().catch(() => null)
  const hosts = netHosts(env, accounts)
  return args.includes(`--dispatch`) && isHexKey(env.get(`SLACK_TOKEN_KEY`)?.trim() ?? ``)
    ? `${hosts},slack.com:443`
    : hosts
}

/** `--allow-net=<host>` for {@link woodpeckerHost} in `env`, or `` when it is `null`. */
export function woodpeckerNet(env: EnvReader): string {
  const host = woodpeckerHost(env)
  return host ? `--allow-net=${host}` : ``
}

if (import.meta.main && processArgs().includes(`--woodpecker`)) {
  const net = woodpeckerNet(processEnv)
  if (net) console.log(net)
} else if (import.meta.main) {
  const hosts = await readNetHosts(processEnv, hostReadAccounts(processEnv), processArgs())
  if (hosts) console.log(hosts)
}
