/** The audio types a dictated clip may have; a `;codecs=…` parameter is allowed besides them. */
export const CHAT_DICTATION_TYPES: readonly string[] = [
  `audio/webm`,
  `audio/ogg`,
  `audio/mp4`,
  `audio/mpeg`,
  `audio/wav`,
]

/** The largest clip in bytes: about 4 minutes of Opus at 32 kbit/s, a short question. */
export const CHAT_DICTATION_MAX_BYTES = 1_048_576

/** The longest recording in seconds. The SPA's recorder stops there; the server caps bytes only. */
export const CHAT_DICTATION_MAX_SECONDS = 120

/** The clips one person may send per hour, from every device. */
export const CHAT_DICTATIONS_PER_HOUR = 30

/** The answer to a dictated clip: `text` is the cleaned transcript, or `raw` when cleaning failed. */
export interface ChatDictation {
  text: string
  raw: string
}

/** Why a dictated clip was refused or failed (docs/engine-runs.md, "Dictation"). */
export type ChatDictationErrorCode =
  | `CHAT_DICTATION_OFF`
  | `CHAT_DICTATION_TYPE`
  | `CHAT_DICTATION_TOO_LARGE`
  | `CHAT_DICTATION_EMPTY`
  | `CHAT_DICTATION_BUDGET`
  | `CHAT_DICTATION_FAILED`

/** What each {@link ChatDictationErrorCode} tells the person. */
export const CHAT_DICTATION_MESSAGES: Record<ChatDictationErrorCode, string> = {
  CHAT_DICTATION_OFF: `Dictation is not set up on this server: set DICTATION_API_KEY.`,
  CHAT_DICTATION_TYPE: `Record audio as WebM, Ogg, MP4, MP3 or WAV.`,
  CHAT_DICTATION_TOO_LARGE: `A recording can be up to 1 MB, about 2 minutes.`,
  CHAT_DICTATION_EMPTY: `The recording is empty.`,
  CHAT_DICTATION_BUDGET:
    `You have used your dictations for this hour. Type it instead, or try again later.`,
  CHAT_DICTATION_FAILED: `The recording could not be transcribed. Try again.`,
}
