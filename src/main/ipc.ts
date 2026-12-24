import { app, ipcMain, shell, type IpcMainEvent } from 'electron'
import {
  initialPlayerState,
  starredCopy,
  type PlayerCommandName,
  type PlayerCommands,
  type PlayerEventName,
  type PlayerEvents,
  type PlayerState,
  type NewDownload,
  type Session,
  type Settings,
  type SettingsPatch
} from '@shared/types'
import {
  SubsonicClient,
  credentialsFromPassword,
  normalizeServerUrl,
  probeServers,
  type ServerProbe
} from '@shared/subsonic/client'
import type { PlayedTrack } from '@shared/playHistory'
import * as artCache from './artCache'
import * as audioCache from './audioCache'
import * as connection from './connection'
import * as downloads from './downloads'
import * as metaCache from './metaCache'
import * as playHistory from './playHistory'
import * as scrobbles from './scrobbles'
import { setAutoLaunch } from './autolaunch'
import { clearSession, loadSession, saveSession } from './credentials'
import { getSettings, updateSettings } from './store'
import {
  applyOverlaySettings,
  broadcast,
  dragWidget,
  dropWidget,
  fadeToastOut,
  getWindow,
  positionToast,
  positionWidget,
  resizeMini,
  setWidgetEnabled,
  settleWidget,
  showMainWindow,
  showToast,
  windowNameOf
} from './windows'

/** Main-process mirror of the audio host's state so new windows can hydrate instantly. */
export const playerState: PlayerState = { ...initialPlayerState }

/** webContents ids that asked for the high-frequency audioFrame stream. */
const frameSubscribers = new Set<number>()

type Hooks = {
  onTrackChanged?: (payload: PlayerEvents['trackChanged']) => void
  onPlayStateChanged?: (payload: PlayerEvents['playStateChanged']) => void
}

let hooks: Hooks = {}
export function setPlayerHooks(h: Hooks): void {
  hooks = h
}

function applyEvent<K extends PlayerEventName>(event: K, payload: PlayerEvents[K]): void {
  switch (event) {
    case 'discoveryChanged': {
      const { discovery, saves } = payload as PlayerEvents['discoveryChanged']
      playerState.discovery = discovery
      playerState.saves = saves
      break
    }
    case 'bufferingChanged':
      playerState.buffering = (payload as PlayerEvents['bufferingChanged']).buffering
      break
    case 'hostReady':
      playerState.hostReady = (payload as PlayerEvents['hostReady']).ready
      break
    case 'trackChanged': {
      const p = payload as PlayerEvents['trackChanged']
      playerState.track = p.track
      playerState.index = p.index
      playerState.position = 0
      playerState.duration = p.track?.duration ?? 0
      break
    }
    case 'playStateChanged':
      playerState.playing = (payload as PlayerEvents['playStateChanged']).playing
      break
    case 'positionUpdate': {
      const p = payload as PlayerEvents['positionUpdate']
      playerState.position = p.position
      playerState.duration = p.duration
      break
    }
    case 'queueChanged': {
      const p = payload as PlayerEvents['queueChanged']
      playerState.queue = p.queue
      playerState.index = p.index
      playerState.autoplayFrom = p.autoplayFrom
      break
    }
    case 'volumeChanged': {
      const p = payload as PlayerEvents['volumeChanged']
      playerState.volume = p.volume
      playerState.muted = p.muted
      updateSettings({ volume: p.volume, muted: p.muted })
      break
    }
    case 'modeChanged': {
      const p = payload as PlayerEvents['modeChanged']
      playerState.repeat = p.repeat
      playerState.shuffle = p.shuffle
      updateSettings({ repeat: p.repeat, shuffle: p.shuffle })
      break
    }
    case 'starChanged': {
      const { id, starred } = payload as PlayerEvents['starChanged']
      playerState.track = starredCopy(playerState.track, id, starred)
      playerState.queue = playerState.queue.map((t) => starredCopy(t, id, starred))
      break
    }
  }
}

export function sendCommand<K extends PlayerCommandName>(cmd: K, payload?: PlayerCommands[K]): void {
  const host = getWindow('host')
  if (!host) {
    console.warn('[ipc] command dropped, no audio host:', cmd)
    return
  }
  host.webContents.send('player:command', cmd, payload)
}

