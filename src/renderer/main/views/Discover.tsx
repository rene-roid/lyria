import { ArrowUpRight, LoaderCircle, Play, Radio } from 'lucide-react'
import { useEffect, useState } from 'react'
import { hasNightcoreTag, outsideRecommendations } from '@shared/nightcore'
import { isWeekly, songStatus } from '@shared/discovery'
import { isBlocked, type Track } from '@shared/types'
import type { SubsonicClient } from '@shared/subsonic/client'
import { Cover } from '@renderer/shared/Cover'
import { player, usePlayerState } from '@renderer/shared/playerStore'
import { useClient, useSettings } from '@renderer/shared/sessionStore'
import { TrackList } from '../components/TrackList'
import { Empty, ErrorBox, GhostButton, Loading, OfflineNotice, PrimaryButton, SectionHeader } from '../components/ui'
import { nav } from '../nav'
import { useOffline } from '../offline'
import { playlistRecent, useServerPlaylists } from '../playlists'
import { playFrom, usePlayingFrom } from '../recents'
import { useAsync } from '../useAsync'
import { Home } from './Home'

async function radioSeeds(client: SubsonicClient) {
  const history = await window.lyria.history.get()
  const recent = Object.entries(history).sort(([, a], [, b]) => b.lastPlayed - a.lastPlayed)
  const local = await Promise.all(recent.slice(0, 3).map(([id]) => client.getSong(id).catch(() => undefined)))
  const songs = local.filter((t): t is Track => !!t)
  if (songs.length < 3) {
    const albums = await client.getAlbumList2('recent', 4)
    const tracks = await Promise.all(albums.map(async ({ id }) => {
      const album = await client.getAlbum(id).catch(() => undefined)
      return album?.song.filter((s) => s.played || s.playCount)
        .sort((a, b) => (b.played ?? '').localeCompare(a.played ?? ''))[0]
    }))
    for (const t of tracks) if (t && !songs.some((s) => s.id === t.id)) songs.push(t)
  }
  const heard = new Set(songs.map((t) => t.id))
  if (songs.length < 3) {
    for (const t of await client.getRandomSongs(12)) {
      if (!songs.some((s) => s.artist === t.artist)) songs.push(t)
    }
  }
  return { songs: songs.slice(0, 3), heard }
}

export function Discover({ seed }: { seed?: Track }) {
  const enabled = usePlayerState((s) => s.discovery)
  const client = useClient()
  const offline = useOffline()
  if (!enabled || !client) return <Home />
  return offline ? <OfflineNotice /> : <Feed client={client} seed={seed} />
}

function Feed({ client, seed }: { client: SubsonicClient; seed?: Track }) {
  const lists = useServerPlaylists()
  const weekly = seed ? undefined : lists.data?.find(isWeekly)
  const playlist = useAsync(weekly && `playlist:${weekly.id}`, () => weekly && client.getPlaylist(weekly.id), [client, weekly?.id])
  const picks = useAsync(undefined, () => radioSeeds(client), [client])
  const tracks = playlist.data?.entry ?? []
  const seeds = seed ? [seed, ...(picks.data?.songs ?? []).filter((t) => t.id !== seed.id)].slice(0, 3) : picks.data?.songs
  return (
    <div className="@container">
      <h1 className="mb-5 text-4xl font-extrabold tracking-tight">Discover</h1>
      {weekly && tracks.length > 0 && (
        <section className="relative mb-7 flex items-center overflow-hidden rounded-xl bg-linear-to-br from-[#493787] via-[#34265e] to-[#191832] p-6">
          <div className="relative z-10 min-w-0 flex-1">
            <div className="mb-1.5 text-xs font-bold tracking-widest text-violet-200 uppercase">This week</div>
            <h2 className="truncate text-3xl font-extrabold tracking-tight">{weekly.name}</h2>
            <p className="mt-1 truncate text-sm text-violet-100">{tracks.length} songs · {Array.from(new Set(tracks.map((t) => t.artist))).slice(0, 3).join(', ')}</p>
            <div className="mt-5 flex flex-wrap gap-3">
              <PrimaryButton onClick={() => playFrom(tracks, 0, playlistRecent(weekly))}><Play size={16} fill="currentColor" /> Play</PrimaryButton>
              <GhostButton onClick={() => nav.go({ name: 'playlist', id: weekly.id })}>View playlist <ArrowUpRight size={16} /></GhostButton>
            </div>
          </div>
          <div aria-hidden className="relative mr-4 hidden h-36 w-60 shrink-0 @2xl:block">
            {tracks.slice(0, 3).map((t, i) => (
              <div key={i} style={{ left: i * 54, transform: `rotate(${i * 12 - 12}deg)` }}
                className="absolute top-0 h-36 w-36 overflow-hidden rounded-lg shadow-2xl ring-1 ring-white/15">
                <Cover id={t.coverArt} size={300} className="h-full w-full" />
              </div>
            ))}
          </div>
        </section>
      )}
      {playlist.error && <ErrorBox message={playlist.error} onRetry={playlist.reload} />}
      {lists.error && <ErrorBox message={lists.error} onRetry={lists.reload} />}
      {!seed && picks.loading && <Loading />}
      {picks.error && <ErrorBox message={picks.error} onRetry={picks.reload} />}
      {seeds?.length ? <Stations client={client} seeds={seeds} initial={seed?.id} heard={picks.data?.heard ?? new Set()} /> : null}
      {!tracks.length && !seeds?.length && !picks.loading && !picks.error && !lists.loading && !playlist.loading && (
        <Empty>Search for a song to start discovering music.</Empty>
      )}
    </div>
  )
}

