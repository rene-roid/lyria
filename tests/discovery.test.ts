import { expect, test } from 'bun:test'
import { acquisitionStatus, isWeekly, songStatus, splitSongs } from '../src/shared/discovery'
import { childToTrack, SubsonicClient } from '../src/shared/subsonic/client'

const song = { id: 'song', title: 'Song' }
const outside = { ...song, isExternal: true }

function server(octo: boolean) {
  const calls: URL[] = []
  const client = new SubsonicClient({ server: 'https://example.invalid', username: '', token: '', salt: '' }, async (url) => {
    calls.push(new URL(url))
    const result = { song: octo ? [song, outside] : [song] }
    return Response.json({ 'subsonic-response': {
      status: 'ok', openSubsonicExtensions: octo ? [{ name: 'octoAcquisitions' }] : [],
      similarSongs2: result, searchResult3: result, song: outside
    } })
  })
  return { client, calls }
}

test('Navidrome has no discovery section or outside hits', async () => {
  const { client } = server(false)
  expect(await client.supportsDiscovery()).toBe(false)
  expect(splitSongs((await client.search3('song')).songs, {}).outside).toEqual([])
})

test('Octo search requests outside hits and radio asks only for those', async () => {
  const { client, calls } = server(true)
  expect(await client.supportsDiscovery()).toBe(true)
  const { library, outside } = splitSongs((await client.search3('song')).songs, {})
  expect(Number(calls[1].searchParams.get('songCount'))).toBeGreaterThanOrEqual(20)
  expect(library).toHaveLength(1)
  expect(outside).toHaveLength(1)
  expect(await client.outsideRadio('seed')).toEqual(outside)
  expect(calls[2].searchParams.get('octoOutsideOnly')).toBe('true')
  expect(calls[2].searchParams.get('count')).toBe('25')
  expect(await client.getSong('song')).toEqual(outside[0])
})

test('only the flag identifies an outside track, including on an old queue after import', () => {
  const track = childToTrack(outside)
  expect(songStatus(track, {})).toBe('external')
  expect(songStatus(childToTrack({ ...song, isExternal: false }), {})).toBeUndefined()
  for (const [state, expected] of [['queued', 'saving'], ['downloading', 'saving'], ['failed', 'failed'], ['done', undefined]] as const) {
    const saves = { song: { status: acquisitionStatus({ id: song.id, state }) } }
    expect(songStatus(track, saves)).toBe(expected)
    expect(songStatus(childToTrack(song), saves)).toBeUndefined()
    expect(splitSongs([track], saves).library.length).toBe(state === 'done' ? 1 : 0)
  }
})

test('weekly playlist is identified by its comment regardless of display language', () => {
  expect(isWeekly({ id: '1', name: 'A', comment: 'hibiki:weekly 2026' })).toBe(true)
  expect(isWeekly({ id: '2', name: 'hibiki:weekly' })).toBe(false)
})
