// A restricted clauz3 session for an agent Orca drives itself (a native chat), from
// `clauz3 start claude --embedded` (normalform-ai/clauz3#72). clauz3 starts the session's approval
// service and hands main, over a pipe main owns, the approver key plus the bridge and Claude
// options; it starts no agent and serves until main closes its stdin.
import type { ChildProcess } from 'node:child_process'
import { spawnProcess } from '@orca/process-host'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { parseHandedKey, type Clauz3HandedKey } from './clauz3-key-pipe'

/** The descriptor the host gives clauz3 for the hand-off: the child's fd 3. */
const KEY_FD = 3
const MAX_LINE_BYTES = 256 * 1024
const DEFAULT_TIMEOUT_MS = 60_000
const BRIDGE_TOOLS = ['run', 'tools', 'libraries', 'status', 'list_skills', 'read_skill']

/** What clauz3 hands an embedding host besides the key (see clauz3's `embedded_session`). */
export type Clauz3EmbeddedSpec = {
  sessionId: string
  mcpServerName: 'clauz3'
  mcpServer: { command: string; args: string[]; env: Record<string, string> }
  allowedTools: string[]
  settings: Record<string, unknown>
  /** Claude CLI flags the terminal launch also passes (`--restricted`, `--no-chrome`, …). */
  cliFlags: string[]
  /** Environment for the Claude process (`ENABLE_CLAUDEAI_MCP_SERVERS=false`). */
  agentEnv: Record<string, string>
  /** Inherited variables to remove from the agent's environment first (stale clauz3 credentials). */
  envUnset: { prefixes: string[]; names: string[] }
  /** The oldest Claude Code the restriction set was verified with. */
  minClaudeVersion: string
  instructions: string
}

export type Clauz3EmbeddedSession = Clauz3HandedKey & {
  spec: Clauz3EmbeddedSpec
  /** Closes clauz3's stdin, which stops its approval service; idempotent. */
  stop: () => void
  /** Resolves when the clauz3 process has exited. */
  exited: Promise<void>
}

export type Clauz3EmbeddedStart = {
  /** The clauz3 executable (the `clauz3Command` setting, or `clauz3` on PATH). */
  command: string
  /** The session's folder: clauz3 discovers its installed libraries (`.clauz3/`) here. */
  cwd: string
  env: Record<string, string>
  /** Main-written approval policy; clauz3 refuses to start if it is missing or invalid. */
  policyPath: string
  timeoutMs?: number
}

/** The clauz3 argv for an embedded start. */
export function clauz3EmbeddedArgs(policyPath: string): string[] {
  return [
    'start',
    'claude',
    '--embedded',
    '--no-browser',
    '--approver-key-fd',
    String(KEY_FD),
    '--policy',
    policyPath
  ]
}

/**
 * Start an embedded clauz3 session. Rejects (and stops clauz3) unless a well-formed line arrives:
 * a loopback origin and key, and a spec whose MCP server carries no decision credentials and
 * whose tools are exactly the bridge's. Nothing the agent can reach ever sees the key.
 */
