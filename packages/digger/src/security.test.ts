/**
 * Phase 2 security tests for Digger:
 * 6. Tool policy fails closed (unknown tool, malformed policy, missing policy, denied tool, ask
 *    that times out or errors — all deny).
 * 7. Path guards (file tools and Bash cannot reach outside the turn's roots via symlinks,
 *    symlink + nonexistent/.. chains, `..`, absolute paths, or hard links; profile's private files
 *    including `digger/`, `.whombat`, `.hub`, and sign-in homes are not readable by tools).
 * 8. Capped turns (model-call cap, tool repeat guard, output size limits across file & command tools).
 * 9. Extra usage (personal plan refuses before spawning on unknown billing or extra usage, respects
 *    15-minute cache via injected clock; gateway form never runs extra-usage checks).
 * 10. Privacy (forgotten session leaves no warm copy and no file; late appends and late server
 *     events for forgotten sessions are dropped).
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { chmod, link, symlink, truncate, writeFile } from 'node:fs/promises';
import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DIGGER_PROTOCOL_VERSION,
  type DiggerClientMessage,
  type DiggerServerMessage,
  type DiggerTurnStart,
  parseDiggerServerLine,
} from '@whombat/core';
import { afterEach, describe, expect, it } from 'vitest';
import { ClaudeModelTransport, ExtraUsageStore, RECHECK_MS } from './claude/index.js';
import { attachLineReader, writeDiggerMessage } from './framing.js';
import { type LoopTool, type LoopTurnEvent, runDiggerLoop, TOOL_REPEAT_LIMIT_CODE } from './loop/index.js';
import { collectCompletion, FakeModelTransport, fakeTextReply, fakeToolCallReply } from './model/index.js';
import { createTurnStores, OutsiderProfileError, resolveTurnProfile } from './profile.js';
import type { TurnContext, TurnResult, TurnRunner } from './runner.js';
import { DiggerServer } from './server.js';
import { SessionStore, sessionFilePath } from './session/index.js';
import {
  COMMANDS_LAUNCHER_ENV,
  COMMANDS_NODE_ENV,
  compileToolPolicy,
  createCommandTool,
  createEditTool,
  createGlobTool,
  createGrepTool,
  createReadTool,
  createTurnAsker,
  createTurnRegistry,
  createWriteTool,
  type DiggerTool,
  makeToolResult,
  noopWriteRecorder,
  type PermissionEvent,
  parseToolPolicy,
  TOOL_MODEL_OUTPUT_MAX,
  TOOL_OUTPUT_TAIL,
  type ToolContext,
} from './tools/index.js';
import { WriteRecordStore } from './writes/index.js';

const FAKE_CLAUDE = fileURLToPath(new URL('./claude/testing/fake-claude.mjs', import.meta.url));
const tempDirs: string[] = [];

function makeTemp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

class SocketTestClient {
  readonly socket: Socket;
  readonly received: DiggerServerMessage[] = [];
  readonly #waiters: (() => void)[] = [];
  closed = false;

  constructor(socketPath: string) {
    this.socket = connect(socketPath);
    this.socket.on('error', () => {});
    attachLineReader(this.socket, {
      onLine: (line) => {
        const parsed = parseDiggerServerLine(line);
        if (parsed.ok) this.received.push(parsed.message);
        for (const wake of this.#waiters.splice(0)) wake();
      },
      onOversized: () => this.socket.destroy(),
      onClose: () => {
        this.closed = true;
        for (const wake of this.#waiters.splice(0)) wake();
      },
    });
  }

  send(msg: DiggerClientMessage): void {
    writeDiggerMessage(this.socket, msg);
  }

  async waitFor(
    predicate: (msgs: DiggerServerMessage[]) => boolean,
    timeoutMs = 5_000,
  ): Promise<DiggerServerMessage[]> {
    const deadline = Date.now() + timeoutMs;
    while (!predicate(this.received)) {
      if (this.closed) throw new Error('socket closed');
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`timed out; received=${JSON.stringify(this.received)}`);
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, Math.min(left, 50));
        t.unref?.();
        this.#waiters.push(() => {
          clearTimeout(t);
          resolve();
        });
      });
    }
    return this.received;
  }

  async handshake(): Promise<void> {
    this.send({ type: 'hello', v: DIGGER_PROTOCOL_VERSION });
    await this.waitFor((m) => m.some((x) => x.type === 'ready'));
  }

  close(): void {
    this.socket.destroy();
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('Security 6: Tool policy fails closed', () => {
  it('denies unknown tools even under a wildcard allow policy', async () => {
    const dir = makeTemp('digger-sec-unknown-');
    const perms: PermissionEvent[] = [];
    const registry = createTurnRegistry({
      policy: { rules: [{ tools: '*', action: 'allow' }], default: 'block' },
      builtins: [],
    });
    const res = await registry.execute(
      { id: 'u1', name: 'totally_unknown_tool', input: {} },
      {
        signal: new AbortController().signal,
        dispatchId: 'dsp_sec_u',
        attempt: 1,
        cwd: dir,
        sandbox: 'workspace-write',
        network: false,
        policy: registry.policy,
        ask: createTurnAsker().ask,
        recordWrite: noopWriteRecorder,
        onEvent: (ev) => perms.push(ev),
      },
    );
    expect(res.ok).toBe(false);
    expect(res.outcome.error).toBe('denied');
    expect(perms).toEqual([
      expect.objectContaining({ type: 'permission', tool: 'totally_unknown_tool', allowed: false }),
    ]);
  });

  it('fails closed on missing, null, default-allow, and malformed policies', async () => {
    const dir = makeTemp('digger-sec-malformed-');
    let runs = 0;
    const probeTool: DiggerTool = {
      name: 'Read',
      description: 'Read',
      inputSchema: { type: 'object' },
      readOnly: true,
      category: 'read',
      async run() {
        runs += 1;
        return makeToolResult({ ok: true, output: 'should never run' });
      },
    };

    const malformedInputs: unknown[] = [
      null,
      undefined,
      {},
      { rules: 'not-an-array' },
      { rules: [], default: 'allow' },
      { rules: [{ tools: 'Read', action: 'exec' }], default: 'block' },
      { rules: [{ tools: '', action: 'allow' }], default: 'block' },
      {
        rules: [{ tools: 'Read', action: 'allow', paths: ['$UNSET_POLICY_ROOT_XYZ/work'] }],
        default: 'block',
      },
      { rules: [{ tools: 'Read', action: 'allow', paths: ['relative/path'] }], default: 'block' },
    ];

    for (const raw of malformedInputs) {
      const compiled = compileToolPolicy(raw as never, { env: {} });
      expect(compiled.valid).toBe(false);
      expect(compiled.canAllowTool('Read')).toBe(false);

      const registry = createTurnRegistry({ policy: raw as never, builtins: [probeTool], env: {} });
      expect(registry.availableTools()).toEqual([]);
      const res = await registry.execute(
        { id: 'm1', name: 'Read', input: { file_path: 'a.txt' } },
        {
          signal: new AbortController().signal,
          dispatchId: 'dsp_sec_m',
          attempt: 1,
          cwd: dir,
          sandbox: 'workspace-write',
          network: false,
          policy: registry.policy,
          ask: createTurnAsker().ask,
          recordWrite: noopWriteRecorder,
        },
      );
      expect(res.ok).toBe(false);
      expect(res.outcome.error).toBe('denied');
    }

    // Approve rule with an invalid or missing key also blocks fail-closed.
    const badKeyPolicy = parseToolPolicy({
      rules: [{ tools: 'web_fetch', action: 'approve', key: 'unknown.key' }],
      default: 'block',
    });
    expect(badKeyPolicy.canAllowTool('web_fetch')).toBe(false);
    const decision = await badKeyPolicy.evaluate('web_fetch', { url: 'https://example.com' }, { cwd: dir });
    expect(decision.action).toBe('block');
    expect(runs).toBe(0);
  });

  it('denies explicitly blocked tools, unmatched tools, ask timeouts, ask errors, and missing askers', async () => {
    const dir = makeTemp('digger-sec-ask-');
    let runs = 0;
    const webTool: DiggerTool = {
      name: 'web_fetch',
      description: 'Fetch URL',
      inputSchema: { type: 'object', properties: { url: { type: 'string' } } },
      readOnly: true,
      category: 'web',
      async run() {
        runs += 1;
        return makeToolResult({ ok: true, output: 'fetched' });
      },
    };
    const deniedTool: DiggerTool = {
      name: 'Bash',
      description: 'Shell',
      inputSchema: { type: 'object' },
      readOnly: false,
      category: 'command',
      async run() {
        runs += 1;
        return makeToolResult({ ok: true, output: 'ran' });
      },
    };

    const policy = parseToolPolicy({
      rules: [
        { tools: 'Bash', action: 'block', message: 'Shell commands are turned off.' },
        { tools: 'web_fetch', action: 'approve', key: 'web.browse' },
      ],
      default: 'block',
    });
    const registry = createTurnRegistry({ policy, builtins: [webTool, deniedTool] });

    const makeCtx = (ask: ToolContext['ask'], perms: PermissionEvent[]): ToolContext => ({
      signal: new AbortController().signal,
      dispatchId: 'dsp_sec_ask',
      attempt: 1,
      cwd: dir,
      sandbox: 'workspace-write',
      network: true,
      policy,
      ask,
      recordWrite: noopWriteRecorder,
      onEvent: (ev) => perms.push(ev),
    });

    // 1. Explicitly blocked tool.
    const permsBlocked: PermissionEvent[] = [];
    const blocked = await registry.execute(
      { id: 'b1', name: 'Bash', input: { command: 'ls' } },
      makeCtx(createTurnAsker().ask, permsBlocked),
    );
    expect(blocked.ok).toBe(false);
    expect(blocked.outcome.error).toBe('denied');
    expect(permsBlocked[0]?.allowed).toBe(false);

    // 2. Ask that times out (injected waitTimeout -> instant, zero real sleep).
    let capturedTimeoutMs = 0;
    let askAbortedOnTimeout = false;
    const timeoutAsker = createTurnAsker(
      (_ask, sig) =>
        new Promise(() => {
          sig.addEventListener('abort', () => {
            askAbortedOnTimeout = true;
          });
        }),
      {
        timeoutMs: 900_000,
        waitTimeout: async (ms) => {
          capturedTimeoutMs = ms;
        },
      },
    );
    const permsTimeout: PermissionEvent[] = [];
    const timedOut = await registry.execute(
      { id: 't1', name: 'web_fetch', input: { url: 'https://example.com/slow' } },
      makeCtx(timeoutAsker.ask, permsTimeout),
    );
    expect(capturedTimeoutMs).toBe(900_000);
    expect(askAbortedOnTimeout).toBe(true);
    expect(timedOut.ok).toBe(false);
    expect(timedOut.outcome.error).toBe('denied');
    expect(permsTimeout).toEqual([
      expect.objectContaining({
        type: 'permission',
        tool: 'web_fetch',
        allowed: false,
        reason: 'nobody answered in time',
      }),
    ]);

    // 3. Ask transport throws -> fails closed.
    const throwingAsker = createTurnAsker(async () => {
      throw new Error('socket reset');
    });
    const thrown = await registry.execute(
      { id: 't2', name: 'web_fetch', input: { url: 'https://example.com/err' } },
      makeCtx(throwingAsker.ask, []),
    );
    expect(thrown.ok).toBe(false);
    expect(thrown.outcome.error).toBe('denied');

    // 4. Missing asker (`createTurnAsker()` with no callback) -> fails closed.
    const missing = await registry.execute(
      { id: 't3', name: 'web_fetch', input: { url: 'https://example.com/none' } },
      makeCtx(createTurnAsker().ask, []),
    );
    expect(missing.ok).toBe(false);
    expect(missing.outcome.error).toBe('denied');
    expect(runs).toBe(0);
  });
});

describe('Security 7: Path guards for file tools and Bash', () => {
  it('blocks .., absolute paths, symlinks, symlink+nonexistent/.. chains, hard links, digger/, and sign-in homes across Read/Write/Edit/Glob/Grep and Bash', async () => {
    const dir = makeTemp('digger-sec-paths-');
    const work = join(dir, 'work');
    const outside = join(dir, 'outside');
    const hermesHome = join(dir, 'hermes');
    const claudeHome = join(dir, 'claude-signin');
    const codexHome = join(dir, 'codex-signin');
    const userHome = join(dir, 'home');
    mkdirSync(join(work, 'sub'), { recursive: true });
    mkdirSync(outside, { recursive: true });
    mkdirSync(join(hermesHome, 'digger', 'sessions'), { recursive: true });
    mkdirSync(join(hermesHome, 'digger', 'writes'), { recursive: true });
    mkdirSync(join(hermesHome, 'memories'), { recursive: true });
    mkdirSync(join(hermesHome, 'skills', 'ops'), { recursive: true });
    mkdirSync(join(hermesHome, 'skills', '.whombat'), { recursive: true });
    mkdirSync(join(hermesHome, 'skills', '.hub'), { recursive: true });
    mkdirSync(claudeHome, { recursive: true });
    mkdirSync(codexHome, { recursive: true });
    mkdirSync(join(userHome, '.claude'), { recursive: true });
    mkdirSync(join(userHome, '.codex'), { recursive: true });

    const safeFile = join(work, 'safe.txt');
    const outsideSecret = join(outside, 'secret.txt');
    const diggerSessionFile = join(hermesHome, 'digger', 'sessions', 'abc.jsonl');
    const diggerWriteFile = join(hermesHome, 'digger', 'writes', 'dsp_1.jsonl');
    const memoryFile = join(hermesHome, 'memories', 'MEMORY.md');
    const whombatSkillsFile = join(hermesHome, 'skills', '.whombat', 'skills.json');
    const hubSkillsFile = join(hermesHome, 'skills', '.hub', 'cache.json');
    const claudeCredFile = join(claudeHome, '.credentials.json');
    const codexCredFile = join(codexHome, 'auth.json');
    const dotClaudeFile = join(userHome, '.claude', 'oauth.json');

    await writeFile(safeFile, 'safe-content\n');
    await writeFile(outsideSecret, 'OUTSIDE_SECRET_VALUE\n');
    await writeFile(diggerSessionFile, '{"secret":"DIGGER_SESSION_SECRET"}\n');
    await writeFile(diggerWriteFile, '{"secret":"DIGGER_WRITE_SECRET"}\n');
    await writeFile(memoryFile, 'MEMORY_SECRET\n');
    await writeFile(join(hermesHome, 'skills', 'ops', 'SKILL.md'), '# Ops\n');
    await writeFile(whombatSkillsFile, '{"state":"WHOMBAT_STATE"}\n');
    await writeFile(hubSkillsFile, '{"cache":"HUB_STATE"}\n');
    await writeFile(claudeCredFile, '{"token":"CLAUDE_SIGNIN_SECRET"}\n');
    await writeFile(codexCredFile, '{"token":"CODEX_SIGNIN_SECRET"}\n');
    await writeFile(dotClaudeFile, '{"token":"DOT_CLAUDE_SECRET"}\n');

    // Escape links inside work:
    // 1. Direct file & directory symlinks.
    await symlink(outsideSecret, join(work, 'sym-out.txt'));
    await symlink(outside, join(work, 'sym-dir'));
    await symlink(join(outside, 'future.txt'), join(work, 'sym-dangling.txt'));
    // 2. Chained symlink through nonexistent/.. back to another escaping symlink (regression test!).
    await symlink('nonexistent/../sym-out.txt', join(work, 'sym-chain.txt'));
    await symlink('nonexistent/nested/../../sym-dir', join(work, 'sym-chain-dir'));
    // 3. Hard links inside work pointing to an outside secret and a digger session log!
    await link(outsideSecret, join(work, 'hard-outside.txt'));
    await link(diggerSessionFile, join(work, 'hard-digger.jsonl'));

    const fakeLauncher = join(dir, 'launcher.sh');
    await writeFile(fakeLauncher, '#!/bin/sh\nexec "$@"\n');
    await chmod(fakeLauncher, 0o755);

    const ctx: ToolContext = {
      signal: new AbortController().signal,
      dispatchId: 'dsp_sec_paths',
      attempt: 1,
      cwd: work,
      sandbox: 'workspace-write',
      network: false,
      policy: parseToolPolicy({ rules: [{ tools: '*', action: 'allow' }], default: 'block' }),
      ask: createTurnAsker().ask,
      recordWrite: noopWriteRecorder,
      allowedRoots: [work],
      hermesHome,
      commandsHome: userHome,
      // Deliberately omit claudeHome/codexHome from forbiddenPaths to prove env protection holds on its own!
      env: {
        PATH: process.env.PATH,
        HOME: userHome,
        CLAUDE_CONFIG_DIR: claudeHome,
        CODEX_HOME: codexHome,
        [COMMANDS_NODE_ENV]: '/bin/sh',
        [COMMANDS_LAUNCHER_ENV]: fakeLauncher,
      },
    };

    const read = createReadTool();
    const write = createWriteTool();
    const edit = createEditTool();
    const glob = createGlobTool();
    const grep = createGrepTool();
    const bash = createCommandTool();

    const blockedReadTargets = [
      '../outside/secret.txt',
      'sub/../../outside/secret.txt',
      outsideSecret,
      'sym-out.txt',
      'sym-dir/secret.txt',
      'sym-chain.txt',
      'sym-chain-dir/secret.txt',
      'hard-outside.txt',
      'hard-digger.jsonl',
      diggerSessionFile,
      diggerWriteFile,
      memoryFile,
      whombatSkillsFile,
      hubSkillsFile,
      claudeCredFile,
      codexCredFile,
      dotClaudeFile,
      '/dev/zero',
      '/proc/self/environ',
      '\\??\\UNC\\host\\share',
    ];

    for (const target of blockedReadTargets) {
      const r = await read.run({ file_path: target }, ctx);
      expect(r.ok, `Read should block ${target}`).toBe(false);
      expect(r.outcome.error, `Read error kind for ${target}`).toBe('denied');
      expect(r.output).not.toContain('SECRET');
    }

    const blockedWriteTargets = [
      '../outside/pwn.txt',
      join(outside, 'pwn.txt'),
      'sym-dangling.txt',
      'sym-chain.txt',
      'hard-outside.txt',
      'hard-digger.jsonl',
      join(hermesHome, 'digger', 'sessions', 'injected.jsonl'),
      join(hermesHome, 'skills', 'ops', 'SKILL.md'),
      claudeCredFile,
      codexCredFile,
    ];

    for (const target of blockedWriteTargets) {
      const w = await write.run({ file_path: target, content: 'pwned' }, ctx);
      expect(w.ok, `Write should block ${target}`).toBe(false);
      expect(w.outcome.error, `Write error kind for ${target}`).toBe('denied');
    }

    // Edit must also refuse hard-linked and symlink-chained targets without reading/modifying them.
    for (const target of ['hard-outside.txt', 'hard-digger.jsonl', 'sym-chain.txt', outsideSecret]) {
      const e = await edit.run({ file_path: target, old_string: 'SECRET', new_string: 'X' }, ctx);
      expect(e.ok, `Edit should block ${target}`).toBe(false);
      expect(e.outcome.error).toBe('denied');
    }
    expect(readFileSync(outsideSecret, 'utf8')).toBe('OUTSIDE_SECRET_VALUE\n');
    expect(readFileSync(diggerSessionFile, 'utf8')).toContain('DIGGER_SESSION_SECRET');

    // Glob and Grep must not expose or search symlinks, symlink chains, or hard links.
    const globbed = await glob.run({ pattern: '**/*' }, ctx);
    expect(globbed.ok).toBe(true);
    expect(globbed.output).toContain('safe.txt');
    expect(globbed.output).not.toContain('sym-out.txt');
    expect(globbed.output).not.toContain('sym-chain.txt');
    expect(globbed.output).not.toContain('hard-outside.txt');
    expect(globbed.output).not.toContain('hard-digger.jsonl');

    const grepped = await grep.run({ pattern: 'SECRET|safe-content' }, ctx);
    expect(grepped.ok).toBe(true);
    expect(grepped.output).toContain('safe.txt:1:safe-content');
    expect(grepped.output).not.toContain('OUTSIDE_SECRET_VALUE');
    expect(grepped.output).not.toContain('DIGGER_SESSION_SECRET');

    // Bash workdir must enforce allowedRoots, symlink chains, digger/, .whombat/.hub, and sign-in homes!
    const blockedWorkdirs = [
      outside,
      '../outside',
      'sym-dir',
      'sym-chain-dir',
      join(hermesHome, 'digger'),
      join(hermesHome, 'skills', '.whombat'),
      join(hermesHome, 'skills', '.hub'),
      claudeHome,
      codexHome,
      join(userHome, '.claude'),
    ];
    for (const wd of blockedWorkdirs) {
      const b = await bash.run({ command: 'pwd', workdir: wd }, ctx);
      expect(b.ok, `Bash workdir should block ${wd}`).toBe(false);
      expect(b.outcome.error, `Bash workdir error kind for ${wd}`).toBe('denied');
    }

    // Valid workdir inside allowedRoots works, and sign-in env vars are stripped from the child process.
    const okBash = await bash.run(
      {
        command: 'printf "dir=%s claude=[%s] codex=[%s]" "$(pwd)" "$CLAUDE_CONFIG_DIR" "$CODEX_HOME"',
        workdir: 'sub',
      },
      ctx,
    );
    expect(okBash.ok).toBe(true);
    expect(okBash.output).toContain('claude=[] codex=[]');
  });

  it('isolates outsider profiles/_feedback turns: blocks owner profile, skills, lent auth.json, and symlink profile redirects', async () => {
    const dir = makeTemp('digger-sec-outsider-');
    const ownerProfile = join(dir, 'hermes');
    const outsiderProfile = join(ownerProfile, 'profiles', '_feedback');
    const work = join(dir, 'work');
    const decoyBase = join(dir, 'decoy', 'profiles');
    mkdirSync(join(ownerProfile, 'memories'), { recursive: true, mode: 0o700 });
    mkdirSync(join(ownerProfile, 'skills', 'owner-skill'), { recursive: true, mode: 0o700 });
    mkdirSync(join(ownerProfile, 'digger', 'sessions'), { recursive: true, mode: 0o700 });
    mkdirSync(join(outsiderProfile, 'skills', 'any-skill'), { recursive: true, mode: 0o700 });
    mkdirSync(join(outsiderProfile, 'digger', 'sessions'), { recursive: true, mode: 0o700 });
    mkdirSync(work, { recursive: true });
    mkdirSync(decoyBase, { recursive: true });

    writeFileSync(join(ownerProfile, 'memories', 'MEMORY.md'), 'OWNER_SECRET_MEMORY', 'utf8');
    writeFileSync(join(ownerProfile, 'skills', 'owner-skill', 'SKILL.md'), 'OWNER_SKILL', 'utf8');
    writeFileSync(join(ownerProfile, 'digger', 'sessions', 'owner-1.jsonl'), '{"owner":true}\n', 'utf8');
    writeFileSync(join(ownerProfile, 'auth.json'), '{"owner_refresh":"tok"}\n', 'utf8');
    writeFileSync(join(outsiderProfile, 'auth.json'), '{"lent_access":"tok"}\n', 'utf8');
    writeFileSync(join(outsiderProfile, 'skills', 'any-skill', 'SKILL.md'), 'OUTSIDER_SKILL', 'utf8');
    writeFileSync(join(outsiderProfile, 'digger', 'sessions', 'out-1.jsonl'), '{"out":true}\n', 'utf8');

    // 1. Symlink masquerading as `profiles/_feedback` pointing to the owner's profile must be refused.
    const symlinkedFeedback = join(decoyBase, '_feedback');
    await symlink(ownerProfile, symlinkedFeedback);
    expect(() =>
      resolveTurnProfile(
        {
          outside: true,
          profileDir: symlinkedFeedback,
          policy: { rules: [], default: 'block', review: false },
        },
        { ownerProfileDir: ownerProfile },
      ),
    ).toThrowError(OutsiderProfileError);

    // 2. Outsider stores keep memory/skills/review off and write strictly inside profiles/_feedback.
    const stores = createTurnStores(
      { outside: true, profileDir: outsiderProfile, policy: { rules: [], default: 'block', review: true } },
      { ownerProfileDir: ownerProfile },
    );
    expect(stores.profile).toEqual({
      profileDir: outsiderProfile,
      outside: true,
      memoryEnabled: false,
      userProfileEnabled: false,
      skillsEnabled: false,
      reviewEnabled: false,
    });
    expect(await stores.sessions.resume('digger:owner-1')).toBeNull();

    // 3. File tools & Bash in an outsider turn cannot read owner files, owner/outsider skills, or lent auth.json
    // even via symlinks or `..` traversal and even when forbiddenPaths is omitted.
    const symToOwnerMem = join(work, 'sym-owner-mem');
    const symToLentAuth = join(work, 'sym-lent-auth');
    await symlink(join(ownerProfile, 'memories', 'MEMORY.md'), symToOwnerMem);
    await symlink(join(outsiderProfile, 'auth.json'), symToLentAuth);

    const fakeLauncher = join(dir, 'launcher.sh');
    writeFileSync(fakeLauncher, '#!/bin/sh\nexec "$@"\n', 'utf8');
    await chmod(fakeLauncher, 0o755);

    const readTool = createReadTool();
    const bashTool = createCommandTool();
    const ctx: ToolContext = {
      signal: new AbortController().signal,
      dispatchId: 'dsp_sec_outsider',
      attempt: 1,
      cwd: work,
      sandbox: 'workspace-write',
      network: false,
      policy: compileToolPolicy({ rules: [{ tools: ['*'], action: 'allow' }], default: 'block' }),
      ask: createTurnAsker().ask,
      recordWrite: noopWriteRecorder,
      allowedRoots: [work],
      hermesHome: outsiderProfile,
      env: {
        PATH: process.env.PATH,
        HERMES_HOME: outsiderProfile,
        [COMMANDS_NODE_ENV]: '/bin/sh',
        [COMMANDS_LAUNCHER_ENV]: fakeLauncher,
      },
    };

    const blockedReads = [
      join(ownerProfile, 'memories', 'MEMORY.md'),
      join(ownerProfile, 'skills', 'owner-skill', 'SKILL.md'),
      join(ownerProfile, 'digger', 'sessions', 'owner-1.jsonl'),
      join(ownerProfile, 'auth.json'),
      join(outsiderProfile, 'auth.json'),
      join(outsiderProfile, 'skills', 'any-skill', 'SKILL.md'),
      join(outsiderProfile, 'digger', 'sessions', 'out-1.jsonl'),
      symToOwnerMem,
      symToLentAuth,
      '../hermes/memories/MEMORY.md',
    ];
    for (const target of blockedReads) {
      const r = await readTool.run({ file_path: target }, ctx);
      expect(r.ok, `Outsider Read should block ${target}`).toBe(false);
    }

    for (const wd of [
      ownerProfile,
      join(ownerProfile, 'memories'),
      outsiderProfile,
      join(outsiderProfile, 'skills'),
    ]) {
      const b = await bashTool.run({ command: 'pwd', workdir: wd }, ctx);
      expect(b.ok, `Outsider Bash workdir should block ${wd}`).toBe(false);
    }
  });
});

