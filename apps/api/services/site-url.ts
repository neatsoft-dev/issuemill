/**
 * The public website's address, such as `https://www.example.com`, from `MPA_DOMAIN`, or `null`
 * while the website is not deployed. Plain HTTP only in development, as for the app's own
 * address. A value with a scheme throws, so the process stops at start-up.
 */
export function readSiteUrl(
  env: { get(name: string): string | undefined },
  mode: `dev` | `prod`,
): string | null {
  const site = env.get(`MPA_DOMAIN`)?.trim() ?? ``
  if (site.includes(`://`)) {
    throw new Error(`MPA_DOMAIN must be a host such as www.example.com, without a scheme`)
  }
  return site === `` ? null : new URL(`http${mode === `dev` ? `` : `s`}://${site}`).origin
}
