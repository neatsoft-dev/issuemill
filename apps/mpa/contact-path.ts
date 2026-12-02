/** The website's contact page, where every page's one primary action goes. */
export const CONTACT_PATH = `/contact`

/** The services a contact can be about, each named by its page's slug under `/services`. */
export type ContactService = `setup` | `managed` | `team-workflow`

/**
 * The contact page's path in the default language, naming the service a service page sells, such
 * as `/contact?service=setup`, so the contact page can tell which page sent the message.
 */
export function contactPath(service?: ContactService): string {
  return service ? `${CONTACT_PATH}?service=${service}` : CONTACT_PATH
}
