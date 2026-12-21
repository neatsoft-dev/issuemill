/**
 * The colour mark before a project's name on Now's rows and a project's page. The colour is the
 * chart palette's slot for the name's hash, so a project keeps its colour on every load and device.
 * It only helps the eye: the name beside it is what tells two projects apart.
 *
 * @module
 */
import type { JSX } from "preact"
import {
  CHART_PALETTE_CLASS,
  DEFAULT_CHART_PALETTE,
  seriesColor,
} from "@spy4x/preact-charts/colors"

/** The palette slot of a project name: FNV-1a over its UTF-16 code units, modulo the palette. */
export function projectSlot(name: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < name.length; i++) {
    hash = Math.imul(hash ^ name.charCodeAt(i), 0x01000193)
  }
  return (hash >>> 0) % DEFAULT_CHART_PALETTE.length
}

/** A small decorative square in the project's colour, light or dark with the theme. */
export function ProjectMark({ name }: { name: string }): JSX.Element {
  return (
    <span
      aria-hidden="true"
      class={`me-2 size-2.5 shrink-0 rounded-xs ${CHART_PALETTE_CLASS}`}
      style={{ backgroundColor: seriesColor(projectSlot(name)) }}
    />
  )
}