function Stations({ client, seeds, initial, heard }: {
  client: SubsonicClient
  seeds: Track[]
  initial?: string
  heard: Set<string>
}) {
  const [selected, setSelected] = useState(initial)
  const [suggestion, setSuggestion] = useState(0)
  const seed = seeds.find((s) => s.id === selected) ?? seeds[suggestion] ?? seeds[0]
  const { blocked } = useSettings()
  const saves = usePlayerState((s) => s.saves)
  const nightcore = hasNightcoreTag(seed)
  const key = nightcore ? `outside-nightcore:${seed.id}` : `outside:${seed.id}`
  const radio = useAsync(key, () => outsideRecommendations(client, seed), [client, seed.id, seed.artist])
  const songs = radio.data?.filter((t) => songStatus(t, saves) && !isBlocked(blocked, t))
  // Try the next suggestion when Octo has no matches. Keep an explicit choice in place.
  useEffect(() => {
    if (!nightcore && !selected && radio.data?.length === 0 && suggestion + 1 < seeds.length) setSuggestion(suggestion + 1)
  }, [nightcore, selected, radio.data, suggestion, seeds.length])
  const play = (index = 0): void => {
    if (!songs?.length) return
    usePlayingFrom.setState({ key: null })
    player.outsideRadio(songs, seed, index)
  }
  return (
    <>
      <SectionHeader title="Song radios" />
      <div className="mb-7 grid gap-3 @xl:grid-cols-3">
        {seeds.map((track) => (
          <button key={track.id} aria-pressed={track.id === seed.id} onClick={() => setSelected(track.id)}
            className="flex min-w-0 items-center gap-3 rounded-lg bg-white/5 p-2 text-left transition hover:bg-white/10 aria-pressed:bg-accent/10 aria-pressed:ring-1 aria-pressed:ring-accent">
            <Cover id={track.coverArt} size={100} className="h-12 w-12" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-bold">{track.title}</span>
              <span className="block truncate text-xs text-ink-2">{track.artist}</span>
            </span>
            <Radio size={18} className={`mr-2 shrink-0 ${track.id === seed.id ? 'text-accent' : 'text-ink-2'}`} />
          </button>
        ))}
      </div>
      <SectionHeader title={`${heard.has(seed.id) ? 'Because you listened to' : 'More like'} ${seed.title}`}
        action={songs?.length ? <div className="shrink-0"><PrimaryButton onClick={() => play()}><Play size={15} fill="currentColor" /> Start radio</PrimaryButton></div> : null} />
      {radio.loading && <div role="status" className="flex items-center gap-2 py-4 text-sm text-ink-2"><LoaderCircle className="animate-spin" size={18} /> Finding songs outside your library…</div>}
      {radio.error && <ErrorBox message={radio.error} onRetry={radio.reload} />}
      {songs && (songs.length ? <TrackList key={seed.id} tracks={songs} onPlayTrack={play} /> : <Empty>{nightcore ? 'No new Nightcore versions found.' : 'No new songs for this radio. Try another song.'}</Empty>)}
    </>
  )
}