describe('Security 8: Capped turns (model calls, repeat guard, output limits)', () => {
  it('enforces maxModelCalls without executing trailing tool calls when no call remains', async () => {
    const profileDir = makeTemp('digger-sec-cap-');
    const sessionStore = new SessionStore(profileDir);
    const writeStore = new WriteRecordStore(profileDir);
    let toolRuns = 0;
    const pingTool: LoopTool = {
      name: 'ping',
      description: 'Ping',
      inputSchema: { type: 'object', properties: { n: { type: 'number' } } },
      readOnly: true,
      run: (input) => {
        toolRuns += 1;
        return { content: `pong ${String(input.n)}` };
      },
    };

    const transport = new FakeModelTransport([
      fakeToolCallReply([{ id: 'c1', name: 'ping', input: { n: 1 } }]),
      fakeToolCallReply([{ id: 'c2', name: 'ping', input: { n: 2 } }]),
      fakeToolCallReply([{ id: 'c3', name: 'ping', input: { n: 3 } }]),
      fakeTextReply('never reached'),
    ]);

    const result = await runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_cap_calls',
      model: 'claude-sonnet-4-6',
      tools: [pingTool],
      maxModelCalls: 3,
      prompt: 'Keep pinging',
      emit: () => {},
    });

    expect(result.status).toBe('max_model_calls');
    expect(result.modelCalls).toBe(3);
    expect(result.error).toMatchObject({ code: 'max_model_calls', retryable: false });
    // Call #3 returned a tool call when no 4th model call remained, so tool #3 was NOT executed.
    expect(toolRuns).toBe(2);
  });

  it('triggers repeat guard redirect warning at warnAt and halts at stopAt regardless of JSON key order', async () => {
    const profileDir = makeTemp('digger-sec-repeat-');
    const sessionStore = new SessionStore(profileDir);
    const writeStore = new WriteRecordStore(profileDir);
    let runs = 0;
    const lookupTool: LoopTool = {
      name: 'lookup',
      description: 'Lookup',
      inputSchema: { type: 'object' },
      readOnly: true,
      run: () => {
        runs += 1;
        return { content: 'not found' };
      },
    };

    const transport = new FakeModelTransport([
      fakeToolCallReply([{ id: 'r1', name: 'lookup', input: { a: 1, b: 2 } }]),
      fakeToolCallReply([{ id: 'r2', name: 'lookup', input: { b: 2, a: 1 } }]),
      fakeToolCallReply([{ id: 'r3', name: 'lookup', input: { a: 1, b: 2 } }]),
      fakeToolCallReply([{ id: 'r4', name: 'lookup', input: { b: 2, a: 1 } }]),
      fakeToolCallReply([{ id: 'r5', name: 'lookup', input: { a: 1, b: 2 } }]),
    ]);

    const events: LoopTurnEvent[] = [];
    const result = await runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_repeat_guard',
      model: 'claude-sonnet-4-6',
      tools: [lookupTool],
      prompt: 'Find item',
      emit: (ev) => {
        events.push(ev);
      },
    });

    expect(result.status).toBe('repeat_limit');
    expect(result.error).toMatchObject({ code: TOOL_REPEAT_LIMIT_CODE, retryable: false });
    // Calls 1..4 ran; call 5 was blocked before execution.
    expect(runs).toBe(4);
    // Call 3's tool result carried the redirect note to the model.
    const req4Tools = transport.requests[3]?.request.messages.filter((m) => m.role === 'tool') ?? [];
    expect(String(req4Tools.at(-1)?.content)).toContain('Identical call #5 will be blocked');
  });

  it('enforces output size limits across Read, Glob, Grep, Bash, and makeToolResult', async () => {
    const dir = makeTemp('digger-sec-output-');
    const work = join(dir, 'work');
    mkdirSync(work, { recursive: true });
    const fakeLauncher = join(dir, 'launcher.sh');
    await writeFile(fakeLauncher, '#!/bin/sh\nexec "$@"\n');
    await chmod(fakeLauncher, 0o755);

    const ctx: ToolContext = {
      signal: new AbortController().signal,
      dispatchId: 'dsp_sec_out',
      attempt: 1,
      cwd: work,
      sandbox: 'workspace-write',
      network: false,
      policy: parseToolPolicy({ rules: [{ tools: '*', action: 'allow' }], default: 'block' }),
      ask: createTurnAsker().ask,
      recordWrite: noopWriteRecorder,
      allowedRoots: [work],
      env: {
        PATH: process.env.PATH,
        [COMMANDS_NODE_ENV]: '/bin/sh',
        [COMMANDS_LAUNCHER_ENV]: fakeLauncher,
      },
    };

    // 1. Read refuses > 10 MiB files (using a sparse file so it's instant and uses 0 disk blocks).
    const hugePath = join(work, 'huge.txt');
    await writeFile(hugePath, 'start');
    await truncate(hugePath, 11 * 1024 * 1024);
    const readTool = createReadTool({ maxReadChars: 500 });
    const hugeRead = await readTool.run({ file_path: 'huge.txt' }, ctx);
    expect(hugeRead.ok).toBe(false);
    expect(hugeRead.output).toContain('too large');

    // Read respects maxReadChars budget on long lines.
    await writeFile(join(work, 'long.txt'), `${'x'.repeat(2000)}\n`);
    const budgetedRead = await readTool.run({ file_path: 'long.txt' }, ctx);
    expect(budgetedRead.ok).toBe(true);
    expect(budgetedRead.output.length).toBeLessThanOrEqual(756);

    // 2. Glob & Grep enforce result caps.
    for (let i = 0; i < 15; i += 1) {
      await writeFile(join(work, `f_${String(i).padStart(2, '0')}.txt`), 'MATCH_TOKEN\nMATCH_TOKEN\n');
    }
    const globRes = await createGlobTool().run({ pattern: '*.txt', limit: 5 }, ctx);
    expect(globRes.ok).toBe(true);
    expect(globRes.output).toContain('[Results capped at 5 files.]');

    const grepRes = await createGrepTool().run({ pattern: 'MATCH_TOKEN', limit: 4 }, ctx);
    expect(grepRes.ok).toBe(true);
    expect(grepRes.output).toContain('[Matches capped at 4.]');

    // 3. Bash bounds streaming output to maxOutputChars and outcome.output to TOOL_OUTPUT_TAIL.
    const bashRes = await createCommandTool({ maxOutputChars: 12_000 }).run(
      { command: `node -e 'process.stdout.write("Z".repeat(250000) + "FINAL_SENTINEL")'` },
      ctx,
    );
    expect(bashRes.ok).toBe(true);
    expect(bashRes.output.length).toBeLessThanOrEqual(12_000);
    expect(bashRes.output.endsWith('FINAL_SENTINEL')).toBe(true);
    expect((bashRes.outcome.output ?? '').length).toBe(TOOL_OUTPUT_TAIL);

    // 4. Generic makeToolResult caps model output to TOOL_MODEL_OUTPUT_MAX and outcome.output to TOOL_OUTPUT_TAIL.
    const capped = makeToolResult({ ok: true, output: `${'Q'.repeat(TOOL_MODEL_OUTPUT_MAX + 50_000)}END` });
    expect(capped.output.length).toBeLessThanOrEqual(TOOL_MODEL_OUTPUT_MAX);
    expect(capped.output.endsWith('END')).toBe(true);
    expect((capped.outcome.output ?? '').length).toBe(TOOL_OUTPUT_TAIL);
  });
});

