/**
 * The Claude accounts' sign-ins on the host (docs/engine-runs.md, "Accounts"): one folder per
 * profile, `~/.config/claude-<name>/`, holding either `token`, the subscription's setup token as
 * `claude-as <name> --setup` writes it, or `api-key`, an Anthropic API key. The host checks both files.
 * The launcher reads its own token. Only an explicit key goes to Claude directly. Neither is
 * logged, stored, printed or put on a command line.
 *
 * @module
 */
import { type } from "arktype"
import { AccountName } from "@domain/engine"

/** What the token readers need from the host: a bounded read and a folder's names. */
export interface AccountFilesPort {
  /** The host can offer a keyring login when it can launch agy. */
  agyOnPath?(): Promise<boolean>
  warn?(message: string): void
  /** The first `max` bytes of `path`, or `null` when there is no such file. */
  readFrom(path: string, offset: number, length: number): Promise<Uint8Array | null>
  /** The names in folder `path`; none when it does not exist. */
  list(path: string): Promise<string[]>
  /** The size of file `path` in bytes, or `null` when there is no such file. */
  size(path: string): Promise<number | null>
}

/** How every Anthropic API key starts; a subscription's setup token never does. */
export const ANTHROPIC_API_KEY_PREFIX = `sk-ant-api`

/** The longest sign-in file read; a real one is about a hundred bytes. */
const TOKEN_MAX_BYTES = 4096

/** The token file of `account` under `home`. `account` must be an `AccountName`. */
export const accountTokenFile = (home: string, account: string): string =>
  `${home}/.config/claude-${account}/token`

/** The API key file of `account` under `home`. `account` must be an `AccountName`. */
export const accountApiKeyFile = (home: string, account: string): string =>
  `${home}/.config/claude-${account}/api-key`

/** File `path`'s text, trimmed, or `null` when it is missing, blank or over the bound. */
async function readSignInFile(files: AccountFilesPort, path: string): Promise<string | null> {
  const bytes = await files.readFrom(path, 0, TOKEN_MAX_BYTES + 1)
  if (bytes === null || bytes.length > TOKEN_MAX_BYTES) return null
  const text = new TextDecoder().decode(bytes).trim()
  return text === `` ? null : text
}

/**
 * An account's sign-in as the host holds it, or none with the cause when the reader can name one
 * (`noSignIn`'s). A cause never holds any part of a sign-in file.
 */
export type SignInReading = { signIn: string } | { signIn: null; cause?: string }

/**
 * The sign-in of Claude account `account`: its `api-key` file's key, or its `token` file's token,
 * trimmed. None, so no run starts on it and nothing else is tried, when the name is no
 * `AccountName` (no cause, no file read); when neither file reads (missing, blank or over
 * {@link TOKEN_MAX_BYTES}); when both do, since the engine cannot tell which one the owner meant;
 * when `api-key` holds no API key; and when `token` holds one, so a key pasted there is refused
 * rather than billed unasked. Each of the last four names its cause.
 */
export async function readClaudeSignIn(
  files: AccountFilesPort,
  home: string,
  account: string,
): Promise<SignInReading> {
  if (AccountName(account) instanceof type.errors) return { signIn: null }
  const token = await readSignInFile(files, accountTokenFile(home, account))
  const key = await readSignInFile(files, accountApiKeyFile(home, account))
  const isKey = (text: string) => text.startsWith(ANTHROPIC_API_KEY_PREFIX)
  if (token !== null && key !== null) {
    return { signIn: null, cause: `it has both token and api-key, so remove one` }
  }
  if (key !== null) {
    return isKey(key) ? { signIn: key } : {
      signIn: null,
      cause: `api-key holds no Anthropic API key (one starts with ${ANTHROPIC_API_KEY_PREFIX})`,
    }
  }
  if (token !== null) {
    return isKey(token)
      ? { signIn: null, cause: `token holds an Anthropic API key, so move it to api-key` }
      : { signIn: token }
  }
  return {
    signIn: null,
    cause: `neither token nor api-key in ~/.config/claude-${account}/ holds one`,
  }
}

/** The accounts with a sign-in under `home`, by name: each `claude-<name>` whose sign-in reads. */
export function signedInAccounts(files: AccountFilesPort, home: string): Promise<string[]> {
  return accountsUnder(
    files,
    home,
    `claude`,
    async (files, home, account) => (await readClaudeSignIn(files, home, account)).signIn,
  )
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
