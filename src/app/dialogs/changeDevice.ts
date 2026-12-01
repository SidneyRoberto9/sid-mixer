import type { DeviceListItem } from "../../core/types.js"
import { errorMessage } from "../util.js"
import { type Choice, SelectField } from "./fields.js"
import { type DialogHost, DialogShell } from "./shell.js"

const detailOf = (device: DeviceListItem, currentName: string): string => {
  if (device.name === currentName) {
    return device.bluetooth ? "bluetooth" : ""
  }
  if (device.state === "taken") {
    return `já é ${device.takenBy ?? "outro"}`
  }
  if (device.state === "off") {
    return "desligado"
  }

  return device.bluetooth ? "bluetooth · livre" : "livre"
}

// 2.9 · Trocar saída / Trocar dispositivo: the list comes live from PipeWire (free first; taken and off are disabled
// and say why). Changing keeps routes and delay.
export const openChangeDevice = (host: DialogHost, targetId: string): void => {
  const state = host.state()
  const bus = state?.buses.find((candidate) => candidate.id === targetId)
  const source = state?.sources.find((candidate) => candidate.id === targetId)
  if (!bus && !source) {
    return
  }

  const isBus = bus !== undefined
  const direction = isBus ? "output" : "input"
  const name = bus ? (bus.device?.name ?? "") : (source?.name ?? "")
  const title = bus ? `Trocar saída · ${bus.id}${bus.alias ? ` ${bus.alias}` : ""}` : `Trocar dispositivo · ${name}`
  const dialog = new DialogShell(title, host)
  const field = new SelectField(
    isBus ? "Saída" : "Entrada",
    host.popups,
    isBus
      ? `O som de ${targetId} passa a sair no dispositivo escolhido`
      : `A faixa ${name} passa a usar o dispositivo escolhido`
  )
  dialog.body.append(field.root)
  field.setChoices([], isBus ? "saídas físicas" : "entradas físicas", "", name)
  const cancel = dialog.addButton("Cancelar", "ghost", () => dialog.dismiss())
  const apply = dialog.addButton("Trocar", "primary", () => {
    apply.setLoading(true)
    cancel.setEnabled(false)
    host.client
      .changeDevice(targetId, field.value)
      .then(() => host.close())
      .catch((error: unknown) => {
        apply.setLoading(false)
        cancel.setEnabled(true)
        field.set("error", errorMessage(error))
      })
  })
  apply.setEnabled(false)
  const currentPw = bus?.device?.pwName ?? source?.pwName ?? ""

  field.onChange = (value) => apply.setEnabled(value !== currentPw)
  dialog.initialFocus = field.button
  host.show(dialog)
  host.client
    .listDevices(direction)
    .then((devices) => {
      const choices: Choice[] = devices.map((device) => ({
        value: device.pwName,
        label: device.name,
        detail: detailOf(device, name),
        icon: device.bluetooth ? "bluetooth" : isBus ? "speaker" : "mic",
        disabled: device.state !== "free" && device.pwName !== currentPw,
      }))
      const current = devices.find((device) => device.pwName === currentPw)
      const shown = current ? `${current.name}${current.bluetooth ? " · bluetooth" : ""}` : name
      field.setChoices(choices, isBus ? "saídas físicas" : "entradas físicas", currentPw, shown)
    })
    .catch((error: unknown) => field.set("error", errorMessage(error)))
}
