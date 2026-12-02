import GLib from "gi://GLib"
import Gtk from "gi://Gtk?version=4.0"
import type { StateBus } from "../../core/types.js"
import { errorMessage } from "../util.js"
import { hbox, vbox, wrapped } from "../widgets/ui.js"
import { Stepper } from "./fields.js"
import { centered, type DialogHost, DialogShell, WhismurButton } from "./shell.js"

const RANGE_HINT = "De 0 a 1000 ms, em passos de 10"
const MAX_COPY = "O máximo é 1000 ms. Acima disso o som fica visivelmente fora do vídeo."

const firstWord = (text: string): string => text.split(/\s+/)[0] ?? text

// The numbers in the note ("12 ms") are set in ink against the dim sentence, as in the design. The colour is read from
// the stylesheet's @ink so the widget code never carries a hex.
const highlightNumbers = (label: Gtk.Label, text: string): string => {
  const [found, ink] = label.get_style_context().lookup_color("ink")
  const escaped = GLib.markup_escape_text(text, -1)
  if (!found) {
    return escaped
  }

  const channel = (value: number): string =>
    Math.round(value * 255)
      .toString(16)
      .padStart(2, "0")
  const color = `#${channel(ink.red)}${channel(ink.green)}${channel(ink.blue)}`

  return escaped.replace(/(\d+(?:[.,]\d+)? ms)/g, `<span foreground="${color}">$1</span>`)
}

// The only numbers shown are the latencies PipeWire reports per output; nothing is estimated by the app.
const reportText = (bus: StateBus, all: StateBus[]): { text: string; suggestion: number | null } => {
  const reporting = all.filter((candidate) => candidate.kind === "hardware" && candidate.device?.latencyMs != null)
  if (bus.suggestedDelayMs === null || reporting.length < 2) {
    return {
      text: `O PipeWire não informou a latência da ${bus.device?.name ?? "saída"}, então não há sugestão. Ajuste de ouvido com o bipe.`,
      suggestion: null,
    }
  }

  const slowest = reporting.reduce((a, b) => ((a.device?.latencyMs ?? 0) >= (b.device?.latencyMs ?? 0) ? a : b))
  const facts = reporting
    .map((candidate) =>
      candidate.id === bus.id
        ? `${candidate.id} ${candidate.device?.latencyMs} ms`
        : `${candidate.id} ${firstWord(candidate.device?.name ?? "")} ${candidate.device?.latencyMs} ms`
    )
    .join(" · ")
  if (slowest.id === bus.id) {
    return { text: `PipeWire informa: ${facts}. Esta é a saída mais lenta: as outras esperam por ela.`, suggestion: 0 }
  }

  return {
    text: `PipeWire informa: ${facts}. Sugestão: ${bus.suggestedDelayMs} ms para ${bus.id} sair junto com ${slowest.id}.`,
    suggestion: bus.suggestedDelayMs,
  }
}

// 2.6 · Atraso: stepper 0–1000 ms (step 10), PipeWire-reported suggestion, test beep. States: default, no latency
// reported, out of range, applying.
export const openDelay = (host: DialogHost, busId: string): void => {
  const state = host.state()
  const bus = state?.buses.find((candidate) => candidate.id === busId)
  if (!state || !bus) {
    return
  }

  const dialog = new DialogShell(`Atraso · ${bus.id}${bus.alias ? ` ${bus.alias}` : ""}`, host)
  const stepper = new Stepper("Atraso", bus.delayMs, "ms", RANGE_HINT)
  const report = reportText(bus, state.buses)
  const note = vbox(["delay-note"], 0)
  const row = hbox(["delay-note-row"], 12)
  const text = wrapped("", ["delay-note-text"])
  text.set_markup(highlightNumbers(text, report.text))
  text.set_hexpand(true)
  row.append(text)
  if (report.suggestion !== null) {
    const use = new WhismurButton("Usar", "secondary", () => stepper.setValue(report.suggestion ?? 0))
    use.root.set_valign(Gtk.Align.CENTER)
    row.append(use.root)
  }
  note.append(row)

  const hardware = state.buses.filter((candidate) => candidate.kind === "hardware" && candidate.connected).length
  const beep = new WhismurButton(`Tocar bipe de teste nas ${hardware} saídas`, "ghost", () => {
    host.client.playTestBeep().catch(() => {})
  })
  dialog.body.append(stepper.root)
  dialog.body.append(note)
  dialog.body.append(centered(beep.root))

  const cancel = dialog.addButton("Cancelar", "ghost", () => dialog.dismiss())
  const apply = dialog.addButton("Aplicar", "primary", () => {
    const value = stepper.value
    if (value === null) {
      return
    }

    stepper.set("disabled", "Aplicando no PipeWire…")
    apply.setLoading(true)
    cancel.setEnabled(false)
    host.client
      .setDelay(bus.id, value)
      .then(() => host.close())
      .catch((error: unknown) => {
        apply.setLoading(false)
        cancel.setEnabled(true)
        stepper.set("error", errorMessage(error))
      })
  })

  const validate = (): void => {
    const value = stepper.value
    if (value === null || value < 0) {
      stepper.set("error", "Digite um número de 0 a 1000.")
      apply.setEnabled(false)
    } else if (value > 1000) {
      stepper.set("error", MAX_COPY)
      apply.setEnabled(false)
    } else {
      stepper.set("rest", RANGE_HINT)
      apply.setEnabled(true)
    }
  }

  stepper.onChange = validate
  dialog.initialFocus = stepper.entry
  host.show(dialog)
  validate()
}
