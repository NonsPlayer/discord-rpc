import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DISCORD_APPLICATION_ID,
  DiscordFrameDecoder,
  MAX_FRAME_BYTES,
  OP_FRAME,
  buildDiscordActivity,
  discordActivityKey,
  discordText,
  encodeDiscordFrame,
  normalizeDiscordApplicationId,
  normalizeDiscordImageUrl
} from '../frontend/discord.ts'

const encoder = new TextEncoder()

test('Discord presence uses the embedded NonsPlayer application ID', () => {
  assert.equal(DISCORD_APPLICATION_ID, '1586978960212893749')
  assert.equal(normalizeDiscordApplicationId(DISCORD_APPLICATION_ID), DISCORD_APPLICATION_ID)
})

test('Discord frames round-trip across fragmented and coalesced chunks', () => {
  const first = encodeDiscordFrame(OP_FRAME, { cmd: 'ONE', text: '歌曲' })
  const second = encodeDiscordFrame(OP_FRAME, { cmd: 'TWO', value: 2 })
  const stream = new Uint8Array(first.length + second.length)
  stream.set(first)
  stream.set(second, first.length)

  const frames = new DiscordFrameDecoder()
  assert.deepEqual(frames.push(stream.subarray(0, 3)), [])
  assert.deepEqual(frames.push(stream.subarray(3, 11)), [])
  assert.deepEqual(frames.push(stream.subarray(11)), [
    { op: OP_FRAME, data: { cmd: 'ONE', text: '歌曲' } },
    { op: OP_FRAME, data: { cmd: 'TWO', value: 2 } }
  ])
})

test('Discord frame decoder rejects oversized and malformed payloads', () => {
  const oversized = new Uint8Array(8)
  new DataView(oversized.buffer).setUint32(4, MAX_FRAME_BYTES + 1, true)
  assert.throws(() => new DiscordFrameDecoder().push(oversized), /数据帧过大/)

  const body = encoder.encode('not json')
  const malformed = new Uint8Array(8 + body.length)
  const view = new DataView(malformed.buffer)
  view.setUint32(0, 1, true)
  view.setUint32(4, body.length, true)
  malformed.set(body, 8)
  assert.throws(() => new DiscordFrameDecoder().push(malformed), /无效的 JSON/)
})

test('Discord identifiers and external image URLs are constrained', () => {
  assert.equal(normalizeDiscordApplicationId(' 123456789012345678 '), '123456789012345678')
  assert.equal(normalizeDiscordApplicationId('123'), '')
  assert.equal(normalizeDiscordApplicationId('12345678901234567890x'), '')
  assert.equal(
    normalizeDiscordImageUrl('https://image.example.com/cover.jpg?size=large'),
    'https://image.example.com/cover.jpg?size=large'
  )
  assert.equal(normalizeDiscordImageUrl('http://image.example.com/cover.jpg'), '')
  assert.equal(normalizeDiscordImageUrl('https://127.0.0.1/cover.jpg'), '')
  assert.equal(normalizeDiscordImageUrl('https://localhost/cover.jpg'), '')
  assert.equal(normalizeDiscordImageUrl('file:///cover.jpg'), '')
  assert.equal(normalizeDiscordImageUrl('https://user:pass@example.com/cover.jpg'), '')
})

test('Discord text respects limits and the two-character minimum', () => {
  assert.equal(discordText('  歌  '), '歌·')
  assert.equal(discordText('  A   B  '), 'A B')
  const long = discordText('歌'.repeat(140))
  assert.equal(Array.from(long).length, 128)
  assert.equal(long.endsWith('…'), true)
})

test('playing activity includes song, artist, HTTPS cover and progress', () => {
  const track = {
    title: '歌曲',
    artist: '歌手 A',
    album: '专辑',
    durationMs: 180000,
    cover: 'https://image.example.com/cover.jpg'
  }
  const activity = buildDiscordActivity(
    { status: 'playing', positionMs: 20000, durationMs: 180000, track },
    { showWhenPaused: false },
    980000,
    1000000
  )
  assert.deepEqual(activity, {
    type: 2,
    details: '歌曲',
    state: '歌手 A',
    assets: {
      large_image: 'https://image.example.com/cover.jpg',
      large_text: '专辑'
    },
    timestamps: { start: 980, end: 1160 }
  })
})

test('paused activity follows the setting and never carries timestamps', () => {
  const player = {
    status: 'paused',
    positionMs: 45000,
    durationMs: 180000,
    track: {
      title: '歌曲',
      artist: '歌手',
      album: '专辑',
      durationMs: 180000,
      cover: 'http://image.example.com/cover.jpg'
    }
  }
  assert.equal(
    buildDiscordActivity(
      player,
      { showWhenPaused: false },
      900000,
      1000000
    ),
    null
  )
  const activity = buildDiscordActivity(
    player,
    { showWhenPaused: true },
    900000,
    1000000
  )
  assert.equal(activity.state, '已暂停 · 歌手')
  assert.equal(activity.timestamps, undefined)
  assert.equal(activity.assets, undefined)
  assert.notEqual(discordActivityKey(activity), 'empty')
})

test('stopped and invalid-player snapshots clear activity', () => {
  const track = {
    title: '歌曲',
    artist: '歌手',
    album: '专辑',
    durationMs: 180000,
    cover: ''
  }
  const config = { showWhenPaused: true }
  assert.equal(
    buildDiscordActivity(
      { status: 'stopped', positionMs: 180000, durationMs: 180000, track },
      config,
      0,
      1
    ),
    null
  )
  assert.equal(buildDiscordActivity(null, config, 0, 1), null)
  assert.equal(discordActivityKey(null), 'empty')
})
