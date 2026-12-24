import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  Ban,
  CircleCheck,
  Disc3,
  Heart,
  HeartOff,
  ListEnd,
  ListMusic,
  ListPlus,
  Mic2,
  Play,
  Plus,
  Radio,
  Trash2,
  Volume2
} from 'lucide-react'
import { isBlocked, withBlock, type Blocked, type BlockedEntry, type RecentItem, type Track } from '@shared/types'
import { formatTime } from '@shared/format'
import { parseMix } from '@shared/navimix'
import { isWeekly, songStatus } from '@shared/discovery'
import { heartLabel, SongStatus, useSongStatus } from '@renderer/shared/SongStatus'
import { notify } from './Notice'
import { Cover } from '@renderer/shared/Cover'
import { player, usePlayerState, usePlayerStore } from '@renderer/shared/playerStore'
import { useClient, useSettings } from '@renderer/shared/sessionStore'
import { nav } from '../nav'
import { useOffline, useOnDevice } from '../offline'
import { playFrom, playRadio } from '../recents'
import { playlists, usePlaylistsRevision } from '../playlists'
import { useAsync } from '../useAsync'
import { clickAction, noSelection, rowKeys, select, selectedIndexes, type SelectAction } from '../selection'
import { ContextMenu, MenuItem, MenuLabel, MenuSeparator, useContextMenu, type MenuPos } from './ContextMenu'
import { ArtistLinks, creditsOf } from './ArtistLinks'

/** Why a row will not play, if it will not: on the don't-play list, or offline with no copy on this device. */
type Unplayable = 'blocked' | 'offline' | null

const UNPLAYABLE_HINT: Record<NonNullable<Unplayable>, string> = {
  blocked: "On your Don't play list, so it is skipped",
  offline: 'Not on this device; plays once Lyria can reach your server'
}

const songEntry = (t: Track): BlockedEntry => ({ id: t.id, name: t.title, by: t.artist })

const columns = 'grid items-center gap-3 grid-cols-[24px_minmax(0,1fr)_28px_38px] ' +
  '@md/tracks:grid-cols-[40px_minmax(0,1fr)_100px_48px] ' +
  '@2xl/tracks:grid-cols-[40px_minmax(0,1.3fr)_minmax(0,1fr)_110px_60px]'

