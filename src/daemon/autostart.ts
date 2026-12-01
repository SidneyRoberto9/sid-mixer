import { run } from "./exec.js"

export const UNIT = "sid-mixerd.service"

export const AUTOSTART_ERROR =
  "Não consegui gravar em ~/.config/autostart (sem permissão). O sid-mixer continua funcionando, mas não vai subir sozinho no login."

export const autostartArgv = (on: boolean, unit: string = UNIT): string[] => [
  "systemctl",
  "--user",
  on ? "enable" : "disable",
  unit,
]

export const isAutostartEnabled = async (unit: string = UNIT): Promise<boolean> =>
  (await run(["systemctl", "--user", "is-enabled", unit])).ok

export const setAutostart = async (on: boolean, unit: string = UNIT): Promise<void> => {
  const result = await run(autostartArgv(on, unit))
  if (!result.ok) {
    console.log(`sid-mixerd: ${autostartArgv(on, unit).join(" ")} failed: ${result.err.trim()}`)
    throw new Error(AUTOSTART_ERROR)
  }
}
