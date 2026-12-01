import type { BusKind, DeviceListItem, State } from "../../core/types.js"
import { errorMessage } from "../util.js"
import { InlineError } from "../widgets/inlineError.js"
import { type Choice, SelectField, TextField } from "./fields.js"
import { type DialogHost, DialogShell } from "./shell.js"

const KINDS: Choice[] = [
  { value: "hardware", label: "Físico · toca num fone ou caixa" },
  { value: "virtual", label: "Virtual · vira um microfone para apps" },
]

const nextId = (state: State | null, kind: BusKind): string => {
  const prefix = kind === "hardware" ? "A" : "B"
  const taken = new Set((state?.buses ?? []).map((bus) => bus.id))
  for (let n = 1; n <= 9; n++) {
    if (!taken.has(`${prefix}${n}`)) {
      return `${prefix}${n}`
    }
  }

  return `${prefix}9`
}

const clash = (state: State | null, alias: string): string | null => {
  const key = alias.replace(/\s+/g, "").toLowerCase()
  if (key === "") {
    return null
  }

  const other = state?.buses.find((bus) => bus.alias.replace(/\s+/g, "").toLowerCase() === key)

  return other ? `${other.id} já se chama ${other.alias}. Escolha outro nome.` : null
}

// 2.2 · Novo barramento: type, output (physical only), optional alias. States: default, duplicate alias, no free output,
// creating, failed.
export const openNewBus = (host: DialogHost): void => {
  const dialog = new DialogShell("Novo barramento", host)
  const failure = new InlineError("")
  failure.root.set_visible(false)
  const kind = new SelectField("Tipo", host.popups, "Virtual vira um microfone para outros apps")
  const output = new SelectField("Saída", host.popups, "Dispositivo que toca este barramento")
  const alias = new TextField("Apelido (opcional)", "", "", "")
  let devices: DeviceListItem[] = []
  let loaded = false
  let busy = false
  let failed = false

  const cancel = dialog.addButton("Cancelar", "ghost", () => dialog.dismiss())
  const create = dialog.addButton("Criar barramento", "primary", () => submit())
  dialog.body.append(failure.root)
  dialog.body.append(kind.root)
  dialog.body.append(output.root)
  dialog.body.append(alias.root)

  const current = (): BusKind => (kind.value === "virtual" ? "virtual" : "hardware")
  const free = (): DeviceListItem[] => devices.filter((device) => device.state === "free")

  const refresh = (): void => {
    const state = host.state()
    const type = current()
    const id = nextId(state, type)
    kind.setChoices(KINDS, "", type)
    kind.set(
      "rest",
      type === "hardware"
        ? "Virtual vira um microfone para outros apps"
        : `Aparece como “sid-mixer ${id}” no Discord e no OBS`
    )
    output.root.set_visible(type === "hardware")
    let valid = true
    if (type === "hardware") {
      const choices: Choice[] = free().map((device) => ({
        value: device.pwName,
        label: device.name,
        detail: device.bluetooth ? "bluetooth" : undefined,
        icon: device.bluetooth ? "bluetooth" : "speaker",
      }))
      const chosen = choices.some((choice) => choice.value === output.value) ? output.value : (choices[0]?.value ?? "")
      output.setChoices(choices, "saídas físicas livres", chosen)
      if (!loaded) {
        valid = false
        output.set("disabled", "Procurando as saídas físicas…", "Carregando")
      } else if (devices.length === 0) {
        valid = false
        output.set("disabled", "O PipeWire não mostrou nenhuma saída física.", "Nenhuma saída")
      } else if (choices.length === 0) {
        valid = false
        output.set(
          "disabled",
          `As ${devices.length} saídas físicas já têm barramento. Crie um virtual ou remova um físico.`,
          "Nenhuma saída livre"
        )
      } else {
        output.set("rest", "Dispositivo que toca este barramento")
      }
    }

    const duplicate = clash(state, alias.value)
    if (duplicate) {
      valid = false
      alias.set("error", duplicate)
    } else {
      alias.set(busy ? "disabled" : "rest", busy ? `Criando ${id} no PipeWire…` : `Vai ser criado como ${id}`)
    }
    create.setEnabled(valid && !busy)
    create.setLabel(failed ? "Tentar de novo" : "Criar barramento")
    cancel.setEnabled(!busy)
  }

  const submit = (): void => {
    const type = current()
    const id = nextId(host.state(), type)
    busy = true
    failure.root.set_visible(false)
    dialog.lock(true)
    create.setLoading(true)
    refresh()
    host.client
      .createBus(type, type === "hardware" ? output.value : "", alias.value.trim())
      .then(() => host.close())
      .catch((error: unknown) => {
        busy = false
        failed = true
        dialog.lock(false)
        create.setLoading(false)
        failure.setText(errorMessage(error) || `Não consegui criar ${id}.`)
        failure.root.set_visible(true)
        refresh()
      })
  }

  kind.onChange = () => refresh()
  output.onChange = () => refresh()
  alias.entry.connect("changed", () => refresh())
  dialog.refresh = () => {
    if (!busy) {
      refresh()
    }
  }
  dialog.initialFocus = alias.entry
  host.show(dialog)
  refresh()
  host.client
    .listDevices("output")
    .then((list) => {
      devices = list
      loaded = true
      refresh()
    })
    .catch(() => {
      loaded = true
      refresh()
    })
}
