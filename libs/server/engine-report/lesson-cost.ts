/** A lesson kind's count and cost, as `3 open, 40 min, 5000 tokens`. */
export function lessonCost(kind: { open: number; minutes: number; tokens: number }): string {
  return [
    `${kind.open} open`,
    kind.minutes ? `${kind.minutes} min` : null,
    kind.tokens ? `${kind.tokens} tokens` : null,
  ].filter(Boolean).join(`, `)
}
