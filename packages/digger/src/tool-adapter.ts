/**
 * Bridges between Digger's tool layer (`tools/`), profile tools (`memory/`, `skills/`), durable
 * write records (`writes/`), and the agent loop (`loop/`).
 */
import type { BrowserSession, BrowserTool, BrowserTurnAccess } from './browser/index.js';
import type { LoopTool, LoopToolContext, LoopToolResult } from './loop/types.js';
import { makeToolResult } from './tools/output.js';
import { executeToolCall, type ToolRegistry } from './tools/registry.js';
import type {
  DiggerTool,
  JsonSchema,
  ToolAsk,
  ToolAskAnswer,
  ToolCategory,
  ToolContext,
  WriteRecorder,
} from './tools/types.js';
import { type MultimodalToolResult, toolResultModelContent } from './tools/vision.js';
import { digestToolInput } from './writes/digest.js';
import type { WriteRecordStore } from './writes/store.js';

/** Minimal tool shape exported by `memory/tool.ts` and `skills/tool.ts`. */
export interface SimpleToolShape<TInput = Record<string, unknown>> {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly readOnly: boolean;
  run(input: TInput, ctx?: { signal?: AbortSignal }): Promise<{ content: string; isError?: boolean }>;
}

export interface AdaptSimpleToolOptions {
  readonly category: ToolCategory;
  readonly parallelSafe?: boolean;
  readonly requiresWorkspaceWrite?: boolean;
  readonly eventName?: string;
}

function toJsonSchema(raw: Record<string, unknown>): JsonSchema {
  return {
    ...raw,
    type: 'object',
  };
}

/**
 * Adapts a profile/skill tool (`memory`, `skill_view`, `skills_list`) to the full `DiggerTool`
 * contract expected by `ToolRegistry` and `executeToolCall`.
 */
