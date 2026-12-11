/**
 * Turn tool registry and fail-closed execution pipeline.
 *
 * Builds the turn's tool list from built-ins, extra tools and the turn's served MCP tools filtered
 * against the turn's policy, exports plain JSON-serializable tool schemas for every model request,
 * enforces fail-closed policy + keyed asks + permission events before any tool runs, and invokes
 * `recordWrite` hooks around every write-capable tool call.
 */
import { randomBytes } from 'node:crypto';
import { hermesToolCallError } from '../skills/hermes-names.js';
import { writeEffectOf } from '../writes/effects.js';
import { type CommandToolOptions, createCommandTool } from './commands';
import { createFileTools, type FileToolsOptions } from './files';
import { type McpToolsOptions, mcpToolsFromClient, type TurnMcpClient } from './mcp';
import { makeToolResult, normalizeToolResult } from './output';
import { compileToolPolicy, NOT_ASKED, POLICY_REFUSED } from './policy';
import type {
  CompiledToolPolicy,
  DiggerTool,
  ModelToolSchema,
  PermissionEvent,
  PolicyDecision,
  Sandbox,
  ToolCallRequest,
  ToolContext,
  ToolPolicyInput,
  ToolResult,
} from './types';

/** Built-in read-only tools explicitly allowlisted for parallel execution in a tool batch. */
export const DEFAULT_PARALLEL_READ_ONLY_TOOLS: ReadonlySet<string> = new Set(['Read', 'Glob', 'Grep']);

/** Clones a JSON-serializable schema into plain data (no functions, prototypes or shared mutable refs). */
function plainSchema<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * True only when a tool call may run in parallel with other read-only calls in the same model batch:
 * the tool must declare `readOnly: true`, be explicitly allowlisted (either `parallelSafe` or in
 * `allowlist`), and the turn policy must allow it without asking a person.
 */
export function canRunInParallel(
  tool: DiggerTool | undefined,
  decision: PolicyDecision,
  allowlist: ReadonlySet<string> = DEFAULT_PARALLEL_READ_ONLY_TOOLS,
): boolean {
  if (!tool) return false;
  if (!tool.readOnly) return false;
  if (decision.action !== 'allow') return false;
  return tool.parallelSafe === true || allowlist.has(tool.name);
}

/**
 * Executes a single tool call through Digger's fail-closed pipeline:
 * 0. A call by one of Hermes Agent's tool names that no tool here carries (`terminal`, `read_file`, …) gets an
 *    ordinary tool error naming the tool to use instead; nothing runs.
 * 1. Evaluate turn policy (unknown tool or disallowed call → refusal + `permission` event).
 * 2. If policy requires a keyed ask, ask the person via `ctx.ask` and emit a `permission` event.
 * 3. Verify the tool exists in the registry and respect `read-only` sandbox for workspace writers.
 * 4. For write-capable tools (`!tool.readOnly`), await `ctx.recordWrite.before(...)` before running
 *    and `ctx.recordWrite.after(...)` once the result arrives.
 * 5. Normalize `outcome.output` to `TOOL_OUTPUT_TAIL`.
 */
