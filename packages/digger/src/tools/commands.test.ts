import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTurnAsker } from './asks';
import {
  buildLauncherEnv,
  COMMAND_ID_ENV,
  COMMANDS_CGROUP_ENV,
  COMMANDS_LAUNCHER_ENV,
  COMMANDS_NODE_ENV,
  createCommandTool,
  resolveCommandLauncher,
  runLaunchedCommand,
  TURN_SESSION_ENV,
} from './commands';
import { parseToolPolicy } from './policy';
import { TOOL_OUTPUT_TAIL, type ToolContext } from './types';
import { noopWriteRecorder } from './writes';

let root = '';
let work = '';
let fakeLauncher = '';

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  const asker = createTurnAsker();
  return {
    signal: new AbortController().signal,
    dispatchId: 'dsp_cmd_1',
    attempt: 1,
    cwd: work,
    sandbox: 'workspace-write',
    network: false,
    policy: parseToolPolicy({ rules: [{ tools: 'Bash', action: 'allow' }], default: 'block' }),
    ask: asker.ask,
    recordWrite: noopWriteRecorder,
    turnSession: 'digger:sess-123',
    env: {
      PATH: process.env.PATH,
      [COMMANDS_NODE_ENV]: '/bin/sh',
      [COMMANDS_LAUNCHER_ENV]: fakeLauncher,
    },
    ...overrides,
  };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'digger-cmd-'));
  work = join(root, 'work');
  await mkdir(work, { recursive: true });
  fakeLauncher = join(root, 'fake-launcher.sh');
  await writeFile(fakeLauncher, '#!/bin/sh\nexec "$@"\n', 'utf8');
  await chmod(fakeLauncher, 0o755);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('launcher environment sanitization', () => {
  it('strips provider credentials, MCP tokens, Vault MCP vars and NODE_USE_ENV_PROXY while preserving safe vars', () => {
    const env = buildLauncherEnv(
      {
        PATH: '/usr/bin:/bin',
        GIT_AUTHOR_NAME: 'Dusty',
        MAX_THINKING_TOKENS: '1024',
        NODE_USE_ENV_PROXY: '1',
        WHOMBAT_TURN_SESSION: 'planted-stale-session',
        CLAUDE_CONFIG_DIR: '/secret/claude',
        CODEX_HOME: '/secret/codex',
        ANTHROPIC_API_KEY: 'sk-ant-secret',
        ANTHROPIC_BASE_URL: 'https://gateway.example.com',
        OPENAI_API_KEY: 'sk-oa-secret',
        CLAUDE_CODE_OAUTH_TOKEN: 'oat-secret',
        WHOMBAT_MCP_TOKEN: 'wat_secret',
        WHOMBAT_VAULT_MCP_0_URL: 'https://vault.example.com/mcp',
        BRAVE_SEARCH_API_KEY: 'brave-secret',
        AWS_SECRET_ACCESS_KEY: 'aws-secret',
        MY_CUSTOM_PASSWORD: 'pw',
      },
      { turnSession: 'digger:sess-real', commandId: '0123456789abcdef' },
    );

    expect(env.PATH).toBe('/usr/bin:/bin');
    expect(env.GIT_AUTHOR_NAME).toBe('Dusty');
    expect(env.MAX_THINKING_TOKENS).toBe('1024');
    expect(env[TURN_SESSION_ENV]).toBe('digger:sess-real');
    expect(env[COMMAND_ID_ENV]).toBe('0123456789abcdef');

    for (const secretKey of [
      'NODE_USE_ENV_PROXY',
      'CLAUDE_CONFIG_DIR',
      'CODEX_HOME',
      'ANTHROPIC_API_KEY',
      'ANTHROPIC_BASE_URL',
      'OPENAI_API_KEY',
      'CLAUDE_CODE_OAUTH_TOKEN',
      'WHOMBAT_MCP_TOKEN',
      'WHOMBAT_VAULT_MCP_0_URL',
      'BRAVE_SEARCH_API_KEY',
      'AWS_SECRET_ACCESS_KEY',
      'MY_CUSTOM_PASSWORD',
    ]) {
      expect(env[secretKey], secretKey).toBeUndefined();
    }
  });

  it('returns null from resolveCommandLauncher when env vars are missing or invalid', () => {
    expect(resolveCommandLauncher({})).toBeNull();
    expect(
      resolveCommandLauncher({
        [COMMANDS_NODE_ENV]: '/bin/sh',
        [COMMANDS_LAUNCHER_ENV]: join(root, 'missing.mjs'),
      }),
    ).toBeNull();
    expect(
      resolveCommandLauncher({ [COMMANDS_NODE_ENV]: '/bin/sh', [COMMANDS_LAUNCHER_ENV]: fakeLauncher }),
    ).toEqual({
      node: '/bin/sh',
      script: fakeLauncher,
    });
  });
});

