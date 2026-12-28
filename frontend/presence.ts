import {
  DISCORD_APPLICATION_ID,
  buildDiscordActivity,
  discordActivityKey,
  type DiscordActivity,
  type DiscordPlayerSnapshot,
  type DiscordPresenceConfig
} from './discord.ts'

const SEEK_THRESHOLD_MS = 2000
const DEFAULT_MIN_UPDATE_MS = 4000
const DEFAULT_KEEPALIVE_MS = 15000
const DEFAULT_RETRY_MS = 30000

export interface DiscordConnection {
  setActivity(activity: DiscordActivity | null): Promise<void>
  close(): Promise<void>
}

export type DiscordConnector = (
  appId: string,
  platform: string,
  pid: number
) => Promise<DiscordConnection>

export type PresenceReporter = (operation: string, cause: unknown) => void

export interface PresenceRuntimeInfo {
  platform: string
  pid: number
}

export interface PresenceTimings {
  minUpdateMs?: number
  keepAliveMs?: number
  retryMs?: number
}

export interface PresenceUpdate {
  config: DiscordPresenceConfig
  player: DiscordPlayerSnapshot | null
  runtime: PresenceRuntimeInfo
  now: number
}

interface ActiveConnection {
  appId: string
  connection: DiscordConnection
}

interface PreviousPlayback {
  fingerprint: string
  status: string
  positionMs: number
  observedAt: number
}

export function normalizePresenceConfig(values: Record<string, unknown>): DiscordPresenceConfig {
  return {
    showWhenPaused: values.showWhenPaused === true
  }
}

function finiteNumber(value: unknown): number {
  const result = Number(value)
  return Number.isFinite(result) ? result : 0
}

function trackFingerprint(player: DiscordPlayerSnapshot | null): string {
  const track = player?.track
  if (!track) return ''
  return JSON.stringify([
    track.key ?? '',
    track.title ?? '',
    track.artist ?? '',
    track.album ?? '',
    finiteNumber(track.durationMs),
    track.cover ?? ''
  ])
}

export class DiscordPresenceEngine {
  connector: DiscordConnector
  report: PresenceReporter
  minUpdateMs: number
  keepAliveMs: number
  retryMs: number
  session: ActiveConnection | null
  lastSentKey: string
  lastSentAt: number
  retryAt: number
  previous: PreviousPlayback | null
  startedAtMs: number | null
  disposed: boolean

  constructor(connector: DiscordConnector, report: PresenceReporter, timings: PresenceTimings = {}) {
    this.connector = connector
    this.report = report
    this.minUpdateMs = timings.minUpdateMs ?? DEFAULT_MIN_UPDATE_MS
    this.keepAliveMs = timings.keepAliveMs ?? DEFAULT_KEEPALIVE_MS
    this.retryMs = timings.retryMs ?? DEFAULT_RETRY_MS
    this.session = null
    this.lastSentKey = ''
    this.lastSentAt = 0
    this.retryAt = 0
    this.previous = null
    this.startedAtMs = null
    this.disposed = false
  }

  async update(input: PresenceUpdate): Promise<void> {
    if (this.disposed) return
    const now = Math.max(0, finiteNumber(input.now))
    const config = input.config
    const appId = DISCORD_APPLICATION_ID

    if (this.session && this.session.appId !== appId) {
      await this.disconnect(true)
      this.resetPlayback()
    }

    const positionMs = Math.max(0, finiteNumber(input.player?.positionMs))
    const status = input.player?.status ?? 'stopped'
    const fingerprint = trackFingerprint(input.player)

    if (!fingerprint) {
      this.startedAtMs = null
      this.previous = null
    } else if (
      !this.previous ||
      this.previous.fingerprint !== fingerprint ||
      this.startedAtMs === null
    ) {
      this.startedAtMs = now - positionMs
    } else {
      const elapsed =
        this.previous.status === 'playing' ? Math.max(0, now - this.previous.observedAt) : 0
      const expected = this.previous.positionMs + elapsed
      const seeked = status === 'playing' && Math.abs(positionMs - expected) > SEEK_THRESHOLD_MS
      const resumed = status === 'playing' && this.previous.status !== 'playing'
      if (seeked || resumed) this.startedAtMs = now - positionMs
      this.previous = { fingerprint, status, positionMs, observedAt: now }
    }
    if (fingerprint && (!this.previous || this.previous.observedAt !== now)) {
      this.previous = { fingerprint, status, positionMs, observedAt: now }
    }

    const activity = buildDiscordActivity(
      input.player,
      config,
      this.startedAtMs ?? now - positionMs,
      now
    )
    if (!activity) {
      await this.clear(now)
      return
    }

    if (!this.session) {
      if (now < this.retryAt) return
      try {
        const connection = await this.connector(appId, input.runtime.platform, input.runtime.pid)
        if (this.disposed) {
          await connection.close()
          return
        }
        this.session = { appId, connection }
        this.lastSentKey = ''
        this.lastSentAt = 0
        this.retryAt = 0
      } catch (cause) {
        this.report('connect', cause)
        this.retryAt = now + this.retryMs
        return
      }
    }

    const key = discordActivityKey(activity)
    if (this.lastSentAt > 0) {
      const sinceLast = now - this.lastSentAt
      if (key === this.lastSentKey && sinceLast < this.keepAliveMs) return
      if (key !== this.lastSentKey && sinceLast < this.minUpdateMs) return
    }

    try {
      await this.session.connection.setActivity(activity)
      this.lastSentKey = key
      this.lastSentAt = now
      this.retryAt = 0
    } catch (cause) {
      this.report('activity', cause)
      await this.disconnect(false)
      this.retryAt = now + this.retryMs
    }
  }

  async clear(now: number): Promise<void> {
    if (!this.session) {
      this.lastSentKey = ''
      this.lastSentAt = 0
      return
    }
    if (this.lastSentKey === '' || this.lastSentKey === 'empty') {
      this.lastSentKey = 'empty'
      return
    }
    if (this.lastSentAt > 0 && now - this.lastSentAt < this.minUpdateMs) return
    try {
      await this.session.connection.setActivity(null)
      this.lastSentKey = 'empty'
      this.lastSentAt = now
    } catch (cause) {
      this.report('clear', cause)
      await this.disconnect(false)
    }
  }

  async disconnect(clearActivity: boolean): Promise<void> {
    const active = this.session
    if (!active) return
    this.session = null
    if (clearActivity && this.lastSentKey && this.lastSentKey !== 'empty') {
      try {
        await active.connection.setActivity(null)
      } catch (cause) {
        this.report('clear', cause)
      }
    }
    try {
      await active.connection.close()
    } catch (cause) {
      this.report('close', cause)
    }
    this.lastSentKey = ''
    this.lastSentAt = 0
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    await this.disconnect(true)
    this.resetPlayback()
  }

  resetPlayback(): void {
    this.previous = null
    this.startedAtMs = null
  }
}