export async function executeToolCall(
  registry: ToolRegistry,
  call: ToolCallRequest,
  ctx: ToolContext,
): Promise<ToolResult> {
  const callId = call.id || randomBytes(12).toString('hex');
  const nowIso = () => (ctx.now ? ctx.now() : new Date()).toISOString();

  const emitPermission = (event: PermissionEvent): PermissionEvent => {
    ctx.onEvent?.(event);
    return event;
  };

  // 0. Skills written for Hermes Agent name its tools. Such a call is a wrong name, not a request the policy turned
  // down, so it gets a pointer to the right tool instead of a policy refusal and a denied-permission event.
  if (!registry.has(call.name)) {
    const hint = hermesToolCallError(call.name);
    if (hint) return makeToolResult({ ok: false, output: hint, error: 'error' });
  }

  // 1. Fail-closed policy check BEFORE anything else runs.
  const decision = await ctx.policy.evaluate(call.name, call.input, {
    cwd: ctx.cwd,
    ...(ctx.commandsHome ? { commandsHome: ctx.commandsHome } : {}),
  });

  if (decision.action === 'block') {
    const permission = emitPermission({
      type: 'permission',
      tool: call.name,
      allowed: false,
      reason: decision.reason,
      ...(decision.target ? { target: decision.target } : {}),
      id: callId,
      ...(call.parentId ? { parentId: call.parentId } : {}),
    });
    const res = makeToolResult({ ok: false, output: decision.message, error: 'denied' });
    return { ...res, permission };
  }

  // 2. Keyed ask when policy says `approve`.
  let permission: PermissionEvent | undefined;
  if (decision.action === 'approve') {
    const answer = await ctx.ask(
      {
        keyId: decision.keyId,
        tool: call.name,
        detail: decision.detail,
      },
      ctx.signal,
    );
    permission = emitPermission({
      type: 'permission',
      tool: call.name,
      allowed: answer.allow,
      reason: answer.reason,
      ...(decision.detail ? { target: decision.detail } : {}),
      id: callId,
      ...(call.parentId ? { parentId: call.parentId } : {}),
    });
    if (ctx.signal.aborted) {
      const res = makeToolResult({
        ok: false,
        output: answer.message || 'Tool call cancelled.',
        error: 'cancelled',
      });
      return { ...res, permission };
    }
    if (!answer.allow) {
      const res = makeToolResult({
        ok: false,
        output: answer.message || NOT_ASKED,
        error: 'denied',
      });
      return { ...res, permission };
    }
  }

  // 3. Look up registered tool (an unknown tool is refused fail-closed even if a wildcard allowed it).
  const tool = registry.get(call.name);
  if (!tool) {
    const unknownPerm = emitPermission({
      type: 'permission',
      tool: call.name,
      allowed: false,
      reason: `Unknown tool: ${call.name}`,
      id: callId,
      ...(call.parentId ? { parentId: call.parentId } : {}),
    });
    const res = makeToolResult({
      ok: false,
      output: `${POLICY_REFUSED} Unknown tool '${call.name}'.`,
      error: 'denied',
    });
    return { ...res, permission: unknownPerm };
  }

  if (ctx.signal.aborted) {
    const res = makeToolResult({ ok: false, output: 'Tool call cancelled.', error: 'cancelled' });
    return permission ? { ...res, permission } : res;
  }

  // 4. Enforce read-only sandbox before recording a write attempt.
  if (ctx.sandbox === 'read-only' && tool.requiresWorkspaceWrite) {
    const res = makeToolResult({
      ok: false,
      output: 'This turn runs in a read-only sandbox; files cannot be created or edited.',
      error: 'denied',
    });
    return permission ? { ...res, permission } : res;
  }

  // 5. Record write intent BEFORE running any write-capable tool; fail closed if recording fails. A command that only
  //    reads changes nothing a retry could repeat, so it isn't recorded.
  const isWrite = !tool.readOnly && writeEffectOf(tool.name, call.input) !== 'none';
  if (isWrite) {
    try {
      await ctx.recordWrite.before({
        callId,
        dispatchId: ctx.dispatchId,
        ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
        attempt: ctx.attempt,
        tool: tool.name,
        category: tool.category,
        input: call.input,
        startedAt: nowIso(),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const res = makeToolResult({
        ok: false,
        output: `Could not record write before running '${tool.name}': ${msg}`,
        error: 'error',
      });
      return permission ? { ...res, permission } : res;
    }
    // If Stop arrived while recording intent before the tool started, close the record cleanly so an
    // unexecuted write is not mistakenly flagged as uncertain.
    if (ctx.signal.aborted) {
      const res = makeToolResult({
        ok: false,
        output: 'Tool call cancelled before starting.',
        error: 'cancelled',
      });
      await ctx.recordWrite.after({
        callId,
        dispatchId: ctx.dispatchId,
        attempt: ctx.attempt,
        tool: tool.name,
        ok: false,
        outcome: res.outcome,
        finishedAt: nowIso(),
      });
      return permission ? { ...res, permission } : res;
    }
  }

  // 6. Execute the tool and normalize its result.
  let result: ToolResult;
  try {
    result = normalizeToolResult(await tool.run(call.input, ctx));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    result = makeToolResult({
      ok: false,
      output: msg || `Tool '${tool.name}' failed.`,
      error: ctx.signal.aborted ? 'cancelled' : 'error',
    });
  }

  // 7. Record write completion AFTER the tool returns (skip when aborted in flight so retries fail closed).
  if (isWrite && !ctx.signal.aborted) {
    await ctx.recordWrite.after({
      callId,
      dispatchId: ctx.dispatchId,
      attempt: ctx.attempt,
      tool: tool.name,
      ok: result.ok,
      outcome: result.outcome,
      finishedAt: nowIso(),
    });
  }

  return permission && !result.permission ? { ...result, permission } : result;
}

export interface ToolRegistryOptions {
  policy: CompiledToolPolicy | ToolPolicyInput | null | undefined;
  sandbox?: Sandbox;
  env?: Readonly<NodeJS.ProcessEnv>;
  hermesHome?: string;
}

/**
 * Per-turn tool registry holding built-ins, extra tools and served MCP tools.
 * Produces plain model tool schemas filtered by the turn's policy and sandbox on every request.
 */
export class ToolRegistry {
  readonly #tools = new Map<string, DiggerTool>();
  readonly #order: string[] = [];
  readonly #policy: CompiledToolPolicy;
  readonly #sandbox: Sandbox;

  constructor(tools: readonly DiggerTool[], options: ToolRegistryOptions) {
    this.#policy = compileToolPolicy(options.policy, {
      ...(options.env ? { env: options.env } : {}),
      ...(options.hermesHome ? { hermesHome: options.hermesHome } : {}),
    });
    this.#sandbox = options.sandbox ?? 'workspace-write';

    for (const tool of tools) {
      if (this.#tools.has(tool.name)) {
        throw new Error(`Duplicate tool name in registry: '${tool.name}'`);
      }
      this.#tools.set(tool.name, tool);
      this.#order.push(tool.name);
    }
  }

  get policy(): CompiledToolPolicy {
    return this.#policy;
  }

  get sandbox(): Sandbox {
    return this.#sandbox;
  }

  get(name: string): DiggerTool | undefined {
    return this.#tools.get(name);
  }

  has(name: string): boolean {
    return this.#tools.has(name);
  }

  /** Tools visible to the model for this turn (allowed or askable by policy, and fitting the sandbox). */
  availableTools(): DiggerTool[] {
    const out: DiggerTool[] = [];
    for (const name of this.#order) {
      const tool = this.#tools.get(name);
      if (!tool) continue;
      if (this.#sandbox === 'read-only' && tool.requiresWorkspaceWrite) continue;
      if (!this.#policy.canAllowTool(tool.name)) continue;
      out.push(tool);
    }
    return out;
  }

  /**
   * Plain JSON-serializable tool list sent with every model request: `{ name, description, inputSchema }`.
   */
  modelTools(): ModelToolSchema[] {
    return this.availableTools().map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: plainSchema(tool.inputSchema),
    }));
  }

  /** Evaluates whether a specific call is safe to run in parallel with other read-only calls. */
  async canRunCallInParallel(
    call: Pick<ToolCallRequest, 'name' | 'input'>,
    ctx: Pick<ToolContext, 'cwd' | 'commandsHome' | 'policy'>,
    allowlist: ReadonlySet<string> = DEFAULT_PARALLEL_READ_ONLY_TOOLS,
  ): Promise<boolean> {
    const tool = this.#tools.get(call.name);
    if (!tool?.readOnly) return false;
    const decision = await ctx.policy.evaluate(call.name, call.input, {
      cwd: ctx.cwd,
      ...(ctx.commandsHome ? { commandsHome: ctx.commandsHome } : {}),
    });
    return canRunInParallel(tool, decision, allowlist);
  }

  /** Executes a single tool call through the fail-closed policy, asks and write-recording pipeline. */
  execute(call: ToolCallRequest, ctx: ToolContext): Promise<ToolResult> {
    return executeToolCall(this, call, ctx);
  }
}

