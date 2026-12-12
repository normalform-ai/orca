import {
  clauz3StructuredLaunchRefusal,
  type AgentSessionModeSettings
} from '../../shared/agent-launch/restricted/clauz3-restricted-launch'
import type { NativeChatDefaultSettings } from '../../shared/agent-launch/choices/structured-native-chat-launch-route'

export type SessionModeSettingsSource = {
  requireStore?: () => { getSettings(): AgentSessionModeSettings | null }
}

/** Why `agent` can't open as a chat on this host because it is clauz3-restricted, or null. */
export function clauz3LaunchModeDetail(
  runtime: SessionModeSettingsSource,
  agent: string | undefined
): string | null {
  // Read as the launch preference is: an unreadable store (logged) knows no restriction here; the
  // spawn-time gate still refuses a restricted agent's chat.
  const settings = runtime.requireStore
    ? hostLaunchModeSettings({ requireStore: runtime.requireStore })
    : null
  return agent && clauz3StructuredLaunchRefusal(settings, agent)
    ? 'it runs as a restricted clauz3 session, and Orca can restrict only Claude chats, so it starts as a terminal agent'
    : null
}

/** A paired client's chat default replaces the host's, but never the host's session modes: a
 *  clauz3-restricted agent must not be routed to a structured session. */
export function callerChatDefaultSettings(
  host: AgentSessionModeSettings | null,
  caller: { agent?: string; nativeChatDefault: boolean }
): NativeChatDefaultSettings {
  const agentSessionModes = host?.agentSessionModes
  return {
    ...(agentSessionModes ? { agentSessionModes } : {}),
    ...(caller.agent === undefined
      ? {}
      : { nativeChatProviders: { [caller.agent]: caller.nativeChatDefault } })
  }
}

/** The host's launch settings, or null when the store can't be read (logged, as before). */
export function hostLaunchModeSettings<S>(runtime: {
  requireStore(): { getSettings(): S | null }
}): S | null {
  try {
    return runtime.requireStore().getSettings()
  } catch (error) {
    console.warn('[agent-launch] could not resolve chat preference', error)
    return null
  }
}
