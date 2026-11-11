/**
 * The guides this website publishes at `/docs/<slug>`, and the address its pointer lines name.
 * Ringmaster's own list, which replaces Seed's (`.seed/skip`); `docs-site.ts` renders them.
 *
 * @module
 */
import type { PublishedDocGroup } from "./docs-site.ts"
import apiErrors from "../../docs/api-errors.md" with { type: "text" }
import backups from "../../docs/backups.md" with { type: "text" }
import certificates from "../../docs/certificates.md" with { type: "text" }
import deploy from "../../docs/deploy.md" with { type: "text" }
import operatorAccess from "../../docs/operator-access.md" with { type: "text" }
import releases from "../../docs/releases.md" with { type: "text" }
import restore from "../../docs/restore.md" with { type: "text" }
import securityHeaders from "../../docs/security-headers.md" with { type: "text" }
import settings from "../../docs/settings.md" with { type: "text" }
import startWithRingmaster from "../../docs/start-with-ringmaster.md" with { type: "text" }

/**
 * The address of the website the docs' own pointer lines name (`docs/*.md`, the README). The
 * guides came from Seed unchanged, and Seed's website publishes them too; this website drops the
 * line from the page it draws.
 */
export const DOCS_SITE_ORIGIN = `https://seedsaas.com`

/**
 * The guides the website publishes: how to start, and the ones on running your own copy of
 * Ringmaster. Every other file under `docs/` stays in the repository only: the guides on building
 * with Seed, the handoff, the design and product documents and the decisions. A file listed here
 * needs its import above, its line in `.dockerignore` and `infra/deploy/include.txt`, and the
 * pointer line at its top unless it is `own` (`docs-site.test.ts` and `tests/dockerignore.test.ts`
 * check all four).
 */
export const PUBLISHED_DOCS: readonly PublishedDocGroup[] = [
  {
    title: `Start`,
    docs: [
      {
        file: `docs/start-with-ringmaster.md`,
        slug: `start-with-ringmaster`,
        text: startWithRingmaster,
        summary: `What you can do today, while sign-ups are closed.`,
        own: true,
      },
    ],
  },
  {
    title: `Self-host`,
    docs: [
      {
        file: `docs/deploy.md`,
        slug: `deploy`,
        text: deploy,
        summary: `From a fresh server to a healthy deployment with HTTPS.`,
      },
      {
        file: `docs/certificates.md`,
        slug: `certificates`,
        text: certificates,
        summary: `How each host gets its certificate, and retrying one.`,
      },
      {
        file: `docs/operator-access.md`,
        slug: `operator-access`,
        text: operatorAccess,
        summary: `The first administrator, roles, and opening Grafana.`,
      },
      {
        file: `docs/releases.md`,
        slug: `releases`,
        text: releases,
        summary: `A version tag publishes the images to Docker Hub.`,
      },
      {
        file: `docs/backups.md`,
        slug: `backups`,
        text: backups,
        summary: `Turn on the daily backup, and rehearse it.`,
      },
      {
        file: `docs/restore.md`,
        slug: `restore`,
        text: restore,
        summary: `Bring back the database, the files and the push keys.`,
      },
    ],
  },
  {
    title: `Reference`,
    docs: [
      {
        file: `docs/settings.md`,
        slug: `settings`,
        text: settings,
        summary: `Every variable of the env file.`,
      },
      {
        file: `docs/api-errors.md`,
        slug: `api-errors`,
        text: apiErrors,
        summary: `The one error body every failed API answer has.`,
      },
      {
        file: `docs/security-headers.md`,
        slug: `security-headers`,
        text: securityHeaders,
        summary: `The headers every answer of the API, SPA and MPA sends.`,
      },
    ],
  },
]