export function TrackList({
  tracks,
  showAlbum = true,
  showCover = true,
  numbered = false,
  onPlayTrack,
  discs = false,
  onRemove,
  removeLabel = 'Remove',
  origin,
  from
}: {
  tracks: Track[]
  showAlbum?: boolean
  showCover?: boolean
  numbered?: boolean
  onPlayTrack?: (index: number) => void
  /** Insert a "Disc N" heading per disc. Ignored when the tracks all sit on one disc. */
  discs?: boolean
  /** Given, the context menu offers a removal entry for the rows at `indexes`, in list order. */
  onRemove?: (indexes: number[]) => void
  removeLabel?: string
  /** The page these rows belong to, for Home's shelf. Omitted, a row counts as a song on its own. */
  origin?: RecentItem | null
  /** The page's key for its play buttons, where it differs from `origin`'s (see playFrom). */
  from?: string
}) {
  const currentId = usePlayerState((s) => s.track?.id)
  const playing = usePlayerState((s) => s.playing)
  const client = useClient()
  const offline = useOffline()
  // Offline, the songs that can still play; the rest are greyed out, as Spotify does.
  const local = useOnDevice(tracks)
  const blocked = useSettings().blocked
  const unplayable = (t: Track): Unplayable =>
    isBlocked(blocked, t) ? 'blocked' : local !== null && !local.has(t.id) ? 'offline' : null
  const menu = useContextMenu()
  const [menuIndex, setMenuIndex] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)
  const keys = useMemo(() => rowKeys(tracks), [tracks])
  const [selection, setSelection] = useState(noSelection)
  // Both mirrored so `choose` and `onMenu` keep one identity for the memoised rows.
  const keysRef = useRef(keys)
  keysRef.current = keys
  const selectionRef = useRef(selection)
  selectionRef.current = selection
  const choose = useCallback((a: SelectAction) => setSelection((s) => select(s, a, keysRef.current)), [])
  const onSelect = useCallback((e: React.MouseEvent, index: number) => choose(clickAction(e, index)), [choose])
  useEffect(() => choose({ type: 'sync' }), [keys, choose])

  const hasSelection = selection.keys.size > 0
  useEffect(() => {
    if (!hasSelection) return
    const outside = (e: PointerEvent): void => {
      const target = e.target as Element
      // The row menu sits in a portal, so pressing one of its items is not a press outside the list.
      if (!listRef.current?.contains(target) && !target.closest('[data-context-menu]')) choose({ type: 'clear' })
    }
    window.addEventListener('pointerdown', outside)
    return () => window.removeEventListener('pointerdown', outside)
  }, [hasSelection, choose])
  // Server state only refreshes on reload, so remember toggles made here.
  const [starred, setStarred] = useState<Record<string, boolean>>({})
  // Mirrored in a ref so toggling reads the latest map without `starred` in the callback's deps,
  // which would hand every row a new function on every toggle and undo their memoisation.
  const starredRef = useRef(starred)
  starredRef.current = starred
  const saves = usePlayerState((s) => s.saves)
  useEffect(() => window.lyria.player.on('starChanged', ({ id, starred }) => {
    setStarred((s) => ({ ...s, [id]: starred }))
  }), [])
  const isStarred = (t: Track): boolean => t.isExternal
    ? saves[t.id]?.status === 'saving' || (saves[t.id]?.status === 'done' && (starred[t.id] ?? t.starred ?? true))
    : starred[t.id] ?? Boolean(t.starred)

  const toggleStar = useCallback(
    async (t: Track): Promise<void> => {
      if (!client) return
      const saves = usePlayerStore.getState().saves
      if (songStatus(t, saves)) return player.saveExternal(t.id, saves[t.id]?.keepKey)
      const id = (t.isExternal && saves[t.id]?.libraryId) || t.id
      const next = !(starredRef.current[t.id] ?? (t.starred ?? !!t.isExternal))
      setStarred((s) => ({ ...s, [t.id]: next }))
      try {
        await (next ? client.star(id) : client.unstar(id))
        player.setStarred(t.id, next)
      } catch {
        setStarred((s) => ({ ...s, [t.id]: !next }))
        notify('Could not update Liked Songs', true)
      }
    },
    [client]
  )

  // Handed to every row, so they have to hold still while the list re-renders around them. Rows
  // from nowhere in particular, like search hits, play on their own and autoplay carries on from them.
  const onPlay = useCallback(
    (index: number) => {
      if (onPlayTrack) onPlayTrack(index)
      else if (origin === undefined) playFrom([tracks[index]])
      else playFrom(tracks, index, origin, from)
    },
    [tracks, origin, from, onPlayTrack]
  )
  const onMenu = useCallback(
    (e: React.MouseEvent, index: number) => {
      // As in Spotify, right-clicking a row outside the selection makes that row the selection.
      if (!selectionRef.current.keys.has(keysRef.current[index])) choose({ type: 'click', index })
      setMenuIndex(index)
      menu.open(e)
    },
    [menu.open, choose]
  )

  const multiDisc = useMemo(
    () => discs && new Set(tracks.map((t) => t.disc ?? 1)).size > 1,
    [discs, tracks]
  )

  const setStarredAll = async (ts: Track[], next: boolean): Promise<void> => {
    const changed = ts.filter((t) => isStarred(t) !== next)
    for (const t of changed) if (t.isExternal) void toggleStar(t)
    const ids = [...new Set(changed.filter((t) => !t.isExternal).map((t) => t.id))]
    if (!client || !ids.length) return
    const mark = (value: boolean): void => setStarred((s) => ({ ...s, ...Object.fromEntries(ids.map((id) => [id, value])) }))
    mark(next)
    try {
      await (next ? client.star(ids) : client.unstar(ids))
      for (const id of ids) player.setStarred(id, next)
    } catch {
      mark(!next)
      notify('Could not update Liked Songs', true)
    }
  }

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape') choose({ type: 'clear' })
    else if (e.key === 'a' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      choose({ type: 'all' })
    }
  }

  // Only worked out while the menu is open, since a long list re-renders on every play and pause.
  const chosen = menu.pos ? selectedIndexes(selection, keys) : []
  const chosenTracks = chosen.map((i) => tracks[i])

  if (!tracks.length) return <div className="py-10 text-center text-sm text-ink-3">No tracks</div>

  return (
    <div
      ref={listRef}
      tabIndex={0}
      onKeyDown={onKeyDown}
      className="@container/tracks rounded-md text-sm outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
    >
      <div className={`${columns} border-b border-stroke px-3 pb-2 text-xs font-semibold uppercase tracking-wider text-ink-3`}>
        <div className="text-center">#</div>
        <div>Title</div>
        {showAlbum ? <div className="hidden @2xl/tracks:block">Album</div> : <div className="hidden @2xl/tracks:block" />}
        <div />
        <div className="text-right">Time</div>
      </div>
      {tracks.map((t, i) => {
        const disc = t.disc ?? 1
        const row = (
          <TrackRow
            key={`${t.id}-${i}`}
            track={t}
            index={i}
            isCurrent={t.id === currentId}
            selected={selection.keys.has(keys[i])}
            playing={playing}
            starred={isStarred(t)}
            showAlbum={showAlbum}
            showCover={showCover}
            numbered={numbered}
            canStar={Boolean(client) && !offline}
            unplayable={unplayable(t)}
            onPlay={onPlay}
            onSelect={onSelect}
            onMenu={onMenu}
            onToggleStar={toggleStar}
          />
        )
        if (!multiDisc || (i > 0 && (tracks[i - 1].disc ?? 1) === disc)) return row
        return (
          <div key={`disc-${disc}-${i}`}>
            <div className={`flex items-center gap-2 px-3 pb-1 text-xs font-semibold uppercase tracking-wider text-ink-3 ${i > 0 ? 'mt-5 border-t border-stroke pt-4' : 'pt-3'}`}>
              <Disc3 size={13} /> Disc {disc}
            </div>
            {row}
          </div>
        )
      })}
      {menu.pos && chosen.length > 1 && (
        <SelectionMenu
          pos={menu.pos}
          tracks={chosenTracks}
          playable={chosenTracks.filter((t) => !unplayable(t))}
          starred={chosenTracks.every(isStarred)}
          onClose={menu.close}
          onStar={(next) => void setStarredAll(chosenTracks, next)}
          onRemove={
            onRemove &&
            (() => {
              onRemove(chosen)
              choose({ type: 'clear' })
            })
          }
          removeLabel={removeLabel}
        />
      )}
      {menu.pos && chosen.length < 2 && tracks[menuIndex] && (
        <TrackMenu
          pos={menu.pos}
          track={tracks[menuIndex]}
          starred={isStarred(tracks[menuIndex])}
          unavailable={unplayable(tracks[menuIndex]) !== null}
          onClose={menu.close}
          onPlay={() => onPlay(menuIndex)}
          onToggleStar={() => void toggleStar(tracks[menuIndex])}
          onRemove={onRemove && (() => onRemove([menuIndex]))}
          removeLabel={removeLabel}
        />
      )}
    </div>
  )
}

