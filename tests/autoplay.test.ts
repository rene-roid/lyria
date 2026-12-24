import { afterEach, describe, expect, test } from 'bun:test'
import type { SubsonicClient } from '../src/shared/subsonic/client'
import { NO_BLOCKS, type PlayerCommandName, type PlayerCommands, type PlayerEvents, type Track } from '../src/shared/types'

/** Just enough of an <audio> element for the engine: it plays at once and ends when told to. */
class FakeAudio extends EventTarget {
  crossOrigin = ''
  preload = ''
  volume = 1
  muted = false
  paused = true
  ended = false
  currentTime = 0
  duration = 100
  error = null
  src = ''
  loads = 0
  readyState = 0
  HAVE_METADATA = 1
  load(): void {
    this.loads++
    this.paused = true
    this.ended = false
  }
  async play(): Promise<void> {
    if (!this.paused) return
    this.paused = false
    this.dispatchEvent(new Event('play'))
  }
  pause(): void {
    if (this.paused) return
    this.paused = true
    this.dispatchEvent(new Event('pause'))
  }
  removeAttribute(): void {
    this.src = ''
  }
  /** The song plays out to its last second. */
  finish(): void {
    this.paused = true
    this.ended = true
    this.dispatchEvent(new Event('pause'))
    this.dispatchEvent(new Event('ended'))
  }
}

const node = () => ({ connect: () => undefined, disconnect: () => undefined })
class FakeContext {
  currentTime = 0
  destination = {}
  resume = async () => undefined
  createMediaElementSource = node
  createGain = () => ({ ...node(), gain: { setTargetAtTime: () => undefined } })
  createAnalyser = () => ({ ...node(), frequencyBinCount: 128, getByteFrequencyData: () => undefined })
}

let audio: FakeAudio
const g = globalThis as Record<string, unknown>
g.window = globalThis
g.AudioContext = FakeContext
g.Audio = class extends FakeAudio {
  constructor() {
    super()
    audio = this
  }
}

const { AudioEngine } = await import('../src/renderer/host/engine')

const song = (id: string): Track => ({ id, title: id, artist: `artist of ${id}`, album: '', duration: 100 })

/** An answer that comes back only when the test says so. */
function later(): { promise: Promise<Track[]>; resolve: (tracks: Track[]) => void } {
  let resolve!: (tracks: Track[]) => void
  return { promise: new Promise((r) => (resolve = r)), resolve }
}

/** Lets every answer already on its way land. */
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

let engine: InstanceType<typeof AudioEngine>

/**
 * An engine on a server whose similar songs come from `similar`, recording what it was asked
 * after, and every queue it announced.
 */
function start(similar: (id: string) => Promise<Track[]> = async () => []) {
  const asked: string[] = []
  const queues: PlayerEvents['queueChanged'][] = []
  engine = new AudioEngine((event, payload) => {
    if (event === 'queueChanged') queues.push(payload as PlayerEvents['queueChanged'])
  })
  const none = async (): Promise<Track[]> => []
  const client = {
    streamUrl: (id: string) => `stream:${id}`,
    scrobble: async () => ({}),
    search3: async () => ({ songs: [] }),
    outsideRadio: (id: string) => {
      asked.push('outside:' + id)
      return similar(id)
    },
    getSimilarSongs2: (id: string) => {
      asked.push(id)
      return similar(id)
    },
    getSongsByGenre: none,
    getTopSongs: none,
    getRandomSongs: none
  }
  engine.setClient(client as unknown as SubsonicClient)
  const send = <K extends PlayerCommandName>(cmd: K, payload: PlayerCommands[K]): void => engine.handle(cmd, payload)
  /**
   * The queue as it stands, by id, with a `|` where autoplay's songs begin. Those are sorted: the
   * radio deals them in a fresh order every time.
   */
  const queue = (): string => {
    const { queue: q, autoplayFrom } = queues[queues.length - 1]
    const ids = (part: Track[]): string[] => part.map((t) => t.id)
    const theirs = ids(q.slice(autoplayFrom)).sort()
    return [...ids(q.slice(0, autoplayFrom)), ...(theirs.length ? ['|', ...theirs] : [])].join(' ')
  }
  return { asked, send, queue }
}

