import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const readJson = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'))

const manifest = await readJson('../manifest.json')
const packageJson = await readJson('../package.json')
const configuration = await readJson('../configuration.json')
const sdk = await readJson('../node_modules/@nonsplayer/plugin-sdk/package.json')
const lock = await readFile(new URL('../pnpm-lock.yaml', import.meta.url), 'utf8')

test('manifest only requests the capabilities required for Discord presence', () => {
  assert.equal(manifest.id, 'discord-rpc')
  assert.equal(manifest.name, 'Discord RPC')
  assert.equal(manifest.frontend, 'ui.mjs')
  assert.equal(manifest.configuration, 'configuration.json')
  assert.equal(manifest.repository, 'https://github.com/NonsPlayer/discord-rpc')
  assert.deepEqual(manifest.authors, [{ name: 'NonsPlayer', link: 'https://github.com/Miaoyww' }])
  assert.equal(packageJson.name, 'nons-plugin-discord-rpc')
  assert.equal(packageJson.version, manifest.version)
  assert.deepEqual([...manifest.permissions].sort(), ['config', 'ipc:connect', 'player:read', 'ui'])
  assert.equal(manifest.permissions.includes('ui'), true)
  assert.equal(manifest.permissions.includes('process:spawn'), false)
})

test('manifest targets plugin API 3.2 and declares Discord IPC allowlists', () => {
  assert.equal(packageJson.devDependencies['@nonsplayer/plugin-sdk'], '3.2.0')
  assert.equal(sdk.version, '3.2.0')
  assert.equal(sdk.nons.pluginApi, '3.2.0')
  assert.equal(sdk.nons.uiApi, '3.2.0')
  assert.match(lock, /'@nonsplayer\/plugin-sdk@3\.2\.0'/)
  assert.equal(lock.includes('type: directory'), false)
  assert.equal(manifest.engines.pluginApi, '^3.2.0')
  assert.equal(manifest.engines.uiApi, '^3.2.0')
  assert.ok(manifest.ipcChannels.includes('discord-ipc-*'))
  assert.ok(manifest.ipcChannels.includes('snap.discord/discord-ipc-*'))
  assert.ok(manifest.ipcChannels.includes('.flatpak/dev.vencord.Vesktop/xdg-run/discord-ipc-*'))
})

test('configuration only exposes the pause display switch', () => {
  assert.equal(configuration.version, 1)
  assert.deepEqual(configuration.page, { mode: 'generated' })
  assert.deepEqual(
    configuration.fields.map((field) => field.key),
    ['showWhenPaused']
  )
  assert.equal(configuration.fields.some((field) => field.key === 'appId'), false)
  const paused = configuration.fields.find((field) => field.key === 'showWhenPaused')
  assert.equal(paused.default, false)
})