describe('Bash command tool via launcher', () => {
  it('invokes the launcher with bash -c, passes WHOMBAT_TURN_SESSION and strips credentials', async () => {
    const argvLog = join(root, 'argv.txt');
    const envLog = join(root, 'env.txt');
    const spyLauncher = join(root, 'spy-launcher.sh');
    await writeFile(
      spyLauncher,
      `#!/bin/sh\nprintf '%s\\n' "$@" > "${argvLog}"\nenv > "${envLog}"\nexec "$@"\n`,
      'utf8',
    );
    await chmod(spyLauncher, 0o755);

    const tool = createCommandTool();
    const res = await tool.run(
      { command: 'printf "hi from digger"' },
      makeCtx({
        turnSession: 'digger:turn-42',
        env: {
          PATH: process.env.PATH,
          [COMMANDS_NODE_ENV]: '/bin/sh',
          [COMMANDS_LAUNCHER_ENV]: spyLauncher,
          [TURN_SESSION_ENV]: 'planted',
          ANTHROPIC_API_KEY: 'sk-ant',
          WHOMBAT_MCP_TOKEN: 'wat_123',
          NODE_USE_ENV_PROXY: '1',
          WHOMBAT_KEEP_PLAIN: 'yes',
        },
      }),
    );

    expect(res.ok).toBe(true);
    expect(res.outcome.exitCode).toBe(0);
    expect(res.output).toContain('hi from digger');

    const argvLines = (await readFile(argvLog, 'utf8')).trim().split('\n');
    expect(argvLines).toEqual(['bash', '-c', 'printf "hi from digger"']);

    const envText = await readFile(envLog, 'utf8');
    expect(envText).toContain('WHOMBAT_TURN_SESSION=digger:turn-42');
    expect(envText).toContain('WHOMBAT_KEEP_PLAIN=yes');
    expect(envText).toMatch(/WHOMBAT_COMMAND_ID=[0-9a-f]{16}/);
    expect(envText).not.toContain('ANTHROPIC_API_KEY=');
    expect(envText).not.toContain('WHOMBAT_MCP_TOKEN=');
    expect(envText).not.toContain('NODE_USE_ENV_PROXY=');
    expect(envText).not.toContain('WHOMBAT_TURN_SESSION=planted');
  });

  it('caps streaming output to maxOutputChars and caps outcome.output to TOOL_OUTPUT_TAIL', async () => {
    const tool = createCommandTool({ maxOutputChars: 1200 });
    const res = await tool.run(
      { command: `node -e 'process.stdout.write("A".repeat(4000) + "TAIL_MARKER")'` },
      makeCtx(),
    );

    expect(res.ok).toBe(true);
    expect(res.output.length).toBeLessThanOrEqual(1200);
    expect(res.output).toContain('[output truncated');
    expect(res.output.endsWith('TAIL_MARKER')).toBe(true);
    expect((res.outcome.output ?? '').length).toBeLessThanOrEqual(TOOL_OUTPUT_TAIL);

    // Larger model cap still tail-caps outcome.output to TOOL_OUTPUT_TAIL (8000).
    const wide = createCommandTool({ maxOutputChars: 20_000 });
    const wideRes = await wide.run(
      { command: `node -e 'process.stdout.write("B".repeat(12000) + "END_MARK")'` },
      makeCtx(),
    );
    expect(wideRes.ok).toBe(true);
    expect(wideRes.output.length).toBeGreaterThan(TOOL_OUTPUT_TAIL);
    expect((wideRes.outcome.output ?? '').length).toBe(TOOL_OUTPUT_TAIL);
    expect(wideRes.outcome.output?.endsWith('END_MARK')).toBe(true);
  });

  it('reports non-zero exit codes (including guard refusal exit 126)', async () => {
    const refuseLauncher = join(root, 'refuse-launcher.sh');
    await writeFile(
      refuseLauncher,
      '#!/bin/sh\necho "whombat: a person said no; it did not run." >&2\nexit 126\n',
      'utf8',
    );
    await chmod(refuseLauncher, 0o755);

    const tool = createCommandTool({ launcher: { node: '/bin/sh', script: refuseLauncher } });
    const res = await tool.run({ command: 'git push' }, makeCtx());
    expect(res.ok).toBe(false);
    expect(res.outcome.exitCode).toBe(126);
    expect(res.outcome.error).toBe('error');
    expect(res.output).toContain('said no');
  });

  it('kills a running command cleanly when Stop aborts the signal', async () => {
    const controller = new AbortController();
    let markReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      markReady = resolve;
    });
    const tool = createCommandTool({ killGraceMs: 100 });
    const runPromise = tool.run(
      { command: 'echo READY; sleep 30' },
      makeCtx({
        signal: controller.signal,
        onOutput(chunk) {
          if (chunk.includes('READY')) markReady();
        },
      }),
    );
    await ready;
    controller.abort();

    const res = await runPromise;
    expect(res.ok).toBe(false);
    expect(res.outcome.error).toBe('cancelled');
  });

  it('force-kills a stubborn launcher that ignores SIGTERM by writing cgroup.kill and sending SIGKILL', async () => {
    const cgroupRoot = join(root, 'cgroups');
    await mkdir(cgroupRoot, { recursive: true });
    const stubborn = join(root, 'stubborn-launcher.sh');
    await writeFile(
      stubborn,
      `#!/bin/sh
mkdir -p "$WHOMBAT_COMMANDS_CGROUP/c-$WHOMBAT_COMMAND_ID"
trap "" TERM
echo STUBBORN_READY
sleep 30
`,
      'utf8',
    );
    await chmod(stubborn, 0o755);

    const controller = new AbortController();
    let signalReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      signalReady = resolve;
    });

    const tool = createCommandTool({ killGraceMs: 80 });
    const runPromise = tool.run(
      { command: 'sleep 30' },
      makeCtx({
        signal: controller.signal,
        env: {
          PATH: process.env.PATH,
          [COMMANDS_NODE_ENV]: '/bin/sh',
          [COMMANDS_LAUNCHER_ENV]: stubborn,
          [COMMANDS_CGROUP_ENV]: cgroupRoot,
        },
        onOutput(chunk) {
          if (chunk.includes('STUBBORN_READY')) signalReady();
        },
      }),
    );

    await ready;
    controller.abort();
    const res = await runPromise;
    expect(res.ok).toBe(false);
    expect(res.outcome.error).toBe('cancelled');

    const cgroupDirs = await readdir(cgroupRoot);
    expect(cgroupDirs).toHaveLength(1);
    const killContents = await readFile(join(cgroupRoot, cgroupDirs[0] as string, 'cgroup.kill'), 'utf8');
    expect(killContents).toBe('1');
  });

  it('fails closed when the commands launcher is not configured and refuses profile workdirs', async () => {
    const tool = createCommandTool();
    const missing = await tool.run({ command: 'echo hi' }, makeCtx({ env: { PATH: process.env.PATH } }));
    expect(missing.ok).toBe(false);
    expect(missing.outcome.error).toBe('error');

    const hermesHome = join(root, 'hermes');
    await mkdir(hermesHome, { recursive: true });
    const badDir = await tool.run({ command: 'pwd', workdir: hermesHome }, makeCtx({ hermesHome }));
    expect(badDir.ok).toBe(false);
    expect(badDir.outcome.error).toBe('denied');
  });

  it('kills a command that exceeds its timeout and streams both stdout and stderr', async () => {
    const streams: Array<{ stream: 'stdout' | 'stderr'; chunk: string }> = [];
    const res = await runLaunchedCommand({
      launcher: { node: '/bin/sh', script: fakeLauncher },
      command: 'echo out-line; echo err-line >&2; sleep 30',
      workdir: work,
      timeoutMs: 120,
      maxOutputChars: 8000,
      killGraceMs: 50,
      ctx: makeCtx({
        onOutput(chunk, stream) {
          streams.push({ stream, chunk });
        },
      }),
    });

    expect(res.ok).toBe(false);
    expect(res.outcome.error).toBe('error');
    expect(res.output).toContain('timed out');
    expect(streams.some((s) => s.stream === 'stdout' && s.chunk.includes('out-line'))).toBe(true);
    expect(streams.some((s) => s.stream === 'stderr' && s.chunk.includes('err-line'))).toBe(true);
  });
});
