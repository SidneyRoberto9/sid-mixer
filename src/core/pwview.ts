export type RawEntry = { subject?: number; key?: string; value?: unknown }
export type RawObject = {
  id: number
  type?: string
  props?: Record<string, unknown>
  info?: { version?: unknown } | null
  metadata?: RawEntry[]
}

const METADATA = "PipeWire:Interface:Metadata"
// The types parseGraph and the snapshot read. Clients, Modules, Factories and the like never change the graph.
const GRAPH_TYPES = new Set([
  "PipeWire:Interface:Core",
  "PipeWire:Interface:Node",
  "PipeWire:Interface:Port",
  "PipeWire:Interface:Link",
  "PipeWire:Interface:Device",
  METADATA,
])

const inGraph = (object: RawObject | undefined): boolean => GRAPH_TYPES.has(object?.type ?? "")

// Asked before applyBatch: a removal carries no type, so it counts when the object it removes did.
export const touchesGraph = (objects: Map<number, RawObject>, batch: RawObject[]): boolean =>
  batch.some((object) => inGraph(object.info === null ? objects.get(object.id) : object))

// A Metadata update lists only the keys that changed; a null value removes the key.
const mergeMetadata = (old: RawEntry[], update: RawEntry[]): RawEntry[] => [
  ...old.filter((entry) => !update.some((u) => u.subject === entry.subject && u.key === entry.key)),
  ...update.filter((entry) => entry.value !== null && entry.value !== undefined),
]

// One pw-dump array: the objects it prints replace the ones we hold (metadata merges key by key), `info: null` removes.
export const applyBatch = (objects: Map<number, RawObject>, batch: RawObject[]): void => {
  for (const object of batch) {
    if (object.info === null) {
      objects.delete(object.id)
    } else {
      const known = objects.get(object.id)?.metadata
      const metadata =
        known !== undefined && object.metadata !== undefined ? mergeMetadata(known, object.metadata) : object.metadata
      objects.set(object.id, metadata === undefined ? object : { ...object, metadata })
    }
  }
}

const signature = (entries: RawEntry[] = []): string =>
  entries
    .map((entry) => `${entry.subject}|${entry.key}|${JSON.stringify(entry.value)}`)
    .sort()
    .join("\n")

// The monitor's metadata is a best effort: PipeWire 1.0.5 does not forward a change to a listener that is already
// bound while another client's bind is pending (module-metadata: `impl->pending == 0 || d->pong_seq != 0`; every wpctl
// the daemon runs binds the default metadata), and pw-dump never reports a deleted key. A listener that missed a change
// keeps the old value for good, so the daemon re-reads the metadata (a one-shot pw-dump binds fresh and gets the whole
// truth) and this replaces what the monitor held. Returns whether anything differed.
export const syncMetadata = (objects: Map<number, RawObject>, fresh: RawObject[]): boolean => {
  const read = fresh.filter((object) => object.type === METADATA)
  if (read.length === 0) {
    return false
  }
  let changed = false
  for (const object of read) {
    const known = objects.get(object.id)
    if (known === undefined || signature(known.metadata) !== signature(object.metadata)) {
      objects.set(object.id, object)
      changed = true
    }
  }
  for (const [id, object] of objects) {
    if (object.type === METADATA && !read.some((candidate) => candidate.id === id)) {
      objects.delete(id)
      changed = true
    }
  }
  return changed
}
