import Clutter from "gi://Clutter"
import Pango from "gi://Pango"
import St from "gi://St"
import { makeIcon } from "./icons.js"
import { label } from "./widgets.js"

type EmptyOptions = {
  icon: "alert"
  title: string
  text: string
  action: St.Button
}

export const emptyState = ({ icon, title, text, action }: EmptyOptions): St.BoxLayout => {
  const box = new St.BoxLayout({ vertical: true, style_class: "sid-mixer-empty" })
  const iconBox = new St.Bin({
    style_class: "sid-mixer-empty-icon",
    child: makeIcon(icon, "danger"),
    x_align: Clutter.ActorAlign.CENTER,
  })
  iconBox.set_size(40, 40)
  const body = label("sid-mixer-empty-text", text)
  body.clutter_text.set({ line_wrap: true, ellipsize: Pango.EllipsizeMode.NONE })
  const actionBox = new St.BoxLayout({ style_class: "sid-mixer-empty-action", x_align: Clutter.ActorAlign.CENTER })
  actionBox.add_child(action)
  box.add_child(iconBox)
  box.add_child(label("sid-mixer-empty-title", title))
  box.add_child(body)
  box.add_child(actionBox)

  return box
}
