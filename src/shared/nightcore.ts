import type { Track } from './types'
import type { SubsonicClient } from './subsonic/client'
import { sameArtist } from './shuffle'

/** Only genre tags start a Nightcore radio. A title alone never changes a song's recommendations. */
export function hasNightcoreTag(track: Track): boolean {
  const match = (tag: string) => tag.trim().toLowerCase() === 'nightcore'
  return !!(track.genre?.split(/[;,/]/).some(match) || track.genres?.some(match))
}

const NIGHTCORE = /night[ -]?core/i

export function isNightcoreVersion(track: Track): boolean {
  if (!track.isExternal) return hasNightcoreTag(track)
  return NIGHTCORE.test(track.title) || NIGHTCORE.test(track.artist) ||
    !!track.artists?.some((artist) => NIGHTCORE.test(artist.name))
}

function artistCredit(name: string): string {
  return name.split(/[,;]/).map((part) => part.trim()).filter((part) => !/^night[ -]?core$/i.test(part)).join(', ')
}

export async function outsideRecommendations(
  source: Pick<SubsonicClient, 'outsideRadio' | 'search3'>,
  seed: Track,
  nightcoreOnly = hasNightcoreTag(seed)
): Promise<Track[]> {
  const related = await source.outsideRadio(seed.id)
  if (!nightcoreOnly) return related

  const picks = related.filter(isNightcoreVersion)
  const artist = artistCredit(seed.artist)
  if (picks.length >= 25 || !artist || artist === 'Unknown artist') return picks

  // Octo can return only original recordings for a tagged seed. Ask for versions by its artist.
  const result = await source.search3(`Nightcore ${artist}`, {
    artistCount: 0, albumCount: 0, songCount: 40
  }).catch(() => undefined)
  const seen = new Set([seed.id, ...picks.map((t) => t.id)])
  for (const t of result?.songs ?? []) {
    if (!t.isExternal || seen.has(t.id) || !isNightcoreVersion(t)) continue
    if (!sameArtist(artistCredit(t.artist), artist) && !t.artists?.some((a) => sameArtist(a.name, artist))) continue
    seen.add(t.id)
    picks.push(t)
    if (picks.length === 25) break
  }
  return picks
}
