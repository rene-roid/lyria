import { Eye, EyeOff, Heart, Shuffle } from 'lucide-react'
import { isWeekly } from '@shared/discovery'
import { parseMix } from '@shared/navimix'
import { useMemo, useState } from 'react'
import { filterTracks, formatDuration } from '@shared/format'
import { useClient, useSessionStore } from '@renderer/shared/sessionStore'
import { player } from '@renderer/shared/playerStore'
import { Cover, useCoverColor } from '@renderer/shared/Cover'
import { TrackList } from '../components/TrackList'
import { ActionIcon, Empty, ErrorBox, Loading, PageTitle } from '../components/ui'
import { playFrom } from '../recents'
import { usePlaylistsRevision, playlistRecent, toggleHiddenPlaylist, toggleSavedPlaylist, useHiddenPlaylists, useSavedPlaylists } from '../playlists'
import { ServerMixCover } from '../components/MixCover'
import { useAsync } from '../useAsync'
import { DownloadButton } from '../components/DownloadButton'
import { downloads, loadPlaylist, useDownload } from '../downloads'
import { useNoneOnDevice, useOffline } from '../offline'
import { downloadKey } from '@shared/types'

export function PlaylistView({ id }: { id: string }) {
  const client = useClient()
  const username = useSessionStore((s) => s.session?.username)
  const offline = useOffline()
  // Offline in the deps, so a download's kept copy shows when the server goes and the live one on its return.
  const revision = usePlaylistsRevision()
  const state = useAsync(`playlist:${id}`, () => (client ? loadPlaylist(client, id) : undefined), [client, id, offline, revision])
  const coverColor = useCoverColor(state.data?.coverArt ?? state.data?.entry[0]?.coverArt)
  const saved = useSavedPlaylists().includes(id)
  const hidden = useHiddenPlaylists().includes(id)
  const download = useDownload(downloadKey('playlist', id))
  const [query, setQuery] = useState('')
  const shown = useMemo(() => filterTracks(state.data?.entry ?? [], query), [state.data, query])
  const unplayable = useNoneOnDevice(state.data?.entry)

  if (state.loading) return <Loading />
  if (state.error) return <ErrorBox message={state.error} onRetry={state.reload} />
  if (!state.data) return null
  const pl = state.data
  const songs = pl.entry
  const total = songs.reduce((s, t) => s + t.duration, 0)
  const origin = playlistRecent(pl)
  // A NaviBeat or Explo mix keeps the title, colour, artwork and blurb the web UI gives it.
  const mix = parseMix(pl.name, pl.comment)
  const weekly = isWeekly(pl)
  const mine = !pl.owner || pl.owner === username

  return (
    <div>
      <PageTitle
        eyebrow={weekly ? 'Discover' : mix ? 'Made For You' : 'Playlist'}
        title={mix?.title ?? pl.name}
        color={mix?.color ?? coverColor}
        cover={
          mix ? (
            <div className="h-52 w-52 overflow-hidden rounded-md">
              <ServerMixCover mix={mix} coverArt={pl.coverArt} />
            </div>
          ) : (
            <Cover id={pl.coverArt ?? songs[0]?.coverArt} size={500} className="h-52 w-52" />
          )
        }
        subtitle={
          <span>
            {!weekly && (mix?.description ?? pl.comment) && <span className="mb-2 block">{mix?.description ?? pl.comment}</span>}
            {!weekly && (mix?.by ?? pl.owner) && <span className="font-bold text-ink">{mix?.by ?? pl.owner} • </span>}
            {songs.length} song{songs.length === 1 ? '' : 's'}, {formatDuration(total)}
          </span>
        }
        search={{ value: query, onChange: setQuery, placeholder: 'Search in this playlist' }}
        play={{ onClick: () => playFrom(songs, 0, origin), disabled: !songs.length || unplayable, from: origin.key }}
        actions={
          <>
            <ActionIcon
              title="Shuffle"
              disabled={!songs.length || unplayable}
              onClick={() => {
                player.setShuffle(true)
                playFrom(songs, Math.floor(Math.random() * songs.length), origin)
              }}
            >
              <Shuffle size={28} />
            </ActionIcon>
            <ActionIcon
              title={saved ? 'Remove from Your Library' : 'Save to Your Library'}
              active={saved}
              onClick={() => toggleSavedPlaylist(id)}
            >
              <Heart size={28} fill={saved ? 'currentColor' : 'none'} />
            </ActionIcon>
            <ActionIcon
              title={hidden ? 'Show in Your Library' : 'Hide from Your Library'}
              active={hidden}
              onClick={() => toggleHiddenPlaylist(id)}
            >
              {hidden ? <Eye size={28} /> : <EyeOff size={28} />}
            </ActionIcon>
            <DownloadButton
              status={download}
              disabled={!songs.length}
              onDownload={() => void downloads.playlist(pl)}
              onRemove={() => void downloads.remove(downloadKey('playlist', id))}
            />
          </>
        }
      />
      {query && shown.length === 0 && <Empty>No songs match</Empty>}
      <TrackList
        tracks={shown}
        origin={origin}
        removeLabel="Remove from this playlist"
        // A mix is rewritten by its plugin, so an edit to it would not last; offline, there is no one to
        // tell; and the server only takes edits to a playlist from its owner.
        onRemove={weekly || mix || offline || !mine ? undefined : async (rows) => {
          if (!client) return
          // `rows` counts the filtered rows; the server wants each song's place in the whole playlist.
          await client.updatePlaylist(id, { songIndexToRemove: rows.map((i) => songs.indexOf(shown[i])) })
          state.reload()
        }}
      />
    </div>
  )
}
