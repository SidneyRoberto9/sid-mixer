import type { State } from "../../core/types.js"
import { errorMessage } from "../util.js"
import { InlineError } from "../widgets/inlineError.js"
import { clearChildren, clipped, hbox, tracked, vbox } from "../widgets/ui.js"
import { type Choice, SelectField, ToggleRow } from "./fields.js"
import { type DialogHost, DialogShell, WhismurButton } from "./shell.js"

const MIC_HINT = "É o microfone principal: Discord, Meet e outros apps ouvem este por padrão"

const sectionLabel = (text: string) => tracked(clipped(text, ["dialog-section"]))

// 2.7 · Preferências: GNOME integration (default output, default mic, autostart) and the hidden strips. Toggles take
// effect immediately; there is only a "Fechar".
export const openPreferences = (host: DialogHost): void => {
  const dialog = new DialogShell("Preferências", host)
  const output = new ToggleRow(
    "Whismur é a saída padrão",
    "Todo som que não tem rota própria entra pela faixa Som do sistema"
  )
  const mic = new SelectField("Microfone padrão do GNOME", host.popups, MIC_HINT)
  const autostart = new ToggleRow("Iniciar com a sessão", "Barramentos e rotas sobem no login, sem abrir o mixer")
  const failure = new InlineError("")
  failure.root.set_visible(false)
  const retry = new WhismurButton("Tentar de novo", "secondary", () => {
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
    // Physical mics first, then virtual buses; an unplugged mic stays in the list, dimmed, with the reason.
    const choices: Choice[] = [
      ...state.sources
        .filter((source) => source.kind === "mic")
        .map(
          (source): Choice => ({
            value: source.id,
            label: source.name,
            icon: "mic",
            detail: source.connected ? undefined : "desconectado",
            disabled: !source.connected,
            group: "microfones",
          })
        ),
      ...state.buses
        .filter((bus) => bus.kind === "virtual")
        .map(
          (bus): Choice => ({
            value: bus.id,
            label: bus.label,
            icon: "virtual",
            detail: "virtual",
            group: "barramentos virtuais",
          })
        ),
    ]
    if (choices.length === 0) {
      mic.setChoices([], "", "")
      mic.set("disabled", "Conecte um microfone ou crie um barramento virtual", "Nenhum microfone disponível")
    } else {
      const chosen = choices.find((choice) => choice.value === state.defaultMic)
      const shown =
        chosen === undefined ? "Nenhum" : `${chosen.label} · ${chosen.group === "microfones" ? "microfone" : "virtual"}`
      mic.setChoices(choices, "Microfone padrão do GNOME", state.defaultMic ?? "", shown)
      mic.set("rest", MIC_HINT)
    }

    autostart.set(state.autostart, false)
    const hidden = state.sources.filter((source) => source.hidden)
    hiddenHeading.set_visible(hidden.length > 0)
    hiddenList.set_visible(hidden.length > 0)
    hiddenHeading.set_label(`faixas ocultas · ${hidden.length}`)
    clearChildren(hiddenList)
    for (const source of hidden) {
      const row = hbox(["hidden-row"])
      const name = clipped(source.name, ["hidden-name"])
      name.set_hexpand(true)
      row.append(name)
      const show = new WhismurButton("Mostrar", "ghost", () => {
        host.client.setHidden(source.id, false).catch(() => {})
      })
      row.append(show.root)
      hiddenList.append(row)
    }
  }

  output.onToggle = (on) => {
    const call = on ? host.client.makeDefaultOutput() : host.client.releaseDefaultOutput()
    call.catch((error: unknown) => {
      fail(errorMessage(error), false)
      output.set(!on, false)
    })
  }
  mic.onChange = (id) => {
    host.client.setDefaultMic(id).catch((error: unknown) => fail(errorMessage(error), false))
  }
  autostart.onToggle = (on) => setAutostart(on)
  dialog.refresh = render
  host.show(dialog)
  const state = host.state()
  if (state) {
    render(state)
  }
}
