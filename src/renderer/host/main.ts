import { SubsonicClient } from '@shared/subsonic/client'
import type { PlayerCommands, Session } from '@shared/types'
import { toOpus, toWebp } from './compress'
import { Acquisitions } from './acquisitions'
import { AudioEngine } from './engine'

/**
 * Hidden audio host. This is the only renderer that owns an <audio> element.
 * It receives PlayerCommands from main and broadcasts PlayerEvents back through the preload bridge.
 */

const logEl = document.getElementById('log')!
const lines: string[] = []
function log(msg: string): void {
  lines.push(`${new Date().toLocaleTimeString()} ${msg}`)
  if (lines.length > 40) lines.shift()
  logEl.textContent = lines.join('\n')
}

const { host, auth, cache, connection, settings } = window.lyria

const engine = new AudioEngine((event, payload) => {
  host.emit(event, payload)
  if (event === 'trackChanged') {
    const t = (payload as { track: { title: string; artist: string } | null }).track
    log(t ? `▶ ${t.title} · ${t.artist}` : '■ stopped')
  } else if (event === 'error') {
    log(`⚠ ${(payload as { message: string }).message}`)
  }
})

/**
 * A command's payload, short enough for the log line. Serialising the whole thing to then keep
 * eighty characters of it would walk every track of a queue that can run to thousands, on the
 * same tick the queue is being handed to the engine.
 */
function describe(payload: unknown): string {
  if (payload === undefined || payload === null) return ''
  const p = payload as Record<string, unknown>
  const tracks = Array.isArray(p['tracks']) ? (p['tracks'] as unknown[]).length : undefined
  if (tracks !== undefined) return ` ${tracks} track${tracks === 1 ? '' : 's'}`
  const parts = Object.entries(p).map(([k, v]) => `${k}=${typeof v === 'object' ? '…' : String(v)}`)
  return parts.length ? ` ${parts.join(' ').slice(0, 80)}` : ''
}

let acquisitions: Acquisitions | undefined

host.onCommand((cmd, payload) => {
  if (cmd === 'saveExternal') {
    const { id, keepKey } = payload as PlayerCommands['saveExternal']
    void acquisitions?.save(id, keepKey)
    return
  }
  log(`cmd ${cmd}${describe(payload)}`)
  engine.handle(cmd, payload)
})

host.onFramesWanted((wanted) => engine.setFramesWanted(wanted))

engine.fetchCached = (id, url) => cache.want(id, url)
engine.findLocal = (id) => cache.local(id)
engine.reportPlay = (track, time) => cache.played(track, time)
engine.available = (ids) => cache.available(ids)
engine.checkOnline = () => connection.check()
connection.onChange((online) => {
  engine.setOnline(online)
  log(online ? 'server reachable' : 'server unreachable: playing what is on this device')
})
void connection.get().then((online) => online === false && engine.setOnline(false))

host.onJob(async (job, body) => {
  const started = performance.now()
  const out = job.kind === 'opus' ? await toOpus(body, job.kbps) : await toWebp(body)
  if (job.kind === 'opus') {
    const mb = (n: number): string => (n / 1024 ** 2).toFixed(1)
    log(out ? `compressed ${mb(body.byteLength)} → ${mb(out.byteLength)} MB in ${Math.round(performance.now() - started)} ms` : 'left a song as it was')
  }
  return out
})

async function boot(): Promise<void> {
  const s = await settings.get()

  let active: string | null = null
  const applySession = (session: Session | null): void => {
    active = session?.server ?? null
    const client = session ? new SubsonicClient(session) : null
    engine.setClient(client)
    acquisitions?.stop()
    acquisitions = client ? new Acquisitions(client, (state) => {
      engine.setSaves(state.saves)
      host.emit('discoveryChanged', state)
    }) : undefined
    void acquisitions?.start()
    log(session ? `session for ${session.username}@${session.server}` : 'no session')
  }

  // Playback died: ask main to re-race the alternate URLs, and report back whether we moved.
  engine.recover = async () => {
    const before = active
    const next = await auth.reselect()
    if (!next || next.server === before) return false
    applySession(next)
    log(`failed over to ${next.server}`)
    return true
  }
  // The client has to exist before restore(), which loads the saved queue paused at its last position.
  applySession(await auth.getSession())
  engine.restore({
    volume: s.volume,
    muted: s.muted,
    repeat: s.repeat,
    shuffle: s.shuffle,
    normalize: s.normalize,
    autoplay: s.autoplay,
    blocked: s.blocked,
    resume: s.resume
  })
  auth.onChange(applySession)
  settings.onChange((next) => {
    engine.setNormalize(next.normalize)
    engine.setAutoplay(next.autoplay)
    engine.setBlocked(next.blocked)
  })

  host.emit('hostReady', { ready: true })
  log('host ready')
}

void boot()
