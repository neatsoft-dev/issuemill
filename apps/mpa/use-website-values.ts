// The numbers the pages quote, and the hook that writes them in the page's language. Production
// never provides the context, so every page reads `numbers.json`; a page test provides a set with a
// number missing (`pageApp` in `page-test-kit.ts`) to see the lines that quote it left out.
import { createContext } from "preact"
import { useContext } from "preact/hooks"
import { useFormat } from "@spy4x/preact-ui/format"
import { type WebsiteNumbers, websiteNumbers, websiteValues } from "./numbers.ts"

/** The numbers a page quotes: `numbers.json`, unless a page test provides others. */
export const WebsiteNumbersContext = createContext<WebsiteNumbers>(websiteNumbers)

/** The numbers this page quotes. */
export function useWebsiteNumbers(): WebsiteNumbers {
  return useContext(WebsiteNumbersContext)
}

/**
 * {@link websiteValues} of this page's numbers, written by the page's formatters: empty when any
 * number is missing, so a page tests `runs in values` before it shows a line that quotes them.
 */
export function useWebsiteValues(): Record<string, string> {
  return websiteValues(useFormat(), useWebsiteNumbers())
}
