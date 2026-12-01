import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTurnAsker } from './asks';
import {
  COMMAND_ID_ENV,
  COMMANDS_CGROUP_ENV,
  COMMANDS_LAUNCHER_ENV,
  COMMANDS_NODE_ENV,
  createCommandTool,
  TURN_SESSION_ENV,
} from './commands';
import {
  createExecuteCodeTool,
  EXECUTE_CODE_TOOL_NAME,
  MAX_STDOUT_BYTES,
  SANDBOX_ALLOWED_TOOLS,
} from './execute-code';
import { makeToolResult } from './output';
import { parseToolPolicy } from './policy';
import { createTurnRegistry, type ToolRegistry } from './registry';
import type { DiggerTool, ToolContext, WriteEndRecord, WriteStartRecord } from './types';
import { noopWriteRecorder } from './writes';

let root = '';
let work = '';
let hermesHome = '';
let fakeLauncher = '';

function makeFakeWebSearchTool(): DiggerTool {
  return {
    name: 'web_search',
    description: 'Fake web search for tests',
    category: 'web',
    readOnly: true,
    parallelSafe: true,
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        limit: { type: 'integer' },
      },
      required: ['query'],
    },
    async run(input) {
      const args = input as { query?: string; limit?: number };
      const payload = {
        results: [{ title: `Hit for ${args.query ?? ''}`, url: 'https://example.com/doc' }],
      };
      return makeToolResult({ ok: true, output: JSON.stringify(payload), structured: payload });
    },
  };
}

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  const asker = createTurnAsker();
  return {
    signal: new AbortController().signal,
    dispatchId: 'dsp_ec_1',
    attempt: 1,
    cwd: work,
    sandbox: 'workspace-write',
    network: false,
    policy: parseToolPolicy({
      rules: [
        {
          tools: [EXECUTE_CODE_TOOL_NAME, 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash', 'web_search'],
          action: 'allow',
        },
      ],
      default: 'block',
    }),
    ask: asker.ask,
    recordWrite: noopWriteRecorder,
    turnSession: 'digger:ec-sess-1',
    hermesHome,
    allowedRoots: [work],
    env: {
      PATH: process.env.PATH,
      HERMES_HOME: hermesHome,
      [COMMANDS_NODE_ENV]: '/bin/sh',
      [COMMANDS_LAUNCHER_ENV]: fakeLauncher,
    },
    ...overrides,
  };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'digger-ec-'));
  work = join(root, 'work');
  hermesHome = join(root, 'hermes');
  await mkdir(work, { recursive: true });
  await mkdir(hermesHome, { recursive: true });
  fakeLauncher = join(root, 'fake-launcher.sh');
  await writeFile(fakeLauncher, '#!/bin/sh\nexec "$@"\n', 'utf8');
  await chmod(fakeLauncher, 0o755);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('execute_code via commands launcher and stdio JSON-RPC', () => {
  it('runs Python through the commands launcher, scrubs credentials, and keeps user code & RPC token off argv', async () => {
    const argvLog = join(root, 'argv.txt');
    const envLog = join(root, 'env.txt');
    const spyLauncher = join(root, 'spy-launcher.sh');
    await writeFile(
      spyLauncher,
      `#!/bin/sh\nprintf '%s\\n' "$@" > "${argvLog}"\nenv > "${envLog}"\nexec "$@"\n`,
      'utf8',
    );
    await chmod(spyLauncher, 0o755);

    const tool = createExecuteCodeTool();
    const res = await tool.run(
      { code: 'print("hello-from-python-secret-marker-987")' },
      makeCtx({
        turnSession: 'digger:turn-ec-42',
        env: {
          PATH: process.env.PATH,
          HERMES_HOME: hermesHome,
          [COMMANDS_NODE_ENV]: '/bin/sh',
          [COMMANDS_LAUNCHER_ENV]: spyLauncher,
          [TURN_SESSION_ENV]: 'planted-stale',
          ANTHROPIC_API_KEY: 'sk-ant-should-not-leak',
          WHOMBAT_MCP_TOKEN: 'wat_should_not_leak',
          CLAUDE_CONFIG_DIR: '/secret/claude',
          BRAVE_SEARCH_API_KEY: 'brave-secret',
          NODE_USE_ENV_PROXY: '1',
          WHOMBAT_PLAIN_OK: 'kept',
        },
      }),
    );

    expect(res.ok).toBe(true);
    const body = JSON.parse(res.output) as { status: string; output: string; exit_code: number };
    expect(body.status).toBe('success');
    expect(body.exit_code).toBe(0);
    expect(body.output).toContain('hello-from-python-secret-marker-987');

    // User Python code must NOT appear on launcher argv.
    const argvText = await readFile(argvLog, 'utf8');
    expect(argvText).not.toContain('hello-from-python-secret-marker-987');

    const envText = await readFile(envLog, 'utf8');
    expect(envText).toContain(`${TURN_SESSION_ENV}=digger:turn-ec-42`);
    expect(envText).toContain(`${COMMAND_ID_ENV}=`);
    expect(envText).toContain('WHOMBAT_PLAIN_OK=kept');
    for (const secret of [
      'ANTHROPIC_API_KEY',
      'WHOMBAT_MCP_TOKEN',
      'CLAUDE_CONFIG_DIR',
      'BRAVE_SEARCH_API_KEY',
      'NODE_USE_ENV_PROXY',
    ]) {
      expect(envText, secret).not.toContain(secret);
    }
  });

  it('routes hermes_tools / digger_tools RPC calls through ToolRegistry, fires recordWrite, and supports stdlib helpers', async () => {
    await writeFile(join(work, 'notes.txt'), 'alpha\nbeta\ngamma\n', 'utf8');

    const befores: WriteStartRecord[] = [];
    const afters: WriteEndRecord[] = [];
    const ctx = makeCtx({
      recordWrite: {
        before: async (r) => {
          befores.push(r);
        },
        after: async (r) => {
          afters.push(r);
        },
      },
    });

    let registry: ToolRegistry | null = null;
    const execTool = createExecuteCodeTool({ registry: () => registry });
    registry = createTurnRegistry({
      policy: ctx.policy,
      sandbox: ctx.sandbox,
      hermesHome,
      extra: [makeFakeWebSearchTool(), execTool],
    });

    const script = `
from hermes_tools import read_file, write_file, patch, search_files, terminal, web_search, json_parse, shell_quote, retry
import digger_tools

assert digger_tools.read_file is read_file
r = read_file("notes.txt")
assert "beta" in r["text"], r
w = write_file("out.txt", "line1\\nold-token\\n")
assert w["status"] == "ok", w
p = patch("out.txt", "old-token", "new-token")
assert p["status"] == "ok", p
sg = search_files("new-token", target="content", path=".")
assert "out.txt" in sg["output"], sg
sf = search_files("*.txt", target="files", path=".")
assert any("out.txt" in f for f in sf["files"]), sf
t = terminal("echo " + shell_quote("ok from bash"))
assert t["exit_code"] == 0 and "ok from bash" in t["output"], t
w = terminal("touch bash-made.txt")
assert w["exit_code"] == 0, w
ws = web_search("whombat")
assert ws["results"][0]["url"] == "https://example.com/doc", ws
parsed = json_parse("\\ufeff{\\"k\\": 42}")
attempts = [0]
def flaky():
    attempts[0] += 1
    if attempts[0] < 2:
        raise ValueError("once")
    return "recovered"
print(parsed["k"], retry(flaky, max_attempts=3, delay=0))
`;

    const res = await registry.execute({ name: EXECUTE_CODE_TOOL_NAME, input: { code: script } }, ctx);
    expect(res.ok).toBe(true);
    const body = JSON.parse(res.output) as { status: string; output: string; tool_calls_made: number };
    expect(body.status).toBe('success');
    expect(body.output.trim()).toBe('42 recovered');
    expect(body.tool_calls_made).toBe(8);

    expect(await readFile(join(work, 'out.txt'), 'utf8')).toBe('line1\nnew-token\n');

    // Write recording ran for execute_code and for nested write-capable tools (Write, Edit, a Bash command that
    // writes); a Bash command that only reads (the echo) isn't recorded.
    const recordedTools = befores.map((b) => b.tool);
    expect(recordedTools).toContain(EXECUTE_CODE_TOOL_NAME);
    expect(recordedTools).toContain('Write');
    expect(recordedTools).toContain('Edit');
    expect(befores.filter((b) => b.tool === 'Bash')).toHaveLength(1);
    expect(afters.length).toBe(befores.length);
  });

  it('gives a script’s file search the real file names: none when nothing matches, and names starting with a bracket', async () => {
    await writeFile(join(work, '[draft] plan.md'), 'x', 'utf8');
    const ctx = makeCtx();
    let registry: ToolRegistry | null = null;
    const execTool = createExecuteCodeTool({ registry: () => registry });
    registry = createTurnRegistry({
      policy: ctx.policy,
      sandbox: ctx.sandbox,
      hermesHome,
      extra: [execTool],
    });

    const script = `
from hermes_tools import search_files
import json
print(json.dumps([search_files("*.none", target="files", path=".")["files"], search_files("*.md", target="files", path=".")["files"]]))
`;
    const res = await registry.execute({ name: EXECUTE_CODE_TOOL_NAME, input: { code: script } }, ctx);
    const body = JSON.parse(res.output) as { status: string; output: string };
    expect(body.status).toBe('success');
    const [none, plans] = JSON.parse(body.output.trim()) as string[][];
    expect(none).toEqual([]);
    expect(plans).toEqual(['[draft] plan.md']);
  });

  it('finds files at any depth for a bare file pattern, and keeps a pattern with a folder to that folder', async () => {
    await mkdir(join(work, 'src', 'deep'), { recursive: true });
    await writeFile(join(work, 'top.py'), 'x', 'utf8');
    await writeFile(join(work, 'src', 'mid.py'), 'x', 'utf8');
    await writeFile(join(work, 'src', 'deep', 'low.py'), 'x', 'utf8');
    const ctx = makeCtx();
    let registry: ToolRegistry | null = null;
    const execTool = createExecuteCodeTool({ registry: () => registry });
    registry = createTurnRegistry({
      policy: ctx.policy,
      sandbox: ctx.sandbox,
      hermesHome,
      extra: [execTool],
    });

    const script = `
from hermes_tools import search_files
import json
print(json.dumps([
    sorted(search_files("*.py", target="files", path=".")["files"]),
    sorted(search_files("src/*.py", target="files", path=".")["files"]),
    sorted(search_files("ignored", target="files", path=".", file_glob="low.*")["files"]),
]))
`;
    const res = await registry.execute({ name: EXECUTE_CODE_TOOL_NAME, input: { code: script } }, ctx);
    const body = JSON.parse(res.output) as { status: string; output: string };
    expect(body.status).toBe('success');
    const [bare, inFolder, byFileGlob] = JSON.parse(body.output.trim()) as string[][];
    expect(bare).toEqual(['src/deep/low.py', 'src/mid.py', 'top.py']);
    expect(inFolder).toEqual(['src/mid.py']);
    expect(byFileGlob).toEqual(['src/deep/low.py']);
  });

  it('excludes web_extract, adapts description to enabled tools, and enforces read-only sandbox, keyed asks, path guards and policy', async () => {
    expect(SANDBOX_ALLOWED_TOOLS).not.toContain('web_extract');

    await writeFile(join(hermesHome, 'auth.json'), '{"token":"secret"}', 'utf8');
    await writeFile(join(work, '.env'), 'SECRET=1\n', 'utf8');

    // 1. Read-only sandbox + policy with keyed ask on web_search and Bash blocked
    const asker = createTurnAsker();
    const askedKeys: string[] = [];
    const policy = parseToolPolicy({
      rules: [
        { tools: [EXECUTE_CODE_TOOL_NAME, 'Read', 'Write', 'Edit'], action: 'allow' },
        { tools: 'web_search', action: 'approve', key: 'web.browse' },
      ],
      default: 'block',
    });

    let registry: ToolRegistry | null = null;
    const execTool = createExecuteCodeTool({ registry: () => registry });
    registry = createTurnRegistry({
      policy,
      sandbox: 'read-only',
      hermesHome,
      extra: [makeFakeWebSearchTool(), execTool],
    });

    // Dynamic description omits write_file, patch (read-only sandbox) and terminal (blocked by policy)
    const desc = execTool.description;
    expect(desc).toContain('read_file');
    expect(desc).toContain('web_search');
    expect(desc).not.toContain('write_file(');
    expect(desc).not.toContain('patch(');
    expect(desc).not.toContain('terminal(');
    expect(desc).not.toContain('web_extract');

    const ctx = makeCtx({
      sandbox: 'read-only',
      policy,
      ask: async (req) => {
        askedKeys.push(req.keyId);
        return { allow: false, reason: 'denied-by-test', message: 'Person declined web search.' };
      },
    });

    // Nested read_file on $HERMES_HOME/auth.json and .env are refused; web_search triggers keyed ask and returns error
    const probeRes = await registry.execute(
      {
        name: EXECUTE_CODE_TOOL_NAME,
        input: {
          code: `
import json
from hermes_tools import read_file, web_search
r_auth = read_file(${JSON.stringify(join(hermesHome, 'auth.json'))})
r_env = read_file(".env")
r_web = web_search("test")
print(json.dumps({"auth_err": "error" in r_auth, "env_err": "error" in r_env, "web_err": r_web.get("error", "")}))
`,
        },
      },
      ctx,
    );
    expect(probeRes.ok).toBe(true);
    const probeBody = JSON.parse(probeRes.output) as { output: string };
    const probeOut = JSON.parse(probeBody.output.trim()) as {
      auth_err: boolean;
      env_err: boolean;
      web_err: string;
    };
    expect(probeOut.auth_err).toBe(true);
    expect(probeOut.env_err).toBe(true);
    expect(probeOut.web_err).toContain('declined');
    expect(askedKeys).toEqual(['web.browse']);

    // Importing web_extract fails with an actionable hint
    const extractAttempt = await registry.execute(
      { name: EXECUTE_CODE_TOOL_NAME, input: { code: 'from hermes_tools import web_extract' } },
      ctx,
    );
    expect(extractAttempt.ok).toBe(false);
    const extractBody = JSON.parse(extractAttempt.output) as { hint?: string };
    expect(extractBody.hint).toContain('web_extract');

    // Trying to run with cwd inside $HERMES_HOME or forbiddenPaths is refused
    const badCwd = await execTool.run({ code: 'print(1)' }, makeCtx({ cwd: hermesHome }));
    expect(badCwd.ok).toBe(false);
    expect(badCwd.outcome.error).toBe('denied');

    const forbiddenDir = join(root, 'private');
    await mkdir(forbiddenDir, { recursive: true });
    const badForbidden = await execTool.run(
      { code: 'print(1)' },
      makeCtx({ cwd: forbiddenDir, forbiddenPaths: [forbiddenDir] }),
    );
    expect(badForbidden.ok).toBe(false);
    expect(badForbidden.outcome.error).toBe('denied');

    // Capped / reply-only policy blocks execute_code fail-closed
    const blockedPolicy = parseToolPolicy({ rules: [{ tools: 'Read', action: 'allow' }], default: 'block' });
    const blockedReg = createTurnRegistry({ policy: blockedPolicy, extra: [execTool] });
    const blockedRes = await blockedReg.execute(
      { name: EXECUTE_CODE_TOOL_NAME, input: { code: 'print(1)' } },
      makeCtx({ policy: blockedPolicy, ask: asker.ask }),
    );
    expect(blockedRes.ok).toBe(false);
    expect(blockedRes.outcome.error).toBe('denied');
  });

  it('gives a script read_file’s plain text without line numbers and the file’s line count', async () => {
    await writeFile(join(work, 'config.json'), '{\n  "port": 8080\n}\n', 'utf8');
    const rows = Array.from({ length: 30 }, (_, i) => `row ${i + 1}`).join('\n');
    await writeFile(join(work, 'rows.txt'), `${rows}\n`, 'utf8');

    const ctx = makeCtx();
    let registry: ToolRegistry | null = null;
    const execTool = createExecuteCodeTool({ registry: () => registry });
    registry = createTurnRegistry({
      policy: ctx.policy,
      sandbox: ctx.sandbox,
      hermesHome,
      extra: [execTool],
    });

    const code = `
import json
from hermes_tools import read_file
cfg = read_file("config.json")
part = read_file("rows.txt", offset=1, limit=10)
print(json.dumps({
    "port": json.loads(cfg["text"])["port"],
    "total": cfg["total_lines"],
    "part_total": part["total_lines"],
    "part_last": part["text"].splitlines()[-1],
}))
`;
    const res = await registry.execute({ name: EXECUTE_CODE_TOOL_NAME, input: { code } }, ctx);
    expect(res.ok, res.output).toBe(true);
    const body = JSON.parse(res.output) as { output: string };
    expect(JSON.parse(body.output.trim())).toEqual({
      port: 8080,
      total: 3,
      part_total: 30,
      part_last: 'row 10',
    });
  });

  it('stops a tool call the script started when the script times out', async () => {
    let nestedStopped = false;
    const tool = createExecuteCodeTool({
      allowedTools: ['terminal'],
      killGraceMs: 50,
      // Stands in for a long command: it ends only when its own signal says the script is over.
      dispatchTool: (_name, _args, nestedCtx) =>
        new Promise((resolve) => {
          nestedCtx.signal.addEventListener(
            'abort',
            () => {
              nestedStopped = true;
              resolve({ error: 'stopped' });
            },
            { once: true },
          );
        }),
    });

    const res = await tool.run(
      { code: 'from hermes_tools import terminal\nterminal("sleep 600")', timeout: 1 },
      makeCtx(),
    );
    expect(nestedStopped).toBe(true);
    expect((JSON.parse(res.output) as { status: string }).status).toBe('timeout');
  });

  it('stops a tool call the script started when the script’s process dies by itself', async () => {
    const pidFile = join(root, 'script.pid');
    let nestedStopped = false;
    const tool = createExecuteCodeTool({
      allowedTools: ['terminal'],
      killGraceMs: 50,
      // The script's process is killed from outside while this call runs, as the kernel's OOM killer would.
      dispatchTool: async (_name, _args, nestedCtx) => {
        process.kill(Number(await readFile(pidFile, 'utf8')), 'SIGKILL');
        return new Promise((resolve) => {
          nestedCtx.signal.addEventListener(
            'abort',
            () => {
              nestedStopped = true;
              resolve({ error: 'stopped' });
            },
            { once: true },
          );
        });
      },
    });

    const res = await tool.run(
      {
        code: `import os\nopen(${JSON.stringify(pidFile)}, "w").write(str(os.getpid()))\nfrom hermes_tools import terminal\nterminal("sleep 600")`,
      },
      makeCtx(),
    );
    expect(nestedStopped).toBe(true);
    expect((JSON.parse(res.output) as { status: string }).status).toBe('error');
  });

  it('gives Stop time for the script’s clean-up, as long as a command gets', () => {
    expect(createExecuteCodeTool().abortGraceMs ?? 0).toBeGreaterThanOrEqual(
      createCommandTool().abortGraceMs ?? 1,
    );
    expect(createExecuteCodeTool({ killGraceMs: 2000 }).abortGraceMs ?? 0).toBeGreaterThan(2000);
  });

  it('enforces maxToolCalls budget, redacts secrets before head/tail truncation, and emits actionable failure hints', async () => {
    const calls: string[] = [];
    const tool = createExecuteCodeTool({
      allowedTools: ['read_file'],
      maxToolCalls: 2,
      dispatchTool: async (name, args) => {
        calls.push(`${name}:${String(args.path)}`);
        return { content: 'ok', text: 'ok', total_lines: 1 };
      },
    });

    // Exceeding maxToolCalls refuses the 3rd call
    const budgetRes = await tool.run(
      {
        code: `
import json
from hermes_tools import read_file
a = read_file("1")
b = read_file("2")
c = read_file("3")
print(json.dumps({"c": c}))
`,
      },
      makeCtx(),
    );
    expect(budgetRes.ok).toBe(true);
    const budgetBody = JSON.parse(budgetRes.output) as { output: string; tool_calls_made: number };
    expect(budgetBody.tool_calls_made).toBe(2);
    expect(calls).toEqual(['read_file:1', 'read_file:2']);
    expect(JSON.parse(budgetBody.output.trim()).c.error).toContain('Tool call limit reached (2)');

    // >50 KB stdout: secret redacted BEFORE head/tail truncation
    const bigRes = await tool.run(
      {
        code: `
print("HEAD sk-ant-secretvalue1234567890")
print("A" * 65000)
print("TAIL ghp_1234567890abcdefghij123456")
`,
      },
      makeCtx(),
    );
    expect(bigRes.ok).toBe(true);
    const bigBody = JSON.parse(bigRes.output) as {
      output: string;
      stdout_truncated: boolean;
      stdout_bytes_total: number;
      stdout_bytes_omitted: number;
    };
    expect(bigBody.stdout_truncated).toBe(true);
    expect(bigBody.stdout_bytes_total).toBeGreaterThan(MAX_STDOUT_BYTES);
    expect(bigBody.stdout_bytes_omitted).toBeGreaterThan(0);
    expect(bigBody.output).toContain('HEAD [redacted]');
    expect(bigBody.output).toContain('TAIL [redacted]');
    expect(bigBody.output).not.toContain('sk-ant-secretvalue1234567890');
    expect(bigBody.output).not.toContain('ghp_1234567890abcdefghij123456');

    // Misdirected `command` parameter redirects to Bash
    const wrongParam = await tool.run({ command: 'ls -la' }, makeCtx());
    expect(wrongParam.ok).toBe(false);
    expect(wrongParam.output).toContain('Bash');

    // Failure hints: NameError for helper, ModuleNotFoundError, string-indexing dict
    const helperErr = await tool.run({ code: 'json_parse("{}")' }, makeCtx());
    expect(helperErr.ok).toBe(false);
    expect(JSON.parse(helperErr.output).hint).toContain('from hermes_tools import json_parse');

    const modErr = await tool.run({ code: 'import nonexistent_whombat_mod_xyz' }, makeCtx());
    expect(modErr.ok).toBe(false);
    expect(JSON.parse(modErr.output).hint).toContain('nonexistent_whombat_mod_xyz');

    const strIdxErr = await tool.run({ code: 'x = "abc"; x["content"]' }, makeCtx());
    expect(strIdxErr.ok).toBe(false);
    expect(JSON.parse(strIdxErr.output).hint).toContain('DICTS');
  });

  it('kills process group and writes cgroup.kill on AbortSignal Stop and on timeout, and handles missing/refusing launcher', async () => {
    const cgroupRoot = join(root, 'cgroups');
    await mkdir(cgroupRoot, { recursive: true });
    const cgLauncher = join(root, 'cg-launcher.sh');
    await writeFile(
      cgLauncher,
      `#!/bin/sh\nmkdir -p "${cgroupRoot}/c-$WHOMBAT_COMMAND_ID"\n: > "${cgroupRoot}/c-$WHOMBAT_COMMAND_ID/cgroup.kill"\nexec "$@"\n`,
      'utf8',
    );
    await chmod(cgLauncher, 0o755);

    const tool = createExecuteCodeTool({ killGraceMs: 40 });
    const ac = new AbortController();
    let sawStarted = false;
    const runPromise = tool.run(
      {
        code: `
import signal, time
signal.signal(signal.SIGTERM, signal.SIG_IGN)
print("READY", flush=True)
time.sleep(30)
`,
      },
      makeCtx({
        signal: ac.signal,
        env: {
          PATH: process.env.PATH,
          HERMES_HOME: hermesHome,
          [COMMANDS_NODE_ENV]: '/bin/sh',
          [COMMANDS_LAUNCHER_ENV]: cgLauncher,
          [COMMANDS_CGROUP_ENV]: cgroupRoot,
        },
        onOutput(chunk) {
          if (!sawStarted && chunk.includes('READY')) {
            sawStarted = true;
            ac.abort();
          }
        },
      }),
    );

    const abortedRes = await runPromise;
    expect(abortedRes.ok).toBe(false);
    expect(abortedRes.outcome.error).toBe('cancelled');
    const abortedBody = JSON.parse(abortedRes.output) as { status: string };
    expect(abortedBody.status).toBe('interrupted');

    const entries = await readdir(cgroupRoot);
    expect(entries.length).toBe(1);
    const killVal = await readFile(join(cgroupRoot, entries[0] as string, 'cgroup.kill'), 'utf8');
    expect(killVal).toBe('1');

    // Timeout case (1s)
    const timedOut = await tool.run({ code: 'import time; time.sleep(10)', timeout: 1 }, makeCtx());
    expect(timedOut.ok).toBe(false);
    const timeoutBody = JSON.parse(timedOut.output) as { status: string; error: string };
    expect(timeoutBody.status).toBe('timeout');
    expect(timeoutBody.error).toContain('timed out');

    // Missing launcher fails cleanly
    const noLauncher = await tool.run({ code: 'print(1)' }, makeCtx({ env: { PATH: process.env.PATH } }));
    expect(noLauncher.ok).toBe(false);
    expect(noLauncher.output).toContain('not configured');

    // Launcher refusal (exit 126) returns structured error
    const refuseLauncher = join(root, 'refuse.sh');
    await writeFile(refuseLauncher, '#!/bin/sh\necho "Blocked by host guard" >&2\nexit 126\n', 'utf8');
    await chmod(refuseLauncher, 0o755);
    const refused = await tool.run(
      { code: 'print(1)' },
      makeCtx({
        env: {
          PATH: process.env.PATH,
          [COMMANDS_NODE_ENV]: '/bin/sh',
          [COMMANDS_LAUNCHER_ENV]: refuseLauncher,
        },
      }),
    );
    expect(refused.ok).toBe(false);
    const refBody = JSON.parse(refused.output) as { exit_code: number; error: string };
    expect(refBody.exit_code).toBe(126);
    expect(refBody.error).toContain('Blocked by host guard');
  });
});