export async function startClauz3EmbeddedSession(
  start: Clauz3EmbeddedStart,
  spawnChild: typeof spawnProcess = spawnProcess
): Promise<Clauz3EmbeddedSession> {
  const child = spawnChild({
    program: start.command,
    args: clauz3EmbeddedArgs(start.policyPath),
    cwd: start.cwd,
    env: start.env,
    // stdin: closing it stops the session. fd 3: the hand-off pipe, read by main only.
    stdio: ['pipe', 'ignore', 'pipe', 'pipe']
  })
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  const stop = (): void => {
    child.stdin?.end()
  }
  try {
    const line = await readHandOffLine(child, start.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    const parsed = parseEmbeddedLine(line)
    if (!parsed) {
      throw new Error('clauz3 handed over a malformed embedded session')
    }
    return { ...parsed, stop, exited }
  } catch (error) {
    stop()
    child.kill()
    throw error
  }
}

function readHandOffLine(child: ChildProcess, timeoutMs: number): Promise<string> {
  const pipe = child.stdio[KEY_FD]
  const stderr: Buffer[] = []
  child.stderr?.on('data', (chunk: Buffer) => {
    // Kept only to explain a failed start; clauz3 prints no secret there.
    if (stderr.reduce((size, part) => size + part.length, 0) < 8_192) {
      stderr.push(chunk)
    }
  })
  return new Promise<string>((resolve, reject) => {
    if (!pipe || !('on' in pipe)) {
      reject(new Error('could not open the clauz3 hand-off pipe'))
      return
    }
    let buffered = ''
    const fail = (message: string): void => {
      const detail = Buffer.concat(stderr).toString('utf8').trim().split('\n').slice(-3).join(' ')
      reject(new Error(detail ? `${message}: ${detail}` : message))
    }
    const timer = setTimeout(() => fail('clauz3 did not start the session in time'), timeoutMs)
    timer.unref?.()
    pipe.on('data', (chunk: Buffer) => {
      buffered += chunk.toString('utf8')
      if (buffered.length > MAX_LINE_BYTES) {
        clearTimeout(timer)
        fail('clauz3 handed over an oversized line')
      }
    })
    pipe.on('end', () => {
      clearTimeout(timer)
      const newline = buffered.indexOf('\n')
      if (newline === -1) {
        fail('clauz3 exited before handing over the session')
        return
      }
      resolve(buffered.slice(0, newline))
    })
    child.once('error', (error) => {
      clearTimeout(timer)
      fail(`could not run clauz3 (${error.message})`)
    })
  })
}

const BRIDGE_ALLOWED_TOOLS = BRIDGE_TOOLS.map((name) => `mcp__clauz3__${name}`)

/** Exactly a restricted session: no built-in tools or setting sources, only the bridge's tools. */
const EmbeddedLine = lazyZodSchema(() =>
  z.object({
    session_id: z.string().min(1),
    mcp_server_name: z.literal('clauz3'),
    mcp_server: z.object({
      command: z.string().min(1),
      args: z.array(z.string()),
      env: z.record(z.string(), z.string())
    }),
    allowed_tools: z
      .array(z.string())
      .refine(
        (tools) => [...tools].sort().join() === [...BRIDGE_ALLOWED_TOOLS].sort().join(),
        'only the bridge tools'
      ),
    tools: z.array(z.string()).length(0),
    setting_sources: z.array(z.string()).length(0),
    settings: z.looseObject({ disableAllHooks: z.literal(true) }),
    permission_mode: z.literal('dontAsk'),
    cli_flags: z
      .array(z.string().regex(/^--[a-z][a-z-]*$/))
      .refine((flags) => flags.includes('--restricted'), 'a restricted session'),
    agent_env: z.record(z.string(), z.string()),
    env_unset: z.object({ prefixes: z.array(z.string()), names: z.array(z.string()) }),
    min_claude_version: z.string().regex(/^\d+\.\d+\.\d+$/),
    instructions: z.string()
  })
)

/**
 * The key and spec from clauz3's hand-off line, or null unless it is exactly a restricted
 * session whose MCP server environment holds no decision token, signing key or approver key.
 */
export function parseEmbeddedLine(
  line: string
): (Clauz3HandedKey & { spec: Clauz3EmbeddedSpec }) | null {
  const key = parseHandedKey(line)
  // parseHandedKey proved the line is JSON.
  const parsed = key ? EmbeddedLine.safeParse(JSON.parse(line)) : null
  if (!key || !parsed?.success) {
    return null
  }
  const record = parsed.data
  const env = record.mcp_server.env
  // The bridge is the agent's: it may submit requests, never decide them.
  if (
    Object.keys(env).some((name) => /DECISION|SIGNING/.test(name)) ||
    Object.values(env).includes(key.key)
  ) {
    return null
  }
  return {
    ...key,
    spec: {
      sessionId: record.session_id,
      mcpServerName: 'clauz3',
      mcpServer: record.mcp_server,
      allowedTools: record.allowed_tools,
      settings: record.settings,
      cliFlags: record.cli_flags,
      agentEnv: record.agent_env,
      envUnset: record.env_unset,
      minClaudeVersion: record.min_claude_version,
      instructions: record.instructions
    }
  }
}