afterEach(() => engine.handle('stop', undefined))

describe('autoplay', () => {
  test('a song on its own is followed by songs like it as soon as it plays', async () => {
    const { asked, send, queue } = start(async () => [song('a'), song('b')])
    send('setQueue', { tracks: [song('s1')] })
    await settle()
    expect(asked).toEqual(['s1'])
    expect(queue()).toBe('s1 | a b')
  })

  test('an album asks once its last song starts, after the last five heard, newest first', async () => {
    const { asked, send, queue } = start(async () => [song('a')])
    send('setQueue', { tracks: ['s1', 's2', 's3', 's4', 's5', 's6'].map(song) })
    await settle()
    expect(asked).toEqual([])
    send('playAt', { index: 5 })
    await settle()
    expect(asked).toEqual(['s6', 's5', 's4', 's3', 's2'])
    expect(queue()).toBe('s1 s2 s3 s4 s5 s6 | a')
  })

  test('asks once per song, however often it starts, and not again while an answer is out', async () => {
    const answer = later()
    const { asked, send } = start(() => answer.promise)
    send('setQueue', { tracks: [song('s1')] })
    await settle()
    send('pause', undefined)
    send('play', undefined)
    await settle()
    expect(asked).toEqual(['s1'])
    answer.resolve([])
    await settle()
    send('pause', undefined)
    send('play', undefined)
    await settle()
    expect(asked).toEqual(['s1'])
  })

  test('an answer for a queue that has since been replaced is dropped', async () => {
    const answers = { s1: later(), s2: later() }
    const { asked, send, queue } = start((id) => answers[id as keyof typeof answers].promise)
    send('setQueue', { tracks: [song('s1')] })
    await settle()
    send('setQueue', { tracks: [song('s2')] })
    await settle()
    expect(asked).toEqual(['s1', 's2'])
    answers.s1.resolve([song('late')])
    await settle()
    expect(queue()).toBe('s2')
    answers.s2.resolve([song('a')])
    await settle()
    expect(queue()).toBe('s2 | a')
  })

  test('never asks with repeat on or autoplay off', async () => {
    const { asked, send } = start()
    send('setRepeat', { repeat: 'all' })
    send('setQueue', { tracks: [song('s1')] })
    await settle()
    send('setRepeat', { repeat: 'one' })
    engine.setAutoplay(false)
    send('setRepeat', { repeat: 'off' })
    expect(asked).toEqual([])
    engine.setAutoplay(true)
    expect(asked).toEqual(['s1'])
  })

  test("songs you add go ahead of autoplay's, and the heading moves down past them", async () => {
    const { send, queue } = start(async () => [song('a'), song('b')])
    send('setQueue', { tracks: [song('s1')] })
    await settle()
    send('addToQueue', { tracks: [song('c')] })
    expect(queue()).toBe('s1 c | a b')
    send('addToQueue', { tracks: [song('d')], next: true })
    expect(queue()).toBe('s1 d c | a b')
    send('removeFromQueue', { index: 1 })
    expect(queue()).toBe('s1 c | a b')
    send('removeFromQueue', { index: 2 })
    expect(queue()).toMatch(/^s1 c \| [ab]$/)
    send('removeFromQueue', { index: 2 })
    expect(queue()).toBe('s1 c')
    send('clearQueue', undefined)
    expect(queue()).toBe('')
  })

  test("shuffle keeps autoplay's songs after yours, and turning it off puts both back", async () => {
    const { send, queue } = start(async () => [song('a'), song('b'), song('c')])
    send('setQueue', { tracks: [song('s1'), song('s2')] })
    send('playAt', { index: 1 })
    await settle()
    send('setShuffle', { shuffle: true })
    expect(queue()).toBe('s2 s1 | a b c')
    send('setShuffle', { shuffle: false })
    expect(queue()).toBe('s1 s2 | a b c')
  })

  test('with shuffle on, what autoplay finds goes after the shuffled order', async () => {
    const { send, queue } = start(async () => [song('a')])
    send('setShuffle', { shuffle: true })
    send('setQueue', { tracks: [song('s1'), song('s2'), song('s3')] })
    const order = queue()
    send('playAt', { index: 2 })
    await settle()
    expect(queue()).toBe(`${order} | a`)
    send('setShuffle', { shuffle: false })
    expect(queue()).toBe('s1 s2 s3 | a')
  })

  test('when the last song ends before the answer is in, playback carries on into it', async () => {
    const answer = later()
    const { send, queue } = start(() => answer.promise)
    send('setQueue', { tracks: [song('s1')] })
    await settle()
    audio.finish()
    expect(audio.ended).toBe(true)
    answer.resolve([song('a')])
    await settle()
    expect(queue()).toBe('s1 | a')
    expect(audio.src).toBe('stream:a')
    expect(audio.paused).toBe(false)
  })

  test('when nothing comes back, the last song rests at its start', async () => {
    const { send } = start(async () => [])
    send('setQueue', { tracks: [song('s1')] })
    await settle()
    audio.currentTime = 99
    audio.finish()
    expect(audio.paused).toBe(true)
    expect(audio.currentTime).toBe(0)
  })

  test("a queue restored at launch keeps autoplay's songs apart from yours", () => {
    const { send, queue } = start()
    const resume = { queue: ['s1', 's2', 'a', 'b'].map(song), index: 0, position: 0, autoplayFrom: 2 }
    engine.restore({ volume: 1, muted: false, repeat: 'off', shuffle: false, normalize: 'off', autoplay: true, blocked: NO_BLOCKS, resume })
    expect(queue()).toBe('s1 s2 | a b')
    send('addToQueue', { tracks: [song('c')] })
    expect(queue()).toBe('s1 s2 c | a b')
  })

  test('offline, only songs with a copy on this device are added', async () => {
    const { send, queue } = start(async () => [song('a'), song('b')])
    engine.setOnline(false)
    engine.available = async (ids) => ids.filter((id) => id === 's1' || id === 'b')
    send('setQueue', { tracks: [song('s1')] })
    await settle()
    expect(queue()).toBe('s1 | b')
  })
})