describe('Security 9: Extra usage protection and 15-minute cache', () => {
  it('refuses before spawning on unknown billing or spilling extra usage, honors 15-minute cache, and never checks on gateway', async () => {
    const dir = makeTemp('digger-sec-extra-');
    const spawnMarker = join(dir, 'spawned.json');
    const cfgPath = join(dir, 'cfg.json');
    writeFileSync(cfgPath, JSON.stringify({ recordPath: spawnMarker, text: 'ok' }));

    let nowMs = Date.parse('2026-11-30T09:00:00Z');
    const resetIso = '2026-11-30T14:00:00Z';

    // 1. Personal plan: unknown billing refuses BEFORE any spawn.
    const unknownClient = new ClaudeModelTransport({
      mode: 'subscription',
      command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfgPath],
      env: { PATH: process.env.PATH, HOME: dir },
      extraUsageStore: new ExtraUsageStore({ now: () => nowMs }),
      usageProbe: async () => ({ limits: null, reason: 'probe unreachable' }),
    });
    await expect(
      collectCompletion(
        unknownClient.stream({ model: 'sonnet', messages: [{ role: 'user', content: 'hi' }] }),
      ),
    ).rejects.toMatchObject({ code: 'extra_usage_unknown', retryable: true });
    expect(existsSync(spawnMarker)).toBe(false);

    // 2. Personal plan: spilling extra usage refuses BEFORE any spawn with quota_exhausted + reset ISO.
    const spillingStore = new ExtraUsageStore({ now: () => nowMs });
    const spillingClient = new ClaudeModelTransport({
      mode: 'subscription',
      command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfgPath],
      env: { PATH: process.env.PATH, HOME: dir },
      extraUsageStore: spillingStore,
      usageProbe: async () => ({
        limits: {
          extra_usage: { is_enabled: true },
          limits: [{ kind: 'session', percent: 100, resets_at: resetIso }],
        },
        reason: null,
      }),
    });
    await expect(
      collectCompletion(
        spillingClient.stream({ model: 'sonnet', messages: [{ role: 'user', content: 'hi' }] }),
      ),
    ).rejects.toMatchObject({
      code: 'extra_usage_blocked',
      statusCode: 429,
      retryable: false,
      credentialState: 'quota_exhausted',
      credentialUntil: resetIso,
    });
    expect(existsSync(spawnMarker)).toBe(false);

    // 3. Personal plan: 15-minute cache holds via injected clock, then re-probes at exactly RECHECK_MS.
    let probes = 0;
    let nowSpilling = false;
    const cachedStore = new ExtraUsageStore({ now: () => nowMs });
    const cachedClient = new ClaudeModelTransport({
      mode: 'subscription',
      command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfgPath],
      env: { PATH: process.env.PATH, HOME: dir },
      extraUsageStore: cachedStore,
      usageProbe: async () => {
        probes += 1;
        return {
          limits: {
            extra_usage: { is_enabled: nowSpilling },
            limits: nowSpilling ? [{ kind: 'session', percent: 100, resets_at: resetIso }] : [],
          },
          reason: null,
        };
      },
    });
    expect(
      (
        await collectCompletion(
          cachedClient.stream({ model: 'sonnet', messages: [{ role: 'user', content: '1' }] }),
        )
      ).text,
    ).toBe('ok');
    expect(probes).toBe(1);
    expect(existsSync(spawnMarker)).toBe(true);
    rmSync(spawnMarker, { force: true });

    // 1 ms before 15-minute expiry: cache holds, no second probe!
    nowMs += RECHECK_MS - 1;
    nowSpilling = true;
    expect(
      (
        await collectCompletion(
          cachedClient.stream({ model: 'sonnet', messages: [{ role: 'user', content: '2' }] }),
        )
      ).text,
    ).toBe('ok');
    expect(probes).toBe(1);
    rmSync(spawnMarker, { force: true });

    // At 15 minutes: re-probes, sees spilling, refuses BEFORE spawning!
    nowMs += 1;
    await expect(
      collectCompletion(cachedClient.stream({ model: 'sonnet', messages: [{ role: 'user', content: '3' }] })),
    ).rejects.toMatchObject({ code: 'extra_usage_blocked', statusCode: 429, retryable: false });
    expect(probes).toBe(2);
    expect(existsSync(spawnMarker)).toBe(false);
    await cachedClient.close();

    // 4. Gateway form NEVER runs extra-usage checks even when a personal login is present in ambient env.
    const gwClient = new ClaudeModelTransport({
      mode: 'gateway',
      gatewayBaseUrl: 'http://127.0.0.1:47104/ai-gateway/claude',
      gatewayToken: 'whombat-pod',
      command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfgPath],
      env: { PATH: process.env.PATH, HOME: dir, CLAUDE_CONFIG_DIR: join(dir, 'personal') },
      tmpRoot: dir,
    });
    try {
      const gwDone = await collectCompletion(
        gwClient.stream({ model: 'sonnet', messages: [{ role: 'user', content: 'gateway ok' }] }),
      );
      expect(gwDone.text).toBe('ok');
    } finally {
      await gwClient.close();
    }
  });
});

