import { run } from "./exec.js"

export const UNIT = "whismurd.service"

export const AUTOSTART_ERROR =
  "Não consegui ativar o início automático (systemctl --user). O Whismur continua funcionando, mas não vai subir sozinho no login."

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
    console.log(`whismurd: ${autostartArgv(on, unit).join(" ")} failed: ${result.err.trim()}`)
    throw new Error(AUTOSTART_ERROR)
  }
}