describe('song radio', () => {
  test('library radio keeps the rule when autoplay continues from a version without a genre', async () => {
    const { send, queue } = start(async (id) => [
      song('original'), { ...song(id + '-mix'), title: 'Nightcore - Edit', isExternal: true }
    ])
    send('playRadio', { track: { ...song('song'), genre: 'Nightcore' } })
    await settle()
    expect(queue()).toBe('song song-mix')
    audio.finish()
    await settle()
    expect(queue()).toBe('song song-mix | song-mix-mix')
    send('setQueue', { tracks: [song('other')] })
    await settle()
    expect(queue()).toBe('other | original other-mix')
  })

  test('plays the song, then songs like it as part of the queue rather than autoplay', async () => {
    const { asked, send, queue } = start(async () => [song('a'), song('b')])
    send('playRadio', { track: song('s1') })
    await settle()
    expect(asked).toEqual(['s1'])
    const [first, ...rest] = queue().split(' ')
    expect(first).toBe('s1')
    expect(rest.sort()).toEqual(['a', 'b'])
  })
})

describe("the don't-play list", () => {
  const blockSongs = (...ids: string[]) => engine.setBlocked({ songs: ids.map((id) => ({ id, name: id })), artists: [] })

  test('Next, a song ending and Previous all step over blocked songs, in any queue', () => {
    const { send } = start()
    engine.setAutoplay(false)
    blockSongs('s2', 's3')
    send('setQueue', { tracks: ['s1', 's2', 's3', 's4'].map(song) })
    send('next', undefined)
    expect(audio.src).toBe('stream:s4')
    send('prev', undefined)
    expect(audio.src).toBe('stream:s1')
    audio.finish()
    expect(audio.src).toBe('stream:s4')
  })

  test('an artist on the list is skipped whether they lead the song or feature on it', () => {
    const { send } = start()
    engine.setAutoplay(false)
    engine.setBlocked({ songs: [], artists: [{ id: 'ash', name: 'Ash' }] })
    const lead = { ...song('s2'), artistId: 'ash' }
    const featured = { ...song('s3'), artists: [{ id: 'kite', name: 'Kite' }, { id: 'ash', name: 'Ash' }] }
    send('setQueue', { tracks: [song('s1'), lead, featured, song('s4')] })
    send('next', undefined)
    expect(audio.src).toBe('stream:s4')
  })

  test('a queue started on a blocked song starts on the next one', () => {
    const { send } = start()
    engine.setAutoplay(false)
    blockSongs('s1')
    send('setQueue', { tracks: ['s1', 's2'].map(song) })
    expect(audio.src).toBe('stream:s2')
  })

  test('autoplay starts once only blocked songs are left, adds none of its own, and plays on past them', async () => {
    const { asked, send, queue } = start(async () => [song('a'), song('b')])
    blockSongs('s2', 'b')
    send('setQueue', { tracks: ['s1', 's2'].map(song) })
    await settle()
    expect(asked).toEqual(['s1'])
    expect(queue()).toBe('s1 s2 | a')
    audio.finish()
    expect(audio.src).toBe('stream:a')
  })
})

