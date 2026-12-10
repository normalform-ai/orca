// clauz3 runs an approved program's effects in the worker its MCP bridge starts. Started by Claude
// (a stdio MCP server), the bridge and its workers would be the agent's own children: inside its
// sandbox and holding only its scrubbed environment, so an effect could neither reach Orca nor
// see the credentials it needs. Orca therefore starts the bridge itself, beside the agent, with
// the trusted environment, and hands Claude an in-process (SDK) MCP server of the same name that
// forwards the bridge's six tools. The agent can call those tools and nothing else; it never
// holds the bridge's environment, and the bridge's submission token leaves Claude's argv.
import type { ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk'
import { spawnProcess } from '@orca/process-host'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { loadClaudeAgentSdk } from '../claude/claude-agent-sdk-loader'

/** The bridge's tools; a bridge offering anything else is refused. */
const BRIDGE_TOOL_NAMES = [
  'run',
  'status',
  'tools',
  'libraries',
  'list_skills',
  'read_skill'
] as const

type BridgeTool = (typeof BRIDGE_TOOL_NAMES)[number]

function isBridgeTool(name: string): name is BridgeTool {
  return BRIDGE_TOOL_NAMES.some((tool) => tool === name)
}

/** Each bridge tool's arguments, built when the proxy offers the tool. */
function bridgeToolArgs(name: BridgeTool): z.ZodRawShape {
  switch (name) {
    case 'run':
      return { source: z.string() }
    case 'tools':
      return { query: z.string().optional(), view: z.enum(['api', 'source']).optional() }
    case 'libraries':
      return { query: z.string().optional() }
    case 'read_skill':
      return { id: z.string() }
    case 'status':
    case 'list_skills':
      return {}
  }
}

const JsonRpcResponseSchema = lazyZodSchema(() =>
  z.object({
    id: z.number().optional(),
    result: z.unknown().optional(),
    error: z.object({ message: z.string().optional() }).optional()
  })
)
const CallToolResultSchema = lazyZodSchema(() =>
  z.object({
    content: z.array(z.object({ type: z.literal('text'), text: z.string() })),
    isError: z.boolean().optional()
  })
)
const InitializeResultSchema = lazyZodSchema(() =>
  z.object({ instructions: z.string().optional() }).optional()
)
const ToolsListResultSchema = lazyZodSchema(() =>
  z
    .object({ tools: z.array(z.object({ name: z.string(), description: z.string().optional() })) })
    .optional()
)

type JsonRpcResponse = z.infer<typeof JsonRpcResponseSchema>
type CallToolResult = z.infer<typeof CallToolResultSchema>

const INITIALIZE_TIMEOUT_MS = 180_000

/** A minimal MCP client over the bridge's stdio: newline-delimited JSON-RPC. */
class BridgeClient {
  readonly #child: ChildProcess
  readonly #pending = new Map<number, (response: JsonRpcResponse) => void>()
  #nextId = 1

  constructor(child: ChildProcess) {
    this.#child = child
    createInterface({ input: child.stdout! }).on('line', (line) => {
      const message = parseJson(line)
      if (message && typeof message.id === 'number') {
        this.#pending.get(message.id)?.(message)
        this.#pending.delete(message.id)
      }
    })
    child.once('exit', () => {
      for (const resolve of this.#pending.values()) {
        resolve({ error: { message: 'the clauz3 bridge exited' } })
      }
      this.#pending.clear()
    })
  }

  request(method: string, params: Record<string, unknown>): Promise<JsonRpcResponse> {
    const id = this.#nextId++
    return new Promise((resolve) => {
      this.#pending.set(id, resolve)
      this.#child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }

  notify(method: string): void {
    this.#child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`)
  }
}

function parseJson(line: string): JsonRpcResponse | null {
  try {
    const parsed = JsonRpcResponseSchema.safeParse(JSON.parse(line))
    return parsed.success ? parsed.data : null
  } catch {
    // The bridge writes only JSON-RPC to stdout; anything else is not a reply to us.
    return null
  }
}

function asToolResult(response: JsonRpcResponse): CallToolResult {
  if (response.error) {
    return {
      content: [{ type: 'text', text: response.error.message ?? 'clauz3 bridge error' }],
      isError: true
    }
  }
  // The bridge's CallToolResult passes through unchanged; anything else is the bridge's error.
  const result = CallToolResultSchema.safeParse(response.result)
  return result.success
    ? result.data
    : { content: [{ type: 'text', text: 'clauz3 bridge sent a malformed result' }], isError: true }
}

function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} timed out`)), ms)
    })
  ]).finally(() => clearTimeout(timer))
}

/** The bridge Orca started, reachable only through its six tools. */
export type Clauz3Bridge = {
  tools: { name: BridgeTool; description: string }[]
  instructions: string | undefined
  call: (name: BridgeTool, args: Record<string, unknown>) => Promise<CallToolResult>
  stop: () => void
}

/** Start the bridge with the trusted environment and check it offers exactly its six tools. */
export async function connectClauz3Bridge(input: {
  command: string
  args: readonly string[]
  cwd: string
  env: Record<string, string>
}): Promise<Clauz3Bridge> {
  const child = spawnProcess({
    program: input.command,
    args: input.args,
    cwd: input.cwd,
    env: input.env,
    stdio: ['pipe', 'pipe', 'inherit'],
    timeoutMs: null
  })
  const stop = (): void => {
    child.kill()
  }
  const client = new BridgeClient(child)
  try {
    const initialized = await withTimeout(
      client.request('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'orca', version: '1' }
      }),
      INITIALIZE_TIMEOUT_MS,
      'clauz3 bridge start'
    )
    if (initialized.error) {
      throw new Error(`clauz3 bridge refused to start: ${initialized.error.message ?? 'error'}`)
    }
    client.notify('notifications/initialized')
    const listed = await client.request('tools/list', {})
    const offered = ToolsListResultSchema.parse(listed.result)?.tools ?? []
    const tools = offered.flatMap(({ name, description }) =>
      isBridgeTool(name) ? [{ name, description: description ?? name }] : []
    )
    if (tools.length !== offered.length || tools.length !== BRIDGE_TOOL_NAMES.length) {
      const names = offered.map((tool) => tool.name)
      throw new Error(`clauz3 bridge offers unexpected tools: ${names.join(', ')}`)
    }
    return {
      tools,
      instructions: InitializeResultSchema.parse(initialized.result)?.instructions,
      call: async (name, args) =>
        asToolResult(await client.request('tools/call', { name, arguments: args })),
      stop
    }
  } catch (error) {
    stop()
    throw error
  }
}

export type Clauz3BridgeProxy = {
  /** The `mcpServers` entry Claude gets in place of the stdio bridge. */
  server: McpSdkServerConfigWithInstance
  stop: () => void
}

/** The bridge as an in-process MCP server of the same name, forwarding each call. Each `run` is
 *  forwarded inside `aroundRun` (Orca attests the turn's asker around it); a rejection fails the
 *  call, so no program is submitted without it. */
export async function startClauz3BridgeProxy(input: {
  name: string
  command: string
  args: readonly string[]
  cwd: string
  env: Record<string, string>
  aroundRun?: <T>(run: () => Promise<T>) => Promise<T>
}): Promise<Clauz3BridgeProxy> {
  const bridge = await connectClauz3Bridge(input)
  const { createSdkMcpServer, tool } = await loadClaudeAgentSdk()
  const server = createSdkMcpServer({
    name: input.name,
    alwaysLoad: true,
    ...(bridge.instructions ? { instructions: bridge.instructions } : {}),
    tools: bridge.tools.map(({ name, description }) =>
      tool(name, description, bridgeToolArgs(name), async (args) => {
        const call = () => bridge.call(name, args)
        return name === 'run' && input.aroundRun ? input.aroundRun(call) : call()
      })
    )
  })
  return { server, stop: bridge.stop }
}
