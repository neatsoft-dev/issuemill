/**
 * Prints `,<host>` for the host of `ENGINE_NTFY_URL` (`ntfyHost`, docs/engine-pushes.md) and of
 * `ENGINE_WOODPECKER_URL` (docs/engine-runs.md, "The installation"), each only when it is set and valid, or nothing.
 * The `engine:tick` and `engine:dispatch` tasks append it to their network permission, which a
 * `deno task` command cannot read from `infra/envs/.env` itself.
 *
 * @module
 */
import { type EnvReader, processEnv } from "@spy4x/platform/server/process"
import { ntfyHost } from "../../libs/server/engine-pushes/settings.ts"
import { readWoodpeckerUrl } from "../../libs/server/engine-settings/install.ts"

/** The host of a valid `ENGINE_WOODPECKER_URL`, with its port when it names one; else `null`. */
function woodpeckerHost(env: EnvReader): string | null {
  try {
    const origin = readWoodpeckerUrl(env)
    return origin && new URL(origin).host
  } catch {
    return null
  }
}

/** `,<host>` for each distinct host of {@link ntfyHost} and {@link woodpeckerHost} in `env`. */
export function netHosts(env: EnvReader): string {
  const hosts = new Set([ntfyHost(env), woodpeckerHost(env)].filter((host) => host !== null))
  return [...hosts].map((host) => `,${host}`).join(``)
}

if (import.meta.main) {
  const hosts = netHosts(processEnv)
  if (hosts) console.log(hosts)
}
