import { expect, test } from 'bun:test'
import { existsSync, readFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mock } from 'bun:test'

// Bun shares one 'electron' mock across test files and can only re-point the names it was first
// given, so every test's mock lists the same ones (artCache.test needs net and protocol).
const userData = mkdtempSync(join(tmpdir(), 'lyria-'))
mock.module('electron', () => ({
  app: { getPath: () => userData, isPackaged: true, setLoginItemSettings: () => {} },
  net: {},
  protocol: {}
}))
const { setAutoLaunch } = await import('../src/main/autolaunch')

test('linux autostart entry is written then removed', () => {
  process.env.XDG_CONFIG_HOME = userData
  const file = join(process.env.XDG_CONFIG_HOME, 'autostart', 'lyria.desktop')
  setAutoLaunch(true)
  expect(readFileSync(file, 'utf8')).toContain(`Exec="${process.execPath}" --hidden`)
  setAutoLaunch(false)
  expect(existsSync(file)).toBe(false)
  setAutoLaunch(false) // idempotent when already gone
})