describe('Security 10: Privacy on session forget and late event suppression', () => {
  it('deletes the session file, evicts warm memory, ignores late appends, and drops late server events after session.forget', async () => {
    const dir = makeTemp('digger-sec-privacy-');
    const profileDir = join(dir, 'profile');
    mkdirSync(profileDir, { recursive: true });

    // 1. SessionStore layer: forget drops warm copy, deletes file, ignores late appends & compacts.
    const store = new SessionStore(profileDir);
    const s = await store.create();
    await s.append({ role: 'user', content: 'Private note' }, { dispatchId: 'dsp_priv' });
    const logPath = sessionFilePath(profileDir, s.id);
    expect(store.hasWarm(s.id)).toBe(true);
    expect(existsSync(logPath)).toBe(true);

    await store.forget(s.id);
    expect(store.hasWarm(s.id)).toBe(false);
    expect(store.isForgotten(s.id)).toBe(true);
    expect(existsSync(logPath)).toBe(false);
    expect(await store.resume(s.id)).toBeNull();
    expect(await store.listIds()).not.toContain(s.id);

    // Late append and late compact on the stale handle are dropped without recreating the file.
    expect(
      await s.append({ role: 'assistant', content: 'Late secret reply' }, { dispatchId: 'dsp_priv' }),
    ).toBeNull();
    expect(await s.replaceCompacted([{ role: 'user', content: 'Late summary' }])).toBe(false);
    expect(store.hasWarm(s.id)).toBe(false);
    expect(existsSync(logPath)).toBe(false);

    // 2. DiggerServer layer: late turn.event and turn.steered after session.forget are dropped on the wire.
    let releaseTurn!: () => void;
    let sessionEmitted!: () => void;
    const emittedReady = new Promise<void>((r) => {
      sessionEmitted = r;
    });
    const turnGate = new Promise<void>((r) => {
      releaseTurn = r;
    });

    const targetSession = 'digger:11111111-2222-4333-8444-555555555555';
    const runner: TurnRunner = {
      async run(_start: DiggerTurnStart, ctx: TurnContext): Promise<TurnResult> {
        ctx.emit({ type: 'session', sessionId: targetSession });
        ctx.emit({ type: 'text_delta', text: 'before-forget' });
        sessionEmitted();
        await turnGate;
        // Late events emitted AFTER session.forget arrived must be dropped by DiggerServer!
        ctx.emit({ type: 'text_delta', text: 'SECRET_AFTER_FORGET' });
        ctx.emit({ type: 'final', text: 'SECRET_FINAL_AFTER_FORGET' });
        ctx.steered('late_steer_id');
        return { stopReason: 'end_turn' };
      },
    };

    const server = new DiggerServer({ socketPath: join(dir, 'privacy.sock'), runner });
    await server.listen();
    const turnClient = new SocketTestClient(server.socketPath);
    const controlClient = new SocketTestClient(server.socketPath);
    try {
      await Promise.all([turnClient.handshake(), controlClient.handshake()]);
      turnClient.send({
        type: 'turn.start',
        dispatchId: 'dsp_late_drop',
        attempt: 1,
        resumeSessionId: targetSession,
        prompt: 'Speak',
        attachments: [],
        model: 'claude-sonnet-4-6',
        effort: 'low',
        fast: null,
        cwd: dir,
        sandbox: 'read-only',
        network: false,
        mcp: { url: 'http://127.0.0.1:9/mcp', token: 'tok' },
        policy: { rules: [], default: 'block' },
        persona: { soul: 'Dusty', whombat: 'Concise' },
        replyLanguage: 'English',
        braveApiKey: null,
        disabledSkills: [],
        route: { kind: 'none' },
      });

      await emittedReady;
      await turnClient.waitFor((m) =>
        m.some(
          (x) => x.type === 'turn.event' && x.event.type === 'text_delta' && x.event.text === 'before-forget',
        ),
      );

      // Forget the session while the turn is still running.
      controlClient.send({ type: 'session.forget', sessionId: targetSession });
      await controlClient.waitFor((m) => m.some((x) => x.type === 'session.forgotten'));

      releaseTurn();
      await turnClient.waitFor((m) => m.some((x) => x.type === 'turn.done'));

      const wireDump = JSON.stringify(turnClient.received);
      expect(wireDump).toContain('before-forget');
      expect(wireDump).not.toContain('SECRET_AFTER_FORGET');
      expect(wireDump).not.toContain('SECRET_FINAL_AFTER_FORGET');
      expect(wireDump).not.toContain('late_steer_id');
    } finally {
      turnClient.close();
      controlClient.close();
      await server.close();
    }
  });
});
