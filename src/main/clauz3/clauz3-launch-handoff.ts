import { isTerminalLeafId, makePaneKey } from '../../shared/workspace-layout/stable-pane-id'
import { quoteStartupArg } from '../../shared/agent-launch/startup/tui-agent-startup-shell'
import type { Clauz3SessionRegistration } from './clauz3-approval-broker'
import { openClauz3KeyPipe } from './clauz3-key-pipe'

/** The descriptor number the launch command gives clauz3 for its key handoff. */
const KEY_FD = 3

export type Clauz3LaunchHandoff = {
  /** Arguments for `clauz3 start claude`, placed before the agent's own. */
  startArgs: string[]
  /** Shell redirection appended to the launch line: opens the key pipe as fd 3 for clauz3 only. */
  redirect: string
  /** Resolves once main has read the key from the pipe; rejects if it never arrives. */
  registration: Promise<Clauz3SessionRegistration>
}

type LaunchIdentity = {
  worktreeId?: string
  tabId?: string
  leafId?: string
  env?: Record<string, string>
}

/**
 * Hand-off through clauz3's `--approver-key-fd` (normalform-ai/clauz3#62). clauz3 generates the
 * key, picks its own port, and writes `{origin, key, login_url}` to fd 3 once its service is
 * ready; it prints neither, keeps no link file, and closes fd 3 before the agent starts. Main owns
 * the pipe behind fd 3, so the key never appears in env, argv, the pty or on disk.
 */
export async function prepareClauz3LaunchHandoff(
  launch: LaunchIdentity,
  agent: string
): Promise<Clauz3LaunchHandoff> {
  const pipe = await openClauz3KeyPipe()
  return {
    startArgs: ['--no-browser', '--approver-key-fd', String(KEY_FD)],
    redirect: `${KEY_FD}>${quoteStartupArg(pipe.path, 'posix')}`,
    registration: pipe.received.then(({ origin, key }) => ({
      origin,
      decisionToken: key,
      worktreeId: launch.worktreeId ?? null,
      paneKey: launchPaneKey(launch),
      agent
    }))
  }
}

function launchPaneKey(launch: LaunchIdentity): string | null {
  if (
    launch.tabId &&
    !launch.tabId.includes(':') &&
    launch.leafId &&
    isTerminalLeafId(launch.leafId)
  ) {
    return makePaneKey(launch.tabId, launch.leafId)
  }
  return launch.env?.ORCA_PANE_KEY?.trim() || null
}
