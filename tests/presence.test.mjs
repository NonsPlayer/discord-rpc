import assert from 'node:assert/strict'
import test from 'node:test'
import { DISCORD_APPLICATION_ID } from '../frontend/discord.ts'
import { DiscordPresenceEngine, normalizePresenceConfig } from '../frontend/presence.ts'

const INFO = { platform: 'windows', pid: 4242 }
const CONFIG = { showWhenPaused: false }

function playerAt(positionMs, overrides = {}) {
  return {
    status: 'playing',
    positionMs,
    durationMs: 180000,
    track: {
      key: overrides.key ?? 'track-1',
      title: overrides.title ?? 'Song',
      artist: overrides.artist ?? 'Artist',
      album: overrides.album ?? 'Album',
      durationMs: 180000,
      cover: overrides.cover ?? 'https://image.example.com/cover.jpg'
    }
  }
}

class FakeConnection {
  appId
  calls = []
  closed = false
  failNext = false

  constructor(appId) {
    this.appId = appId
  }

  async setActivity(activity) {
    if (this.failNext) {
      this.failNext = false
      throw new Error('discord closed')
    }
    this.calls.push(activity)
  }

  async close() {
    this.closed = true
  }
}

function createHarness() {
  const connections = []
  const connectorCalls = []
  const errors = []
  const connector = async (appId, platform, pid) => {
    connectorCalls.push({ appId, platform, pid })
    const connection = new FakeConnection(appId)
    connections.push(connection)
    return connection
  }
  const engine = new DiscordPresenceEngine(
    connector,
    (operation, cause) => errors.push({ operation, cause }),
    { minUpdateMs: 4000, keepAliveMs: 15000, retryMs: 30000 }
  )
  return { engine, connections, connectorCalls, errors }
}

test('presence always uses the embedded application ID and ignores legacy overrides', async () => {
  const { engine, connectorCalls } = createHarness()
  await engine.update({
    config: { showWhenPaused: false, appId: '999999999999999999' },
    player: playerAt(0),
    runtime: INFO,
    now: 100000
  })
  assert.equal(connectorCalls.length, 1)
  assert.equal(connectorCalls[0].appId, DISCORD_APPLICATION_ID)
  assert.deepEqual(normalizePresenceConfig({ appId: '999999999999999999', showWhenPaused: true }), {
    showWhenPaused: true
  })
})

test('presence sends immediately, coalesces updates and refreshes every 15 seconds', async () => {
  const { engine, connections } = createHarness()
  await engine.update({
    config: CONFIG,
    player: playerAt(10000),
    runtime: INFO,
    now: 100000
  })
  assert.equal(connections.length, 1)
  assert.equal(connections[0].calls.length, 1)
  assert.deepEqual(connections[0].calls[0].timestamps, { start: 90, end: 270 })

  await engine.update({
    config: CONFIG,
    player: playerAt(24000),
    runtime: INFO,
    now: 114000
  })
  assert.equal(connections[0].calls.length, 1)

  await engine.update({
    config: CONFIG,
    player: playerAt(25000),
    runtime: INFO,
    now: 115000
  })
  assert.equal(connections[0].calls.length, 2)
  assert.deepEqual(connections[0].calls[1].timestamps, { start: 90, end: 270 })
})

test('presence throttles rapid track changes and sends the latest activity when due', async () => {
  const { engine, connections } = createHarness()
  await engine.update({
    config: CONFIG,
    player: playerAt(0, { key: 'a', title: 'Song A' }),
    runtime: INFO,
    now: 100000
  })
  await engine.update({
    config: CONFIG,
    player: playerAt(1000, { key: 'b', title: 'Song B' }),
    runtime: INFO,
    now: 101000
  })
  assert.equal(connections[0].calls.length, 1)

  await engine.update({
    config: CONFIG,
    player: playerAt(4000, { key: 'b', title: 'Song B' }),
    runtime: INFO,
    now: 104000
  })
  assert.equal(connections[0].calls.length, 2)
  assert.equal(connections[0].calls[1].details, 'Song B')
})

test('presence hides or shows paused songs according to configuration', async () => {
  const { engine, connections } = createHarness()
  await engine.update({
    config: CONFIG,
    player: playerAt(10000),
    runtime: INFO,
    now: 100000
  })
  await engine.update({
    config: CONFIG,
    player: { ...playerAt(15000), status: 'paused' },
    runtime: INFO,
    now: 105000
  })
  assert.equal(connections[0].calls.length, 2)
  assert.equal(connections[0].calls[1], null)

  await engine.update({
    config: { ...CONFIG, showWhenPaused: true },
    player: { ...playerAt(15000), status: 'paused' },
    runtime: INFO,
    now: 109000
  })
  assert.equal(connections[0].calls.length, 3)
  assert.equal(connections[0].calls[2].state, '已暂停 · Artist')
  assert.equal(connections[0].calls[2].timestamps, undefined)
})

test('presence reconnects after failure with a 30 second backoff', async () => {
  const { engine, connections, connectorCalls, errors } = createHarness()
  await engine.update({
    config: CONFIG,
    player: playerAt(0, { key: 'a', title: 'Song A' }),
    runtime: INFO,
    now: 100000
  })
  connections[0].failNext = true
  await engine.update({
    config: CONFIG,
    player: playerAt(1000, { key: 'b', title: 'Song B' }),
    runtime: INFO,
    now: 105000
  })
  assert.equal(connections[0].closed, true)
  assert.equal(errors.at(-1).operation, 'activity')
  assert.equal(connectorCalls.length, 1)

  await engine.update({
    config: CONFIG,
    player: playerAt(5000, { key: 'b', title: 'Song B' }),
    runtime: INFO,
    now: 134999
  })
  assert.equal(connectorCalls.length, 1)

  await engine.update({
    config: CONFIG,
    player: playerAt(5000, { key: 'b', title: 'Song B' }),
    runtime: INFO,
    now: 135000
  })
  assert.equal(connectorCalls.length, 2)
  assert.equal(connections[1].calls.at(-1).details, 'Song B')
})

test('dispose clears activity and closes the socket', async () => {
  const { engine, connections } = createHarness()
  await engine.update({
    config: CONFIG,
    player: playerAt(0),
    runtime: INFO,
    now: 100000
  })
  await engine.dispose()
  assert.equal(connections[0].calls.at(-1), null)
  assert.equal(connections[0].closed, true)
})
