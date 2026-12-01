/**
 * Digger's `execute_code` tool (Programmatic Tool Calling): runs a Python script inside the same
 * sandboxed commands launcher as `Bash` (`WHOMBAT_COMMANDS_NODE` + `WHOMBAT_COMMANDS_LAUNCHER`,
 * credential-scrubbed env, cgroup teardown on Stop/timeout) while exposing allowed turn tools via
 * `from hermes_tools import ...` over an authenticated stdio JSON-RPC bridge.
 *
 * Every nested tool call passes through Digger's fail-closed `ToolRegistry.execute` pipeline
 * (policy, keyed asks, path guards, read-only sandbox, and write recording), enforcing the
 * sandbox allowlist (never `web_extract`), per-call tool budget (default 50), output redaction,
 * and head/tail stdout caps.
 */
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import {
  buildLauncherEnv,
  COMMANDS_CGROUP_ENV,
  COMMANDS_HOME_ENV,
  type CommandLauncher,
  resolveCommandLauncher,
} from './commands';
import { makeToolResult } from './output';
import { canonicalizeExistingPrefixSync, expandHome, isInsideDir, PathGuardError } from './paths';
import type { ToolRegistry } from './registry';
import { redactSessionText } from './session-search';
import type { DiggerTool, ToolContext, ToolResult } from './types';

export const EXECUTE_CODE_TOOL_NAME = 'execute_code';

/** Tool stubs permitted inside `execute_code` (`web_extract` is intentionally excluded under Whombat). */
export const SANDBOX_ALLOWED_TOOLS = [
  'read_file',
  'write_file',
  'patch',
  'search_files',
  'terminal',
  'web_search',
] as const;

export type SandboxToolName = (typeof SANDBOX_ALLOWED_TOOLS)[number];

const SANDBOX_ALLOWED_SET: ReadonlySet<string> = new Set(SANDBOX_ALLOWED_TOOLS);
const TERMINAL_BLOCKED_PARAMS = new Set([
  'background',
  'pty',
  'notify',
  'notify_on_complete',
  'watch_patterns',
  'heartbeat',
  'persist_on_release',
]);

export const DEFAULT_EXECUTE_CODE_TIMEOUT_S = 300;
export const MAX_EXECUTE_CODE_TIMEOUT_S = 600;
export const DEFAULT_MAX_TOOL_CALLS = 50;
export const MAX_STDOUT_BYTES = 50_000;
export const MAX_STDERR_BYTES = 10_000;
const DEFAULT_KILL_GRACE_MS = 3000;
const MAX_BUFFERED_RAW_BYTES = 2 * 1024 * 1024;

export interface ExecuteCodeToolOptions {
  /** Override launcher discovery (for tests); defaults to `WHOMBAT_COMMANDS_NODE` + `WHOMBAT_COMMANDS_LAUNCHER`. */
  launcher?: CommandLauncher | null;
  /** Turn registry (or lazy getter) used to discover allowed sandbox tools and dispatch RPC calls through policy. */
  registry?: ToolRegistry | (() => ToolRegistry | null) | null;
  /** Custom nested tool dispatcher override (for unit tests without a full registry). */
  dispatchTool?: (
    toolName: SandboxToolName,
    args: Record<string, unknown>,
    ctx: ToolContext,
  ) => Promise<Record<string, unknown>>;
  /** Explicit allowlist subset of `SANDBOX_ALLOWED_TOOLS` (defaults to tools enabled in `registry`). */
  allowedTools?: readonly SandboxToolName[];
  /** Default script timeout in seconds (default 300). */
  defaultTimeoutSeconds?: number;
  /** Maximum allowed timeout in seconds (default 600). */
  maxTimeoutSeconds?: number;
  /** Maximum nested RPC tool calls per execution (default 50). */
  maxToolCalls?: number;
  /** Grace period after SIGTERM before writing `cgroup.kill` and sending SIGKILL (default 3000 ms). */
  killGraceMs?: number;
}

const TOOL_DOC_LINES: readonly [SandboxToolName, string][] = [
  [
    'web_search',
    '  web_search(query: str, limit: int = 5)\n    Returns {"results": [...]} or search output dict.',
  ],
  [
    'read_file',
    '  read_file(path: str, offset: int = 1, limit: int = 2000)\n    Lines are 1-indexed. Returns {"content", "text", "total_lines"}.',
  ],
  [
    'write_file',
    '  write_file(path: str, content: str)\n    Writes a file (subject to workspace sandbox and policy). Returns {"status": "ok"} or {"error": ...}.',
  ],
  [
    'search_files',
    '  search_files(pattern: str, target="content", path=".", file_glob=None, limit=50)\n    target="content" searches file contents; target="files" finds files by glob.',
  ],
  [
    'patch',
    '  patch(path: str, old_string: str, new_string: str, replace_all: bool = False)\n    Targeted exact find-and-replace in a file.',
  ],
  [
    'terminal',
    '  terminal(command: str, timeout=None, workdir=None)\n    Foreground only. Returns {"output": "...", "exit_code": N}.',
  ],
];

