#!/usr/bin/env node
/**
 * Scriptable fake `claude` executable for Digger's Claude client and gate tests.
 * Reads configuration via `--fake-config <json-path>` (so strict `cliEnv` filtering can be tested
 * untouched) and records argv, filtered env, stdin frames, settings body, and system prompt.
 */
import { spawn } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

const argv = process.argv.slice(2);

function optValue(flag) {
  const idx = argv.indexOf(flag);
  return idx !== -1 && idx + 1 < argv.length ? argv[idx + 1] : null;
}

const configPath = optValue('--fake-config');
const config = configPath && existsSync(configPath) ? JSON.parse(readFileSync(configPath, 'utf8')) : {};

if (argv.includes('--version')) {
  process.stdout.write(`${config.version ?? '2.1.302 (Claude Code)'}\n`);
  process.exit(0);
}

// `claude auth status --json`: the CLI's own answer about its login, exit 0 signed in and 1 not, like Claude Code 2.1.
if (argv[0] === 'auth' || (argv.includes('auth') && argv.includes('status'))) {
  const status = config.authStatus ?? { loggedIn: true, authMethod: 'claude.ai' };
  process.stdout.write(`${JSON.stringify(status)}\n`);
  process.exit(status.loggedIn ? 0 : 1);
}

const emit = (obj) => {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
};

const recordPath = optValue('--fake-record') ?? config.recordPath ?? null;
const settingsPath = optValue('--settings');
const systemPath = optValue('--system-prompt-file');
const settingsJson =
  settingsPath && existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, 'utf8')) : null;
const systemText = systemPath && existsSync(systemPath) ? readFileSync(systemPath, 'utf8') : null;

const recorded = {
  pid: process.pid,
  argv,
  cwd: process.cwd(),
  env: { ...process.env },
  settings: settingsJson,
  extraBody: settingsJson?.env?.CLAUDE_CODE_EXTRA_BODY
    ? JSON.parse(settingsJson.env.CLAUDE_CODE_EXTRA_BODY)
    : null,
  systemPrompt: systemText,
  stdinFrames: [],
  grandchildPids: [],
};

function saveRecord() {
  if (!recordPath) return;
  mkdirSync(dirname(recordPath), { recursive: true });
  writeFileSync(recordPath, JSON.stringify(recorded, null, 2), 'utf8');
}

// Optional startup delay (used by gate tests to simulate Claude Code cold-start cost before stdin).
const startupDelayMs = Number(config.startupDelayMs ?? 0);
const startupReadyAt = Date.now() + startupDelayMs;

async function waitStartup() {
  const rem = startupReadyAt - Date.now();
  if (rem > 0) await new Promise((r) => setTimeout(r, rem));
}

if (config.stderrLines) {
  for (const line of config.stderrLines) {
    process.stderr.write(`${line}\n`);
  }
}