const outside = (id: string): Track => ({ ...song(id), isExternal: true })

describe('outside radio', () => {
  test('Nightcore stays on through a title-only seed and resets on the next station', async () => {
    const edit = (id: string) => ({ ...outside(id), title: id + ' (Nightcore)' })
    const { send, asked, queue } = start(async (id) => [outside('original'), edit(id + '-mix')])
    send('setQueue', { tracks: [outside('plain'), edit('one')], index: 1, radioSeed: { ...song('seed'), genre: 'Nightcore' } })
    await settle()
    expect(queue()).toBe('one | seed-mix')
    audio.finish()
    await settle()
    expect(asked).toEqual(['outside:seed', 'outside:one'])
    expect(queue()).toBe('one | one-mix seed-mix')
    send('setQueue', { tracks: [outside('next')], radioSeed: song('normal') })
    await settle()
    expect(queue()).toBe('next | normal-mix original')
  })

  test('a tagged follow-up never turns an ordinary station into a Nightcore station', async () => {
    const { send, queue } = start(async (id) => [outside(id + '-plain')])
    send('setQueue', { tracks: [{ ...outside('one'), genre: 'Nightcore' }], radioSeed: song('normal') })
    await settle()
    audio.finish()
    await settle()
    expect(queue()).toBe('one | normal-plain one-plain')
  })

  test('refills at five with the last completed song, ignoring skips, duplicates, blocks and imports', async () => {
    const { asked, send, queue } = start(async () => [
      song('own'), ...['a', 'x', 'x', 'blocked', 'saved'].map(outside)
    ])
    engine.setBlocked({ songs: [{ id: 'blocked', name: 'Blocked' }], artists: [] })
    engine.setSaves({ saved: { status: 'done' } })
    send('setQueue', { tracks: 'abcdefgh'.split('').map(outside), radioSeed: song('seed') })
    await settle()
    audio.finish()
    await settle()
    expect(asked).toEqual([])
    send('next', undefined)
    await settle()
    expect(asked).toEqual(['outside:a'])
    expect(queue()).toBe('a b c d e f g h | x')
  })

  test('an old radio response cannot replace a new queue', async () => {
    const answer = later()
    const { send, asked, queue } = start(() => answer.promise)
    send('setQueue', { tracks: [outside('a')], radioSeed: song('seed') })
    await settle()
    expect(asked).toEqual(['outside:seed'])
    send('setQueue', { tracks: [song('b'), song('c')] })
    answer.resolve([outside('late')])
    await settle()
    expect(queue()).toBe('b c')
  })

  test('only preloads the next playable song when playback actually starts', async () => {
    const { send } = start()
    const requested: string[] = []
    engine.findLocal = async (id) => {
      requested.push(id)
      return null
    }
    engine.fetchCached = async (id) => {
      requested.push(id)
      return null
    }
    engine.setBlocked({ songs: [{ id: 'blocked', name: 'Blocked' }], artists: [] })
    send('setQueue', { tracks: [outside('a'), song('blocked'), song('b'), song('c')], autoplay: false })
    await settle()
    expect(requested).toEqual([])
    send('play', undefined)
    await settle()
    expect(requested).toEqual(['a'])
    audio.dispatchEvent(new Event('playing'))
    audio.dispatchEvent(new Event('playing'))
    await settle()
    expect(requested).toEqual(['a', 'b'])
  })

  test('a completed outside play reports once, with no report at halfway or on an early skip', async () => {
    const { send } = start()
    const reports: string[] = []
    engine.reportPlay = (track) => reports.push(track.id)
    send('setQueue', { tracks: [outside('a'), outside('b'), song('c')] })
    await settle()
    audio.currentTime = 50
    audio.dispatchEvent(new Event('timeupdate'))
    send('next', undefined)
    await settle()
    expect(reports).toEqual([])
    audio.finish()
    await settle()
    audio.currentTime = 50
    audio.dispatchEvent(new Event('timeupdate'))
    audio.finish()
    expect(reports).toEqual(['b', 'c'])
  })
})