/**
 * One row of a track list.
 *
 * Memoised, because the list above it re-renders on every track change and every play/pause, and
 * a playlist is thousands of rows of which at most two of them actually changed. `content-visibility`
 * then lets the engine skip layout and paint for the rows scrolled out of view, so a long list
 * costs about what the visible part of it costs; the intrinsic size keeps the scrollbar honest.
 */
const TrackRow = memo(function TrackRow({
  track: t,
  index: i,
  isCurrent,
  selected,
  playing,
  starred: fav,
  showAlbum,
  showCover,
  numbered,
  canStar,
  unplayable,
  onPlay,
  onSelect,
  onMenu,
  onToggleStar
}: {
  track: Track
  index: number
  isCurrent: boolean
  selected: boolean
  playing: boolean
  starred: boolean
  showAlbum: boolean
  showCover: boolean
  numbered: boolean
  canStar: boolean
  /** Shown greyed out, and it does not start. */
  unplayable: Unplayable
  onPlay: (index: number) => void
  onSelect: (e: React.MouseEvent, index: number) => void
  onMenu: (e: React.MouseEvent, index: number) => void
  onToggleStar: (track: Track) => void
}) {
  const status = useSongStatus(t)
  return (
    <div
      // A press on one of the row's own buttons or links is for that, not for picking the row.
      onClick={(e) => !(e.target as Element).closest('button, a') && onSelect(e, i)}
      // Shift-clicking a range would otherwise also select the text across it.
      onMouseDown={(e) => e.shiftKey && e.preventDefault()}
      onDoubleClick={(e) => !unplayable && !(e.target as Element).closest('button, a') && onPlay(i)}
      onContextMenu={(e) => onMenu(e, i)}
      data-selected={selected || undefined}
      title={unplayable ? UNPLAYABLE_HINT[unplayable] : undefined}
      style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 56px' }}
      className={`group ${columns} rounded-md px-3 py-1.5 ${
        selected ? 'bg-white/[0.12]' : 'hover:bg-white/[0.06]'
      } ${
        isCurrent ? 'text-accent' : ''
      } ${unplayable ? 'opacity-40' : ''}`}
    >
      <div className="flex items-center justify-center text-ink-3">
        <span className={unplayable ? '' : 'group-hover:hidden'}>
          {isCurrent && playing ? <Volume2 size={14} className="text-accent" /> : numbered ? (t.track ?? i + 1) : i + 1}
        </span>
        {!unplayable && (
          <button className="hidden text-ink group-hover:block" onClick={() => onPlay(i)} title="Play">
            <Play size={14} fill="currentColor" />
          </button>
        )}
      </div>
      <div className="flex min-w-0 items-center gap-3">
        {showCover && <Cover id={t.coverArt} size={80} className="hidden h-10 w-10 @xs/tracks:block" />}
        <div className="min-w-0">
          <div className={`flex items-center gap-1.5 font-medium ${isCurrent ? 'text-accent' : 'text-ink'}`} title={t.title}>
            {unplayable === 'blocked' && <Ban size={12} className="shrink-0 text-ink-2" />}
            <span className="truncate">{t.title}</span>
            {t.isExternal && <SongStatus track={t} compact />}
          </div>
          <div className="truncate text-xs text-ink-2" title={t.artist}>
            <ArtistLinks track={t} />
          </div>
        </div>
      </div>
      {showAlbum ? (
        <div className="hidden truncate text-ink-2 @2xl/tracks:block">
          {t.albumId && !t.isExternal ? (
            <button className="truncate hover:underline" onClick={() => nav.go({ name: 'album', id: t.albumId! })}>
              {t.album}
            </button>
          ) : (
            t.album
          )}
        </div>
      ) : (
        <div className="hidden @2xl/tracks:block" />
      )}
      <div className="flex items-center justify-end gap-1">
        <button
          className={`icon-btn h-7 w-7 ${fav ? 'text-accent hover:text-accent' : status ? 'text-ink-2' : 'opacity-0 group-hover:opacity-100 focus:opacity-100'}`}
          title={heartLabel(status, fav)}
          disabled={!canStar || status === 'saving'}
          onClick={() => onToggleStar(t)}
        >
          <Heart size={14} fill={fav ? 'currentColor' : 'none'} />
        </button>
        <button
          className="icon-btn h-7 w-7 opacity-0 group-hover:opacity-100 focus:opacity-100 @max-md/tracks:hidden"
          title="Play next"
          onClick={() => player.addToQueue([t], true)}
        >
          <ListEnd size={15} />
        </button>
        <button
          className="icon-btn h-7 w-7 opacity-0 group-hover:opacity-100 focus:opacity-100 @max-md/tracks:hidden"
          title="Add to queue"
          onClick={() => player.addToQueue([t])}
        >
          <ListPlus size={15} />
        </button>
      </div>
      <div className="text-right tabular-nums text-ink-2">{formatTime(t.duration)}</div>
    </div>
  )
})

