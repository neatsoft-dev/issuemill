/**
 * Prints `,<host>` of `ENGINE_NTFY_URL` (`ntfyHost`, docs/engine-pushes.md), or nothing when it is
 * unset or invalid. The `engine:dispatch` task appends it to its network permission, which a
 * `deno task` command cannot read from `infra/envs/.env` itself.
 *
 * @module
 */
import { processEnv } from "@spy4x/platform/server/process"
import { ntfyHost } from "../../libs/server/engine-pushes/settings.ts"

if (import.meta.main) {
  const host = ntfyHost(processEnv)
  if (host) console.log(`,${host}`)
}
