import Gtk from "gi://Gtk?version=4.0"
import { type IconName, icon } from "../icons.js"
import { buildMenu, type MenuEntry, type PopupLayer } from "../widgets/menu.js"
import { clickable, clipped, hbox, setClass, tracked, vbox, wrapped } from "../widgets/ui.js"

// Same cap as the daemon's validation (core/config.ts): names and aliases stop at 64 characters.
const MAX_NAME_LENGTH = 64

export type FieldState = "rest" | "error" | "disabled"

const applyState = (root: Gtk.Widget, state: FieldState): void => {
  for (const name of ["error", "disabled"]) {
    setClass(root, name === "error" ? "invalid" : name, state === name)
  }
}

const labelOf = (text: string): Gtk.Label =>
  tracked(new Gtk.Label({ label: text, xalign: 0, css_classes: ["field-label"] }))

const hintOf = (text: string): Gtk.Label => wrapped(text, ["field-hint"])

// TextField from Doop: label on top, hint below; state=error paints border and hint pink and says what to do.
export class TextField {
  readonly root = vbox(["whismur-field"], 6)
  readonly entry = new Gtk.Entry({
    css_classes: ["whismur-entry"],
    activates_default: false,
    max_length: MAX_NAME_LENGTH,
  })
  private readonly hint: Gtk.Label

  constructor(label: string, value: string, hint: string, placeholder = "") {
    this.hint = hintOf(hint)
    this.entry.set_text(value)
    this.entry.set_placeholder_text(placeholder)
    this.entry.update_property([Gtk.AccessibleProperty.LABEL], [label])
    this.root.append(labelOf(label))
    this.root.append(this.entry)
    this.root.append(this.hint)
  }

  get value(): string {
    return this.entry.get_text()
  }

  set(state: FieldState, hint: string): void {
    applyState(this.root, state)
    this.hint.set_label(hint)
    this.entry.set_sensitive(state !== "disabled")
  }
}

export type Choice = {
  value: string
  label: string
  detail?: string
  icon?: IconName
  disabled?: boolean
  // Choices in the same group sit together under one caption; a new group starts after a separator.
  group?: string
}

// Select from Doop: a button that shows the chosen value; the list opens in the popup layer under it.
export class SelectField {
  readonly root = vbox(["whismur-field"], 6)
  readonly button: Gtk.Button
  private readonly valueLabel = clipped("", ["select-value"])
  private readonly hint: Gtk.Label
  private choices: Choice[] = []
  private heading = ""
  private current = ""
  onChange: (value: string) => void = () => {}

  constructor(
    label: string,
    private readonly popups: PopupLayer,
    hint: string
  ) {
    this.hint = hintOf(hint)
    const row = hbox(["select-row"], 8)
    this.valueLabel.set_hexpand(true)
    row.append(this.valueLabel)
    row.append(icon("chevron"))
    this.button = clickable(new Gtk.Button({ child: row, css_classes: ["whismur-select"], focus_on_click: false }))
    this.button.update_property([Gtk.AccessibleProperty.LABEL], [label])
    this.button.connect("clicked", () => this.openList())
    this.root.append(labelOf(label))
    this.root.append(this.button)
    this.root.append(this.hint)
  }

  get value(): string {
    return this.current
  }

  setChoices(choices: Choice[], heading: string, current: string, shown?: string): void {
    this.choices = choices
    this.heading = heading
    this.current = current
    const found = choices.find((choice) => choice.value === current)
    this.valueLabel.set_label(shown ?? found?.label ?? "")
  }

  set(state: FieldState, hint: string, shown?: string): void {
    applyState(this.root, state)
    this.hint.set_label(hint)
    this.button.set_sensitive(state !== "disabled")
    if (shown !== undefined) {
      this.valueLabel.set_label(shown)
    }
  }

  private openList(): void {
    const entries: MenuEntry[] = []
    let divided = false
    let group: string | undefined
    for (const choice of this.choices) {
      const newGroup = choice.group !== undefined && choice.group !== group
      entries.push({
        label: choice.label,
        icon: choice.icon,
        detail: choice.detail,
        checked: choice.value === this.current,
        disabled: choice.disabled,
        heading: newGroup ? choice.group : undefined,
        separatorBefore:
          choice.group === undefined
            ? choice.disabled === true && !divided && entries.length > 0
            : newGroup && group !== undefined,
        onSelect: () => {
          this.current = choice.value
          this.valueLabel.set_label(choice.label)
          this.onChange(choice.value)
        },
      })
      divided = divided || choice.disabled === true
      group = choice.group
    }

    const list = buildMenu(this.heading, entries, () => this.popups.close())
    list.add_css_class("select-list")
    this.popups.open(this.button, list, { align: "start", matchWidth: true })
  }
}

