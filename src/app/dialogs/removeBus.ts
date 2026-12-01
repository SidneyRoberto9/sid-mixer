import type { StateBus, StateSource } from "../../core/types.js"
import { plural } from "../util.js"
import { wrapped } from "../widgets/ui.js"
import { type DialogHost, DialogShell } from "./shell.js"

const joinNames = (names: string[]): string => {
  if (names.length <= 1) {
    return names.join("")
  }

  return `${names.slice(0, -1).join(", ")} e ${names[names.length - 1]}`
}

const routedSources = (host: DialogHost, bus: StateBus): StateSource[] =>
  (host.state()?.sources ?? []).filter((source) => source.routes[bus.id] === "on")

const consequence = (bus: StateBus, routed: StateSource[]): string => {
  const apps = routed.filter((source) => source.kind === "app")
  const first = apps[0]
  if (bus.kind === "virtual" && first) {
    return `O ${first.name} deixa de receber o microfone por este barramento.`
  }
  if (bus.isDefaultMic) {
    return "O GNOME deixa de ter este barramento como microfone principal."
  }
  if (bus.kind === "hardware") {
    return `${bus.device?.name ?? "A saída"} deixa de tocar o que passa por este barramento.`
  }

  return "Quem usava este barramento como microfone deixa de ouvi-lo."
}

// 2.3 · Remover: confirmation that lists the routes that will be cut.
export const openRemoveBus = (host: DialogHost, busId: string): void => {
  const bus = host.state()?.buses.find((candidate) => candidate.id === busId)
  if (!bus) {
    return
  }

  const dialog = new DialogShell(`Remover ${bus.label}?`, host)
  const routed = routedSources(host, bus)
  dialog.body.append(wrapped(consequence(bus, routed), ["dialog-text", "ink"]))
  const routes =
    routed.length === 0
      ? "Nenhuma rota será desligada."
      : `${routed.length === 1 ? "1 rota será desligada" : `${plural(routed.length, "rota", "rotas")} serão desligadas`}: ${joinNames(
          routed.map((source) => `${source.name} → ${bus.id}`)
        )}. Isso não dá para desfazer.`
  dialog.body.append(wrapped(routes, ["dialog-text"]))
  dialog.addButton("Cancelar", "ghost", () => dialog.dismiss())
  const remove = dialog.addButton("Remover barramento", "danger", () => {
    remove.setLoading(true)
    host.client
      .removeBus(bus.id)
      .then(() => host.close())
      .catch(() => remove.setLoading(false))
  })
  host.show(dialog)
}
