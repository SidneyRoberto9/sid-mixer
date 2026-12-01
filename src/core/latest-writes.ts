type Write = () => Promise<unknown>
type Entry = { pending: Write | undefined; done: Promise<void> }

// Start immediately and keep at most one pending write per target.
export class LatestWrites {
  private readonly active = new Map<string, Entry>()

  has(target: string): boolean {
    return this.active.has(target)
  }

  async settled(): Promise<void> {
    await Promise.allSettled([...this.active.values()].map((entry) => entry.done))
  }

  enqueue(target: string, write: Write): Promise<void> {
    const current = this.active.get(target)
    if (current !== undefined) {
      current.pending = write
      return current.done
    }
    const entry: Entry = { pending: write, done: Promise.resolve() }
    this.active.set(target, entry)
    entry.done = this.drain(target, entry)
    return entry.done
  }

  private async drain(target: string, entry: Entry): Promise<void> {
    try {
      while (entry.pending !== undefined) {
        const write = entry.pending
        entry.pending = undefined
        try {
          await write()
        } catch (error) {
          if (entry.pending === undefined) {
            throw error
          }
        }
      }
    } finally {
      this.active.delete(target)
    }
  }
}
