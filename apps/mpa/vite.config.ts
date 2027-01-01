import deno from "@deno/vite-plugin"
import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "vite"
import { fromFileUrl } from "@std/path"
import {
  denoModuleIds,
  npmSpecifiers,
  preactThemeCss,
  requireComponentCss,
} from "@spy4x/preact-theme/vite"
import { npmFileIds } from "./npm-file-ids.ts"
import { buildIdFrom, fontVersion } from "./font-version.ts"
import { website } from "@spy4x/preact-server/vite"

/**
 * Selectors, escaped as in the built CSS, that the client build must contain: two only
 * preact-components renders, then two no file of this app uses, so only a scan of libs/ui emits
 * them (libs/ui/sources.css says how a container build once lost them), and the one that flips
 * the sideways arrows in Arabic.
 */
const REQUIRED_SELECTORS = [
  ".lg\\:w-64",
  ".focus\\:not-sr-only",
  ".sm\\:justify-end",
  ".sm\\:flex-wrap",
  // Flips preact-icons' sideways arrows under dir="rtl".
  ".\\[\\&\\:dir\\(rtl\\)\\]\\:\\[transform\\:scaleX\\(-1\\)\\]",
]

/**
 * What `deno task changelog` wrote (`changelog-write.ts`), as JSON text, or `null` when it has not
 * run: the changelog then shows its empty state and the docs no date.
 */
async function changelogData(): Promise<string> {
  try {
    return await Deno.readTextFile(new URL(`./changelog.json`, import.meta.url))
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return `null`
    throw error
  }
}

/**
 * The build's id: the server's `?__v=` and the stylesheet's font addresses must agree on it. Vite
 * loads this file more than once in a build, so the id is written back to the environment: a
 * time-based fallback would differ between the loads.
 */
const BUILD_ID = buildIdFrom((name) => Deno.env.get(name))
Deno.env.set("CI_COMMIT_SHA", BUILD_ID)

export default defineConfig({
  define: {
    // The changelog and the docs' dates (`changelog.ts`).
    __SEED_CHANGELOG__: await changelogData(),
  },
  plugins: [
    {
      name: "markdown-text",
      enforce: "pre",
      // A guide's picture (`PUBLISHED_IMAGES`) is text too, not the asset URL Vite makes of an SVG.
      load: (id) =>
        /\/docs\/[^/]+\.svg$/.test(id)
          ? Deno.readTextFile(id).then((text) => `export default ${JSON.stringify(text)}`)
          : null,
      transform: (code, id) => id.endsWith(".md") ? `export default ${JSON.stringify(code)}` : null,
    },
    // One id per Deno module, so a context loads once (spy4x/preact-components#785); before
    // `deno()`.
    denoModuleIds(),
    // One id per npm file while a library checkout is linked (npm-file-ids.ts).
    npmFileIds(),
    npmSpecifiers({ readTextFile: Deno.readTextFile }),
    deno(),
    website({
      readDir: Deno.readDir,
      readFile: Deno.readFile,
      isFile: (path) => Deno.stat(path).then((info) => info.isFile, () => false),
      buildId: BUILD_ID,
    }),
    preactThemeCss({ stylesheet: "/apps/mpa/styles.css" }),
    tailwindcss(),
    fontVersion(BUILD_ID),
    // The client build carries the stylesheet; the server build has none to check.
    {
      ...requireComponentCss({ selectors: REQUIRED_SELECTORS }),
      applyToEnvironment: (environment) => environment.name === "client",
    },
  ],
  resolve: {
    // As in the SPA: Vite, not the Deno loader, must load libs/ui, or its JSX compiles for React.
    alias: [{
      find: /^@ui\//,
      replacement: fromFileUrl(new URL("../../libs/ui/", import.meta.url)),
    }],
  },
})
