// The pointer each kind of control shows (DESIGN.md: pointer on clickable controls, grab/grabbing on faders and drag
// handles, not-allowed on disabled ones). GTK 4.14 CSS has no `cursor` property, so the app applies these names per widget.
export type CursorName = "pointer" | "grab" | "grabbing" | "not-allowed"

export type CursorKind = "click" | "drag"

// "active" is the pointer held down on a draggable (fader thumb, reorder handle); it means nothing for a plain click.
export type CursorState = "rest" | "active" | "disabled"

export const cursorName = (kind: CursorKind, state: CursorState = "rest"): CursorName => {
  if (state === "disabled") {
    return "not-allowed"
  }
  if (kind === "click") {
    return "pointer"
  }

  return state === "active" ? "grabbing" : "grab"
}