/** Row menu, also used by the now-playing bar. */
export function TrackMenu({
  pos,
  track,
  starred,
  unavailable = false,
  onClose,
  onPlay,
  onToggleStar,
  onRemove,
  removeLabel = 'Remove'
}: {
  pos: { x: number; y: number }
  track: Track
  starred: boolean
  /** Offline with no copy of the song on this device, or on the don't-play list: nothing to play or queue. */
  unavailable?: boolean
  onClose: () => void
  onPlay: () => void
  onToggleStar: () => void
  onRemove?: () => void
  removeLabel?: string
}) {
  const client = useClient()
  // Playlists and likes live on the server, so offline there is nowhere to send a change.
  const offline = useOffline()
  // Which list the menu has turned into, if any: playlists to add to, or the song's artists.
  const [pick, setPick] = useState<'playlist' | 'artist' | null>(null)
  const picking = pick === 'playlist'
  const status = useSongStatus(track)
  const discovery = usePlayerState((s) => s.discovery)
  const credits = creditsOf(track)
  const blocked = useSettings().blocked
  const lead = credits[0]
  const songBlocked = blocked.songs.some((s) => s.id === track.id)
  const leadBlocked = lead !== undefined && blocked.artists.some((a) => a.id === lead.id)
  const block = (list: keyof Blocked, entry: BlockedEntry, on: boolean) => () =>
    void window.lyria.settings.update({ blocked: withBlock(blocked, list, entry, on) })

  const run = (fn: () => void) => () => {
    fn()
    onClose()
  }

  return (
    <ContextMenu pos={pos} onClose={onClose}>
      {pick === 'artist' ? (
        <>
          <MenuItem icon={<ArrowLeft size={14} />} onClick={() => setPick(null)}>
            Go to artist
          </MenuItem>
          <MenuSeparator />
          {credits.map((c) => (
            <MenuItem key={c.id} icon={<Mic2 size={14} />} onClick={run(() => nav.go({ name: 'artist', id: c.id }))}>
              {c.name}
            </MenuItem>
          ))}
        </>
      ) : picking ? (
        <PlaylistPicker tracks={[track]} onBack={() => setPick(null)} onClose={onClose} />
      ) : (
        <>
          <MenuLabel>{track.title}</MenuLabel>
          <MenuItem icon={<Play size={14} />} onClick={run(onPlay)} disabled={unavailable}>
            Play
          </MenuItem>
          <MenuItem icon={<ListEnd size={14} />} onClick={run(() => player.addToQueue([track], true))} disabled={unavailable}>
            Play next
          </MenuItem>
          <MenuItem icon={<ListPlus size={14} />} onClick={run(() => player.addToQueue([track]))} disabled={unavailable}>
            Add to queue
          </MenuItem>
          <MenuItem icon={<Radio size={14} />} onClick={run(() => playRadio(track))} disabled={unavailable || !client || offline}>
            Start song radio
          </MenuItem>
          {discovery && (
            <MenuItem icon={<Radio size={14} />} onClick={run(() => nav.go({ name: 'discover', seed: track }))} disabled={offline}>
              Discover similar songs
            </MenuItem>
          )}
          <MenuSeparator />
          <MenuItem icon={<Plus size={14} />} onClick={() => setPick('playlist')} disabled={!client || offline} hint="›">
            Add to playlist
          </MenuItem>
          <MenuItem
            icon={starred ? <HeartOff size={14} /> : <Heart size={14} />}
            onClick={run(onToggleStar)}
            disabled={!client || offline || status === 'saving'}
          >
            {heartLabel(status, starred)}
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            icon={songBlocked ? <CircleCheck size={14} /> : <Ban size={14} />}
            onClick={run(block('songs', songEntry(track), !songBlocked))}
          >
            {songBlocked ? 'Unblock this song' : "Don't play this song"}
          </MenuItem>
          {lead && (
            <MenuItem
              icon={leadBlocked ? <CircleCheck size={14} /> : <Ban size={14} />}
              onClick={run(block('artists', { id: lead.id, name: lead.name }, !leadBlocked))}
            >
              {leadBlocked ? 'Unblock this artist' : "Don't play this artist"}
            </MenuItem>
          )}
          {((!track.isExternal && track.albumId) || credits.length > 0) && <MenuSeparator />}
          {!track.isExternal && track.albumId && (
            <MenuItem icon={<Disc3 size={14} />} onClick={run(() => nav.go({ name: 'album', id: track.albumId! }))}>
              Go to album
            </MenuItem>
          )}
          {credits.length === 1 && (
            <MenuItem icon={<Mic2 size={14} />} onClick={run(() => nav.go({ name: 'artist', id: credits[0].id }))}>
              Go to artist
            </MenuItem>
          )}
          {credits.length > 1 && (
            <MenuItem icon={<Mic2 size={14} />} onClick={() => setPick('artist')} hint="›">
              Go to artist
            </MenuItem>
          )}
          {onRemove && (
            <>
              <MenuSeparator />
              <MenuItem icon={<Trash2 size={14} />} onClick={run(onRemove)} danger>
                {removeLabel}
              </MenuItem>
            </>
          )}
        </>
      )}
    </ContextMenu>
  )
}