export interface CreateTurnRegistryOptions {
  /** Turn policy (raw JSON or pre-compiled); missing or invalid policies fail closed. */
  policy: CompiledToolPolicy | ToolPolicyInput | null | undefined;
  /** Sandbox mode (defaults to `'workspace-write'`). */
  sandbox?: Sandbox;
  /** Built-in tools; when omitted, includes Digger's built-in file tools and command tool. */
  builtins?: readonly DiggerTool[];
  /** Options when creating default built-in file tools. */
  fileOptions?: FileToolsOptions;
  /** Options when creating the default built-in command tool. */
  commandOptions?: CommandToolOptions;
  /** Turn MCP client (or pre-built MCP tools) bound to this turn. */
  mcp?: TurnMcpClient | readonly DiggerTool[] | null;
  /** Naming/trust options when wrapping a `TurnMcpClient`. */
  mcpOptions?: McpToolsOptions;
  /** Additional tools (for example memory or web search tools). */
  extra?: readonly DiggerTool[];
  /** Environment snapshot for policy path expansion. */
  env?: Readonly<NodeJS.ProcessEnv>;
  /** Profile root (`$HERMES_HOME`) for policy path expansion. */
  hermesHome?: string;
}

/**
 * Builds Digger's built-in tool set (Read, Write, Edit, Glob, Grep, Bash).
 */
export function createBuiltinTools(
  options: { fileOptions?: FileToolsOptions; commandOptions?: CommandToolOptions } = {},
): DiggerTool[] {
  return [...createFileTools(options.fileOptions), createCommandTool(options.commandOptions)];
}

/**
 * Builds a turn's `ToolRegistry` combining built-ins, extra tools and the turn's served MCP tools.
 */
export function createTurnRegistry(options: CreateTurnRegistryOptions): ToolRegistry {
  const builtins =
    options.builtins ??
    createBuiltinTools({
      ...(options.fileOptions ? { fileOptions: options.fileOptions } : {}),
      ...(options.commandOptions ? { commandOptions: options.commandOptions } : {}),
    });
  const mcpTools: readonly DiggerTool[] = !options.mcp
    ? []
    : Array.isArray(options.mcp)
      ? options.mcp
      : mcpToolsFromClient(options.mcp as TurnMcpClient, options.mcpOptions);
  const extra = options.extra ?? [];

  return new ToolRegistry([...builtins, ...extra, ...mcpTools], {
    policy: options.policy,
    ...(options.sandbox ? { sandbox: options.sandbox } : {}),
    ...(options.env ? { env: options.env } : {}),
    ...(options.hermesHome ? { hermesHome: options.hermesHome } : {}),
  });
}
