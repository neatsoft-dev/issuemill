/**
 * The Claude accounts' sign-in tokens on the host (docs/engine-runs.md, "Accounts"): one file per
 * profile, `~/.config/claude-<name>/token`, as `claude-as <name> --setup` writes it. The token is
 * read when a run or a usage reading needs it and handed to that one `claude` process only; it is
 * never logged, stored, printed or put on a command line.
 *
 * @module
 */
import { type } from "arktype"
import { AccountName } from "@domain/engine"

/** What the token readers need from the host: a bounded read and a folder's names. */
export interface AccountFilesPort {
  /** The first `max` bytes of `path`, or `null` when there is no such file. */
  readFrom(path: string, offset: number, length: number): Promise<Uint8Array | null>
  /** The names in folder `path`; none when it does not exist. */
  list(path: string): Promise<string[]>
  /** The size of file `path` in bytes, or `null` when there is no such file. */
  size(path: string): Promise<number | null>
}

/** The longest token file read; a real one is about a hundred bytes. */
const TOKEN_MAX_BYTES = 4096

/** The token file of `account` under `home`. `account` must be an `AccountName`. */
export const accountTokenFile = (home: string, account: string): string =>
  `${home}/.config/claude-${account}/token`

/**
 * The token of `account`, trimmed, or `null` when the name is no `AccountName`, or the file is
 * missing, blank or over {@link TOKEN_MAX_BYTES}: no run starts on it then, and nothing else is
 * tried instead.
 */
export async function readAccountToken(
  files: AccountFilesPort,
  home: string,
  account: string,
): Promise<string | null> {
  if (AccountName(account) instanceof type.errors) return null
  const bytes = await files.readFrom(accountTokenFile(home, account), 0, TOKEN_MAX_BYTES + 1)
  if (bytes === null || bytes.length > TOKEN_MAX_BYTES) return null
  const token = new TextDecoder().decode(bytes).trim()
  return token === `` ? null : token
}

/** The accounts with a token under `home`, by name: each `claude-<name>` whose token reads. */
export function signedInAccounts(files: AccountFilesPort, home: string): Promise<string[]> {
  return accountsUnder(files, home, `claude`, readAccountToken)
}

/**
 * The accounts under `home`'s `.config` with a sign-in, by name: each `<prefix>-<name>` folder
 * whose name is an `AccountName` and for which `read` answers a sign-in.
 */
export async function accountsUnder(
  files: AccountFilesPort,
  home: string,
  prefix: string,
  read: (files: AccountFilesPort, home: string, account: string) => Promise<string | null>,
): Promise<string[]> {
  const names = (await files.list(`${home}/.config`))
    .map((entry) => entry.startsWith(`${prefix}-`) ? entry.slice(prefix.length + 1) : undefined)
    .filter((name): name is string =>
      name !== undefined && !(AccountName(name) instanceof type.errors)
    )
  const signedIn: string[] = []
  for (const name of names.sort()) {
    if (await read(files, home, name) !== null) signedIn.push(name)
  }
  return signedIn
}
