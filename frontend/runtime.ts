import type { PluginClient } from '@nonsplayer/plugin-sdk'
import type { DiscordPresenceConfig } from './discord.ts'
import { DiscordRpcClient, type PluginIpcTransport } from './ipc-client.ts'
import {
  DiscordPresenceEngine,
  normalizePresenceConfig,
  type PresenceRuntimeInfo
} from './presence.ts'

const PLAYER_POLL_MS = 1000
const CONFIG_POLL_MS = 5000
const ERROR_REPORT_INTERVAL_MS = 30000

interface HostConfigSnapshot {
  values: Record<string, unknown>
  revision: number
}

type HostPlayerSnapshot = Parameters<typeof DiscordPresenceEngine.prototype.update>[0]['player']

function hostIpcTransport(client: PluginClient): PluginIpcTransport {
  return {
    connect: (name) => client.call('ipc.connect', { name }),
    read: (id, options) => client.call('ipc.read', { id, ...options }),
    write: (id, data) => client.call('ipc.write', { id, data }),
    close: (id) => client.call('ipc.close', { id })
  }
}

function throttleReporter(
  report: (operation: string, cause: unknown) => void
): (operation: string, cause: unknown) => void {
  const seen = new Map<string, { message: string; at: number }>()
  return (operation, cause) => {
    const message = cause instanceof Error ? cause.message : String(cause)
    const now = Date.now()
    const previous = seen.get(operation)
    if (previous?.message === message && now - previous.at < ERROR_REPORT_INTERVAL_MS) return
    seen.set(operation, { message, at: now })
    report(operation, cause)
  }
}

export async function startDiscordPresence(
  client: PluginClient,
  onError: (operation: string, cause: unknown) => void
): Promise<() => void> {
  const report = throttleReporter((operation, cause) =>
    onError(`discord-rpc.${operation}`, cause)
  )
  const transport = hostIpcTransport(client)
  const engine = new DiscordPresenceEngine(
    (appId, platform, pid) => DiscordRpcClient.connect(transport, appId, pid, platform),
    report
  )

  let disposed = false
  let busy = false
  let timer: ReturnType<typeof setInterval> | undefined
  let config: DiscordPresenceConfig = { showWhenPaused: false }
  let configReadAt = 0
  let runtimeInfo: PresenceRuntimeInfo | undefined

  async function loadConfig(now: number): Promise<void> {
    if (now - configReadAt < CONFIG_POLL_MS) return
    const snapshot = await client.call<HostConfigSnapshot>('config.get', {})
    configReadAt = now
    config = normalizePresenceConfig(snapshot.values)
  }

  async function tick(): Promise<void> {
    if (disposed || busy) return
    busy = true
    try {
      const startedAt = Date.now()
      await loadConfig(startedAt)
      if (!runtimeInfo) {
        runtimeInfo = await client.call<PresenceRuntimeInfo>('runtime.info', {})
      }
      const player = await client.call<HostPlayerSnapshot>('player.read', {})
      if (disposed) return
      await engine.update({
        config,
        player,
        runtime: runtimeInfo,
        now: Date.now()
      })
    } catch (cause) {
      report('runtime', cause)
    } finally {
      busy = false
    }
  }

  await tick()
  if (!disposed) {
    timer = setInterval(() => {
      void tick()
    }, PLAYER_POLL_MS)
  }

  return () => {
    if (disposed) return
    disposed = true
    if (timer !== undefined) clearInterval(timer)
    void engine.dispose().catch((cause) => report('dispose', cause))
  }
}