/** The menu for two or more selected rows; every entry acts on all of them, in list order. */
function SelectionMenu({
  pos,
  tracks,
  playable,
  starred,
  onClose,
  onStar,
  onRemove,
  removeLabel
}: {
  pos: MenuPos
  tracks: Track[]
  /** The ones there is something to play for: none on the don't-play list, and offline only those on this device. */
  playable: Track[]
  /** Whether every one of them is already liked. */
  starred: boolean
  onClose: () => void
  onStar: (next: boolean) => void
  onRemove?: () => void
  removeLabel: string
}) {
  const client = useClient()
  const offline = useOffline()
  const [picking, setPicking] = useState(false)
  const none = playable.length === 0
  const blocked = useSettings().blocked
  const allBlocked = tracks.every((t) => blocked.songs.some((s) => s.id === t.id))
  const blockAll = (): void => {
    const next = tracks.reduce((b, t) => withBlock(b, 'songs', songEntry(t), !allBlocked), blocked)
    void window.lyria.settings.update({ blocked: next })
  }

  const run = (fn: () => void) => () => {
    fn()
    onClose()
  }

  return (
    <ContextMenu pos={pos} onClose={onClose}>
      {picking ? (
        <PlaylistPicker tracks={tracks} onBack={() => setPicking(false)} onClose={onClose} />
      ) : (
        <>
          <MenuLabel>{tracks.length} songs</MenuLabel>
          <MenuItem icon={<Play size={14} />} onClick={run(() => playFrom(playable, 0, null))} disabled={none}>
            Play
          </MenuItem>
          <MenuItem icon={<ListEnd size={14} />} onClick={run(() => player.addToQueue(playable, true))} disabled={none}>
            Play next
          </MenuItem>
          <MenuItem icon={<ListPlus size={14} />} onClick={run(() => player.addToQueue(playable))} disabled={none}>
            Add to queue
          </MenuItem>
          <MenuSeparator />
          <MenuItem icon={<Plus size={14} />} onClick={() => setPicking(true)} disabled={!client || offline} hint="›">
            Add to playlist
          </MenuItem>
          <MenuItem
            icon={starred ? <HeartOff size={14} /> : <Heart size={14} />}
            onClick={run(() => onStar(!starred))}
            disabled={!client || offline}
          >
            {starred ? 'Remove from Liked Songs' : 'Save to Liked Songs'}
          </MenuItem>
          <MenuSeparator />
          <MenuItem icon={allBlocked ? <CircleCheck size={14} /> : <Ban size={14} />} onClick={run(blockAll)}>
            {allBlocked ? 'Unblock these songs' : "Don't play these songs"}
          </MenuItem>
          {onRemove && (
            <>
              <MenuSeparator />
              <MenuItem icon={<Trash2 size={14} />} onClick={run(onRemove)} danger>
                {removeLabel}
              </MenuItem>
            </>
          )}
        </>
      )}
    </ContextMenu>
  )
}

