import type { Language } from "@domain/identity"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { siteEnglishText } from "@ui/newsletter/site-text.ts"
import { InnerPage, innerPageJsonLd } from "../../components/inner-page.tsx"
import { GLOSSARY, GLOSSARY_PATH, GLOSSARY_TERMS, GLOSSARY_UPDATED } from "../../glossary.ts"
import { SITE_NAME, SiteFrame } from "../../site.tsx"
import { useSite } from "../../use-site.tsx"
import { define } from "../../utils.ts"

/** The page's title and description in the language of `t`. */
export function glossaryHead(t: Translator<string>): { title: string; description: string } {
  return {
    title: t.t(`Glossary.title`, { site: SITE_NAME }),
    description: t.t(`Glossary.description`),
  }
}

/** The page's head in English, for the page list. */
export const GLOSSARY_HEAD = glossaryHead(siteEnglishText())

/**
 * The page's structured data: the page, its trail, and the terms as a `DefinedTermSet`, each term
 * a `DefinedTerm` with its anchor, so an answer engine can quote one definition with its address.
 */
function glossaryJsonLd(t: Translator<string>, origin: string, language: Language): unknown[] {
  const head = glossaryHead(t)
  const page = innerPageJsonLd({
    origin,
    language,
    path: GLOSSARY_PATH,
    ...head,
    updated: GLOSSARY_UPDATED,
    trail: [{ name: t.t(`Glossary.crumb`) }],
  })
  const url = (page[0] as { url: string }).url
  const set = `${url}#terms`
  return [
    ...page,
    {
      "@type": `DefinedTermSet`,
      "@id": set,
      name: t.t(`Glossary.heading`),
      url,
      inLanguage: language,
      hasDefinedTerm: GLOSSARY_TERMS.map((
        { id, name, text },
      ) => ({
        "@type": `DefinedTerm`,
        "@id": `${url}#${id}`,
        url: `${url}#${id}`,
        name: t.t(name),
        description: t.t(text, { site: SITE_NAME }),
        inDefinedTermSet: { "@id": set },
      })),
    },
  ]
}

/**
 * `/glossary`: the words the business pages use about AI agents and code, each in one plain
 * sentence under its own anchor, grouped by what a reader wants to know.
 */
export default define.page(function Glossary({ state }) {
  const { t, language } = useSite()
  const head = { ...glossaryHead(t), jsonLd: glossaryJsonLd(t, state.webAppOrigin, language) }
  return (
    <SiteFrame state={state} path={GLOSSARY_PATH} head={head}>
      <InnerPage
        crumb={t.t(`Glossary.crumb`)}
        title={t.t(`Glossary.heading`)}
        lead={t.t(`Glossary.lead`)}
        updated={GLOSSARY_UPDATED}
        from="glossary"
        sections={GLOSSARY.map(({ id, title, terms }) => ({
          id,
          title: t.t(title),
          children: (
            <dl class="flex flex-col gap-6" data-e2e="glossary-terms">
              {terms.map((term) => (
                <div key={term.id} class="flex flex-col gap-1">
                  <dt id={term.id} class="scroll-mt-16 font-semibold">
                    <dfn class="not-italic">{t.t(term.name)}</dfn>
                  </dt>
                  <dd class="text-pretty">{t.t(term.text, { site: SITE_NAME })}</dd>
                </div>
              ))}
            </dl>
          ),
        }))}
        readNext={[
          { label: t.t(`SiteNav.pricing`), path: `/pricing` },
          { label: t.t(`SiteFooter.docs`), path: `/docs` },
        ]}
      />
    </SiteFrame>
  )
})
