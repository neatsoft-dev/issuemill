// deno-lint-ignore-file ui-text/no-literal
// This page is English at every language's address: a translated policy could say something the
// English does not, so it is not translated. The frame around it is.
import { AUTHOR_URL, LegalPage, SITE_NAME } from "../../site.tsx"
import { define } from "../../utils.ts"

const PRIVACY_SECTIONS = [
  { label: `This website`, href: `#website` },
  { label: `Visitor statistics`, href: `#statistics` },
  { label: `The newsletter`, href: `#newsletter` },
  { label: `The contact form`, href: `#contact` },
  { label: `The app`, href: `#app` },
  { label: `What it does not do`, href: `#does-not` },
  { label: `Questions`, href: `#questions` },
] as const

/** The privacy page's title, summary and the date its text last changed. */
export const PRIVACY_HEAD = {
  title: `Privacy: what the ${SITE_NAME} website keeps`,
  description: `What the ${SITE_NAME} website keeps about visitors and subscribers, and why. ` +
    `No tracking cookies, no ads, no data sold.`,
  updated: `2026-12-25`,
} as const

/** What this website and the app keep about a visitor, and why, in plain words. */
export default define.page(function Privacy({ state }) {
  return (
    <LegalPage
      state={state}
      path="/privacy"
      title="Privacy"
      headTitle={PRIVACY_HEAD.title}
      description={PRIVACY_HEAD.description}
      updated={PRIVACY_HEAD.updated}
      sections={PRIVACY_SECTIONS}
    >
      <p>
        I'm Anton Shubin, and I run this website and {SITE_NAME}{" "}
        itself. This page says what each keeps about you and why.
      </p>
      <h2 id="website">This website</h2>
      <p>
        {new URL(state.webAppOrigin).host}{" "}
        sets no cookies, except one for ten minutes after you send the contact form (see below). The
        server keeps request logs, with your IP address, to run and fix the site. The blog and its
        RSS feeds work the same way and keep nothing more. A post's pictures may load from another
        site, which then sees your IP address, as any site you visit does.
      </p>
      <h2 id="statistics">Visitor statistics</h2>
      {state.analytics
        ? (
          <>
            <p>
              This website counts visits with Umami, which I host myself, so the numbers reach no
              other company. It sets no cookies and stores nothing that names you: no IP address, no
              email address, and nothing that follows you to other sites.
            </p>
            <p>
              For each page it records the address of the page, the site you came from, your
              browser, operating system, device type, screen size and language, your country, region
              and city, worked out from your IP address, and how fast the page loaded. It also
              counts clicks on the main buttons and links, and newsletter sign-ups.
            </p>
            <p>
              If your browser sends Do Not Track, nothing is counted. Known bots are not counted.
              The page a newsletter link opens is not counted, so the link's code never reaches the
              statistics.
            </p>
          </>
        )
        : <p>This website keeps no visitor statistics.</p>}
      <h2 id="newsletter">The newsletter</h2>
      <p>
        If you subscribe, the website keeps your email address and when you confirmed it, and sends
        the newsletter through an email provider. Every newsletter has a link that unsubscribes you
        at once.
      </p>
      <h2 id="contact">The contact form</h2>
      <p>
        If you write to me through the contact form, the website keeps your name, email address, the
        service you picked, your message and its language for 12 months, then deletes them. It
        emails the message to me through the email provider and sends me a short notice of it. To
        stop floods, it counts the messages sent from each IP address for one hour. After you send,
        a cookie carries your name and address to the thank-you page for ten minutes, and that page
        deletes it.
      </p>
      <h2 id="app">The app</h2>
      <p>
        {SITE_NAME}{" "}
        is a private panel: only its owner signs in, and there is no sign-up and no demo. You cannot
        make an account in it, so it keeps nothing about you. For its owner it keeps the account, a
        record of each sign-in, and a session cookie that keeps the owner signed in. When the owner
        approves an app, such as an AI assistant, what it reads of the owner's runs, queue and spend
        goes to the company behind it, which handles it under its own terms.
      </p>
      <h2 id="does-not">What it does not do</h2>
      <p>
        It does not sell your data, shows no ads and has no advertising or tracking cookies. Outside
        this website, your data goes only to the email provider named above.
      </p>
      <h2 id="questions">Questions</h2>
      <p>
        To ask what is kept about you, or to have it deleted, write to me through{" "}
        <a href={AUTHOR_URL}>antonshubin.com</a>. When this page changes, the new text appears here
        with its date.
      </p>
    </LegalPage>
  )
})
