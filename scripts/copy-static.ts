import { cpSync, existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../../", import.meta.url))

const copy = (relative: string): void => {
  if (existsSync(join(root, relative))) {
    cpSync(join(root, relative), join(root, "dist", relative), { recursive: true })
  }
}

copy("src/extension/metadata.json")
// Shared volume formatting lives in src/core; the extension directory is isolated, so it gets a copy of the compiled file.
cpSync(join(root, "dist/src/core/format.js"), join(root, "dist/src/extension/format.js"))
copy("src/app/icons")
copy("data")
for (const file of existsSync(join(root, "shared")) ? readdirSync(join(root, "shared")) : []) {
  if (file.endsWith(".xml")) {
    copy(join("shared", file))
  }
}
