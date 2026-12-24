import { BookmarkCheck, BookmarkPlus, Trash2 } from 'lucide-react'
import { downloadKey, type MixKind, type SavedMix } from '@shared/types'
import { MIX_SECTIONS, partitionHidden } from '@shared/navimix'
import type { SubsonicClient } from '@shared/subsonic/client'
import { useClient } from '@renderer/shared/sessionStore'
import { Card, CardGrid, PlaylistCard, Shelf } from '../components/AlbumCard'
import { TagArt, TagArtCover } from '../components/TagArt'
import { TrackPage } from '../components/TrackPage'
import { DownloadButton } from '../components/DownloadButton'
import { downloads, useDownload } from '../downloads'
import { Empty, GhostButton, PageTitle, SectionHeader } from '../components/ui'
import { buildMix, discoverySeeds, librarySources, MIXES, mixColor, mixKey, mixSeeds, mixTitle, type MixSeed } from '../mixes'
import { nav } from '../nav'
import { cachedOr } from '../offline'
import { playFrom, recentOf } from '../recents'
import { findSavedMix, savedMixId, savedMixRecent, savedMixes, useSavedMixes } from '../savedMixes'
import { useAsync } from '../useAsync'
import { useHiddenPlaylists, useServerPlaylists } from '../playlists'

const mixLabel = (s: MixSeed): string => MIXES[s.kind].label
const mixRecent = (s: MixSeed) => recentOf({ name: 'mix', kind: s.kind, value: s.value }, mixTitle(s), mixLabel(s))

const savedOn = (at: number): string => new Date(at).toLocaleDateString(undefined, { dateStyle: 'medium' })

function MixCard({ seed }: { seed: MixSeed }) {
  const client = useClient()
  const title = mixTitle(seed)
  return (
    <Card
      art={<TagArt art={{ style: 'mix', seed }} name={title} />}
      title={title}
      subtitle={MIXES[seed.kind].about ?? mixLabel(seed)}
      onOpen={() => nav.go({ name: 'mix', kind: seed.kind, value: seed.value })}
      from={mixRecent(seed).key}
      onPlay={async () => {
        const tracks = client ? await cachedOr(mixKey(seed), () => buildMix(client, seed, librarySources)) : []
        if (tracks.length) playFrom(tracks, 0, mixRecent(seed))
      }}
    />
  )
}

/**
 * Lyria's own rows of mixes, built here, on this machine, and never written to the server as
 * playlists: the ones seeded from your tags and artists, and the ones out to find you something new.
 */
const ROWS = {
  // :2 because the cache is on disk and older builds stored bare genre strings under 'mixes'.
  tags: { title: 'Mixed by Lyria', key: 'mixes:2', seeds: (c: SubsonicClient) => mixSeeds(c, librarySources) },
  discover: { title: 'From your library', key: 'mixes:discover', seeds: (c: SubsonicClient) => discoverySeeds(c, librarySources) }
}

/** The day's mixes: one shelf on Home, the full grid on the Mixes page. Nothing until there is play history to seed from. */
export function MixRow({ row, shelf = false }: { row: keyof typeof ROWS; shelf?: boolean }) {
  const client = useClient()
  const { title, key, seeds } = ROWS[row]
  const state = useAsync(key, () => (client ? seeds(client) : undefined), [client, row])
  if (!state.data?.length) return null
  const cards = state.data.map((seed) => <MixCard key={`${seed.kind}:${seed.value}`} seed={seed} />)
  if (shelf) return <Shelf title={title} onMore={() => nav.go({ name: 'mixes' })} items={cards} />
  return (
    <section className="mb-8">
      <SectionHeader title={title} />
      <CardGrid>{cards}</CardGrid>
    </section>
  )
}

/** A kept lineup. Its songs are already in hand, so the card plays without touching the server. */
export function SavedMixCard({ mix }: { mix: SavedMix }) {
  return (
    <Card
      art={<TagArt art={{ style: 'mix', seed: mix.seed }} name={mix.title} fallback={mix.tracks[0]?.coverArt} />}
      title={mix.title}
      subtitle={`Saved ${savedOn(mix.savedAt)}`}
      onOpen={() => nav.go({ name: 'savedMix', id: mix.id })}
      from={savedMixRecent(mix).key}
      onPlay={() => playFrom(mix.tracks, 0, savedMixRecent(mix))}
    />
  )
}

