import Gio from "gi://Gio"
import GLib from "gi://GLib"
import St from "gi://St"
import type { IconName } from "./viewModel.js"

// Lucide-style outline icons (the Doop "Icon" component). They are embedded instead of shipped as .svg files:
// St recolours symbolic icons by overriding `fill`, which fills the open strokes of an outline set, and
// `gnome-extensions pack` would drop an icons/ folder from the extensions.gnome.org zip. Each icon is rendered
// as a Gio.BytesIcon with the stroke colour baked in. Hex values mirror src/tokens.json (checked by a test).
export const TONES = {
  ink: "#E8E9EB", // color-ink
  dim: "#A2A6AD", // color-ink-dim
  faint: "#6C7179", // color-ink-faint
  danger: "#EE6A5F", // color-danger
  accent: "#A970FF", // color-accent
  onAccent: "#0F1011", // color-on-accent
} as const

export type Tone = keyof typeof TONES

const SHAPES: Record<IconName, string> = {
  sliders:
    '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="2" y1="14" x2="6" y2="14"/><line x1="10" y1="8" x2="14" y2="8"/><line x1="18" y1="16" x2="22" y2="16"/>',
  micoff:
    '<line x1="2" y1="2" x2="22" y2="22"/><path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2"/><path d="M5 10v2a7 7 0 0 0 12 5"/><path d="M15 9.34V5a3 3 0 0 0-5.68-1.33"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12"/><line x1="12" y1="19" x2="12" y2="22"/>',
  alert:
    '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  mic: '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="22"/>',
  headphones:
    '<path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3"/>',
  speaker:
    '<rect x="4" y="2" width="16" height="20" rx="2"/><circle cx="12" cy="14" r="4"/><line x1="12" y1="6" x2="12.01" y2="6"/>',
  volume:
    '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>',
  mute: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/>',
  system:
    '<rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/>',
  virtual:
    '<circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/>',
  bluetooth: '<path d="m7 7 10 10-5 5V2l5 5L7 17"/>',
  app: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M10 4v4"/><path d="M2 8h20"/><path d="M6 4v4"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  chevronup: '<path d="m18 15-6-6-6 6"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
}

const cache = new Map<string, Gio.Icon>()
const encoder = new TextEncoder()

export const gicon = (name: IconName, tone: Tone): Gio.Icon => {
  const key = `${name}:${tone}`
  let icon = cache.get(key)
  if (!icon) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="64" height="64" fill="none" stroke="${TONES[tone]}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${SHAPES[name]}</svg>`
    icon = new Gio.BytesIcon({ bytes: GLib.Bytes.new(encoder.encode(svg)) })
    cache.set(key, icon)
  }

  return icon
}

export const makeIcon = (name: IconName, tone: Tone, size = 16): St.Icon =>
  new St.Icon({ gicon: gicon(name, tone), icon_size: size, style_class: "sid-mixer-icon" })

export const clearIconCache = (): void => cache.clear()
