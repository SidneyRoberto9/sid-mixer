import { errorMessage } from "../util.js"
import { TextField } from "./fields.js"
import { centered, type DialogHost, DialogShell, WhismurButton } from "./shell.js"

const normalise = (text: string): string => text.replace(/\s+/g, "").toLowerCase()

// 2.9 · Renomear: a source name only exists inside whismur; a bus alias must be unique and never changes the code.
export const openRename = (host: DialogHost, targetId: string): void => {
  const state = host.state()
  const source = state?.sources.find((candidate) => candidate.id === targetId)
  const bus = state?.buses.find((candidate) => candidate.id === targetId)
  if (!source && !bus) {
    return
  }

  const dialog = new DialogShell(source ? "Renomear fonte" : `Renomear ${targetId}`, host)
  const field = source
    ? new TextField("Nome no mixer", source.name, `Nome original: ${source.originalName} · ${source.detail}`)
    : new TextField(
        "Apelido",
        bus?.alias ?? "",
        `O código ${targetId} não muda. Outros apps veem “Whismur ${bus?.label ?? targetId}”.`
      )
  dialog.body.append(field.root)
  let reset: WhismurButton | null = null
  if (source) {
    reset = new WhismurButton("Voltar ao nome original", "ghost", () => {
      field.entry.set_text(source.originalName)
      submit("")
    })
    dialog.body.append(centered(reset.root))
  }

  const cancel = dialog.addButton("Cancelar", "ghost", () => dialog.dismiss())
  const save = dialog.addButton("Salvar", "primary", () => submit(field.value.trim()))
  const baseHint = source
    ? `Nome original: ${source.originalName} · ${source.detail}`
    : `O código ${targetId} não muda. Outros apps veem “Whismur ${targetId}${field.value.trim() ? ` · ${field.value.trim()}` : ""}”.`

  const validate = (): void => {
    const text = field.value
    const other = state?.buses.find(
      (candidate) => candidate.id !== targetId && normalise(candidate.alias) === normalise(text)
    )
    if (bus && text.trim() !== "" && other) {
      field.set("error", `${other.id} já se chama ${other.alias}. Escolha outro nome.`)
      save.setEnabled(false)

      return
    }

    field.set(
      "rest",
      bus
        ? `O código ${targetId} não muda. Outros apps veem “Whismur ${targetId}${text.trim() ? ` · ${text.trim()}` : ""}”.`
        : baseHint
    )
    save.setEnabled(true)
    reset?.root.set_visible(source !== undefined && text.trim() !== source.originalName)
  }

  const submit = (name: string): void => {
    save.setLoading(true)
    cancel.setEnabled(false)
    host.client
      .rename(targetId, name)
      .then(() => host.close())
      .catch((error: unknown) => {
        save.setLoading(false)
        cancel.setEnabled(true)
        field.set("error", errorMessage(error))
      })
  }

  field.entry.connect("changed", validate)
  field.entry.connect("activate", () => {
    if (save.root.get_sensitive()) {
      submit(field.value.trim())
    }
  })
  dialog.initialFocus = field.entry
  host.show(dialog)
  validate()
}
