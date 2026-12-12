// Runs a restricted Claude chat: one embedded clauz3 session per launch, its approval service
// registered with the panel broker against the chat's pane, and the SDK options restricted to it.
import { join } from 'node:path'
import { chatPaneKey } from '../../shared/agent-session/view/chat-pane-address'
import { CLAUZ3_WORKER_POLICY } from '../../shared/agent-launch/restricted/clauz3-restricted-launch'
import type { ClaudeSessionRestrictor } from './clauz3-claude-restricted-part'
import type { Clauz3SessionRegistration } from './clauz3-approval-broker'
import { registerClauz3Session } from './clauz3-approvals'
import { restrictClaudeOptions } from './clauz3-claude-restriction'
import { startClauz3BridgeProxy } from './clauz3-bridge-proxy'
import { Clauz3ApprovalServiceClient } from './clauz3-approval-service-client'
import type { Clauz3Asker } from '../../shared/clauz3/clauz3-asker'
import { sealStructuredSessionChild } from '../runtime/agent-session/environment/structured-session-child-env'
import { ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  startClauz3EmbeddedSession,
  type Clauz3EmbeddedSession,
  type Clauz3EmbeddedSpec,
  type Clauz3EmbeddedStart
} from './clauz3-embedded-session'

export type Clauz3ClaudeSessionDeps = {
  /** The `clauz3Command` setting (a pinned clauz3 build); absent: `clauz3` on PATH. */
  clauz3Command: () => string | undefined
  start?: (start: Clauz3EmbeddedStart) => Promise<Clauz3EmbeddedSession>
  register?: (registration: Clauz3SessionRegistration) => void
  startBridge?: typeof startClauz3BridgeProxy
  /** The chat's Orca identity and CLI routing, as the seal gives a native chat's child. */
  sessionIdentity?: (sessionId: string, env: Record<string, string>) => Record<string, string>
  /** Who asked for a bot chat's running turn (clauz3-turn-asker); absent, a bot's runs refuse. */
  botTurnAsker?: (sessionId: string) => Promise<Clauz3Asker | null>
  /** The approval service's client; a test's stand-in records what it was told. */
  serviceClient?: (
    origin: string,
    decisionToken: string
  ) => Pick<Clauz3ApprovalServiceClient, 'setAsker'>
}

/** Who asked for the work a restricted chat's run submits: the owner, in their own chat; a bot's
 *  chat reads its running turn. */
function turnAsker(
  deps: Clauz3ClaudeSessionDeps,
  sessionId: string,
  botId: string | null
): Promise<Clauz3Asker | null> {
  if (!botId) {
    return Promise.resolve({ kind: 'owner' })
  }
  if (!deps.botTurnAsker) {
    return Promise.reject(new Error('Orca cannot read whom this bot turn acts for'))
  }
  return deps.botTurnAsker(sessionId)
}

/** What the seal names a chat's child (`ORCA_AGENT_SESSION_ID`, the CLI), without its spawn token:
 *  the bridge acts for the chat, but it is not the chat's provider process. */
function sealedIdentity(sessionId: string, env: Record<string, string>): Record<string, string> {
  const { [ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV]: _token, ...sealed } = sealStructuredSessionChild({
    sessionId,
    spawnToken: '',
    env,
    inheritedEnvToDelete: []
  }).env
  return sealed
}

/** The agent's environment without the variables clauz3 scrubs from its own launches. */
export function withoutUnsetEnv(
  env: Record<string, string>,
  unset: Clauz3EmbeddedSpec['envUnset']
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([name]) =>
        !unset.names.includes(name) && !unset.prefixes.some((prefix) => name.startsWith(prefix))
    )
  )
}

/** Each chat's running embedded session and bridge; a chat's next launch replaces its last one. */
const running = new Map<string, { stop: () => void }>()

export function clauz3ClaudeSessionRestrictor(
  deps: Clauz3ClaudeSessionDeps
): ClaudeSessionRestrictor {
  const start = deps.start ?? startClauz3EmbeddedSession
  const register = deps.register ?? registerClauz3Session
  const startBridge = deps.startBridge ?? startClauz3BridgeProxy
  const identity = deps.sessionIdentity ?? sealedIdentity
  const serviceClient =
    deps.serviceClient ??
    ((origin: string, token: string) => new Clauz3ApprovalServiceClient(origin, token))
  return async ({ restriction, sessionId, workspaceId, cwd, env, options }) => {
    running.get(sessionId)?.stop()
    running.delete(sessionId)
    const session = await start({
      command: deps.clauz3Command() || 'clauz3',
      cwd,
      env,
      // A chat in a worktree uses the worker policy its agents/orca library ships; clauz3
      // refuses to start without it, so a folder without the library fails closed.
      policyPath: restriction.policyPath ?? join(cwd, CLAUZ3_WORKER_POLICY)
    })
    // C3: before each run, Orca tells the service who asked for this turn's work with the approver
    // key; the request the run submits carries it to the card, the policy and the receipt. The
    // asker is service-wide, so when the chat's last run in flight returns Orca clears it: a
    // submission that arrives later is unattested, never stamped with whoever asks next.
    const service = serviceClient(session.origin, session.key)
    let inFlight = 0
    const aroundRun = async <T>(run: () => Promise<T>): Promise<T> => {
      await service.setAsker(await turnAsker(deps, sessionId, restriction.botId))
      inFlight += 1
      try {
        return await run()
      } finally {
        inFlight -= 1
        if (inFlight === 0) {
          await service.setAsker(null)
        }
      }
    }
    // The bridge runs the approved programs' effects: Orca starts it with the trusted environment
    // and the chat's identity, outside the agent's process tree (clauz3-bridge-proxy).
    const bridge = await startBridge({
      aroundRun,
      name: session.spec.mcpServerName,
      command: session.spec.mcpServer.command,
      args: session.spec.mcpServer.args,
      cwd,
      env: {
        ...identity(sessionId, env),
        // A bot's Slack effects act as its own Slack app through `orca slack`; its token stays in
        // Orca (clauz3-tools-slack's orca backend).
        ...(restriction.botId ? { CLAUZ3_SLACK_BACKEND: 'orca' } : {}),
        ...session.spec.mcpServer.env
      }
    }).catch((error: unknown) => {
      session.stop()
      throw error
    })
    const entry = {
      stop: () => {
        bridge.stop()
        session.stop()
      }
    }
    running.set(sessionId, entry)
    void session.exited.then(() => {
      bridge.stop()
      if (running.get(sessionId) === entry) {
        running.delete(sessionId)
      }
    })
    register({
      origin: session.origin,
      decisionToken: session.key,
      worktreeId: workspaceId,
      paneKey: chatPaneKey(sessionId),
      agent: 'claude',
      // A request no run of this chat still waits on would run nothing: its card shows expired.
      awaitingRun: () => inFlight > 0
    })
    console.log(
      `[clauz3] restricted chat ${sessionId}${restriction.botId ? ` (bot ${restriction.botId})` : ''}: clauz3 session ${session.spec.sessionId}`
    )
    return {
      options: restrictClaudeOptions(options, session.spec, bridge.server),
      env: { ...withoutUnsetEnv(env, session.spec.envUnset), ...session.spec.agentEnv }
    }
  }
}

/** Stop every embedded session (app quit). Each also stops when Orca exits and its stdin closes. */
export function stopClauz3ClaudeSessions(): void {
  for (const session of running.values()) {
    session.stop()
  }
  running.clear()
}
