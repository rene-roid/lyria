import { acquisitionStatus, type Saves } from '@shared/discovery'
import type { SubsonicClient } from '@shared/subsonic/client'
import type { PlayerEvents } from '@shared/types'

/** One monitor per audio host, shared by every window including the mini player. */
export class Acquisitions {
  private timer?: ReturnType<typeof setTimeout>
  private saves: Saves = {}
  private requests = new Set<string>()
  private waiting = new Map<string, number>()
  private revision = 0
  private enabled = false

  constructor(
    private client: SubsonicClient,
    private publish: (state: PlayerEvents['discoveryChanged']) => void
  ) {}

  async start(): Promise<void> {
    const revision = this.revision
    const enabled = await this.client.supportsDiscovery().catch(() => undefined)
    if (revision !== this.revision) return
    if (enabled === undefined) {
      this.timer = setTimeout(() => void this.start(), 60_000)
    } else if (enabled) {
      this.enabled = true
      this.notify()
      void this.refresh()
    }
  }

  stop(): void {
    this.enabled = false
    this.revision++
    clearTimeout(this.timer)
    this.publish({ discovery: false, saves: {} })
  }

  async save(id: string, keepKey?: string): Promise<void> {
    const previous = this.saves[id]
    if (!this.enabled || previous?.status === 'saving' || previous?.status === 'done') return
    // A delayed heart click must never approve a different version or turn a normal save into approval.
    if (previous?.keepKey !== keepKey || (previous?.status === 'held' && !keepKey)) return
    this.requests.add(id)
    this.saves[id] = { status: 'saving', keepKey }
    this.notify()
    try {
      if (keepKey) await this.client.keepAcquisitionAnyway(keepKey)
      else await this.client.star(id)
      this.waiting.set(id, Date.now())
    } catch {
      this.saves[id] = keepKey ? previous : { status: 'failed' }
      this.notify()
    } finally {
      this.requests.delete(id)
      void this.refresh()
    }
  }

  private notify(): void {
    if (this.enabled) this.publish({ discovery: true, saves: { ...this.saves } })
  }

  async refresh(): Promise<void> {
    if (!this.enabled) return
    clearTimeout(this.timer)
    const revision = ++this.revision
    const rows = await this.client.getAcquisitions().catch(() => undefined)
    if (revision !== this.revision) return
    if (rows) {
      let changed = false
      const seen = new Set<string>()
      for (const row of rows) {
        seen.add(row.id)
        if (this.requests.has(row.id)) continue
        const status = acquisitionStatus(row)
        const keepKey = status === 'held' ? row.key : undefined
        const libraryId = row.libraryId ?? undefined
        const previous = this.saves[row.id]
        // A stale hold can outlive a successful confirmation. Don't ask twice for the same key.
        if (keepKey && previous?.status === 'saving' && previous.keepKey === keepKey) continue
        this.waiting.delete(row.id)
        if (previous?.status === status && previous.libraryId === libraryId && previous.keepKey === keepKey) continue
        this.saves[row.id] = { status, libraryId, keepKey }
        changed = true
      }
      // A successful star can precede its row. A row can also disappear after a server restart.
      for (const [id, save] of Object.entries(this.saves)) {
        if (save.status === 'saving' && !seen.has(id) && !this.requests.has(id) && !this.waiting.has(id)) {
          this.waiting.set(id, Date.now())
        }
      }
      for (const [id, since] of this.waiting) {
        if (seen.has(id) || Date.now() - since < 60_000) continue
        this.waiting.delete(id)
        this.saves[id] = { status: 'failed' }
        changed = true
      }
      if (changed) this.notify()
    }
    this.timer = setTimeout(() => void this.refresh(), this.pollDelay())
  }

  private pollDelay(): number {
    let delay = 60_000
    for (const [id, save] of Object.entries(this.saves)) {
      if (save.status === 'held') delay = 30_000
      if (save.status !== 'saving') continue
      const since = this.waiting.get(id)
      if (!save.keepKey || since === undefined || Date.now() - since < 60_000) return 2500
      delay = 30_000
    }
    return delay
  }
}
