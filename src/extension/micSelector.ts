import Clutter from "gi://Clutter"
import St from "gi://St"
import { makeIcon } from "./icons.js"
import type { MicOption, MicSelector } from "./viewModel.js"
import { label, setDisabled } from "./widgets.js"

// The icon column of the rows is 20 px + 12 px gap: the selector's text starts on the same line as theirs.
const SELECT_ICON_GUTTER = 32

type SelectorDeps = { open: boolean; onToggle: (open: boolean) => void; pick: (id: string) => void }

const optionButton = (option: MicOption, pick: () => void): St.Button => {
  const tone = option.disabled ? "faint" : "dim"
  const name = label("sid-mixer-option-name", option.label)
  name.set({ x_expand: true, y_align: Clutter.ActorAlign.CENTER })
  const row = new St.BoxLayout({ style_class: "sid-mixer-option-row", x_expand: true })
  row.add_child(makeIcon(option.icon, tone))
  row.add_child(name)
  if (option.detail) {
    const detail = label("sid-mixer-option-detail", option.detail)
    detail.set({ y_align: Clutter.ActorAlign.CENTER })
    row.add_child(detail)
  }
  if (option.checked) {
    row.add_child(makeIcon("check", "accent"))
  }
  const button = new St.Button({
    style_class: "sid-mixer-option",
    child: row,
    can_focus: true,
    reactive: true,
    track_hover: true,
    x_expand: true,
    accessible_name: option.detail ? `${option.label}, ${option.detail}` : option.label,
  })
  setDisabled(button, option.disabled)
  button.connect("clicked", pick)

  return button
}

// SelectRow of the Doop design: "Microfone principal · <current>" and the list it opens inline, mics first, then buses.
export class MicSelectorRow {
  readonly actor = new St.BoxLayout({ vertical: true, style_class: "sid-mixer-selector" })
  // Folds the list without telling onToggle: the popover calls it when it closes, instead of rebuilding.
  readonly collapse: () => void

  constructor(model: MicSelector, deps: SelectorDeps) {
    let open = deps.open
    const list = new St.BoxLayout({ vertical: true, style_class: "sid-mixer-select-list", visible: open })
    const chevron = new St.Bin({
      y_align: Clutter.ActorAlign.CENTER,
      child: makeIcon(open ? "chevronup" : "chevron", "dim", 14),
    })
    const iconBin = new St.Bin({
      child: makeIcon("mic", "dim"),
      x_align: Clutter.ActorAlign.START,
      y_align: Clutter.ActorAlign.CENTER,
    })
    iconBin.set_width(SELECT_ICON_GUTTER)
    const value = label("sid-mixer-select-value", model.current)
    value.set({ x_expand: true, y_align: Clutter.ActorAlign.CENTER })
    const caption = label("sid-mixer-select-label", `${model.title} ·`)
    caption.set({ y_align: Clutter.ActorAlign.CENTER })
    const row = new St.BoxLayout({ style_class: "sid-mixer-select-row", x_expand: true })
    row.add_child(iconBin)
    row.add_child(caption)
    row.add_child(value)
    row.add_child(chevron)
    const button = new St.Button({
      style_class: "sid-mixer-select",
      child: row,
      can_focus: true,
      reactive: true,
      track_hover: true,
      x_expand: true,
      accessible_name: `${model.title}: ${model.current}`,
    })
    this.collapse = () => {
      open = false
      list.visible = false
      chevron.set_child(makeIcon("chevron", "dim", 14))
    }
    button.connect("clicked", () => {
      open = !open
      list.visible = open
      chevron.set_child(makeIcon(open ? "chevronup" : "chevron", "dim", 14))
      deps.onToggle(open)
    })

    let group = ""
    for (const option of model.options) {
      if (option.group !== group) {
        group = option.group
        list.add_child(label("sid-mixer-select-group", group))
      }
      list.add_child(
        optionButton(option, () => {
          open = false
          list.visible = false
          deps.onToggle(false)
          deps.pick(option.id)
        })
      )
    }
    this.actor.add_child(button)
    this.actor.add_child(list)
  }
}