/**
 * Static Python bootstrap executed inside the sandboxed launcher.
 * Duplicates fd 0/1 for the framed JSON-RPC protocol, redirects real stdout/stderr into pipes
 * forwarded as `out`/`err` frames, reads code + token + allowed tools on line 1 of stdin (never
 * on argv), installs `hermes_tools` / `digger_tools`, runs user code, drains pipes, and emits `done`.
 */
const PYTHON_BOOTSTRAP = `
import json, os, shlex, sys, threading, time, traceback, types

_rpc_in_fd = os.dup(0)
_rpc_out_fd = os.dup(1)
_devnull_r = os.open(os.devnull, os.O_RDONLY)
_devnull_w = os.open(os.devnull, os.O_WRONLY)
os.dup2(_devnull_r, 0)
os.close(_devnull_r)

_out_r, _out_w = os.pipe()
_err_r, _err_w = os.pipe()
os.dup2(_out_w, 1)
os.dup2(_err_w, 2)
os.close(_out_w)
os.close(_err_w)

_rpc_in = os.fdopen(_rpc_in_fd, 'r', encoding='utf-8', buffering=1)
_rpc_out = os.fdopen(_rpc_out_fd, 'w', encoding='utf-8', buffering=1)
_out_lock = threading.Lock()
_call_lock = threading.Lock()
_seq = 0

def _send(obj):
    line = json.dumps(obj, ensure_ascii=False) + '\\n'
    with _out_lock:
        _rpc_out.write(line)
        _rpc_out.flush()

def _pump(fd, kind):
    try:
        while True:
            chunk = os.read(fd, 4096)
            if not chunk:
                break
            _send({'t': kind, 'd': chunk.decode('utf-8', errors='replace')})
    except OSError:
        pass
    finally:
        try:
            os.close(fd)
        except OSError:
            pass

_t_out = threading.Thread(target=_pump, args=(_out_r, 'out'), daemon=True)
_t_err = threading.Thread(target=_pump, args=(_err_r, 'err'), daemon=True)
_t_out.start()
_t_err.start()

_init_line = _rpc_in.readline()
if not _init_line:
    sys.exit(2)
_init = json.loads(_init_line)
_code = _init.get('code', '')
_token = _init.get('token', '')
_enabled = set(_init.get('tools', []))

def _rpc_call(tool_name, args):
    global _seq
    with _call_lock:
        _seq += 1
        req_id = _seq
        _send({'t': 'rpc', 'id': req_id, 'token': _token, 'tool': tool_name, 'args': args})
        resp_line = _rpc_in.readline()
        if not resp_line:
            raise RuntimeError('Digger RPC host disconnected')
        resp = json.loads(resp_line)
        if resp.get('id') != req_id:
            raise RuntimeError('Mismatched RPC response id')
        return resp.get('result')

def _make_tools_module():
    mod = types.ModuleType('hermes_tools')
    def json_parse(text):
        if isinstance(text, str) and text.startswith('\\ufeff'):
            text = text[1:]
        return json.loads(text, strict=False)
    def shell_quote(s):
        return shlex.quote(str(s))
    def retry(fn, max_attempts=3, delay=2):
        last_err = None
        for attempt in range(max_attempts):
            try:
                return fn()
            except Exception as exc:
                last_err = exc
                if attempt < max_attempts - 1:
                    time.sleep(delay * (2 ** attempt))
        raise last_err
    mod.json_parse = json_parse
    mod.shell_quote = shell_quote
    mod.retry = retry
    if 'read_file' in _enabled:
        def read_file(path, offset=1, limit=2000):
            return _rpc_call('read_file', {'path': path, 'offset': offset, 'limit': limit})
        mod.read_file = read_file
    if 'write_file' in _enabled:
        def write_file(path, content):
            return _rpc_call('write_file', {'path': path, 'content': content})
        mod.write_file = write_file
    if 'patch' in _enabled:
        def patch(path=None, old_string=None, new_string=None, replace_all=False):
            return _rpc_call('patch', {'path': path, 'old_string': old_string, 'new_string': new_string, 'replace_all': replace_all})
        mod.patch = patch
    if 'search_files' in _enabled:
        def search_files(pattern, target='content', path='.', file_glob=None, limit=50):
            return _rpc_call('search_files', {'pattern': pattern, 'target': target, 'path': path, 'file_glob': file_glob, 'limit': limit})
        mod.search_files = search_files
    if 'terminal' in _enabled:
        def terminal(command, timeout=None, workdir=None):
            return _rpc_call('terminal', {'command': command, 'timeout': timeout, 'workdir': workdir})
        mod.terminal = terminal
    if 'web_search' in _enabled:
        def web_search(query, limit=5):
            return _rpc_call('web_search', {'query': query, 'limit': limit})
        mod.web_search = web_search
    return mod

_tools_mod = _make_tools_module()
sys.modules['hermes_tools'] = _tools_mod
sys.modules['digger_tools'] = _tools_mod

_exit_code = 0
_err_msg = None
_tb_text = ''
try:
    exec(compile(_code, '<execute_code>', 'exec'), {'__name__': '__main__'})
except SystemExit as _se:
    if isinstance(_se.code, int):
        _exit_code = _se.code
    elif _se.code is not None:
        _exit_code = 1
        _err_msg = str(_se.code)
except BaseException as _exc:
    _exit_code = 1
    _err_msg = f'{type(_exc).__name__}: {_exc}'
    _tb_text = traceback.format_exc()

try:
    sys.stdout.flush()
    sys.stderr.flush()
except Exception:
    pass
os.dup2(_devnull_w, 1)
os.dup2(_devnull_w, 2)
os.close(_devnull_w)
_t_out.join(timeout=2.0)
_t_err.join(timeout=2.0)
_send({'t': 'done', 'exit_code': _exit_code, 'error': _err_msg, 'traceback': _tb_text})
try:
    _rpc_out.close()
    _rpc_in.close()
except Exception:
    pass
sys.exit(_exit_code)
`.trim();

