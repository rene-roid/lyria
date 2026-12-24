import type { Playlist } from './subsonic/types'
import type { Track } from './types'

export interface Acquisition {
  id: string
  state: string
  keepAnyway?: boolean
  key?: string
  note?: string | null
  libraryId?: string | null
  error?: string | null
}

export type SaveStatus = 'saving' | 'held' | 'failed' | 'done'
export type Saves = Record<string, { status: SaveStatus; libraryId?: string; keepKey?: string }>

export function acquisitionStatus(row: Acquisition): SaveStatus {
  if (row.keepAnyway) return 'held'
  if (row.state === 'done') return 'done'
  if (row.error || ['failed', 'error', 'cancelled', 'canceled'].includes(row.state)) return 'failed'
  return 'saving'
}

export function songStatus(track: Track, saves: Saves): 'external' | Exclude<SaveStatus, 'done'> | undefined {
  if (!track.isExternal) return
  const status = saves[track.id]?.status
  return status === 'done' ? undefined : status ?? 'external'
}

export function splitSongs(songs: Track[], saves: Saves) {
  const library: Track[] = []
  const outside: Track[] = []
  for (const t of songs) (songStatus(t, saves) ? outside : library).push(t)
  return { library, outside }
}

export const isWeekly = (p: Playlist): boolean => !!p.comment?.startsWith('hibiki:weekly')

/** Seeking over a song must not turn a preview into a server download. */
export function countsAsPlay(external: boolean, duration: number, position: number, played?: TimeRanges): boolean {
  if (!Number.isFinite(duration) || duration <= 0) return false
  if (!external) return duration > 30 && (position >= duration / 2 || position >= 240)
  let heard = 0
  if (played) for (let i = 0; i < played.length; i++) heard += played.end(i) - played.start(i)
  return heard >= duration * 0.9
}
