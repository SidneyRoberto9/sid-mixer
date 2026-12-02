import Gio from "gi://Gio"
import GLib from "gi://GLib"
import Gtk from "gi://Gtk?version=4.0"

export type IconName =
  | "volume"
  | "mute"
  | "mic"
  | "micoff"
  | "headphones"
  | "speaker"
  | "app"
  | "virtual"
  | "more"
  | "plus"
  | "window"
  | "chevron"
  | "alert"
  | "sliders"
  | "x"
  | "trash"
  | "settings"
  | "check"
  | "bluetooth"
  | "system"

const iconDir = GLib.build_filenamev([GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]), "icons"])
const cache = new Map<IconName, Gio.FileIcon>()

const gicon = (name: IconName): Gio.FileIcon => {
  let icon = cache.get(name)
  if (!icon) {
    icon = new Gio.FileIcon({ file: Gio.File.new_for_path(GLib.build_filenamev([iconDir, `${name}-symbolic.svg`])) })
    cache.set(name, icon)
  }

  return icon
}

// The `-symbolic.svg` suffix makes GTK recolour the glyph with the widget's CSS `color`.
export const icon = (name: IconName, size = 16): Gtk.Image => {
  const image = Gtk.Image.new_from_gicon(gicon(name))
  image.set_pixel_size(size)
  image.add_css_class("whismur-icon")

  return image
}

export const setIcon = (image: Gtk.Image, name: IconName): void => {
  image.set_from_gicon(gicon(name))
}
