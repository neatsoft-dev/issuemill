import type { ComponentChildren, JSX } from "preact"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { useFormat } from "@spy4x/preact-ui/format"
import { siteEnglishText } from "@ui/newsletter/site-text.ts"
import { ABOUT_PATH, InnerPage, innerPageJsonLd } from "../../components/inner-page.tsx"
import { AUTHOR_URL } from "../../brand.ts"
import { contactPath } from "../../contact-path.ts"
import { glossaryPath, type GlossaryTermId } from "../../glossary.ts"
import { websiteNumber } from "../../numbers.ts"
import { SITE_NAME, SiteFrame } from "../../site.tsx"
import { useSite } from "../../use-site.tsx"
import { define } from "../../utils.ts"

/** The day the page's content last changed. */
export const ABOUT_UPDATED = `2026-12-03`

/** The page's title and description in the language of `t`. */
export function aboutHead(t: Translator<string>): { title: string; description: string } {
  return {
    title: t.t(`About.title`, { site: SITE_NAME }),
    description: t.t(`About.description`, { site: SITE_NAME }),
  }
}

/** The page's head in English, for the page list. */
export const ABOUT_HEAD = aboutHead(siteEnglishText())

/** The two paid services' pages, added by the service pages. */
export const SETUP_PATH = `/services/setup`
export const MANAGED_PATH = `/services/managed`

const LINK = `underline underline-offset-4`

/**
 * `/about`: who builds the product, why, how it is paid for, what happens to a client's copy if
 * the author stops, and how to reach him. Written in the owner's voice; his background comes from
 * his own profile, and the one count comes from `numbers.json`.
 */
export default define.page(function About({ state }) {
  const { t, language, href, rich } = useSite()
  const site = { site: SITE_NAME }
  const head = {
    ...aboutHead(t),
    jsonLd: innerPageJsonLd({
      origin: state.webAppOrigin,
      language,
      path: ABOUT_PATH,
      ...aboutHead(t),
      updated: ABOUT_UPDATED,
      kind: `AboutPage`,
      trail: [{ name: t.t(`About.crumb`) }],
    }),
  }
  const term = (id: GlossaryTermId) => (text: string) => (
    <a href={href(glossaryPath(id))} class={LINK}>{text}</a>
  )
  const p = (children: ComponentChildren) => <p class="text-pretty">{children}</p>
  return (
    <SiteFrame state={state} path={ABOUT_PATH} head={head}>
      <InnerPage
        crumb={t.t(`About.crumb`)}
        title={t.t(`About.heading`, site)}
        lead={t.t(`About.lead`, site)}
        updated={ABOUT_UPDATED}
        from="about"
        bylineLink={false}
        inShort={[
          t.t(`About.short1`),
          t.t(`About.short2`, site),
          t.t(`About.short3`),
          t.t(`About.short4`),
        ]}
        sections={[
          {
            id: `who`,
            title: t.t(`About.whoTitle`),
            children: (
              <>
                {p(t.t(`About.who1`))}
                {p(t.t(`About.who2`))}
                {p(t.t(`About.who3`))}
              </>
            ),
          },
          {
            id: `why`,
            title: t.t(`About.whyTitle`),
            children: (
              <>
                {p(t.t(`About.why1`))}
                {p(t.t(`About.why2`, site))}
                <ProjectsLine />
                {p(t.t(`About.why3`))}
              </>
            ),
          },
          {
            id: `paid`,
            title: t.t(`About.paidTitle`),
            children: (
              <>
                {p(rich(`About.paid1`, {
                  agpl: term(`agpl`),
                  server: term(`server`),
                  subscription: term(`claude-subscription`),
                }, site))}
                {p(rich(`About.paid2`, {
                  setup: (text) => <a href={href(SETUP_PATH)} class={LINK}>{text}</a>,
                  managed: (text) => <a href={href(MANAGED_PATH)} class={LINK}>{text}</a>,
                }))}
              </>
            ),
          },
          {
            id: `stop`,
            title: t.t(`About.stopTitle`),
            children: (
              <>
                {p(t.t(`About.stop1`))}
                {p(t.t(`About.stop2`))}
              </>
            ),
          },
          {
            id: `reach`,
            title: t.t(`About.reachTitle`),
            children: (
              <>
                {p(rich(`About.reach1`, {
                  contact: (text) => (
                    <a
                      href={href(contactPath())}
                      class={LINK}
                      data-umami-event="contact"
                      data-umami-event-from="about-reach"
                    >
                      {text}
                    </a>
                  ),
                }))}
                {p(rich(`About.reach2`, {
                  home: (text) => <a href={AUTHOR_URL} class={LINK} rel="author">{text}</a>,
                }))}
              </>
            ),
          },
        ]}
        readNext={[
          { label: t.t(`About.readHow`, site), path: `/how-it-works` },
          { label: t.t(`About.readSecurity`), path: `/security` },
        ]}
      />
    </SiteFrame>
  )
})

/**
 * The line with the project count and its dates. It reads the date formatter inside
 * `SiteFrame`, which sets it to the page's language; read at the page's top, it stays English.
 */
function ProjectsLine(): JSX.Element | null {
  const { t, language } = useSite()
  const format = useFormat().utc()
  const projects = websiteNumber((n) => n.projects)
  if (!projects) return null
  return (
    <p class="text-pretty">
      {t.t(`About.whyNumbers`, {
        site: SITE_NAME,
        from: format.date(projects.from),
        to: format.date(projects.to),
        projects: new Intl.NumberFormat(language).format(projects.value),
      })}
    </p>
  )
}