export function setupIpc(): void {
  // ---- player event bus -----------------------------------------------------
  ipcMain.on('player:emit', (e: IpcMainEvent, event: PlayerEventName, payload: unknown) => {
    if (windowNameOf(e.sender.id) !== 'host') return // only the audio host may emit
    if (event === 'audioFrame') {
      if (frameSubscribers.size === 0) return
      broadcast('player:event:audioFrame', [payload], e.sender.id, frameSubscribers)
      return
    }
    applyEvent(event, payload as never)
    broadcast(`player:event:${event}`, [payload], e.sender.id)
    if (event === 'trackChanged') hooks.onTrackChanged?.(payload as PlayerEvents['trackChanged'])
    if (event === 'playStateChanged') hooks.onPlayStateChanged?.(payload as PlayerEvents['playStateChanged'])
  })

  ipcMain.on('player:command', (_e, cmd: PlayerCommandName, payload?: unknown) => {
    sendCommand(cmd, payload as never)
  })

  ipcMain.handle('player:getState', () => playerState)

  ipcMain.on('player:wantFrames', (e, wanted: boolean) => {
    if (wanted) frameSubscribers.add(e.sender.id)
    else frameSubscribers.delete(e.sender.id)
    e.sender.once('destroyed', () => frameSubscribers.delete(e.sender.id))
    getWindow('host')?.webContents.send('host:framesWanted', frameSubscribers.size > 0)
  })

  // ---- auth ----------------------------------------------------------------
  ipcMain.handle('auth:getSession', (): Session | null => loadSession())

  ipcMain.handle(
    'auth:login',
    async (_e, input: { server: string; username: string; password: string }): Promise<Session> => {
      const server = normalizeServerUrl(input.server)
      const session: Session = {
        server,
        servers: [server],
        username: input.username.trim(),
        ...credentialsFromPassword(input.password)
      }
      const client = new SubsonicClient(session)
      await client.ping() // throws SubsonicError on bad credentials / unreachable server
      const previous = loadSession()
      if (previous?.username !== session.username || previous.server !== session.server) {
        // Recents, saved mixes and picked backgrounds all belong to the account that left.
        broadcast('settings:changed', [updateSettings({ recents: [], savedMixes: [], savedPlaylists: [], hiddenPlaylists: [] })])
        void artCache.clear()
      }
      saveSession(session)
      broadcast('auth:changed', [session])
      void connection.check()
      void downloads.sync()
      void scrobbles.flush()
      return session
    }
  )

  /** Replace the candidate URL list, then re-pick the best one. */
  ipcMain.handle('auth:setServers', async (_e, urls: string[]): Promise<Session | null> => {
    const session = loadSession()
    if (!session) return null
    const servers = [...new Set(urls.map(normalizeServerUrl).filter(Boolean))]
    if (servers.length === 0) return session
    const next: Session = { ...session, servers, server: servers.includes(session.server) ? session.server : servers[0] }
    saveSession(next)
    broadcast('auth:changed', [next])
    return (await connection.reselect()) ?? next
  })

  /** Pin a specific candidate; also how the renderer reports a failover it already performed. */
  ipcMain.handle('auth:selectServer', (_e, server: string): Session | null => {
    const session = loadSession()
    return session ? connection.activate(session, normalizeServerUrl(server)) : null
  })

  ipcMain.handle('auth:reselect', (): Promise<Session | null> => connection.reselect())

  ipcMain.handle('auth:probe', async (): Promise<ServerProbe[]> => {
    const session = loadSession()
    return session ? probeServers(session, session.servers ?? [session.server]) : []
  })

  ipcMain.handle('auth:logout', () => {
    clearSession()
    broadcast('settings:changed', [updateSettings({ recents: [], savedMixes: [], savedPlaylists: [], hiddenPlaylists: [] })])
    void artCache.clear()
    sendCommand('stop')
    broadcast('auth:changed', [null])
  })

  // ---- settings ------------------------------------------------------------
  ipcMain.handle('settings:get', (): Settings => getSettings())
  ipcMain.handle('settings:update', (_e, patch: SettingsPatch): Settings => {
    const before = getSettings()
    const next = updateSettings(patch)
    if (patch.widgets) {
      if (patch.widgets.mini !== undefined && patch.widgets.mini !== before.widgets.mini) {
        setWidgetEnabled('mini', patch.widgets.mini)
      }
      if (patch.widgets.taskbar !== undefined && patch.widgets.taskbar !== before.widgets.taskbar) {
        setWidgetEnabled('widget', patch.widgets.taskbar)
      }
    }
    // The anchor and the layout options both change where the widget window belongs, and the
    // background mode decides which kind of window it has to be in the first place.
    if (patch.widget) {
      applyOverlaySettings('widget')
      positionWidget()
      positionToast()
    }
    if (patch.mini) {
      applyOverlaySettings('mini')
      resizeMini()
    }
    if (patch.toast) {
      applyOverlaySettings('toast')
      positionToast()
    }
    if (patch.autoLaunch !== undefined) {
      setAutoLaunch(patch.autoLaunch)
    }
    // A smaller budget has to take effect now, not at the next download.
    if (patch.cacheMaxGb !== undefined && patch.cacheMaxGb < before.cacheMaxGb) void audioCache.evict()
    if (patch.artCacheMaxMb !== undefined && patch.artCacheMaxMb < before.artCacheMaxMb) void artCache.evict()
    // Turned on, or a new bitrate: work through what is already on disk too.
    if (next.cacheCompress && (!before.cacheCompress || next.cacheCompressKbps !== before.cacheCompressKbps)) {
      void audioCache.compressAll()
      downloads.compressAll()
    }
    broadcast('settings:changed', [next])
    return next
  })

  // ---- song cache ----------------------------------------------------------
  /** Only the audio host may ask, and only for a URL on one of this session's own servers. */
  ipcMain.handle('cache:want', (e, id: string, url: string): Promise<Buffer | null> => {
    const session = loadSession()
    const servers = session ? session.servers ?? [session.server] : []
    if (windowNameOf(e.sender.id) !== 'host' || !servers.some((s) => url.startsWith(`${s}/`))) {
      return Promise.resolve(null)
    }
    return downloads.bytes(id).then((own) => own ?? audioCache.bytes(id, url))
  })
  /** The copy already on disk, downloaded or cached, so a song plays without the server at all. */
  ipcMain.handle('cache:local', async (e, id: string): Promise<Buffer | null> => {
    if (windowNameOf(e.sender.id) !== 'host') return null
    return (await downloads.bytes(id)) ?? audioCache.cached(id)
  })
  /** Which of `ids` play with no server: downloaded, or still in the song cache. */
  ipcMain.handle('cache:available', async (_e, ids: string[]): Promise<string[]> => {
    if (!Array.isArray(ids)) return []
    const [own, cached] = await Promise.all([downloads.available(ids), audioCache.available(ids)])
    return ids.filter((id) => own.has(id) || cached.has(id))
  })
  ipcMain.on('cache:played', (e, track: PlayedTrack, time: number) => {
    if (windowNameOf(e.sender.id) !== 'host' || typeof track?.id !== 'string') return
    const at = Number(time) || Date.now()
    playHistory.recordPlay(track, at)
    scrobbles.submit(track.id, at, track.isExternal)
  })
  ipcMain.handle('cache:stats', () => audioCache.stats())
  ipcMain.handle('cache:clear', () => audioCache.clear())

  // ---- downloads ------------------------------------------------------------
  ipcMain.handle('downloads:list', () => downloads.list())
  ipcMain.handle('downloads:playlist', (_e, id: string) => downloads.playlist(String(id)))
  ipcMain.handle('downloads:add', (_e, d: NewDownload) => downloads.add(d))
  ipcMain.handle('downloads:remove', (_e, key: string) => downloads.remove(key))
  ipcMain.handle('downloads:stats', () => downloads.stats())
  downloads.onChange((list) => broadcast('downloads:changed', [list]))

  // ---- play history ----------------------------------------------------------
  ipcMain.handle('history:get', () => playHistory.all())

  // ---- connection ------------------------------------------------------------
  ipcMain.handle('connection:get', () => connection.status())
  ipcMain.handle('connection:check', () => connection.check())

  // ---- cover art cache -----------------------------------------------------
  ipcMain.handle('art:stats', () => artCache.stats())
  ipcMain.handle('art:clear', () => artCache.clear())

  // ---- library metadata cache ----------------------------------------------
  ipcMain.handle('meta:load', () => metaCache.all())
  ipcMain.on('meta:setScope', (_e, scope: string) => void metaCache.setScope(String(scope)))
  ipcMain.on('meta:put', (_e, key: string, value: string | null) => {
    if (typeof key === 'string' && (value === null || typeof value === 'string')) void metaCache.put(key, value)
  })
  ipcMain.handle('meta:stats', () => metaCache.stats())
  ipcMain.handle('meta:clear', () => metaCache.clear())

  // ---- windows -------------------------------------------------------------
  ipcMain.on('window:control', (e, action: 'minimize' | 'maximize' | 'close' | 'hide' | 'showMain' | 'toastShown' | 'toastLeaving' | 'toastDone') => {
    const name = windowNameOf(e.sender.id)
    const win = name ? getWindow(name) : undefined
    switch (action) {
      case 'minimize':
        win?.minimize()
        break
      case 'maximize':
        if (win?.isMaximized()) win.unmaximize()
        else win?.maximize()
        break
      case 'close':
        win?.close()
        break
      case 'hide':
        win?.hide()
        break
      case 'showMain':
        showMainWindow()
        break
      case 'toastShown':
        showToast()
        break
      case 'toastLeaving':
        fadeToastOut()
        break
      case 'toastDone':
        getWindow('toast')?.hide()
        break
    }
  })

  ipcMain.on('window:setIgnoreMouse', (e, ignore: boolean) => {
    const name = windowNameOf(e.sender.id)
    const win = name ? getWindow(name) : undefined
    win?.setIgnoreMouseEvents(ignore, { forward: true })
  })

  ipcMain.on('widget:drag', (e, x: number, y: number) => {
    if (windowNameOf(e.sender.id) === 'widget') dragWidget(Number(x), Number(y))
  })
  ipcMain.on('widget:drop', (e) => {
    const placement = windowNameOf(e.sender.id) === 'widget' ? dropWidget() : undefined
    if (!placement) return
    broadcast('settings:changed', [updateSettings({ widget: { placement } })])
    settleWidget()
    positionToast()
  })


  ipcMain.handle('app:info', () => ({ version: app.getVersion(), platform: process.platform }))
  ipcMain.on('app:openExternal', (_e, url: string) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
  })
}
