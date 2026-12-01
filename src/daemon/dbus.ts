import Gio from "gi://Gio"
import GLib from "gi://GLib"
import { BUS_NAME, OBJECT_PATH } from "../core/types.js"

const ERROR_NAME = "org.gnome.gjs.JSError.Error"

// Methods may be async. A string result is sent as the single `s` out argument, anything else as no reply
// arguments. The D-Bus sender is appended after the declared arguments.
export type Method = (...args: never[]) => unknown

export type Service = {
  emit: (signal: "StateChanged" | "Levels" | "Error", ...args: string[]) => void
}

export type ServiceHooks = {
  onAcquired: (service: Service) => void
  // `connection` is null when the session bus itself could not be reached.
  onLost: (connection: Gio.DBusConnection | null) => void
}

// shared/ sits next to src/ both in dist/ (repo build) and in the install directory.
const interfaceXml = (): string => {
  const here = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0])
  const root = GLib.path_get_dirname(GLib.path_get_dirname(here))
  const [, bytes] = GLib.file_get_contents(GLib.build_filenamev([root, "shared", `${BUS_NAME}.xml`]))
  return new TextDecoder().decode(bytes)
}

const asyncMethods = (methods: Record<string, Method>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(methods).map(([name, method]) => [
      `${name}Async`,
      (params: unknown[], invocation: Gio.DBusMethodInvocation): void => {
        Promise.resolve()
          .then(() => (method as (...args: unknown[]) => unknown)(...params, invocation.get_sender() ?? ""))
          .then(
            (result) => invocation.return_value(typeof result === "string" ? new GLib.Variant("(s)", [result]) : null),
            (error: unknown) =>
              invocation.return_dbus_error(ERROR_NAME, error instanceof Error ? error.message : String(error))
          )
      },
    ])
  )

// Owns the bus name first (DO_NOT_QUEUE): a second daemon must not start touching PipeWire.
export const publish = (methods: Record<string, Method>, hooks: ServiceHooks): void => {
  const exported = Gio.DBusExportedObject.wrapJSObject(interfaceXml(), asyncMethods(methods))
  const service: Service = {
    emit: (signal, ...args) => exported.emit_signal(signal, new GLib.Variant(`(${"s".repeat(args.length)})`, args)),
  }
  // Gio.bus_own_name takes JS functions at runtime, but the generated typings ask for GObject.Closure.
  Gio.bus_own_name(
    Gio.BusType.SESSION,
    BUS_NAME,
    Gio.BusNameOwnerFlags.DO_NOT_QUEUE,
    ((connection: Gio.DBusConnection) => exported.export(connection, OBJECT_PATH)) as never,
    (() => hooks.onAcquired(service)) as never,
    ((connection: Gio.DBusConnection | null) => hooks.onLost(connection)) as never
  )
}