// Stepper from Doop: a number with − and +, same label, hint and states as TextField.
export class Stepper {
  readonly root = vbox(["whismur-field"], 6)
  readonly entry = new Gtk.Entry({ css_classes: ["stepper-entry"], width_chars: 5, xalign: 1, max_width_chars: 5 })
  private readonly hint: Gtk.Label
  private readonly row = hbox(["stepper-row"])
  private readonly minus: Gtk.Button
  private readonly plus: Gtk.Button
  onChange: (value: number | null) => void = () => {}

  constructor(
    label: string,
    value: number,
    unit: string,
    hint: string,
    private readonly max = 1000
  ) {
    this.hint = hintOf(hint)
    this.entry.set_text(String(value))
    this.entry.set_input_purpose(Gtk.InputPurpose.DIGITS)
    this.entry.update_property([Gtk.AccessibleProperty.LABEL], [label])
    this.minus = this.stepButton("−", "Diminuir", -10)
    this.plus = this.stepButton("+", "Aumentar", 10)
    const middle = hbox(["stepper-value"], 4)
    middle.set_hexpand(true)
    middle.set_halign(Gtk.Align.FILL)
    const inner = hbox([], 4)
    inner.set_halign(Gtk.Align.CENTER)
    inner.set_hexpand(true)
    inner.append(this.entry)
    inner.append(new Gtk.Label({ label: unit, css_classes: ["stepper-unit"] }))
    middle.append(inner)
    this.row.append(this.minus)
    this.row.append(middle)
    this.row.append(this.plus)
    this.root.append(labelOf(label))
    this.root.append(this.row)
    this.root.append(this.hint)
    this.entry.connect("changed", () => this.onChange(this.value))
  }

  private stepButton(glyph: string, label: string, delta: number): Gtk.Button {
    const button = clickable(new Gtk.Button({ label: glyph, css_classes: ["stepper-button"], focus_on_click: false }))
    button.update_property([Gtk.AccessibleProperty.LABEL], [label])
    button.connect("clicked", () => {
      const base = this.value ?? 0
      this.setValue(Math.min(this.max, Math.max(0, base + delta)))
    })

    return button
  }

  get value(): number | null {
    const text = this.entry.get_text().trim()
    if (!/^-?\d+$/.test(text)) {
      return null
    }

    return Number.parseInt(text, 10)
  }

  setValue(value: number): void {
    this.entry.set_text(String(value))
  }

  set(state: FieldState, hint: string): void {
    applyState(this.root, state)
    this.hint.set_label(hint)
    for (const widget of [this.entry, this.minus, this.plus]) {
      widget.set_sensitive(state !== "disabled")
    }
  }
}

// Toggle from Doop: label, a sentence of explanation and the switch on the right (immediate effect).
export class ToggleRow {
  readonly root = hbox(["whismur-toggle"], 16)
  readonly switch = clickable(new Gtk.Switch({ valign: Gtk.Align.CENTER, css_classes: ["whismur-switch"] }))
  private readonly label: Gtk.Label
  private readonly hint: Gtk.Label
  private silent = false
  onToggle: (on: boolean) => void = () => {}

  constructor(label: string, hint: string) {
    this.label = new Gtk.Label({ label, xalign: 0, css_classes: ["toggle-label"] })
    this.hint = hintOf(hint)
    const text = vbox(["toggle-text"], 2)
    text.set_hexpand(true)
    text.append(this.label)
    text.append(this.hint)
    this.root.append(text)
    this.root.append(this.switch)
    this.switch.update_property([Gtk.AccessibleProperty.LABEL], [label])
    this.switch.connect("notify::active", () => {
      if (!this.silent) {
        this.onToggle(this.switch.get_active())
      }
    })
  }

  set(on: boolean, disabled: boolean, hint?: string): void {
    this.silent = true
    this.switch.set_active(on)
    this.silent = false
    this.switch.set_sensitive(!disabled)
    setClass(this.root, "disabled", disabled)
    if (hint !== undefined) {
      this.hint.set_label(hint)
    }
  }
}