if (config.spawnGrandchildren) {
  const pidsFile = config.pidsFile;
  // Spawn a direct child that itself spawns a `setsid`/detached grandchild, both sleeping indefinitely.
  const childCode = `
    import { spawn } from 'node:child_process';
    import { writeFileSync } from 'node:fs';
    const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000)'], {
      detached: true,
      stdio: 'ignore',
    });
    g.unref();
    if (process.argv[1]) {
      writeFileSync(process.argv[1], JSON.stringify({ parent: ${process.pid}, child: process.pid, grandchild: g.pid }));
    }
    setInterval(() => {}, 60000);
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', childCode, pidsFile ?? ''], {
    stdio: 'ignore',
  });
  recorded.grandchildPids.push(child.pid);
  saveRecord();
  if (config.waitForPidsFile && pidsFile) {
    const deadline = Date.now() + 5000;
    while (!existsSync(pidsFile) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
  }
}

function hangForever() {
  setInterval(() => {}, 60_000);
  return new Promise(() => {});
}

if (config.hangBeforeRead) {
  saveRecord();
  if (config.readyFile) writeFileSync(config.readyFile, String(process.pid), 'utf8');
  await hangForever();
}

if (config.invalidStdoutLine) {
  saveRecord();
  process.stdout.write(`${config.invalidStdoutLine}\n`);
  process.exit(0);
}

const rl = createInterface({ input: process.stdin });

for await (const rawLine of rl) {
  if (!rawLine.trim()) continue;
  const frame = JSON.parse(rawLine);
  recorded.stdinFrames.push(frame);
  saveRecord();

  if (frame.type === 'control_request') {
    await waitStartup();
    const subtype = frame.request?.subtype;
    if (subtype === 'get_usage') {
      if (config.usageHang) {
        await hangForever();
      }
      if (config.usageEmpty) {
        process.exit(0);
      }
      if (config.usageError) {
        emit({
          type: 'control_response',
          response: { subtype: 'error', request_id: frame.request_id, error: config.usageError },
        });
        process.exit(0);
      }
      emit({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: frame.request_id,
          response: config.usageResponse ?? {
            rate_limits_available: true,
            rate_limits: { extra_usage: { is_enabled: false }, limits: [] },
          },
        },
      });
      process.exit(0);
    }
    emit({
      type: 'control_response',
      response: { subtype: 'success', request_id: frame.request_id, response: {} },
    });
    continue;
  }

  if (frame.type === 'assistant') {
    // Assistant frames are replayed conversation history, never a query trigger.
    continue;
  }

  if (frame.shouldQuery === false) {
    if (config.exitBeforeAck) {
      process.exit(config.exitCode ?? 2);
    }
    if (config.hangBeforeAck) {
      if (config.readyFile) writeFileSync(config.readyFile, String(process.pid), 'utf8');
      await hangForever();
    }
    if (config.badReplayAck) {
      emit({ type: 'result', num_turns: 1, is_error: false });
      process.exit(0);
    }
    emit({ type: 'result', num_turns: 0, is_error: false });
    continue;
  }

  // Final query frame.
  await waitStartup();

  // Claude Code names the model it resolved (`--model default` included) on its init line.
  if (config.initModel) {
    emit({ type: 'system', subtype: 'init', model: config.initModel, session_id: 'fake-session' });
  }

  if (config.hangAfterQuery) {
    if (config.readyFile) writeFileSync(config.readyFile, String(process.pid), 'utf8');
    await hangForever();
  }

  if (config.rateLimitEvent) {
    emit({
      type: 'rate_limit_event',
      rate_limit_info: config.rateLimitEvent,
      uuid: 'fake-rl-uuid',
      session_id: 'fake-session',
    });
  }

  if (config.nativeError) {
    emit({
      type: 'assistant',
      error: config.nativeError.code,
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: config.nativeError.text }],
      },
    });
    emit({ type: 'stream_event', event: { type: 'message_stop' } });
    emit({
      type: 'result',
      subtype: 'error',
      is_error: true,
      usage: { input_tokens: 0, output_tokens: 0 },
    });
    process.exit(config.exitCode ?? 1);
  }

  if (config.mode === 'relay') {
    await runThroughRelay(recorded.stdinFrames);
    break;
  }

  // Direct scripted response without contacting relay.
  await runDirectScripted(recorded.stdinFrames);
  break;
}

saveRecord();

async function runThroughRelay(frames) {
  const baseUrl = process.env.ANTHROPIC_BASE_URL;
  let auth = process.env.ANTHROPIC_AUTH_TOKEN;
  if (!auth && config.readCredentialsAtQuery && process.env.CLAUDE_CONFIG_DIR) {
    const credsPath = join(process.env.CLAUDE_CONFIG_DIR, '.credentials.json');
    if (existsSync(credsPath)) {
      if (config.refuseSymlinkCredentials && lstatSync(credsPath).isSymbolicLink()) {
        process.stderr.write('refused-symlink\n');
        process.exit(1);
      }
      try {
        const parsed = JSON.parse(readFileSync(credsPath, 'utf8'));
        if (typeof parsed?.claudeAiOauth?.accessToken === 'string') {
          auth = parsed.claudeAiOauth.accessToken;
        }
      } catch {
        // ignore malformed fixture
      }
    }
    if (config.atomicWriteCredentialsAtQuery && existsSync(credsPath)) {
      const lockDir = join(process.env.CLAUDE_CONFIG_DIR, '.storage-write.lock');
      mkdirSync(lockDir, { mode: 0o700 });
      try {
        const tmpFile = join(process.env.CLAUDE_CONFIG_DIR, `.credentials.json.tmp.${process.pid}`);
        writeFileSync(tmpFile, JSON.stringify(config.atomicWriteCredentialsAtQuery), { mode: 0o600 });
        renameSync(tmpFile, credsPath);
      } finally {
        rmdirSync(lockDir);
      }
    }
  }
  const body = {
    ...(recorded.extraBody ?? {}),
    model: optValue('--model') ?? 'sonnet',
    stream: true,
    messages: buildWireMessages(frames),
  };
  if (config.injectDateTrailer) {
    body.messages.unshift({ role: 'system', content: 'Environment: test' });
    body.messages.push({
      role: 'system',
      content: [{ type: 'text', text: "Today's date is 2026-11-30.", cache_control: { type: 'ephemeral' } }],
    });
  }
  const attempts = Number(config.httpAttempts ?? 1);
  let lastTool = false;
  let sawMessageStop = false;
  let lastStatus = 200;

  for (let attempt = 0; attempt < attempts; attempt++) {
    const res = await fetch(`${baseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
      },
      body: JSON.stringify(body),
    });
    lastStatus = res.status;
    const text = await res.text();
    if (res.status !== 200) {
      if (config.stopOnNon401 && res.status !== 401) break;
      continue;
    }
    for (const rawBlock of text.split(/\r?\n\r?\n/)) {
      const dataLines = rawBlock
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => (l.startsWith('data: ') ? l.slice(6) : l.slice(5)));
      if (dataLines.length === 0) continue;
      const ev = JSON.parse(dataLines.join('\n'));
      if (ev.type === 'content_block_start' && ev.content_block?.type === 'tool_use') {
        lastTool = true;
      }
      if (ev.type === 'message_stop') sawMessageStop = true;
      if (!config.suppressStreamEvents) {
        emit({ type: 'stream_event', event: ev });
      }
    }
    if (!config.alwaysRetryEvenAfter200) break;
  }

  if (config.emitSyntheticAssistant) {
    emit({
      type: 'assistant',
      message: {
        id: 'synthetic',
        role: 'assistant',
        content: [{ type: 'text', text: config.syntheticText ?? 'SYNTHETIC' }],
        stop_reason: 'end_turn',
      },
    });
  }
  if (!sawMessageStop && !config.omitMessageStop) {
    emit({ type: 'stream_event', event: { type: 'message_stop' } });
  }
  emit({
    type: 'result',
    subtype: lastTool ? 'error_max_turns' : (config.resultSubtype ?? 'success'),
    is_error: lastTool || Boolean(config.resultIsError),
    usage: { input_tokens: 1, output_tokens: 1 },
    total_cost_usd: config.costUsd ?? 0.01,
  });

  if (config.hangAfterResult) {
    if (config.readyFile) writeFileSync(config.readyFile, String(process.pid), 'utf8');
    await hangForever();
  }
  process.exit(config.exitCode ?? (lastTool ? 1 : lastStatus === 200 ? 0 : 1));
}

