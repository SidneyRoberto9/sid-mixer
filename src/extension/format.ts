// The shell extension runs from its own directory, so it cannot import ../core at run time. This file only gives tsc the
// type; scripts/copy-static.ts overwrites its compiled output with the self-contained dist/src/core/format.js.
export { formatPercent, MAX_VOLUME_PERCENT, percentToPosition, positionToPercent } from "../core/format.js"
