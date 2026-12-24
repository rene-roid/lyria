import { Acquisitions } from '../src/renderer/host/acquisitions'
import { expect, setSystemTime, spyOn, test } from 'bun:test'
import { type Acquisition, type Saves, acquisitionStatus, countsAsPlay, isWeekly, songStatus, splitSongs } from '../src/shared/discovery'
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


test('outside counts the ranges heard, never the seek position or four-minute cap', () => {
  const ranges = (end: number): TimeRanges => ({ length: 2, start: (i) => i ? 100 : 0, end: (i) => i ? end : 50 })
  expect(countsAsPlay(true, 500, 500, ranges(499))).toBe(false)
  expect(countsAsPlay(true, 500, 500, ranges(500))).toBe(true)
  expect(countsAsPlay(true, 500, 240, ranges(240))).toBe(false)
  expect(countsAsPlay(false, 500, 240)).toBe(true)
  expect(countsAsPlay(false, 100, 50)).toBe(true)
  expect(countsAsPlay(false, 30, 20)).toBe(false)
})

test('the monitor never polls or saves on a plain server', async () => {
  const { client, calls } = server(false)
  const monitor = new Acquisitions(client, () => {})
  await monitor.start()
  await monitor.save('song')
  await monitor.refresh()
  expect(calls).toHaveLength(1)
  monitor.stop()
})

test('save failure is retryable and done resolves the original id to the scanned copy', async () => {
  const { client } = server(true)
  let attempts = 0
  let done = false
  client.star = async () => {
    if (++attempts === 1) throw new Error('offline')
  }
  client.getAcquisitions = async () => attempts < 2 ? [] : [
    { id: 'song', state: done ? 'done' : 'queued', libraryId: done ? 'new' : null }
  ]
  const events: string[] = []
  const monitor = new Acquisitions(client, ({ saves }) => {
    if (saves.song) events.push(saves.song.libraryId ?? saves.song.status)
  })
  await monitor.start()
  await monitor.save('song')
  await monitor.save('song')
  await monitor.save('song')
  done = true
  await monitor.refresh()
  expect(attempts).toBe(2)
  expect(events).toEqual(['saving', 'failed', 'saving', 'new'])
  monitor.stop()
})

test('successful empty Octo replies can omit the result container', async () => {
  const client = new SubsonicClient({ server: 'https://example.invalid', username: '', token: '', salt: '' },
    async () => Response.json({ 'subsonic-response': { status: 'ok' } }))
  expect(await client.outsideRadio('seed')).toEqual([])
  expect(await client.getSimilarSongs2('seed')).toEqual([])
  expect(await client.search3('missing')).toEqual({ artists: [], albums: [], songs: [] })
  expect(await client.getAcquisitions()).toEqual([])
})

test('an active acquisition stays saving past one minute and then resolves', async () => {
  const { client } = server(true)
  let state = ''
  client.star = async () => {}
  client.getAcquisitions = async () => state ? [{ id: 'song', state }] : []
  const events: string[] = []
  const monitor = new Acquisitions(client, ({ saves }) => {
    if (saves.song) events.push(saves.song.status)
  })
  try {
    await monitor.start()
    await monitor.save('song')
    await monitor.refresh()
    state = 'downloading'
    await monitor.refresh()
    setSystemTime(new Date(Date.now() + 65_000))
    await monitor.refresh()
    expect(events).toEqual(['saving'])
    state = 'done'
    await monitor.refresh()
    expect(events).toEqual(['saving', 'done'])
  } finally {
    monitor.stop()
    setSystemTime()
  }
})