function PlaylistPicker({ tracks, onBack, onClose }: { tracks: Track[]; onBack: () => void; onClose: () => void }) {
  const client = useClient()
  // Already warm from the sidebar's copy of the same key, so the picker opens without a wait.
  const revision = usePlaylistsRevision()
  const picked = useAsync('playlists', () => client?.getPlaylists(), [client, revision])
  // A NaviBeat or Explo mix is rewritten by its plugin, so a song added to one would not stay.
  const ownLists = picked.data?.filter((p) => !isWeekly(p) && !parseMix(p.name, p.comment))

  const addTo = async (id: string, name: string): Promise<void> => {
    if (!client) return
    onClose()
    try {
      await client.updatePlaylist(id, { songIdToAdd: tracks.map((t) => t.id) })
      playlists.changed()
      notify(`Added ${tracks.length === 1 ? tracks[0].title : tracks.length + ' songs'} to ${name}`)
    } catch {
      notify(`Could not add to ${name}. Try again.`, true)
    }
  }

  return (
    <>
      <MenuItem icon={<ArrowLeft size={14} />} onClick={onBack}>
        Add to playlist
      </MenuItem>
      <MenuSeparator />
      <MenuItem
        icon={<Plus size={14} />}
        onClick={() => {
          playlists.newPlaylist(tracks)
          onClose()
        }}
      >
        New playlist…
      </MenuItem>
      <MenuSeparator />
      {picked.loading && <MenuLabel>Loading…</MenuLabel>}
      {picked.error && <MenuLabel>{picked.error}</MenuLabel>}
      {ownLists?.length === 0 && <MenuLabel>No playlists</MenuLabel>}
      {ownLists?.map((p) => (
        <MenuItem key={p.id} icon={<ListMusic size={14} />} onClick={() => void addTo(p.id, p.name)}>
          {p.name}
        </MenuItem>
      ))}
    </>
  )
}
