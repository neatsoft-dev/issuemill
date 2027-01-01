/**
 * The website's claim about which agents run follows `docs/engine-providers.md`: a changed provider
 * list means changing `CmpHosted.short3` in every language, and reading `Service.limitAgents`,
 * `Security.loginsText1` and `HiwLimits.see2` again. Only the comparison pages may name another
 * vendor's product (`site.test.ts`), so the other three name none.
 */
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { Provider } from "@domain/engine"
import { SITE_NAME } from "./brand.ts"
import { SITE_LANGUAGES, siteTranslator } from "./languages.ts"

const AGENT_NAMES: Record<Provider, string> = {
  [Provider.Claude]: `Claude Code`,
  [Provider.Codex]: `OpenAI Codex`,
  [Provider.Antigravity]: `Google Antigravity`,
}

describe(`the website's claim about agents`, () => {
  for (const language of SITE_LANGUAGES) {
    it(`names every agent the engine runs in ${language}`, () => {
      const text = siteTranslator(language).t(`CmpHosted.short3`, { site: SITE_NAME })
      for (const name of Object.values(AGENT_NAMES)) expect(text).toContain(name)
    })
  }
})