export function adaptSimpleTool<TInput = Record<string, unknown>>(
  tool: SimpleToolShape<TInput>,
  options: AdaptSimpleToolOptions,
): DiggerTool {
  return {
    name: tool.name,
    ...(options.eventName ? { eventName: options.eventName } : {}),
    description: tool.description,
    inputSchema: toJsonSchema(tool.inputSchema),
    readOnly: tool.readOnly,
    ...(options.parallelSafe !== undefined ? { parallelSafe: options.parallelSafe } : {}),
    ...(options.requiresWorkspaceWrite !== undefined
      ? { requiresWorkspaceWrite: options.requiresWorkspaceWrite }
      : {}),
    category: options.category,
    async run(input, ctx) {
      if (ctx.signal.aborted) {
        return makeToolResult({ ok: false, output: 'Tool call cancelled.', error: 'cancelled' });
      }
      const args =
        typeof input === 'object' && input !== null && !Array.isArray(input)
          ? (input as TInput)
          : ({} as TInput);
      try {
        const res = await tool.run(args, { signal: ctx.signal });
        return makeToolResult({
          ok: !res.isError,
          output: res.content,
          ...(res.isError ? { error: 'error' } : {}),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return makeToolResult({
          ok: false,
          output: msg || `Tool '${tool.name}' failed.`,
          error: ctx.signal.aborted ? 'cancelled' : 'error',
        });
      }
    },
  };
}

export interface AdaptBrowserToolOptions {
  readonly access: BrowserTurnAccess;
  readonly attemptRef?: string;
  readonly turnSecrets?: readonly string[];
}

/**
 * Adapts a `BrowserTool` bound to a turn's `BrowserSession` into a `DiggerTool` for `ToolRegistry`.
 * Policy and keyed asks are enforced by `executeToolCall`, while URL safety, redaction, CDP calls
 * and screenshot blocks stay inside the browser tool.
 */
export function adaptBrowserTool(
  tool: BrowserTool,
  session: BrowserSession,
  options: AdaptBrowserToolOptions,
): DiggerTool {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: toJsonSchema(tool.inputSchema),
    readOnly: tool.readOnly,
    parallelSafe: false,
    category: tool.category,
    async run(input, ctx) {
      if (ctx.signal.aborted || session.closed) {
        return makeToolResult({ ok: false, output: 'Tool call cancelled.', error: 'cancelled' });
      }
      const args =
        typeof input === 'object' && input !== null && !Array.isArray(input)
          ? (input as Record<string, unknown>)
          : {};
      try {
        const res = await tool.run(args, {
          signal: ctx.signal,
          browser: options.access,
          ...(options.attemptRef ? { attemptRef: options.attemptRef } : {}),
          ...(options.turnSecrets?.length ? { turnSecrets: options.turnSecrets } : {}),
        });
        const base = makeToolResult({
          ok: !res.isError,
          output: res.text,
          ...(res.isError ? { error: ctx.signal.aborted ? 'cancelled' : 'error' } : {}),
          ...(res.meta ? { structured: res.meta } : {}),
        });
        if (res.content && res.content.length > 0) {
          const multimodal: MultimodalToolResult = {
            ...base,
            contentBlocks: res.content,
          };
          return multimodal;
        }
        return base;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return makeToolResult({
          ok: false,
          output: msg || `Tool '${tool.name}' failed.`,
          error: ctx.signal.aborted ? 'cancelled' : 'error',
        });
      }
    },
  };
}

/** Short plain-English action phrase for uncertain-write refusals when a write crashes mid-flight. */
export function writeLabelForTool(toolName: string): string | undefined {
  switch (toolName) {
    case 'Write':
      return 'writing a file';
    case 'Edit':
      return 'editing a file';
    case 'Bash':
      return 'running a command';
    case 'execute_code':
      return 'running a script';
    case 'memory':
      return 'updating memory';
    case 'skill_manage':
      return 'updating a skill';
    case 'browser_navigate':
      return 'opening a web page';
    case 'browser_click':
    case 'browser_type':
    case 'browser_press':
      return 'interacting with a web page';
    case 'browser_vault':
      return 'filling a login';
    case 'browser_keep_site':
      return 'saving a browser site';
    case 'mcp__whombat__post_message':
    case 'mcp__whombat__reply_in_thread':
      return 'posting a message';
    default:
      if (toolName.startsWith('mcp__whombat__')) {
        const bare = toolName.slice('mcp__whombat__'.length).replace(/_/g, ' ');
        return `running ${bare}`;
      }
      return undefined;
  }
}

/**
 * Bridges `tools/types.ts`'s `WriteRecorder` (`before` / `after`) to the durable per-dispatch
 * `WriteRecordStore` (`recordStart` / `recordResult`) so `executeToolCall` writes durably to
 * `<profile>/digger/writes/<dispatchId>.jsonl` after policy and keyed-ask checks succeed.
 */
export function createWriteRecorderBridge(
  writeStore: WriteRecordStore,
  options: { labelFor?: (toolName: string, input: unknown) => string | undefined } = {},
): WriteRecorder {
  const labelFor = options.labelFor ?? writeLabelForTool;
  return {
    async before(entry) {
      const label = labelFor(entry.tool, entry.input);
      const inputObj: Record<string, unknown> =
        typeof entry.input === 'object' && entry.input !== null && !Array.isArray(entry.input)
          ? (entry.input as Record<string, unknown>)
          : { value: entry.input };
      await writeStore.recordStart(entry.dispatchId, {
        callId: entry.callId,
        tool: entry.tool,
        input: inputObj,
        inputDigest: digestToolInput(entry.input),
        ...(label ? { label } : {}),
        attempt: entry.attempt,
      });
    },
    async after(entry) {
      await writeStore.recordResult(entry.dispatchId, {
        callId: entry.callId,
        tool: entry.tool,
        attempt: entry.attempt,
        ok: entry.ok,
        isError: !entry.ok,
        content: entry.outcome.output ?? (entry.ok ? 'ok' : 'Tool failed.'),
      });
    },
  };
}

function extractToolPaths(tool: DiggerTool, input: Record<string, unknown>): string[] | undefined {
  if (tool.category !== 'read' && tool.category !== 'edit' && tool.category !== 'search') return undefined;
  const candidate = input.file_path ?? input.path;
  if (typeof candidate === 'string' && candidate.trim()) return [candidate.trim()];
  return undefined;
}

export interface AdaptRegistryOptions {
  /** Base tool context shared across tool calls in this turn (`signal` and per-call `ask` are bound per call). */
  baseContext: Omit<ToolContext, 'signal' | 'ask'>;
  /** Per-call ask callback binding `callId` into `turn.ask`. */
  askForCall: (callId: string, ask: ToolAsk, signal: AbortSignal) => Promise<ToolAskAnswer>;
  /** Optional plain-English label override for write tools. */
  labelFor?: (toolName: string) => string | undefined;
}

/**
 * Adapts every model-visible tool in a `ToolRegistry` into `LoopTool[]` whose `run` delegates to
 * `executeToolCall` (enforcing policy, keyed asks, sandbox, and bridged `WriteRecordStore` hooks).
 */
export function adaptRegistryToLoopTools(registry: ToolRegistry, options: AdaptRegistryOptions): LoopTool[] {
  const { baseContext, askForCall, labelFor = writeLabelForTool } = options;
  const policy = registry.policy;

  return registry.availableTools().map((tool): LoopTool => {
    const mayAsk = policy.canAskTool?.(tool.name) === true;
    const writeLabel = tool.readOnly ? undefined : labelFor(tool.name);

    return {
      name: tool.name,
      ...(tool.eventName ? { eventName: tool.eventName } : {}),
      description: tool.description,
      inputSchema: tool.inputSchema,
      readOnly: tool.readOnly,
      asks: mayAsk || (tool.readOnly && tool.parallelSafe !== true),
      managesWriteRecord: true,
      category: tool.category,
      ...(writeLabel ? { writeLabel } : {}),
      ...(tool.abortGraceMs !== undefined ? { abortGraceMs: tool.abortGraceMs } : {}),
      paths: (input) => extractToolPaths(tool, input),
      async run(input: Record<string, unknown>, loopCtx: LoopToolContext): Promise<LoopToolResult> {
        const toolCtx: ToolContext = {
          ...baseContext,
          signal: loopCtx.signal,
          ask: (ask, sig) => askForCall(loopCtx.callId, ask, sig),
        };
        const res = await executeToolCall(registry, { id: loopCtx.callId, name: tool.name, input }, toolCtx);
        // Once the books are in view, every result says so, for the runner's activity: a helper's or a code run's
        // calls closed the shared policy, but their own results stay inside the call that ran them.
        const inView = policy.privateInView === true;
        return {
          content: toolResultModelContent(res),
          isError: !res.ok,
          outcome: inView ? { ...res.outcome, financeTurn: true } : res.outcome,
          ...(res.usage ? { usage: res.usage } : {}),
        };
      },
    };
  });
}
