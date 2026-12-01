import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

export type Tokens = Record<string, string>

const COLOR_PREFIX = "color-"

export const toGtkDefines = (tokens: Tokens): string =>
  Object.entries(tokens)
    .filter(([name]) => name.startsWith(COLOR_PREFIX))
    .map(([name, value]) => `@define-color ${name.slice(COLOR_PREFIX.length)} ${value};\n`)
    .join("")

export const fillPlaceholders = (css: string, tokens: Tokens): string =>
  css.replace(/\{\{([\w-]+)\}\}/g, (_match, name: string) => {
    const value = tokens[name]
    if (value === undefined) {
      throw new Error(`Unknown token {{${name}}} in stylesheet`)
    }
    return value
  })

const readIfExists = (path: string): string => (existsSync(path) ? readFileSync(path, "utf8") : "")

const writeOut = (path: string, content: string): void => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

const main = (): void => {
  const root = fileURLToPath(new URL("../../", import.meta.url))
  const tokens = JSON.parse(readFileSync(join(root, "src/tokens.json"), "utf8")) as Tokens
  try {
    writeOut(
      join(root, "dist/src/app/style.css"),
      toGtkDefines(tokens) + readIfExists(join(root, "src/app/style.base.css"))
    )
    writeOut(
      join(root, "dist/src/extension/stylesheet.css"),
      fillPlaceholders(readIfExists(join(root, "src/extension/stylesheet.base.css")), tokens)
    )
  } catch (error) {
    process.stderr.write(`gen-css: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