function SavedMixRow({ mixes }: { mixes: SavedMix[] }) {
  return (
    <section className="mb-8">
      <SectionHeader title="My saved mixes" />
      {mixes.length === 0 ? (
        <Empty>
          Nothing saved yet. Open one of the mixes Lyria built and hit <span className="text-ink-2">Save mix</span> to keep its lineup
          before tomorrow rolls a new one.
        </Empty>
      ) : (
        <CardGrid>
          {mixes.map((mix) => (
            <SavedMixCard key={mix.id} mix={mix} />
          ))}
        </CardGrid>
      )}
    </section>
  )
}

export function MixesView() {
  const saved = useSavedMixes()
  const { shelves } = useServerPlaylists()
  const { shown: mixes, hidden } = partitionHidden(shelves, useHiddenPlaylists())
  return (
    <div>
      <PageTitle
        title="Mixes"
        subtitle="Your server's NaviBeat and Explo mixes, the ones Lyria builds from what you play, and the ones you kept."
      />
      <MixRow row="discover" />
      {MIX_SECTIONS.map(({ key, title }) => {
        const items = mixes.filter((m) => m.mix.section === key)
        return (
          items.length > 0 && (
            <section key={key} className="mb-8">
              <SectionHeader title={title} />
              <CardGrid>{items.map((p) => <PlaylistCard key={p.id} playlist={p} />)}</CardGrid>
            </section>
          )
        )
      })}
      <MixRow row="tags" />
      <SavedMixRow mixes={saved} />
      {hidden.length > 0 && (
        <section className="mb-8">
          <SectionHeader title="Hidden" />
          <CardGrid>{hidden.map((p) => <PlaylistCard key={p.id} playlist={p} dim />)}</CardGrid>
        </section>
      )}
    </div>
  )
}

export function MixView({ value, kind = 'genre' }: { value: string; kind?: MixKind }) {
  const client = useClient()
  const seed: MixSeed = { kind, value }
  const title = mixTitle(seed)
  const saved = useSavedMixes().some((m) => m.id === savedMixId(seed))
  const download = useDownload(downloadKey('mix', savedMixId(seed)))
  const state = useAsync(
    mixKey(seed),
    () => (client ? buildMix(client, seed, librarySources) : undefined),
    [client, kind, value]
  )
  return (
    <TrackPage
      eyebrow={mixLabel(seed)}
      title={title}
      state={state}
      origin={mixRecent(seed)}
      color={mixColor(seed)}
      cover={<TagArtCover art={{ style: 'mix', seed }} name={title} />}
      actions={
        <GhostButton
          active={saved}
          disabled={!state.data?.length}
          title={saved ? 'This lineup is in My saved mixes' : 'Keep this lineup before tomorrow rolls a new one'}
          onClick={() => savedMixes.save(seed, title, state.data ?? [])}
        >
          {saved ? <BookmarkCheck size={16} /> : <BookmarkPlus size={16} />} {saved ? 'Saved' : 'Save mix'}
        </GhostButton>
      }
      download={
        // A mix rolls over every day, so downloading one keeps today's lineup as a saved mix.
        <DownloadButton
          status={download}
          disabled={!state.data?.length}
          onDownload={() => void downloads.mix(savedMixes.save(seed, title, state.data ?? []))}
          onRemove={() => void downloads.remove(downloadKey('mix', savedMixId(seed)))}
        />
      }
    />
  )
}

/** A kept lineup, played back exactly as it was saved. */
export function SavedMixView({ id }: { id: string }) {
  const mix = findSavedMix(id)
  const download = useDownload(downloadKey('mix', id))
  if (!mix) return <Empty>That saved mix is gone.</Empty>
  return (
    <TrackPage
      eyebrow="Saved mix"
      title={mix.title}
      state={{ data: mix.tracks, error: undefined, loading: false, reload: () => {} }}
      origin={savedMixRecent(mix)}
      color={mixColor(mix.seed)}
      cover={<TagArtCover art={{ style: 'mix', seed: mix.seed }} name={mix.title} fallback={mix.tracks[0]?.coverArt} />}
      actions={
        <GhostButton
          title="Remove this mix from My saved mixes"
          onClick={() => {
            savedMixes.remove(mix.id)
            nav.go({ name: 'mixes' })
          }}
        >
          <Trash2 size={16} /> Remove
        </GhostButton>
      }
      download={
        <DownloadButton
          status={download}
          disabled={!mix.tracks.length}
          onDownload={() => void downloads.mix(mix)}
          onRemove={() => void downloads.remove(downloadKey('mix', mix.id))}
        />
      }
    />
  )
}
