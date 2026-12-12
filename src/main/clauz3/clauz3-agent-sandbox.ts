// A restricted Claude chat's process runs under a macOS sandbox profile that keeps it out of the
// files and sockets where Orca and the user keep credentials (DESIGN.md P9). Scrubbing the
// environment (clauz3-agent-env) is not enough on its own: any process running as the user can
// read `<userData>/orca-runtime.json`, whose token is the owner's key to Orca's runtime, and can
// connect to the runtime's socket. The agent has no tools that read files or open sockets, so the
// sandbox is the boundary for Claude Code itself and the clauz3 bridge it starts, not the model's.
import { homedir } from 'node:os'
import { realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-lifecycle/app-environment'

export const SANDBOX_EXEC = '/usr/bin/sandbox-exec'

export type AgentSandboxPaths = {
  /** The user's home; credential folders under it are denied. */
  home: string
  /** Orca profiles: this app's user data, and any other Orca profile (installed, dev). */
  orcaUserData: readonly string[]
  /** clauz3's user-wide credential store (`clauz3 credentials`). */
  clauz3Credentials: string
  /** The chat's folder: readable, even inside an Orca profile (a bot's folder is). */
  cwd: string
  /** Claude's own config dir: readable and writable (transcripts, its own sign-in). */
  claudeConfigDir: string
}

/** Credential files and folders a restricted agent never reads, relative to home. */
const HOME_CREDENTIALS = [
  '.ssh',
  '.config/gh',
  '.aws',
  '.kube',
  '.docker/config.json',
  '.netrc',
  '.git-credentials',
  '.config/git/credentials',
  '.npmrc'
]

/** Where Orca relocates its runtime and daemon sockets when the profile path is too long. */
const ORCA_SHORT_SOCKET_DIRS = '^/(private/)?tmp/\\.orca-daemon-'

/** Whether `path` is `folder` or inside it. */
function isWithin(path: string, folder: string): boolean {
  const rel = relative(folder, path)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** The real path, as the sandbox matches it (`/tmp` is `/private/tmp` on macOS). A path that
 *  does not exist yet is matched as given. */
async function real(path: string): Promise<string> {
  return realpath(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      return path
    }
    throw error
  })
}

function quoted(path: string): string {
  return JSON.stringify(path)
}

function regexQuoted(path: string): string {
  return path.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
}

/** The macOS sandbox profile: everything Claude normally does, except Orca's and the user's
 *  credentials. Later rules win, so the chat's own folder and Claude's config dir are allowed
 *  again inside an Orca profile, and nothing else in it is. */
export function agentSandboxProfile(paths: AgentSandboxPaths): string {
  const denied = [
    ...paths.orcaUserData.map((root) => `(subpath ${quoted(root)})`),
    // Every Orca profile in the platform's app-data folder: orca, orca-dev, and so on.
    `(regex ${quoted(`^${regexQuoted(join(paths.home, 'Library', 'Application Support', 'orca'))}`)})`,
    `(literal ${quoted(paths.clauz3Credentials)})`,
    ...HOME_CREDENTIALS.map((entry) => `(subpath ${quoted(join(paths.home, entry))})`)
  ]
  const sockets = [
    ...paths.orcaUserData.map((root) => `(subpath ${quoted(root)})`),
    `(regex ${quoted(ORCA_SHORT_SOCKET_DIRS)})`
  ]
  // A folder that holds anything denied (the home folder, say) is never allowed again as a whole.
  const anchors = [
    ...paths.orcaUserData,
    join(paths.home, 'Library', 'Application Support'),
    paths.clauz3Credentials,
    ...HOME_CREDENTIALS.map((entry) => join(paths.home, entry))
  ]
  const cwdHoldsProfile = anchors.some((anchor) => isWithin(anchor, paths.cwd))
  return [
    '(version 1)',
    '(allow default)',
    `(deny file-read* file-write* ${denied.join(' ')})`,
    // Paths still resolve through a denied folder (stat, realpath, getcwd); contents don't.
    `(allow file-read-metadata ${denied.join(' ')})`,
    `(deny network-outbound ${sockets.map((socket) => `(remote unix-socket ${socket})`).join(' ')})`,
    ...(cwdHoldsProfile ? [] : [`(allow file-read* (subpath ${quoted(paths.cwd)}))`]),
    `(allow file-read* file-write* (subpath ${quoted(paths.claudeConfigDir)}))`
  ].join('\n')
}

/** How a restricted clauz3 session's Claude is spawned: without the host's credentials in its
 *  environment (clauz3-agent-env) and, where Orca has one, under this sandbox profile. */
export type ClaudeRestrictedSpawn = { sandboxProfile: string | null }

/** The process, run under `sandbox-exec` with `profile` when there is one; its pid stays its own. */
export function sandboxedProcess(
  command: string,
  args: readonly string[],
  profile: string | null
): { command: string; args: string[] } {
  return profile
    ? { command: SANDBOX_EXEC, args: ['-p', profile, command, ...args] }
    : { command, args: [...args] }
}

/** This host's sandbox paths for a chat; the user-data roots are this app's and the default. */
export async function agentSandboxPathsFor(input: {
  cwd: string
  claudeConfigDir: string
  env: Readonly<Record<string, string>>
}): Promise<AgentSandboxPaths> {
  const home = input.env.HOME || homedir()
  const userData = hasAppEnvironment() ? [getAppEnvironment().getPath('userData')] : []
  const named = input.env.ORCA_USER_DATA_PATH ? [input.env.ORCA_USER_DATA_PATH] : []
  const clauz3Home =
    input.env.CLAUZ3_HOME ||
    join(input.env.XDG_DATA_HOME || join(home, '.local', 'share'), 'clauz3')
  const [realHome, orcaUserData, realClauz3Home, cwd, claudeConfigDir] = await Promise.all([
    real(home),
    Promise.all([...userData, ...named].map(real)),
    real(clauz3Home),
    real(input.cwd),
    real(resolve(input.cwd, input.claudeConfigDir))
  ])
  return {
    home: realHome,
    orcaUserData: [...new Set(orcaUserData)],
    clauz3Credentials: join(realClauz3Home, 'credentials.json'),
    cwd,
    claudeConfigDir
  }
}