const BOOTSTRAP_B64 = Buffer.from(PYTHON_BOOTSTRAP, 'utf8').toString('base64');
const LAUNCH_SHELL_CMD =
  'command -v python3 >/dev/null 2>&1 || { echo "Python 3 is not available in the command environment." >&2; exit 127; }; ' +
  `exec python3 -u -c "import base64; exec(base64.b64decode('${BOOTSTRAP_B64}').decode('utf-8'))"`;

/* Helpers ---------------------------------------------------------------------------------------------------------- */

function signalProcessGroup(pid: number | undefined, sig: NodeJS.Signals): void {
  if (!pid) return;
  try {
    process.kill(-pid, sig);
  } catch {
    try {
      process.kill(pid, sig);
    } catch {
      // Process already exited.
    }
  }
}

function killCommandCgroup(cgroupRoot: string | undefined, commandId: string): void {
  const root = cgroupRoot?.trim();
  if (!root || !commandId) return;
  try {
    writeFileSync(join(root, `c-${commandId}`, 'cgroup.kill'), '1');
  } catch {
    // Cgroup absent or already cleaned up.
  }
}

function resolveExecuteWorkdir(ctx: ToolContext): string {
  const env = ctx.env ?? process.env;
  const commandsHome = ctx.commandsHome ?? env[COMMANDS_HOME_ENV]?.trim();
  const expanded = expandHome(ctx.cwd, commandsHome);
  const abs = isAbsolute(expanded) ? resolve(expanded) : resolve(ctx.cwd, expanded);
  const canonical = canonicalizeExistingPrefixSync(abs);

  const hermesHomeRaw = ctx.hermesHome ?? env.HERMES_HOME?.trim();
  if (hermesHomeRaw && isAbsolute(hermesHomeRaw)) {
    const hermesHome = canonicalizeExistingPrefixSync(hermesHomeRaw);
    const skillsDir = join(hermesHome, 'skills');
    if (isInsideDir(canonical, hermesHome) && !isInsideDir(canonical, skillsDir)) {
      throw new PathGuardError(
        'forbidden',
        'execute_code cannot run with a working directory inside Whombat’s profile.',
      );
    }
  }
  if (ctx.forbiddenPaths?.length) {
    for (const rawForbidden of ctx.forbiddenPaths) {
      if (!rawForbidden || !isAbsolute(rawForbidden)) continue;
      if (isInsideDir(canonical, canonicalizeExistingPrefixSync(rawForbidden))) {
        throw new PathGuardError(
          'forbidden',
          'execute_code cannot run with a working directory inside a private runtime folder.',
        );
      }
    }
  }
  return canonical;
}

