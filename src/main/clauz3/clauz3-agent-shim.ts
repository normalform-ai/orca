// A restricted terminal worker runs `clauz3 start claude` in a pty: clauz3's service (the trusted
// runner) and the agent it starts share the pty's environment. clauz3 must keep that environment
// for the proved programs, so the agent's own copy is cut down at the last step instead: Orca puts
// a `claude` shim first on the launch's PATH. clauz3 finds Claude there and starts it; the shim
// drops the host's credentials (clauz3-agent-env) and, on macOS, starts the real Claude under the
// same sandbox as a restricted chat (clauz3-agent-sandbox).
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chmod, mkdir, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import {
  AGENT_ENV_ALLOW_PATTERN,
  HOST_CREDENTIAL_ENV_PATTERN,
  KEPT_AGENT_ENV,
  PROVIDER_AGENT_ENV
} from './clauz3-agent-env'
import { SANDBOX_EXEC, agentSandboxPathsFor, agentSandboxProfile } from './clauz3-agent-sandbox'

/** Shim folders older than this belong to launches long gone. */
const STALE_SHIM_MS = 7 * 24 * 60 * 60 * 1000

function shellQuoted(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/**
 * The shim: find the real `claude` on PATH without the shim's own folder, unset every variable the
 * agent may not have (clauz3-agent-env's allow-list, deny-list and provider rule, in `sh`), and exec
 * it (under `sandbox-exec -f <profile>` when there is a profile). Names are read from `env` line by
 * line; a multi-line value can only add a spurious `-u` for a name that is not set, never hide one.
 */
export function restrictedAgentShimScript(profilePath: string | null): string {
  // One awk pass decides every name (forking per variable is slow on a loaded host).
  const kept = KEPT_AGENT_ENV.map((name) => `u == "${name}"`).join(' || ')
  const providers = PROVIDER_AGENT_ENV.map(
    ({ when, prefixes }) => `(ENVIRON["${when}"] != "" && u ~ /^(${prefixes.join('|')})/)`
  ).join(' || ')
  const decide = [
    `{ u = toupper($0) }`,
    `${kept} { next }`,
    `${providers} { next }`,
    `u ~ allow && u !~ deny { next }`,
    `{ printf " -u %s", $0 }`
  ].join('\n')
  const run = profilePath ? `${SANDBOX_EXEC} -f ${shellQuoted(profilePath)} "$real"` : '"$real"'
  return `#!/bin/sh
# Orca: a restricted clauz3 agent starts without the host's credentials${profilePath ? ', under the sandbox' : ''}.
self_dir=$(cd "$(dirname "$0")" && pwd -P)
PATH=$(printf '%s' "$PATH" | /usr/bin/tr ':' '\\n' | /usr/bin/grep -vxF "$self_dir" | /usr/bin/paste -sd: -)
export PATH
real=$(command -v claude) || { echo 'clauz3 restricted agent: claude is not on PATH' >&2; exit 127; }
unset_args=$(/usr/bin/env | /usr/bin/sed -n 's/^\\([A-Za-z_][A-Za-z0-9_]*\\)=.*/\\1/p' | /usr/bin/awk \\
  -v allow=${shellQuoted(AGENT_ENV_ALLOW_PATTERN)} \\
  -v deny=${shellQuoted(HOST_CREDENTIAL_ENV_PATTERN)} ${shellQuoted(decide)})
# shellcheck disable=SC2086
exec /usr/bin/env $unset_args ${run} "$@"
`
}

export type RestrictedAgentShim = {
  /** The shim's folder, to put first on the launch's PATH. */
  dir: string
}

/** Write a launch's shim (and its sandbox profile on macOS) under `<root>/agent-shims/<id>/`. */
export async function prepareRestrictedAgentShim(input: {
  root: string
  cwd: string
  env: Readonly<Record<string, string>>
  platform?: NodeJS.Platform
}): Promise<RestrictedAgentShim> {
  const parent = join(input.root, 'agent-shims')
  await mkdir(parent, { recursive: true, mode: 0o700 })
  await pruneStaleShims(parent)
  const dir = join(parent, randomUUID())
  await mkdir(dir, { mode: 0o700 })
  const real = await realpath(dir)
  const profilePath =
    (input.platform ?? process.platform) === 'darwin' ? join(real, 'profile.sb') : null
  if (profilePath) {
    const claudeConfigDir =
      input.env.CLAUDE_CONFIG_DIR || join(input.env.HOME || homedir(), '.claude')
    const profile = agentSandboxProfile(
      await agentSandboxPathsFor({ cwd: input.cwd, claudeConfigDir, env: input.env })
    )
    await writeFile(profilePath, profile, { mode: 0o600 })
  }
  const shim = join(real, 'claude')
  await writeFile(shim, restrictedAgentShimScript(profilePath), { mode: 0o700 })
  await chmod(shim, 0o700)
  return { dir: real }
}

async function pruneStaleShims(parent: string): Promise<void> {
  const now = Date.now()
  for (const entry of await readdir(parent)) {
    const path = join(parent, entry)
    if (now - (await stat(path)).mtimeMs > STALE_SHIM_MS) {
      await rm(path, { recursive: true, force: true })
    }
  }
}
