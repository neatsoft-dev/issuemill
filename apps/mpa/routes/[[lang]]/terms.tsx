// deno-lint-ignore-file ui-text/no-literal
// This page is English at every language's address: a translated contract could say something the
// English does not, so it is not translated. The frame around it is.
import { AUTHOR_URL, LegalPage, SITE_NAME } from "../../site.tsx"
import { stageActions } from "../../config.ts"
import { define } from "../../utils.ts"

const TERMS_SECTIONS = [
  { label: `This website`, href: `#website` },
  { label: `The code`, href: `#code` },
  { label: `Changes`, href: `#changes` },
] as const

/** The terms page's title, summary and the date its text last changed. */
export const TERMS_HEAD = {
  title: `Terms of the ${SITE_NAME} website and code`,
  description: `The terms of the ${SITE_NAME} website, and the licence its code comes under.`,
  updated: `2026-11-10`,
} as const

/** The few terms of this website and the licence of the code. */
export default define.page(function Terms({ state }) {
  const { source } = stageActions()
  return (
    <LegalPage
      state={state}
      path="/terms"
      title="Terms"
      headTitle={TERMS_HEAD.title}
      description={TERMS_HEAD.description}
      updated={TERMS_HEAD.updated}
      sections={TERMS_SECTIONS}
    >
      <h2 id="website">This website</h2>
      <p>
        This website is free to read. It is run by me, Anton Shubin, and offered as it is: there is
        no promise that it is always up, and no warranty of any kind. The{" "}
        <a href="/privacy">privacy page</a> says what it keeps about you.
      </p>
      <h2 id="code">The code</h2>
      <p>
        {SITE_NAME}{" "}
        is free software under the GNU Affero General Public License, version 3 (AGPL-3.0). {source
          ? (
            <>
              The source is on <a href={source}>GitHub</a>, and that
            </>
          )
          : <>The source is not public yet. Once it is, that</>}{" "}
        licence, not this page, governs what you may do with the code. It comes with no warranty.
      </p>
      <h2 id="changes">Changes</h2>
      <p>
        When these terms change, the new text appears on this page. Questions go to{" "}
        <a href={AUTHOR_URL}>antonshubin.com</a>.
      </p>
    </LegalPage>
  )
})
