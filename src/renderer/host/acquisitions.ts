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

  async save(id: string): Promise<void> {
    if (!this.enabled || (this.saves[id] && this.saves[id].status !== 'failed')) return
    this.requests.add(id)
    this.saves[id] = { status: 'saving' }
    this.notify()
    try {
      await this.client.star(id)
      this.waiting.set(id, Date.now())
    } catch {
      this.saves[id] = { status: 'failed' }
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
        this.waiting.delete(row.id)
        const status = acquisitionStatus(row)
        const libraryId = row.libraryId ?? undefined
        const previous = this.saves[row.id]
        if (previous?.status === status && previous.libraryId === libraryId) continue
        this.saves[row.id] = { status, libraryId }
        changed = true
      }
      // A successful star can precede its row. A row can also disappear after a server restart.
      for (const [id, save] of Object.entries(this.saves)) {
        if (save.status === 'saving' && !seen.has(id) && !this.requests.has(id) && !this.waiting.has(id)) {
          this.waiting.set(id, Date.now())
        }
      }
      for (const [id, since] of this.waiting) {
        if (Date.now() - since < 60_000) continue
        this.waiting.delete(id)
        this.saves[id] = { status: 'failed' }
        changed = true
      }
      if (changed) this.notify()
    }
    const busy = Object.values(this.saves).some((s) => s.status === 'saving')
    this.timer = setTimeout(() => void this.refresh(), busy ? 2500 : 60_000)
  }
}
