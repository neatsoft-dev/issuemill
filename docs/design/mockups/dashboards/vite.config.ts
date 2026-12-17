import { defineConfig } from "npm:vite@7.3.6"
import { fromFileUrl } from "@std/path"
import deno from "npm:@deno/vite-plugin@2.0.4"
import preact from "npm:@preact/preset-vite@2.10.2"
import tailwindcss from "npm:@tailwindcss/vite@4.1.12"
import { denoModuleIds, npmSpecifiers, preactThemeCss } from "@spy4x/preact-theme/vite"

const path = (relative: string) => fromFileUrl(new URL(relative, import.meta.url))

/** The mockups' page, built like the SPA's (apps/spa/vite.config.ts) without its service worker. */
export default defineConfig({
  root: path("./"),
  // The SPA's fonts, served at `/fonts/` as in the app.
  publicDir: path("../../../../apps/spa/public"),
  plugins: [
    denoModuleIds(),
    npmSpecifiers({ readTextFile: Deno.readTextFile }),
    deno(),
    preact(),
    preactThemeCss({ stylesheet: `/mock.css` }),
    tailwindcss(),
  ],
  resolve: {
    alias: [
      { find: /^@ui\//, replacement: path("../../../../libs/ui/") },
      { find: /^@i18n\//, replacement: path("../../../../i18n/") },
    ],
  },
  cacheDir: path("../../../../node_modules/.cache/mockups/.vite"),
  optimizeDeps: { include: ["tailwind-merge", "arktype"] },
  server: { fs: { allow: [path("../../../../")] } },
})
