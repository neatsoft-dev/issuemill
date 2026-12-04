// The client entry: the site's styles, and the code that wakes a page's islands. Every page loads
// it, since the header, with its phone menu and language menu, is an island
// (`@spy4x/preact-server`); every page works without it.
import "./styles.css"
import { hydrateIslands } from "@spy4x/preact-server/client"

// @ts-ignore: Vite replaces `import.meta.glob`; Deno's types do not know it.
hydrateIslands(import.meta.glob([`./islands/**/*.tsx`, `!**/*.test.*`]))
