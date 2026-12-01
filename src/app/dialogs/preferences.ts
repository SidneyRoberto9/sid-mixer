import type { State } from "../../core/types.js"
import { errorMessage } from "../util.js"
import { InlineError } from "../widgets/inlineError.js"
import { clearChildren, clipped, hbox, spacer, tracked, vbox } from "../widgets/ui.js"
import { type Choice, SelectField, ToggleRow } from "./fields.js"
import { type DialogHost, DialogShell, SidButton } from "./shell.js"

const sectionLabel = (text: string) => tracked(clipped(text, ["dialog-section"]))

// 2.7 · Preferências: GNOME integration (default output, default mic, autostart) and the hidden strips. Toggles take
// effect immediately; there is only a "Fechar".
export const openPreferences = (host: DialogHost): void => {
  const dialog = new DialogShell("Preferências", host)
  const output = new ToggleRow(
    "sid-mixer é a saída padrão",
    "Todo som que não tem rota própria entra pela faixa Som do sistema"
  )
  const mic = new SelectField(
    "Microfone padrão do GNOME",
    host.popups,
    "Discord, Meet e outros apps ouvem este barramento"
  )
  const autostart = new ToggleRow("Iniciar com a sessão", "Barramentos e rotas sobem no login, sem abrir o mixer")
  const failure = new InlineError("")
  failure.root.set_visible(false)
  const retry = new SidButton("Tentar de novo", "secondary", () => {
    failure.root.set_visible(false)
    setAutostart(true)
  })
  failure.addAction(retry.root)
  const hiddenHeading = sectionLabel("")
  const hiddenList = vbox(["hidden-list"], 0)

  dialog.body.append(sectionLabel("integração com o GNOME"))
  dialog.body.append(output.root)
  dialog.body.append(mic.root)
  dialog.body.append(autostart.root)
  dialog.body.append(failure.root)
  dialog.body.append(hiddenHeading)
  dialog.body.append(hiddenList)
  dialog.addButton("Fechar", "secondary", () => dialog.dismiss())

  const fail = (message: string, canRetry: boolean): void => {
    failure.setText(message)
    retry.root.set_visible(canRetry)
    failure.root.set_visible(true)
  }

  const setAutostart = (on: boolean): void => {
    host.client.setAutostart(on).catch((error: unknown) => {
      fail(errorMessage(error), true)
      autostart.set(false, false)
    })
  }

  const render = (state: State): void => {
    const hasHardware = state.buses.some((bus) => bus.kind === "hardware")
    output.set(
      state.isDefaultOutput,
      !hasHardware,
      hasHardware
        ? "Todo som que não tem rota própria entra pela faixa Som do sistema"
        : "Crie um barramento físico antes: sem ele o som não sairia em lugar nenhum"
    )
    const virtuals = state.buses.filter((bus) => bus.kind === "virtual")
    if (virtuals.length === 0) {
      mic.setChoices([], "", "")
      mic.set("disabled", "Crie um barramento virtual para usar como microfone", "Nenhum barramento virtual")
    } else {
      const choices: Choice[] = virtuals.map((bus) => ({ value: bus.id, label: bus.label, icon: "virtual" }))
      mic.setChoices(choices, "microfone padrão", state.defaultMicBus ?? "", state.defaultMicBus ? undefined : "Nenhum")
      mic.set("rest", "Discord, Meet e outros apps ouvem este barramento")
    }

    autostart.set(state.autostart, false)
    const hidden = state.sources.filter((source) => source.hidden)
    hiddenHeading.set_visible(hidden.length > 0)
    hiddenList.set_visible(hidden.length > 0)
    hiddenHeading.set_label(`faixas ocultas · ${hidden.length}`)
    clearChildren(hiddenList)
    for (const source of hidden) {
      const row = hbox(["hidden-row"])
      row.append(clipped(source.name, ["hidden-name"]))
      row.append(spacer())
      const show = new SidButton("Mostrar", "ghost", () => {
        host.client.setHidden(source.id, false).catch(() => {})
      })
      row.append(show.root)
      hiddenList.append(row)
    }
  }

  output.onToggle = (on) => {
    if (on) {
      host.client.makeDefaultOutput().catch((error: unknown) => fail(errorMessage(error), false))
    } else {
      fail("Para voltar à saída anterior, escolha outra saída em Configurações › Som do GNOME.", false)
      output.set(true, false)
    }
  }
  mic.onChange = (busId) => {
    host.client.setDefaultMic(busId).catch((error: unknown) => fail(errorMessage(error), false))
  }
  autostart.onToggle = (on) => setAutostart(on)
  dialog.refresh = render
  host.show(dialog)
  const state = host.state()
  if (state) {
    render(state)
  }
}
