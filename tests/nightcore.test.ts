import { expect, test } from 'bun:test'
import { hasNightcoreTag, isNightcoreVersion, outsideRecommendations } from '../src/shared/nightcore'
import { childToTrack, SubsonicClient } from '../src/shared/subsonic/client'
import type { Track } from '../src/shared/types'

const original = { id: 'plain', title: 'Paper Tide', artist: 'Ember Arc', album: '', duration: 180, isExternal: true }
const seed = { ...original, id: 'seed', genre: 'Nightcore', isExternal: false }
const edit = { ...original, id: 'edit', title: 'Paper Tide (Nightcore)' }

test('a genre tag, including a secondary tag, starts the rule but artist and title do not', () => {
  expect(hasNightcoreTag(childToTrack({ ...seed, genre: 'Pop', genres: [{ name: 'Pop' }, { name: ' NIGHTCORE ' }] }))).toBe(true)
  expect(hasNightcoreTag(childToTrack({ ...seed, genre: 'Pop', genres: ['Nightcore'] }))).toBe(true)
  expect(hasNightcoreTag({ ...seed, genre: 'Dance; nightcore / Pop' })).toBe(true)
  expect(hasNightcoreTag({ ...seed, genre: 'Nightcore-ish' })).toBe(false)
  expect(hasNightcoreTag(edit)).toBe(false)
  expect(hasNightcoreTag({ ...original, artist: 'Nightcore' })).toBe(false)
})

test('library versions need a genre tag even when the title and artist mention Nightcore', () => {
  expect(isNightcoreVersion(seed)).toBe(true)
  expect(isNightcoreVersion({ ...edit, artist: 'Nightcore', isExternal: false })).toBe(false)
})

test('outside versions can be identified anywhere in the title or an artist credit', () => {
  expect(isNightcoreVersion({ ...original, artist: 'Ember Arc, NIGHT-CORE' })).toBe(true)
  expect(isNightcoreVersion({ ...original, artists: [{ id: 'guest', name: 'Night Core' }] })).toBe(true)
  expect(isNightcoreVersion({ ...original, album: 'Nightcore' })).toBe(false)
  for (const title of ['Original', 'Sped Up', 'Speed Up']) {
    expect(isNightcoreVersion({ ...original, title })).toBe(false)
  }
  for (const title of ['Nightcore - Paper Tide', 'Paper Tide (feat. Y) [Night-core]', 'Paper Tide Night Core Remix']) {
    expect(isNightcoreVersion({ ...original, title })).toBe(true)
  }
})

test('Octo originals never displace versions, even with the same artist and title', async () => {
  const calls: { pathname: string; searchParams: URLSearchParams }[] = []
  const client = new SubsonicClient({ server: '', username: '', token: '', salt: '' }, async (url) => {
    const [pathname, query] = url.split('?')
    calls.push({ pathname, searchParams: new URLSearchParams(query) })
    return Response.json({ 'subsonic-response': {
      status: 'ok',
      similarSongs2: { song: [original, edit, edit] },
      searchResult3: { song: [
        original, edit, seed,
        { ...original, id: 'match', artist: 'Ember Arc, Nightcore' },
        { ...edit, id: 'other', artist: 'Unrelated' },
        { ...edit, id: 'owned', isExternal: false }
      ] }
    } })
  })
  expect((await outsideRecommendations(client, seed)).map((t) => t.id)).toEqual(['edit', 'match'])
  expect(calls.map((u) => u.pathname)).toEqual(['/rest/getSimilarSongs2', '/rest/search3'])
  expect(calls[1].searchParams.get('query')).toBe('Nightcore Ember Arc')
  expect(calls[1].searchParams.get('songCount')).toBe('40')
  expect((await outsideRecommendations(client, edit)).map((t) => t.id)).toEqual(['plain'])
  expect(calls).toHaveLength(3)
})

test('no verified external matches means an empty radio, even if the lookup fails', async () => {
  const source = {
    outsideRadio: async () => [original],
    search3: async () => { throw new Error('unavailable') }
  }
  expect(await outsideRecommendations(source, seed)).toEqual([])
  expect(await outsideRecommendations(source, edit, true)).toEqual([])
  expect(await outsideRecommendations(source, original)).toEqual([original])
})