function buildWireMessages(frames) {
  const out = [];
  for (const f of frames) {
    if (f.type === 'user' || f.type === 'assistant') {
      out.push(f.message);
    }
  }
  return out;
}

async function runDirectScripted(frames) {
  const replyText =
    typeof config.echoNonceFromToolResult === 'boolean' && config.echoNonceFromToolResult
      ? extractNonce(frames)
      : (config.text ?? 'hello');
  const thinking = config.thinking ?? null;
  const toolCalls = config.toolCalls ?? [];
  const usage = config.usage ?? {
    input_tokens: 12,
    output_tokens: 6,
    cache_read_input_tokens: 4,
    cache_creation_input_tokens: 2,
  };

  if (thinking) {
    emit({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking } },
    });
  }

  const content = [];
  if (thinking) content.push({ type: 'thinking', thinking, signature: 'sig-fake' });
  if (replyText) {
    const chunks = Array.isArray(config.textChunks) ? config.textChunks : [replyText];
    for (const chunk of chunks) {
      if (config.chunkDelayMs) await new Promise((r) => setTimeout(r, Number(config.chunkDelayMs)));
      emit({
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: chunk } },
      });
    }
    content.push({ type: 'text', text: chunks.join('') });
  }
  for (let i = 0; i < toolCalls.length; i++) {
    const tc = toolCalls[i];
    const blockIdx = content.length;
    emit({
      type: 'stream_event',
      event: {
        type: 'content_block_start',
        index: blockIdx,
        content_block: { type: 'tool_use', id: tc.id, name: tc.name, input: {} },
      },
    });
    const raw = typeof tc.rawArguments === 'string' ? tc.rawArguments : JSON.stringify(tc.input ?? {});
    if (raw) {
      emit({
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: blockIdx,
          delta: { type: 'input_json_delta', partial_json: raw },
        },
      });
    }
    emit({ type: 'stream_event', event: { type: 'content_block_stop', index: blockIdx } });
    content.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.input ?? {} });
  }

  const hasCalls = toolCalls.length > 0;
  emit({
    type: 'assistant',
    message: {
      id: 'msg_fake_01',
      role: 'assistant',
      ...(config.assistantModel ? { model: config.assistantModel } : {}),
      content,
      stop_reason: config.stopReason ?? (hasCalls ? 'tool_use' : 'end_turn'),
      ...(config.stopDetails ? { stop_details: config.stopDetails } : {}),
    },
  });
  if (!config.omitMessageStop) {
    emit({ type: 'stream_event', event: { type: 'message_stop' } });
  }
  emit({
    type: 'result',
    subtype: config.resultSubtype ?? (hasCalls ? 'error_max_turns' : 'success'),
    is_error: config.resultIsError ?? hasCalls,
    usage,
    total_cost_usd: config.costUsd ?? 0.005,
  });
  process.exit(config.exitCode ?? (hasCalls ? 1 : 0));
}

function extractNonce(frames) {
  const text = JSON.stringify(frames);
  const m = /GATE_[A-F0-9]{8}/.exec(text);
  return m ? m[0] : 'NO_NONCE_FOUND';
}
