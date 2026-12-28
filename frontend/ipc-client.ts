import {
  DiscordFrameDecoder,
  OP_CLOSE,
  OP_FRAME,
  OP_HANDSHAKE,
  OP_PING,
  OP_PONG,
  encodeDiscordFrame,
  type DiscordActivity,
  type DiscordFrame
} from './discord.ts'

const READ_TIMEOUT_MS = 5000
const READ_CHUNK_BYTES = 64 * 1024

export interface PluginIpcConnection {
  id: number
}

export interface PluginIpcReadResult {
  data: string
  eof: boolean
}

export interface PluginIpcTransport {
  connect(name: string): Promise<PluginIpcConnection>
  read(
    id: number,
    options?: { maxBytes?: number; timeoutMs?: number }
  ): Promise<PluginIpcReadResult>
  write(id: number, data: string): Promise<{ bytes: number }>
  close(id: number): Promise<void>
}

interface DiscordResponse {
  cmd?: string
  evt?: string | null
  nonce?: string
  data?: {
    message?: string
  } | null
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return btoa(binary)
}

function base64ToBytes(data: string): Uint8Array {
  if (!data) return new Uint8Array()
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

export function discordPipeNames(platform: string): string[] {
  if (platform.toLowerCase() === 'windows') {
    return Array.from({ length: 10 }, (_, index) => `discord-ipc-${index}`)
  }
  const prefixes = [
    '',
    'app/com.discordapp.Discord/',
    'snap.discord/',
    '.flatpak/dev.vencord.Vesktop/xdg-run/'
  ]
  const names: string[] = []
  for (let index = 0; index < 10; index += 1) {
    for (const prefix of prefixes) names.push(`${prefix}discord-ipc-${index}`)
  }
  return names
}

export class DiscordRpcClient {
  transport: PluginIpcTransport
  connectionId: number
  pid: number
  decoder: DiscordFrameDecoder
  pendingFrames: DiscordFrame[]
  nonce: number
  closed: boolean

  constructor(transport: PluginIpcTransport, connectionId: number, pid: number) {
    this.transport = transport
    this.connectionId = connectionId
    this.pid = pid
    this.decoder = new DiscordFrameDecoder()
    this.pendingFrames = []
    this.nonce = 0
    this.closed = false
  }

  static async connect(
    transport: PluginIpcTransport,
    appId: string,
    pid: number,
    platform: string
  ): Promise<DiscordRpcClient> {
    let lastError: unknown = new Error('未找到正在运行的 Discord 桌面客户端')
    for (const name of discordPipeNames(platform)) {
      let connectionId: number
      try {
        connectionId = (await transport.connect(name)).id
      } catch (error) {
        lastError = error
        continue
      }
      const client = new DiscordRpcClient(transport, connectionId, pid)
      try {
        await client.handshake(appId)
        return client
      } catch (error) {
        lastError = error
        await client.close()
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError))
  }

  async handshake(appId: string): Promise<void> {
    await this.send(OP_HANDSHAKE, { v: 1, client_id: appId })
    for (;;) {
      const frame = await this.receiveFrame()
      if (frame.op !== OP_FRAME) continue
      const response = (frame.data ?? {}) as DiscordResponse
      if (response.evt === 'READY') return
      if (response.evt === 'ERROR') {
        throw new Error(response.data?.message || 'Discord 拒绝了握手')
      }
    }
  }

  async setActivity(activity: DiscordActivity | null): Promise<void> {
    const nonce = String(++this.nonce)
    await this.send(OP_FRAME, {
      cmd: 'SET_ACTIVITY',
      args: { pid: this.pid, activity },
      nonce
    })
    for (;;) {
      const frame = await this.receiveFrame()
      if (frame.op !== OP_FRAME) continue
      const response = (frame.data ?? {}) as DiscordResponse
      if (response.nonce !== nonce) continue
      if (response.evt === 'ERROR') {
        throw new Error(response.data?.message || 'Discord 更新状态失败')
      }
      return
    }
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    try {
      await this.transport.close(this.connectionId)
    } catch {}
  }

  async send(op: number, data: unknown): Promise<void> {
    if (this.closed) throw new Error('Discord 本地连接已关闭')
    const bytes = encodeDiscordFrame(op, data)
    await this.transport.write(this.connectionId, bytesToBase64(bytes))
  }

  async receiveFrame(): Promise<DiscordFrame> {
    for (;;) {
      if (!this.pendingFrames.length) {
        const chunk = await this.transport.read(this.connectionId, {
          maxBytes: READ_CHUNK_BYTES,
          timeoutMs: READ_TIMEOUT_MS
        })
        if (chunk.eof) throw new Error('Discord 已断开本地连接')
        this.pendingFrames.push(...this.decoder.push(base64ToBytes(chunk.data)))
        continue
      }
      const frame = this.pendingFrames.shift()!
      if (frame.op === OP_PING) {
        await this.send(OP_PONG, frame.data)
        continue
      }
      if (frame.op === OP_CLOSE) {
        const response = (frame.data ?? {}) as { message?: string }
        throw new Error(response.message || 'Discord 关闭了本地连接')
      }
      return frame
    }
  }
}
