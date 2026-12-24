/** Options for rewriting Playwright file locations back to repository paths. */
export interface PathNormalizeOptions {
  /** Temporary copy directory (for example, `e2e/results/.local-<id>`) to remap from. */
  fromDir?: string
  /** Repository directory (for example, `e2e`) that `fromDir` maps back to. */
  toDir?: string
}

interface LocationLike {
  file?: string
}

interface ErrorLike {
  location?: LocationLike
  stack?: string
}

interface TestLike {
  location?: LocationLike
}

interface SuiteLike {
  location?: LocationLike
  suites?: SuiteLike[]
  allTests?: () => TestLike[]
}

interface ConfigLike {
  rootDir?: string
}

interface StepLike {
  location?: LocationLike
  error?: ErrorLike
}

interface ResultLike {
  error?: ErrorLike
  errors?: ErrorLike[]
}

function stripTrailingSlash(path: string): string {
  return path.replace(/\/+$/, ``)
}

/**
 * Normalizes a Playwright `location.file` string by stripping Deno's `file:/` URL prefix, decoding
 * percent-escapes when valid, and remapping an exact `fromDir/` prefix to `toDir/`.
 */
export function normalizeLocationFile(file: string, options?: PathNormalizeOptions): string {
  let normalized = file
  const marker = normalized.indexOf(`file:/`)
  if (marker !== -1) {
    const raw = `/` + normalized.slice(marker + `file:`.length).replace(/^\/+/, ``)
    try {
      normalized = decodeURIComponent(raw)
    } catch {
      normalized = raw
    }
  }

  const fromDir = options?.fromDir ? stripTrailingSlash(options.fromDir) : ``
  const toDir = options?.toDir ? stripTrailingSlash(options.toDir) : ``
  if (fromDir && toDir && normalized.startsWith(`${fromDir}/`)) {
    normalized = `${toDir}${normalized.slice(fromDir.length)}`
  }
  return normalized
}

/** Rewrites `file:/` paths inside a stack trace using `normalizeLocationFile`. */
export function normalizeStack(stack: string, options?: PathNormalizeOptions): string {
  return stack.replace(/[^\s(]*file:\/+[^\s):]+/g, (match) => normalizeLocationFile(match, options))
}

function normalizeSuite(suite: SuiteLike, options?: PathNormalizeOptions): void {
  if (suite.location?.file) {
    suite.location.file = normalizeLocationFile(suite.location.file, options)
  }
  for (const child of suite.suites ?? []) normalizeSuite(child, options)
}

function normalizeError(error: ErrorLike | undefined, options?: PathNormalizeOptions): void {
  if (!error) return
  if (error.location?.file) {
    error.location.file = normalizeLocationFile(error.location.file, options)
  }
  if (error.stack) error.stack = normalizeStack(error.stack, options)
}

/**
 * Silent Playwright reporter that must be listed before `html` and `list`. It mutates suite, test,
 * step, and error paths (and remapped `config.rootDir`) in place so downstream reporters print
 * clean paths (`e2e/<name>.e2e.ts` in `list` output and `<name>.e2e.ts` in the HTML report).
 */
export default class RelativePathReporter {
  readonly #options?: PathNormalizeOptions
  #config?: ConfigLike

  constructor(options?: PathNormalizeOptions) {
    this.#options = options
  }

  version(): `v2` {
    return `v2`
  }

  printsToStdio(): boolean {
    return false
  }

  onConfigure(config: ConfigLike): void {
    this.#config = config
  }

  onBegin(suite: SuiteLike): void {
    const fromDir = this.#options?.fromDir ? stripTrailingSlash(this.#options.fromDir) : ``
    const toDir = this.#options?.toDir ? stripTrailingSlash(this.#options.toDir) : ``
    if (
      fromDir && toDir && this.#config?.rootDir &&
      stripTrailingSlash(this.#config.rootDir) === fromDir
    ) {
      this.#config.rootDir = toDir
    }
    normalizeSuite(suite, this.#options)
    for (const test of suite.allTests?.() ?? []) {
      if (test.location?.file) {
        test.location.file = normalizeLocationFile(test.location.file, this.#options)
      }
    }
  }

  onStepEnd(_test: unknown, _result: unknown, step: StepLike): void {
    if (step.location?.file) {
      step.location.file = normalizeLocationFile(step.location.file, this.#options)
    }
    normalizeError(step.error, this.#options)
  }

  onTestEnd(_test: unknown, result: ResultLike): void {
    normalizeError(result.error, this.#options)
    for (const error of result.errors ?? []) normalizeError(error, this.#options)
  }

  onError(error: ErrorLike): void {
    normalizeError(error, this.#options)
  }
}