for (const ready of [false, true]) {
  test(`Next plays the same ${ready ? 'ready' : 'still loading'} outside stream without reloading it`, async () => {
    const { send } = start()
    const first = audio
    send('setQueue', { tracks: ['one', 'two'].map(outside) })
    await settle()
    expect(audio).toBe(first)
    first.dispatchEvent(new Event('playing'))
    await settle()
    const warm = audio
    expect(warm.src).toBe('stream:two')
    expect(warm.paused).toBe(true)
    if (ready) warm.readyState = 4
    send('setVolume', { volume: 0.3 })
    send('setMuted', { muted: true })
    send('next', undefined)
    await settle()
    expect(warm.paused).toBe(false)
    expect(warm.loads).toBe(1)
    expect(warm.volume).toBe(0.3)
    expect(warm.muted).toBe(true)
    expect(first.src).toBe('')
    const reports: string[] = []
    engine.reportPlay = (track) => reports.push(track.id)
    first.finish()
    expect(reports).toEqual([])
    warm.finish()
    expect(reports).toEqual(['two'])
  })
}

test('replacing the queue releases an unused stream and cancels pending disk checks', async () => {
  const { send } = start()
  const first = audio
  send('setQueue', { tracks: ['one', 'two'].map(outside) })
  await settle()
  first.dispatchEvent(new Event('playing'))
  await settle()
  const discarded = audio
  expect(discarded.src).toBe('stream:two')
  send('setQueue', { tracks: ['three', 'four'].map(outside) })
  await settle()
  expect(discarded.src).toBe('')
  expect(first.src).toBe('stream:three')
  engine.findLocal = async () => null
  first.dispatchEvent(new Event('playing'))
  send('stop', undefined)
  await settle()
  expect(audio).toBe(discarded)
})

test('interrupted outside audio stays on the same song and does not submit a play', async () => {
  const { send } = start()
  const reports: string[] = []
  engine.reportPlay = (track) => reports.push(track.id)
  engine.checkOnline = async () => false
  engine.available = async () => ['b']
  send('setQueue', { tracks: [outside('a'), song('b')] })
  await settle()
  audio.dispatchEvent(new Event('error'))
  await settle()
  expect(engine.current?.id).toBe('a')
  expect(audio.paused).toBe(true)
  expect(reports).toEqual([])
})
