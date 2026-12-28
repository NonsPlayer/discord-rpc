export const OP_HANDSHAKE = 0
export const OP_FRAME = 1
export const OP_CLOSE = 2
export const OP_PING = 3
export const OP_PONG = 4

export const MAX_FRAME_BYTES = 1024 * 1024
export const MAX_DISCORD_TEXT_LENGTH = 128
export const LISTENING_ACTIVITY_TYPE = 2
export const DISCORD_APPLICATION_ID = '1586978960212893749'

const protocolEncoder = new TextEncoder()
const protocolDecoder = new TextDecoder()

export interface DiscordFrame {
  op: number
  data: unknown
}

export interface DiscordActivity {
  type: number
  details?: string
  state?: string
  assets?: {
    large_image?: string
    large_text?: string
  }
  timestamps?: {
    start?: number
    end?: number
  }
}

export interface DiscordPresenceConfig {
  showWhenPaused: boolean
}

export interface DiscordTrack {
  key?: string
  title: string
  artist: string
  album: string
  durationMs: number
  cover: string
}

export interface DiscordPlayerSnapshot {
  status: string
  positionMs: number
  durationMs: number
  track: DiscordTrack | null
}

export function encodeDiscordFrame(op: number, data: unknown): Uint8Array {
  const body = protocolEncoder.encode(JSON.stringify(data))
  const frame = new Uint8Array(8 + body.length)
  const view = new DataView(frame.buffer)
  view.setUint32(0, op, true)
  view.setUint32(4, body.length, true)
  frame.set(body, 8)
  return frame
}

export class DiscordFrameDecoder {
  buffer: Uint8Array = new Uint8Array()

  push(chunk: Uint8Array): DiscordFrame[] {
    if (!chunk.length) return []
    const combined = new Uint8Array(this.buffer.length + chunk.length)
    combined.set(this.buffer)
    combined.set(chunk, this.buffer.length)

    const frames: DiscordFrame[] = []
    let offset = 0
    while (combined.length - offset >= 8) {
      const view = new DataView(combined.buffer, combined.byteOffset + offset, combined.byteLength - offset)
      const op = view.getUint32(0, true)
      const length = view.getUint32(4, true)
      if (length > MAX_FRAME_BYTES) {
        throw new Error(`Discord 数据帧过大：${length} 字节`)
      }
      const end = offset + 8 + length
      if (end > combined.length) break
      const text = protocolDecoder.decode(combined.subarray(offset + 8, end))
      let data: unknown
      try {
        data = text ? JSON.parse(text) : null
      } catch {
        throw new Error('Discord 返回了无效的 JSON 数据帧')
      }
      frames.push({ op, data })
      offset = end
    }

    this.buffer = offset ? combined.slice(offset) : combined
    return frames
  }
}

export function normalizeDiscordApplicationId(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return /^\d{15,21}$/.test(trimmed) ? trimmed : ''
}

function isPrivateIpv4(host: string): boolean {
  const parts = host.split('.')
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part))) return false
  const octets = parts.map(Number)
  if (octets.some((part) => part > 255)) return false
  const [first, second] = octets
  return (
    first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168)
  )
}

function isLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  if (!host || host === 'localhost' || host.endsWith('.localhost')) return true
  if (isPrivateIpv4(host)) return true
  const ipv6 = host.replace(/^\[|\]$/g, '')
  return (
    ipv6 === '::1' ||
    ipv6 === '0:0:0:0:0:0:0:1' ||
    /^f[cd][0-9a-f]{0,2}:/i.test(ipv6) ||
    /^fe[89ab][0-9a-f]?:/i.test(ipv6)
  )
}

export function normalizeDiscordImageUrl(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 2048) return ''
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return ''
  }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return ''
  if (isLocalHostname(url.hostname)) return ''
  return url.toString()
}

export function discordText(value: unknown, maxLength = MAX_DISCORD_TEXT_LENGTH): string | undefined {
  if (typeof value !== 'string') return undefined
  const normalized = value.replace(/\s+/g, ' ').trim()
  if (!normalized) return undefined
  const characters = Array.from(normalized)
  const limited =
    characters.length > maxLength
      ? [...characters.slice(0, Math.max(1, maxLength - 1)), '…'].join('')
      : characters.join('')
  return Array.from(limited).length === 1 ? `${limited}·` : limited
}

function finiteNumber(value: unknown): number {
  const result = Number(value)
  return Number.isFinite(result) ? result : 0
}

function nonNegative(value: unknown): number {
  return Math.max(0, finiteNumber(value))
}

function statusLabel(status: string): string {
  switch (status) {
    case 'paused':
      return '已暂停'
    case 'buffering':
      return '缓冲中'
    case 'loading':
      return '正在加载'
    case 'error':
      return '无法播放'
    case 'stopped':
      return '已停止'
    default:
      return '已暂停'
  }
}

export function buildDiscordActivity(
  player: DiscordPlayerSnapshot | null | undefined,
  config: DiscordPresenceConfig,
  startedAtMs: number,
  nowMs: number
): DiscordActivity | null {
  const track = player?.track
  if (!player || !track) return null
  const playing = player.status === 'playing'
  if (!playing && (player.status === 'stopped' || player.status === 'error')) return null
  if (!playing && !config.showWhenPaused) return null

  const title = discordText(track.title)
  if (!title) return null

  const artist = typeof track.artist === 'string' ? track.artist.replace(/\s+/g, ' ').trim() : ''
  const rawState = playing
    ? artist
    : [statusLabel(player.status), artist].filter(Boolean).join(' · ')
  const state = discordText(rawState)
  const activity: DiscordActivity = {
    type: LISTENING_ACTIVITY_TYPE,
    details: title
  }
  if (state) activity.state = state

  const cover = normalizeDiscordImageUrl(track.cover)
  if (cover) {
    activity.assets = {
      large_image: cover,
      large_text: discordText(track.album) ?? title
    }
  }

  if (playing && Number.isFinite(startedAtMs)) {
    const now = Math.max(0, finiteNumber(nowMs))
    const started = Math.max(0, Math.min(finiteNumber(startedAtMs), now))
    const start = Math.floor(started / 1000)
    const timestamps: NonNullable<DiscordActivity['timestamps']> = { start }
    const duration = nonNegative(track.durationMs) || nonNegative(player.durationMs)
    if (duration > 0) {
      const endAt = started + duration
      const end = Math.floor(endAt / 1000)
      if (endAt > now && end > start) timestamps.end = end
    }
    activity.timestamps = timestamps
  }

  return activity
}

export function discordActivityKey(activity: DiscordActivity | null): string {
  if (!activity) return 'empty'
  return JSON.stringify({
    type: activity.type,
    details: activity.details ?? null,
    state: activity.state ?? null,
    largeImage: activity.assets?.large_image ?? null,
    largeText: activity.assets?.large_text ?? null,
    start: activity.timestamps?.start ?? null,
    end: activity.timestamps?.end ?? null
  })
}
