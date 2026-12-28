import { reportCaughtError, type PluginClient } from '@nonsplayer/plugin-sdk'
import { startDiscordPresence } from './runtime.ts'

export async function activate(client: PluginClient): Promise<() => void> {
  return startDiscordPresence(client, (operation, cause) =>
    reportCaughtError(operation, cause)
  )
}