test('a held version waits for explicit approval and uses its key instead of starring the song', async () => {
  const { client, calls } = server(true)
  const key = 'mix +/take & 2'
  let row: Acquisition = { id: 'song', state: 'verifying', keepAnyway: true, key, note: 'Uncertain match' }
  client.getAcquisitions = async () => [row]
  const events: string[] = []
  const monitor = new Acquisitions(client, ({ saves }) => {
    if (saves.song) events.push(songStatus(childToTrack(outside), saves) ?? 'library')
  })
  const timer = spyOn(globalThis, 'setTimeout')
  try {
    await monitor.start()
    await monitor.refresh()
    expect(events).toEqual(['held'])
    expect(timer.mock.calls.at(-1)?.[1]).toBe(30_000)
    await monitor.save('song')
    await monitor.save('song', 'old key')
    expect(calls).toHaveLength(1)

    await Promise.all([monitor.save('song', key), monitor.save('song', key)])
    await monitor.refresh()
    expect(calls).toHaveLength(2)
    expect(calls[1].pathname).toBe('/rest/keepAcquisitionAnyway')
    expect(calls[1].searchParams.get('key')).toBe(key)
    expect(calls[1].searchParams.has('id')).toBe(false)
    expect(events).toEqual(['held', 'saving'])
    expect(timer.mock.calls.at(-1)?.[1]).toBe(2500)

    setSystemTime(new Date(Date.now() + 65_000))
    await monitor.refresh()
    expect(events).toEqual(['held', 'saving'])
    expect(timer.mock.calls.at(-1)?.[1]).toBe(30_000)
    row = { id: 'song', state: 'downloading' }
    await monitor.refresh()
    expect(timer.mock.calls.at(-1)?.[1]).toBe(2500)
    row = { id: 'song', state: 'done', libraryId: 'new' }
    await monitor.refresh()
    expect(events.at(-1)).toBe('library')
    expect(timer.mock.calls.at(-1)?.[1]).toBe(60_000)
  } finally {
    monitor.stop()
    timer.mockRestore()
    setSystemTime()
  }
})

test('a replacement hold requires new approval and a failed confirmation remains retryable', async () => {
  const { client, calls } = server(true)
  let key = 'first'
  client.getAcquisitions = async () => [{ id: 'song', state: 'queued', error: 'uncertain', keepAnyway: true, key }]
  const attempts: string[] = []
  client.keepAcquisitionAnyway = async (key) => {
    attempts.push(key)
    if (attempts.length === 1) throw new Error('offline')
  }
  let save: Saves[string] | undefined
  const monitor = new Acquisitions(client, ({ saves }) => { save = saves.song })
  try {
    await monitor.start()
    await monitor.refresh()
    expect(save?.status).toBe('held')
    key = 'second'
    await monitor.refresh()
    expect(save?.keepKey).toBe('second')
    await monitor.save('song', 'first')
    await monitor.save('song', 'second')
    expect(save?.status).toBe('held')
    await monitor.save('song', 'second')
    expect(save?.status).toBe('saving')
    key = 'third'
    await monitor.refresh()
    expect(save?.status).toBe('held')
    expect(save?.keepKey).toBe('third')
    expect(attempts).toEqual(['second', 'second'])
    expect(calls).toHaveLength(1)
  } finally {
    monitor.stop()
  }
})

test('Octo can release a held version without a click and normal polling resumes after import', async () => {
  const { client, calls } = server(true)
  let row: Acquisition = { id: 'song', state: 'queued', keepAnyway: true, key: 'take' }
  client.getAcquisitions = async () => [row]
  const events: string[] = []
  const monitor = new Acquisitions(client, ({ saves }) => {
    if (saves.song) events.push(saves.song.status)
  })
  const timer = spyOn(globalThis, 'setTimeout')
  try {
    await monitor.start()
    await monitor.refresh()
    expect(timer.mock.calls.at(-1)?.[1]).toBe(30_000)
    row = { id: 'song', state: 'downloading' }
    await monitor.refresh()
    expect(timer.mock.calls.at(-1)?.[1]).toBe(2500)
    row = { id: 'song', state: 'done', libraryId: 'local' }
    await monitor.refresh()
    expect(timer.mock.calls.at(-1)?.[1]).toBe(60_000)
    expect(events).toEqual(['held', 'saving', 'done'])
    expect(calls.map((url) => url.pathname)).toEqual(['/rest/getOpenSubsonicExtensions'])
  } finally {
    monitor.stop()
    timer.mockRestore()
  }
})
