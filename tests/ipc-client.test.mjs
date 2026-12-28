import assert from 'node:assert/strict'
import test from 'node:test'
import {
  OP_FRAME,
  OP_HANDSHAKE,
  OP_PING,
  OP_PONG,
  DiscordFrameDecoder,
  encodeDiscordFrame
} from '../frontend/discord.ts'
import { DiscordRpcClient, discordPipeNames } from '../frontend/ipc-client.ts'

const encodeBase64 = (bytes) => Buffer.from(bytes).toString('base64')

function frameFromWrite(data) {
  return new DiscordFrameDecoder().push(Buffer.from(data, 'base64'))[0]
}

class FakeTransport {
  available = new Set(['discord-ipc-1'])
  pending = []
  connectCalls = []
  writes = []
  closed = false

  async connect(name) {
    this.connectCalls.push(name)
    if (!this.available.has(name)) throw new Error(`missing ${name}`)
    return { id: 7 }
  }

  async read() {
    const chunk = this.pending.shift()
    if (!chunk) throw new Error('no queued Discord response')
    return { data: encodeBase64(chunk), eof: false }
  }

  async write(id, data) {
    assert.equal(id, 7)
    const frame = frameFromWrite(data)
    this.writes.push(frame)
    if (frame.op === OP_HANDSHAKE) {
      const ready = encodeDiscordFrame(OP_FRAME, {
        cmd: 'DISPATCH',
        evt: 'READY',
        data: { v: 1 }
      })
      this.pending.push(ready.subarray(0, 3), ready.subarray(3, 9), ready.subarray(9))
    } else if (frame.op === OP_FRAME && frame.data.cmd === 'SET_ACTIVITY') {
      this.pending.push(
        encodeDiscordFrame(OP_PING, { check: true }),
        encodeDiscordFrame(OP_FRAME, {
          cmd: 'SET_ACTIVITY',
          evt: null,
          nonce: frame.data.nonce,
          data: frame.data.args.activity
        })
      )
    }
    return { bytes: Buffer.from(data, 'base64').length }
  }

  async close() {
    this.closed = true
  }
}

test('pipe discovery matches Windows and Unix Discord endpoint layouts', () => {
  const windows = discordPipeNames('windows')
  assert.equal(windows.length, 10)
  assert.equal(windows[0], 'discord-ipc-0')
  const linux = discordPipeNames('linux')
  assert.equal(linux.length, 40)
  assert.ok(linux.includes('.flatpak/dev.vencord.Vesktop/xdg-run/discord-ipc-4'))
  assert.ok(linux.includes('snap.discord/discord-ipc-9'))
})

test('Discord client skips missing pipes, handshakes, answers PING and sends activity', async () => {
  const transport = new FakeTransport()
  const client = await DiscordRpcClient.connect(
    transport,
    '123456789012345678',
    4242,
    'windows'
  )
  assert.deepEqual(transport.connectCalls, ['discord-ipc-0', 'discord-ipc-1'])
  assert.deepEqual(transport.writes[0], {
    op: OP_HANDSHAKE,
    data: { v: 1, client_id: '123456789012345678' }
  })

  const activity = { type: 2, details: 'Song', state: 'Artist' }
  await client.setActivity(activity)
  const request = transport.writes.find((frame) => frame.data?.cmd === 'SET_ACTIVITY')
  assert.equal(request.op, OP_FRAME)
  assert.equal(request.data.args.pid, 4242)
  assert.deepEqual(request.data.args.activity, activity)
  assert.deepEqual(
    transport.writes.find((frame) => frame.op === OP_PONG),
    { op: OP_PONG, data: { check: true } }
  )

  await client.setActivity(null)
  assert.equal(
    transport.writes.filter((frame) => frame.data?.cmd === 'SET_ACTIVITY').at(-1).data.args
      .activity,
    null
  )
  await client.close()
  assert.equal(transport.closed, true)
})

test('Discord client reports when no local endpoint exists', async () => {
  const transport = new FakeTransport()
  transport.available.clear()
  await assert.rejects(
    DiscordRpcClient.connect(transport, '123456789012345678', 4242, 'windows'),
    /missing/
  )
  assert.equal(transport.connectCalls.length, 10)
})
