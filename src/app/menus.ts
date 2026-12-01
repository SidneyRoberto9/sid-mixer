import type { State, StateBus, StateSource } from "../core/types.js"
import type { MixerClient } from "./client.js"
import type { MenuEntry } from "./widgets/menu.js"

export type MenuActions = {
  client: MixerClient
  rename: (targetId: string) => void
  changeDevice: (targetId: string) => void
  delay: (busId: string) => void
  remove: (busId: string) => void
}

const micItem = (isMain: boolean, connected: boolean, pick: () => void): MenuEntry => ({
  label: isMain ? "Microfone principal" : "Usar como microfone principal",
  icon: "mic",
  checked: isMain,
  disabled: !connected,
  detail: connected ? undefined : "desconectado",
  onSelect: isMain ? undefined : pick,
})

const free = (count: number): string => (count === 0 ? "nenhuma livre" : `${count} ${count === 1 ? "livre" : "livres"}`)

// 2.4 · ··· menu of a source (device, app, system strip). A disabled item says why on the right.
export const sourceMenu = (source: StateSource, freeInputs: number | null, actions: MenuActions): MenuEntry[] => {
  const swap: MenuEntry = { label: "Trocar dispositivo", icon: "mic" }
  if (source.kind === "app") {
    swap.disabled = true
    swap.detail = "só para dispositivos"
  } else if (source.kind === "system") {
    swap.disabled = true
    swap.detail = "segue o GNOME"
  } else {
    swap.detail = freeInputs === null ? undefined : free(freeInputs)
    swap.disabled = freeInputs === 0
    swap.onSelect = () => actions.changeDevice(source.id)
  }

  const entries: MenuEntry[] = [
    { label: "Renomear…", icon: "settings", onSelect: () => actions.rename(source.id) },
    {
      label: "Fixar no painel",
      icon: "sliders",
      checked: source.pinned,
      onSelect: () => void actions.client.setPinned(source.id, !source.pinned).catch(() => {}),
    },
    ...(source.kind === "mic"
      ? [
          micItem(
            source.isDefaultMic,
            source.connected,
            () => void actions.client.setDefaultMic(source.id).catch(() => {})
          ),
        ]
      : []),
    swap,
  ]
  if (source.kind === "app") {
    entries.push({
      label: "Lembrar rotas deste app",
      icon: "app",
      checked: source.rememberRoutes,
      onSelect: () => void actions.client.setRememberRoutes(source.id, !source.rememberRoutes).catch(() => {}),
    })
  }

  const system = source.kind === "system"
  entries.push({
    label: "Ocultar faixa",
    icon: "x",
    separatorBefore: true,
    disabled: system,
    detail: system ? "faixa principal" : undefined,
    onSelect: () => void actions.client.setHidden(source.id, true).catch(() => {}),
  })

  return entries
}

// 2.4 · ··· menu of a bus. Remove goes last, in pink, and opens the confirmation (2.3).
export const busMenu = (
  bus: StateBus,
  freeOutputs: number | null,
  _state: State | null,
  actions: MenuActions
): MenuEntry[] => {
  const hardware = bus.kind === "hardware"
  const swap: MenuEntry = { label: "Trocar saída", icon: "headphones", disabled: !hardware }
  if (!hardware) {
    swap.detail = "só barramento físico"
  } else {
    swap.detail = freeOutputs === null ? undefined : free(freeOutputs)
    swap.disabled = freeOutputs === 0
    swap.onSelect = () => actions.changeDevice(bus.id)
  }

  return [
    { label: "Renomear…", icon: "settings", onSelect: () => actions.rename(bus.id) },
    swap,
    {
      label: "Fixar no painel",
      icon: "sliders",
      checked: bus.pinned,
      onSelect: () => void actions.client.setPinned(bus.id, !bus.pinned).catch(() => {}),
    },
    {
      label: "Ajustar atraso…",
      icon: "bluetooth",
      disabled: !hardware,
      detail: hardware ? `${bus.delayMs} ms` : "só barramento físico",
      onSelect: () => actions.delay(bus.id),
    },
    ...(hardware
      ? []
      : [micItem(bus.isDefaultMic, true, () => void actions.client.setDefaultMic(bus.id).catch(() => {}))]),
    {
      label: "Remover barramento…",
      icon: "trash",
      danger: true,
      separatorBefore: true,
      onSelect: () => actions.remove(bus.id),
    },
  ]
}