function constantTimeTokenEquals(provided: unknown, expected: string): boolean {
  if (typeof provided !== 'string' || !expected) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function headTailTruncateBytes(
  text: string,
  maxBytes: number,
): {
  text: string;
  truncated: boolean;
  capturedBytes: number;
  totalBytes: number;
  omittedBytes: number;
} {
  const buf = Buffer.from(text, 'utf8');
  const totalBytes = buf.length;
  if (totalBytes <= maxBytes) {
    return { text, truncated: false, capturedBytes: totalBytes, totalBytes, omittedBytes: 0 };
  }
  const headBytes = Math.floor(maxBytes * 0.4);
  const tailBytes = maxBytes - headBytes;
  const omittedBytes = totalBytes - maxBytes;
  const notice = `\n\n[... ${omittedBytes.toLocaleString('en-US')} of ${totalBytes.toLocaleString('en-US')} bytes omitted ...]\n\n`;
  const head = buf.subarray(0, headBytes).toString('utf8');
  const tail = buf.subarray(totalBytes - tailBytes).toString('utf8');
  return {
    text: `${head}${notice}${tail}`,
    truncated: true,
    capturedBytes: maxBytes,
    totalBytes,
    omittedBytes,
  };
}

function failureHintOf(stderrText: string, enabledTools: readonly SandboxToolName[]): string | null {
  if (!stderrText) return null;
  const window = stderrText.slice(0, 4000);
  const importMatch = /cannot import name '(\w+)' from 'hermes_tools'/.exec(window);
  if (importMatch?.[1]) {
    const missing = importMatch[1];
    if (missing === 'json_parse' || missing === 'shell_quote' || missing === 'retry') {
      return `Import helpers with \`from hermes_tools import ${missing}\`.`;
    }
    const available = enabledTools.length ? enabledTools.join(', ') : 'none';
    return `'${missing}' is not available inside the execute_code sandbox. Importable tools here: ${available}. For anything else, use the normal tool call instead of execute_code.`;
  }
  const nameErr = /NameError: name '(json_parse|shell_quote|retry)' is not defined/.exec(window);
  if (nameErr?.[1]) {
    return `Import ${nameErr[1]} before calling it: from hermes_tools import ${nameErr[1]}`;
  }
  const modErr = /ModuleNotFoundError: No module named '([\w.]+)'/.exec(window);
  if (modErr?.[1]) {
    return `'${modErr[1]}' is not installed in the sandbox interpreter. Use Python stdlib inside execute_code, or run the code via terminal() with the project venv’s python instead.`;
  }
  if (
    /TypeError: string indices must be integers|AttributeError: 'str' object has no attribute 'get'/.test(
      window,
    )
  ) {
    return "Tool functions in the sandbox return DICTS (already parsed) — do not json.loads() them or index them like strings. Example: read_file(path)['content'].";
  }
  return null;
}

function getRegistry(options: ExecuteCodeToolOptions): ToolRegistry | null {
  if (!options.registry) return null;
  return typeof options.registry === 'function' ? options.registry() : options.registry;
}

/** Maps a Hermes sandbox tool name to the corresponding Digger tool name registered in `registry`. */
function resolveDiggerToolName(
  sandboxName: SandboxToolName,
  args: Record<string, unknown>,
  registry: ToolRegistry,
): string | null {
  if (registry.has(sandboxName)) return sandboxName;
  switch (sandboxName) {
    case 'read_file':
      return registry.has('Read') ? 'Read' : null;
    case 'write_file':
      return registry.has('Write') ? 'Write' : null;
    case 'patch':
      return registry.has('Edit') ? 'Edit' : null;
    case 'search_files':
      if (args.target === 'files') return registry.has('Glob') ? 'Glob' : null;
      return registry.has('Grep') ? 'Grep' : null;
    case 'terminal':
      return registry.has('Bash') ? 'Bash' : null;
    case 'web_search':
      return registry.has('web_search') ? 'web_search' : null;
  }
}

function computeEnabledSandboxTools(options: ExecuteCodeToolOptions): SandboxToolName[] {
  const candidates = options.allowedTools
    ? options.allowedTools.filter((t) => SANDBOX_ALLOWED_SET.has(t))
    : [...SANDBOX_ALLOWED_TOOLS];
  if (options.dispatchTool) {
    return [...new Set(candidates)];
  }
  const registry = getRegistry(options);
  if (!registry) return [];
  const availableNames = new Set(registry.availableTools().map((t) => t.name));
  const enabled: SandboxToolName[] = [];
  for (const name of candidates) {
    if (availableNames.has(name)) {
      enabled.push(name);
      continue;
    }
    if (name === 'read_file' && availableNames.has('Read')) enabled.push(name);
    else if (name === 'write_file' && availableNames.has('Write')) enabled.push(name);
    else if (name === 'patch' && availableNames.has('Edit')) enabled.push(name);
    else if (name === 'search_files' && (availableNames.has('Grep') || availableNames.has('Glob')))
      enabled.push(name);
    else if (name === 'terminal' && availableNames.has('Bash')) enabled.push(name);
  }
  return enabled;
}

/** `Read`'s note after a part of a file: `[Showing lines 1-500 of 1200. Use offset=501 to continue.]`. */
const READ_MORE_NOTE = /\n\n\[Showing lines \d+-\d+ of (\d+)\. Use offset=\d+ to continue\.\]$/;

/**
 * What a script's `read_file` gets: `content` as `Read` shows it (numbered `N|line`), `text` the plain lines without
 * the numbers or the note about more lines, and `total_lines` the file's line count.
 */
function readFileResult(output: string): Record<string, unknown> {
  const more = READ_MORE_NOTE.exec(output);
  const body = more ? output.slice(0, more.index) : output;
  if (!body || body === '(empty file)') return { content: output, text: '', total_lines: 0 };
  let lastLine = 0;
  const text = body
    .split('\n')
    .map((line) => {
      const numbered = /^(\d+)\|/.exec(line);
      if (!numbered) return line;
      lastLine = Number(numbered[1]);
      return line.slice(numbered[0].length);
    })
    .join('\n');
  return { content: output, text, total_lines: more ? Number(more[1]) : lastLine };
}

/** `Glob`'s output when nothing matched, and its note after a list cut at the limit. */
const GLOB_NONE = '(no matching files)';
const GLOB_CAPPED_NOTE = /\n\n\[Results capped at \d+ files\.\]$/;

/** The file names `Glob` listed, one per line: none for its "nothing matched", and never its note about the limit. */
function globFiles(output: string): string[] {
  if (output.trim() === GLOB_NONE) return [];
  return output
    .replace(GLOB_CAPPED_NOTE, '')
    .split('\n')
    .filter((line) => line.trim());
}

async function dispatchSandboxToolViaRegistry(
  sandboxName: SandboxToolName,
  rawArgs: Record<string, unknown>,
  registry: ToolRegistry,
  ctx: ToolContext,
): Promise<Record<string, unknown>> {
  const args = { ...rawArgs };
  if (sandboxName === 'terminal') {
    for (const blocked of TERMINAL_BLOCKED_PARAMS) delete args[blocked];
  }

  const targetName = resolveDiggerToolName(sandboxName, args, registry);
  if (!targetName) {
    return { error: `Tool '${sandboxName}' is not available in this turn.` };
  }

  let mappedInput: Record<string, unknown> = args;
  if (targetName === 'Read') {
    mappedInput = {
      file_path: args.path,
      ...(args.offset !== undefined && args.offset !== null ? { offset: args.offset } : {}),
      ...(args.limit !== undefined && args.limit !== null ? { limit: args.limit } : {}),
    };
  } else if (targetName === 'Write') {
    mappedInput = { file_path: args.path, content: args.content };
  } else if (targetName === 'Edit') {
    mappedInput = {
      file_path: args.path,
      old_string: args.old_string,
      new_string: args.new_string,
      ...(args.replace_all !== undefined ? { replace_all: Boolean(args.replace_all) } : {}),
    };
  } else if (targetName === 'Glob') {
    const glob =
      typeof args.file_glob === 'string' && args.file_glob.trim()
        ? args.file_glob.trim()
        : typeof args.pattern === 'string' && args.pattern.trim()
          ? args.pattern.trim()
          : '**/*';
    mappedInput = {
      // Hermes finds files with ripgrep's `--files -g`, where a pattern without a folder (`*.py`) matches at any
      // depth; `Glob` matches from the search folder down, so such a pattern gets the `**/` ripgrep implies.
      pattern: glob.includes('/') ? glob : `**/${glob}`,
      ...(typeof args.path === 'string' && args.path ? { path: args.path } : {}),
      ...(typeof args.limit === 'number' ? { limit: args.limit } : {}),
    };
  } else if (targetName === 'Grep') {
    mappedInput = {
      pattern: args.pattern,
      ...(typeof args.path === 'string' && args.path ? { path: args.path } : {}),
      ...(typeof args.file_glob === 'string' && args.file_glob ? { glob: args.file_glob } : {}),
      ...(typeof args.limit === 'number' ? { limit: args.limit } : {}),
    };
  } else if (targetName === 'Bash') {
    mappedInput = {
      command: args.command,
      ...(typeof args.timeout === 'number' ? { timeout: args.timeout } : {}),
      ...(typeof args.workdir === 'string' && args.workdir ? { workdir: args.workdir } : {}),
    };
  }

  const res: ToolResult = await registry.execute({ name: targetName, input: mappedInput }, ctx);
  if (!res.ok) {
    return {
      error: res.output || `Tool '${sandboxName}' failed.`,
      ...(res.outcome.exitCode !== undefined ? { exit_code: res.outcome.exitCode } : {}),
    };
  }

  if (sandboxName === 'terminal') {
    return { output: res.output, exit_code: res.outcome.exitCode ?? 0 };
  }
  if (sandboxName === 'read_file') {
    return readFileResult(res.output);
  }
  if (sandboxName === 'write_file' || sandboxName === 'patch') {
    return { status: 'ok', output: res.output };
  }
  if (sandboxName === 'search_files') {
    if (args.target === 'files') return { files: globFiles(res.output), output: res.output };
    return { matches: res.output, output: res.output };
  }

  if (res.outcome.structured) return res.outcome.structured;
  try {
    const parsed = JSON.parse(res.output) as unknown;
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Plain text output.
  }
  return { output: res.output };
}

function buildDescription(enabledTools: readonly SandboxToolName[]): string {
  const docs = TOOL_DOC_LINES.filter(([name]) => enabledTools.includes(name))
    .map(([, doc]) => doc)
    .join('\n');
  const toolsBlock = docs
    ? `Available via \`from hermes_tools import ...\` (each returns a dict):\n\n${docs}\n\n`
    : 'No nested tool stubs are enabled in this turn; Python stdlib is available.\n\n';
  return (
    'Run Python that calls tools programmatically inside the sandboxed command environment. ' +
    'Use when you need 3+ tool calls with logic between them: filtering or reducing large outputs ' +
    'before they enter context, branching, or loops. Each call runs in a fresh sandboxed Python process.\n\n' +
    toolsBlock +
    `Limits: ${DEFAULT_EXECUTE_CODE_TIMEOUT_S}-second timeout, max ${DEFAULT_MAX_TOOL_CALLS} tool calls per call. ` +
    'Stdout over 50 KB shows head/tail inline.\n\n' +
    'Helpers: `from hermes_tools import json_parse, shell_quote, retry`.'
  );
}

/** Creates Digger's `execute_code` tool backed by Whombat's sandboxed commands launcher. */
export function createExecuteCodeTool(options: ExecuteCodeToolOptions = {}): DiggerTool {
  const defaultTimeoutS = options.defaultTimeoutSeconds ?? DEFAULT_EXECUTE_CODE_TIMEOUT_S;
  const maxTimeoutS = options.maxTimeoutSeconds ?? MAX_EXECUTE_CODE_TIMEOUT_S;
  const maxToolCalls = options.maxToolCalls ?? DEFAULT_MAX_TOOL_CALLS;
  const killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;

  const initialTools = options.allowedTools
    ? options.allowedTools.filter((t) => SANDBOX_ALLOWED_SET.has(t))
    : [...SANDBOX_ALLOWED_TOOLS];

  return {
    name: EXECUTE_CODE_TOOL_NAME,
    get description(): string {
      const enabled =
        options.registry || options.dispatchTool ? computeEnabledSandboxTools(options) : initialTools;
      return buildDescription(enabled);
    },
    category: 'command',
    readOnly: false,
    parallelSafe: false,
    // On Stop the script gets SIGTERM, then SIGKILL after the grace, while its own running tool call (a command) is
    // stopped the same way; Stop waits for that clean-up, as it does for `Bash`.
    abortGraceMs: killGraceMs + 1000,
    inputSchema: {
      type: 'object',
      properties: {
        code: {
          type: 'string',
          description: 'Python source code to execute; print your final result to stdout.',
        },
        reset: {
          type: 'boolean',
          description: 'Start with a fresh interpreter state (each sandboxed call starts fresh).',
        },
        timeout: {
          type: 'integer',
          description: `Optional timeout in seconds (default ${defaultTimeoutS}, max ${maxTimeoutS}).`,
          minimum: 1,
          maximum: maxTimeoutS,
        },
      },
      required: ['code'],
      additionalProperties: false,
    },
    async run(input, ctx) {
      const startedAt = Date.now();
      const durationSeconds = () => Math.round(((Date.now() - startedAt) / 1000) * 100) / 100;

      if (ctx.signal.aborted) {
        const body = {
          status: 'interrupted',
          output: '[execution interrupted]',
          tool_calls_made: 0,
          duration_seconds: 0,
        };
        return makeToolResult({
          ok: false,
          output: JSON.stringify(body),
          error: 'cancelled',
          structured: body,
        });
      }

      const args =
        typeof input === 'object' && input !== null && !Array.isArray(input)
          ? (input as Record<string, unknown>)
          : {};

      if (!('code' in args) && 'command' in args) {
        const body = {
          status: 'error',
          error:
            "execute_code received a 'command' parameter, but it requires Python source in 'code'. " +
            'Use Bash for shell commands; for Python, retry as execute_code(code=...).',
          tool_calls_made: 0,
          duration_seconds: 0,
        };
        return makeToolResult({ ok: false, output: JSON.stringify(body), error: 'error', structured: body });
      }

      if (typeof args.code !== 'string' || !args.code.trim()) {
        const body = {
          status: 'error',
          error:
            "No code provided. execute_code requires a non-empty 'code' parameter containing Python source.",
          tool_calls_made: 0,
          duration_seconds: 0,
        };
        return makeToolResult({ ok: false, output: JSON.stringify(body), error: 'error', structured: body });
      }

      const env = ctx.env ?? process.env;
      const launcher = options.launcher !== undefined ? options.launcher : resolveCommandLauncher(env);
      if (!launcher) {
        const body = {
          status: 'error',
          error: 'execute_code is not available here (the commands launcher is not configured).',
          tool_calls_made: 0,
          duration_seconds: 0,
        };
        return makeToolResult({ ok: false, output: JSON.stringify(body), error: 'error', structured: body });
      }

      let workdir: string;
      try {
        workdir = resolveExecuteWorkdir(ctx);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const body = { status: 'error', error: msg, tool_calls_made: 0, duration_seconds: 0 };
        return makeToolResult({
          ok: false,
          output: JSON.stringify(body),
          error: err instanceof PathGuardError && err.code !== 'invalid' ? 'denied' : 'error',
          structured: body,
        });
      }

      const rawTimeout =
        typeof args.timeout === 'number' && Number.isFinite(args.timeout) ? args.timeout : defaultTimeoutS;
      const timeoutS = Math.max(1, Math.min(maxTimeoutS, Math.floor(rawTimeout)));
      const timeoutMs = timeoutS * 1000;

      const enabledTools = computeEnabledSandboxTools(options);
      const enabledSet = new Set<string>(enabledTools);
      const rpcToken = randomBytes(24).toString('hex');
      const commandId = randomBytes(8).toString('hex');
      const launcherEnv = buildLauncherEnv(env, {
        ...(ctx.turnSession ? { turnSession: ctx.turnSession } : {}),
        commandId,
      });
      const cgroupRoot = env[COMMANDS_CGROUP_ENV]?.trim();

      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(launcher.node, [launcher.script, 'bash', '-c', LAUNCH_SHELL_CMD], {
          cwd: workdir,
          env: launcherEnv,
          stdio: ['pipe', 'pipe', 'pipe'],
          detached: true,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const body = {
          status: 'error',
          error: `Could not start command launcher: ${msg}`,
          tool_calls_made: 0,
          duration_seconds: durationSeconds(),
        };
        return makeToolResult({ ok: false, output: JSON.stringify(body), error: 'error', structured: body });
      }

      let cancelled = false;
      let timedOut = false;
      let killing = false;
      let exited = false;
      let forceKillTimer: ReturnType<typeof setTimeout> | null = null;
      let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

      const stopChild = () => {
        if (killing || exited) return;
        killing = true;
        signalProcessGroup(child.pid, 'SIGTERM');
        forceKillTimer = setTimeout(() => {
          if (exited) return;
          killCommandCgroup(cgroupRoot, commandId);
          signalProcessGroup(child.pid, 'SIGKILL');
        }, killGraceMs);
        forceKillTimer.unref?.();
      };

      // The script's own tool calls stop with it: a command it started must not run on after the script timed out
      // (or the turn stopped), holding the turn up to that command's own, longer timeout.
      const nestedAbort = new AbortController();
      const nestedCtx: ToolContext = { ...ctx, signal: nestedAbort.signal };

      const onAbort = () => {
        cancelled = true;
        nestedAbort.abort();
        stopChild();
      };
      ctx.signal.addEventListener('abort', onAbort, { once: true });

      timeoutTimer = setTimeout(() => {
        timedOut = true;
        nestedAbort.abort();
        stopChild();
      }, timeoutMs);
      timeoutTimer.unref?.();

      const stdoutParts: string[] = [];
      let stdoutBufferedBytes = 0;
      const stderrParts: string[] = [];
      let stderrBufferedBytes = 0;
      const launcherStderrParts: string[] = [];
      let launcherStderrBytes = 0;

      let toolCallsMade = 0;
      const toolErrors: { tool: string; error: string }[] = [];
      const protoState: {
        doneFrame: { exit_code?: number; error?: string | null; traceback?: string } | null;
      } = { doneFrame: null };

      const appendStdout = (chunk: string) => {
        if (!chunk) return;
        ctx.onOutput?.(chunk, 'stdout');
        const len = Buffer.byteLength(chunk, 'utf8');
        if (stdoutBufferedBytes < MAX_BUFFERED_RAW_BYTES) {
          stdoutParts.push(chunk);
          stdoutBufferedBytes += len;
        }
      };

      const appendStderr = (chunk: string) => {
        if (!chunk) return;
        ctx.onOutput?.(chunk, 'stderr');
        const len = Buffer.byteLength(chunk, 'utf8');
        if (stderrBufferedBytes < MAX_BUFFERED_RAW_BYTES) {
          stderrParts.push(chunk);
          stderrBufferedBytes += len;
        }
      };

      const registry = getRegistry(options);

      const handleRpc = async (frame: Record<string, unknown>) => {
        const reqId = frame.id;
        const respond = (result: unknown) => {
          if (exited || !child.stdin || child.stdin.destroyed) return;
          try {
            child.stdin.write(`${JSON.stringify({ t: 'res', id: reqId, result })}\n`);
          } catch {
            // Child already closed stdin.
          }
        };

        if (!constantTimeTokenEquals(frame.token, rpcToken)) {
          respond({ error: 'Unauthorized RPC request' });
          return;
        }

        // A call still queued when the script ended, timed out or was stopped has nobody waiting for its result.
        if (nestedAbort.signal.aborted) {
          respond({ error: 'The script ended before this tool call ran.' });
          return;
        }

        const toolName = typeof frame.tool === 'string' ? frame.tool : '';
        if (!SANDBOX_ALLOWED_SET.has(toolName) || !enabledSet.has(toolName)) {
          const available = enabledTools.length ? enabledTools.join(', ') : 'none';
          respond({
            error: `Tool '${toolName}' is not available in execute_code. Available: ${available}`,
          });
          return;
        }

        if (toolCallsMade >= maxToolCalls) {
          respond({
            error: `Tool call limit reached (${maxToolCalls}). No more tool calls allowed in this execution.`,
          });
          return;
        }

        const toolArgs =
          typeof frame.args === 'object' && frame.args !== null && !Array.isArray(frame.args)
            ? (frame.args as Record<string, unknown>)
            : {};

        toolCallsMade += 1;
        let result: Record<string, unknown>;
        try {
          if (options.dispatchTool) {
            result = await options.dispatchTool(toolName as SandboxToolName, toolArgs, nestedCtx);
          } else if (registry) {
            result = await dispatchSandboxToolViaRegistry(
              toolName as SandboxToolName,
              toolArgs,
              registry,
              nestedCtx,
            );
          } else {
            result = { error: `Tool '${toolName}' is not available in execute_code.` };
          }
        } catch (err) {
          result = { error: err instanceof Error ? err.message : String(err) };
        }

        if (typeof result.error === 'string' && result.error && toolErrors.length < 5) {
          toolErrors.push({ tool: toolName, error: result.error.slice(0, 300) });
        }
        respond(result);
      };

      // Serialize RPC dispatches sequentially so write-capable tools never race.
      let rpcChain: Promise<void> = Promise.resolve();
      let lineBuf = '';

      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => {
        lineBuf += chunk;
        let nl = lineBuf.indexOf('\n');
        while (nl >= 0) {
          const line = lineBuf.slice(0, nl);
          lineBuf = lineBuf.slice(nl + 1);
          if (line.trim()) {
            try {
              const frame = JSON.parse(line) as Record<string, unknown>;
              if (frame.t === 'out' && typeof frame.d === 'string') {
                appendStdout(frame.d);
              } else if (frame.t === 'err' && typeof frame.d === 'string') {
                appendStderr(frame.d);
              } else if (frame.t === 'rpc') {
                rpcChain = rpcChain.then(() => handleRpc(frame));
              } else if (frame.t === 'done') {
                protoState.doneFrame = {
                  ...(typeof frame.exit_code === 'number' ? { exit_code: frame.exit_code } : {}),
                  ...(typeof frame.error === 'string' ? { error: frame.error } : { error: null }),
                  ...(typeof frame.traceback === 'string' ? { traceback: frame.traceback } : {}),
                };
              }
            } catch {
              // Non-protocol output from launcher before Python started.
              appendStdout(`${line}\n`);
            }
          }
          nl = lineBuf.indexOf('\n');
        }
      });

      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk: string) => {
        const len = Buffer.byteLength(chunk, 'utf8');
        if (launcherStderrBytes < MAX_STDERR_BYTES) {
          launcherStderrParts.push(chunk);
          launcherStderrBytes += len;
        }
      });

      child.stdin?.on('error', () => {
        // Ignore EPIPE if launcher exited before reading init payload (e.g. guard refusal).
      });

      try {
        child.stdin?.write(`${JSON.stringify({ code: args.code, token: rpcToken, tools: enabledTools })}\n`);
      } catch {
        // Handled on exit.
      }

      const exitOutcome = await new Promise<{
        code: number | null;
        signal: NodeJS.Signals | null;
        spawnErr?: Error;
      }>((resolveExit) => {
        let settled = false;
        const finish = (outcome: {
          code: number | null;
          signal: NodeJS.Signals | null;
          spawnErr?: Error;
        }) => {
          if (settled) return;
          settled = true;
          exited = true;
          // However the script's process ended (finished, killed by the system, out of memory), a tool call it
          // started has nobody left to answer: stop it rather than wait for its own, longer timeout.
          nestedAbort.abort();
          if (timeoutTimer) clearTimeout(timeoutTimer);
          if (forceKillTimer) clearTimeout(forceKillTimer);
          ctx.signal.removeEventListener('abort', onAbort);
          resolveExit(outcome);
        };
        child.once('error', (err) => finish({ code: null, signal: null, spawnErr: err }));
        child.once('close', (code, signal) => finish({ code, signal }));
      });

      await rpcChain.catch(() => {});

      if (exitOutcome.spawnErr) {
        const body = {
          status: 'error',
          error: `Could not start command launcher: ${exitOutcome.spawnErr.message}`,
          tool_calls_made: toolCallsMade,
          duration_seconds: durationSeconds(),
        };
        return makeToolResult({ ok: false, output: JSON.stringify(body), error: 'error', structured: body });
      }

      const doneFrame = protoState.doneFrame;
      const rawStdout = stdoutParts.join('');
      const rawStderr = [stderrParts.join(''), doneFrame?.traceback ?? '', launcherStderrParts.join('')]
        .filter(Boolean)
        .join('');

      // Redact secrets & strip ANSI BEFORE byte-truncating so a boundary never splits a secret.
      const cleanStdout = redactSessionText(rawStdout);
      const cleanStderr = redactSessionText(rawStderr);
      const cappedStderr = headTailTruncateBytes(cleanStderr, MAX_STDERR_BYTES).text;

      let combinedOutput = cleanStdout;
      if (cappedStderr) {
        combinedOutput = combinedOutput
          ? `${combinedOutput}\n--- stderr ---\n${cappedStderr}`
          : `--- stderr ---\n${cappedStderr}`;
      }

      const trunc = headTailTruncateBytes(combinedOutput, MAX_STDOUT_BYTES);
      const exitCode = doneFrame?.exit_code ?? exitOutcome.code ?? (exitOutcome.signal ? 128 : 1);

      let status: 'success' | 'error' | 'timeout' | 'interrupted' = 'success';
      let errorMsg: string | undefined;
      let outputText = trunc.text;

      if (cancelled || ctx.signal.aborted) {
        status = 'interrupted';
        outputText = outputText ? `${outputText}\n[execution interrupted]` : '[execution interrupted]';
      } else if (timedOut) {
        status = 'timeout';
        errorMsg = `Script timed out after ${timeoutS}s and was stopped.`;
        outputText = outputText ? `${outputText}\n\n⏰ ${errorMsg}` : `⏰ ${errorMsg}`;
      } else if (exitCode !== 0 || doneFrame?.error) {
        status = 'error';
        errorMsg = doneFrame?.error
          ? redactSessionText(doneFrame.error)
          : launcherStderrParts.join('').trim()
            ? redactSessionText(launcherStderrParts.join('').trim().slice(0, 500))
            : `Script exited with code ${exitCode}`;
      }

      const hint = status === 'error' ? failureHintOf(cleanStderr, enabledTools) : null;
      const body: Record<string, unknown> = {
        status,
        output: outputText,
        exit_code: exitCode,
        tool_calls_made: toolCallsMade,
        duration_seconds: durationSeconds(),
        stdout_truncated: trunc.truncated,
        stdout_bytes_captured: trunc.capturedBytes,
        stdout_bytes_total: trunc.totalBytes,
        stdout_bytes_omitted: trunc.omittedBytes,
        ...(toolErrors.length ? { tool_errors: toolErrors } : {}),
        ...(errorMsg ? { error: errorMsg } : {}),
        ...(hint ? { hint } : {}),
      };

      return makeToolResult({
        ok: status === 'success',
        output: JSON.stringify(body),
        exitCode,
        ...(status === 'interrupted'
          ? { error: 'cancelled' }
          : status !== 'success'
            ? { error: 'error' }
            : {}),
        structured: body,
      });
    },
  };
}
