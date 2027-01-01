# The contact page

`/contact` on the website lets a visitor write to the owner: a name, an email address, the service
they are interested in, and a message. The owner gets it by email, with the visitor's address as
`Reply-To`, and as a short ntfy push. The page works without JavaScript.

## Links into the form

A page links to the form with `contactPath(service)` from `apps/mpa/contact-path.ts`:
`/contact?service=setup`, `managed` or `team-workflow`. The page preselects that service. A
missing or unknown `service` preselects "Not sure yet, or a question", stored as `question`.

## What happens on send

1. The page renders a hidden UUID v7 `id` into the form. The form posts to the MPA's `/contact`,
   which forwards it to `POST /api/contact-messages` (`apps/api/routes/contact-messages.ts`).
2. The API refuses a cross-site post.
3. A filled honeypot field (`website`, hidden from people) answers success and keeps nothing.
4. The body is validated with the schema in `libs/domain/contact-messages`. A refused field is
   shown under its control, with focus on the first one.
5. A message that passed those checks is counted against the limit: 5 per IP address per hour,
   or `CONTACT_MESSAGES_PER_HOUR` (`apps/api/middlewares/contact-rate-limit.ts`). Over it, the API
   answers 429 with `Retry-After`. A broken limit store lets the message through and logs the
   error.

   The address is the `X-Real-IP` the MPA passes on (`apps/mpa/api.ts`). The MPA forwards the
   header it received and fills it from the connection only when it is missing, and the API trusts
   the MPA as a proxy (`PROXY_HOSTS` in `infra/compose/compose.shared.yml`). So the MPA must sit
   behind Traefik, as the compose stack puts it, or another proxy that overwrites `X-Real-IP` on
   every request. Reached directly, it lets a visitor choose their own address and skip the limit.

   On the owner's own install every request arrives from one address
   ([its setup](homelab.md)), so the limit is one budget for the whole site. It is set to 60 an hour
   there.
6. In one transaction, the API inserts the row into `contact_messages` and queues two jobs. A
   repeated `id` (a double click, a reload of the post) inserts nothing and queues nothing, and
   still answers success.
7. The MPA redirects (303) to `/contact/sent`, which thanks the visitor by name. A cookie scoped
   to that page carries the name and address for ten minutes, and the page deletes it. The page
   is `noindex` and never cached.

## The two jobs

The worker runs them (`libs/server/jobs/contact-message.ts`):

- `contact.owner-mail` mails the message to `CONTACT_EMAIL`, subject
  `Website: <service> from <name>`. A failed send is retried by the worker, as every job is; the
  message stays stored either way. Without `CONTACT_EMAIL` or mail settings it logs that and does
  nothing.
- `contact.owner-push` posts a short notice to ntfy (`CONTACT_NTFY_URL`, `CONTACT_NTFY_TOPIC`,
  `CONTACT_NTFY_TOKEN`; compose fills each empty one from the alerts' `ALERT_NTFY_*`, so the
  worker itself never sees an `ALERT_` setting). It never fails the job: a push that does not go
  is logged and dropped.

Neither log line carries the visitor's name, address or message.

## Keeping

The nightly cleanup (`libs/server/jobs/cleanup.ts`) deletes messages older than 12 months. The
privacy page says so. The demo wipe empties the table and the seed writes none
([demo.md](demo.md#when-the-database-changes)).

## Settings

| Variable             | What it is                                                                       |
| -------------------- | -------------------------------------------------------------------------------- |
| `CONTACT_EMAIL`      | Where messages are mailed. Empty keeps them stored, unmailed.                    |
| `CONTACT_NTFY_URL`   | The ntfy server for the push. Empty takes `ALERT_NTFY_URL`; both empty, no push. |
| `CONTACT_NTFY_TOPIC` | Its topic. Empty takes `ALERT_NTFY_TOPIC` (`alerts` by default).                 |
| `CONTACT_NTFY_TOKEN` | Its access token. Empty takes `ALERT_NTFY_TOKEN`.                                |
| `CONTACT_MESSAGES_PER_HOUR` | Messages accepted an hour from one address, 1 or more. Empty: 5.          |

Every variable: [settings.md](settings.md).
