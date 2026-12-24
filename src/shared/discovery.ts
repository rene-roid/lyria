import type { Playlist } from './subsonic/types'
import type { Track } from './types'

export interface Acquisition {
  id: string
  state: string
  libraryId?: string | null
  error?: string | null
}

export type SaveStatus = 'saving' | 'failed' | 'done'
export type Saves = Record<string, { status: SaveStatus; libraryId?: string }>

export function acquisitionStatus(row: Acquisition): SaveStatus {
  if (row.state === 'done') return 'done'
  if (row.error || ['failed', 'error', 'cancelled', 'canceled'].includes(row.state)) return 'failed'
  return 'saving'
}

export function songStatus(track: Track, saves: Saves): 'external' | 'saving' | 'failed' | undefined {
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
