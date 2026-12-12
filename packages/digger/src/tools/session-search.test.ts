import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addForgottenHermesSessions } from '../session/forgotten-hermes.js';
import { createTurnAsker } from './asks';
import { parseToolPolicy } from './policy';
import {
  createSessionSearchTool,
  type DiggerSessionReader,
  redactSessionText,
  SESSION_SEARCH_TOOL_NAME,
} from './session-search';
import type { ToolContext } from './types';
import { noopWriteRecorder } from './writes';

let root = '';
let profileDir = '';
let diggerSessionsDir = '';
let hermesDbPath = '';

const NOW_ISO = '2026-07-15T12:00:00Z';
const NOW_S = Math.floor(Date.parse(NOW_ISO) / 1000);

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  const asker = createTurnAsker();
  return {
    signal: new AbortController().signal,
    dispatchId: 'dsp_ss_1',
    attempt: 1,
    cwd: root,
    sandbox: 'workspace-write',
    network: false,
    policy: parseToolPolicy({
      rules: [{ tools: SESSION_SEARCH_TOOL_NAME, action: 'allow' }],
      default: 'block',
    }),
    ask: asker.ask,
    recordWrite: noopWriteRecorder,
    hermesHome: profileDir,
    ...overrides,
  };
}

function seedHermesDb(dbPath: string): void {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      model TEXT,
      title TEXT,
      started_at REAL NOT NULL,
      last_activity_at REAL,
      ended_at REAL,
      parent_session_id TEXT,
      end_reason TEXT,
      message_count INTEGER DEFAULT 0,
      profile_name TEXT,
      hidden INTEGER DEFAULT 0
    );
    CREATE TABLE messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT,
      tool_call_id TEXT,
      tool_name TEXT,
      tool_calls TEXT,
      timestamp REAL NOT NULL,
      active INTEGER DEFAULT 1,
      compacted INTEGER DEFAULT 0,
      display_kind TEXT
    );
    CREATE VIRTUAL TABLE messages_fts USING fts5(content, content='messages', content_rowid='id');
    CREATE VIRTUAL TABLE messages_fts_trigram USING fts5(content, content='messages', content_rowid='id', tokenize='trigram');
    CREATE TRIGGER messages_ai AFTER INSERT ON messages BEGIN
      INSERT INTO messages_fts(rowid, content) VALUES (new.id, COALESCE(new.content, ''));
      INSERT INTO messages_fts_trigram(rowid, content) VALUES (new.id, COALESCE(new.content, ''));
    END;
  `);

  const insSess = db.prepare(`
    INSERT INTO sessions (id, source, model, title, started_at, last_activity_at, parent_session_id, end_reason, message_count, profile_name, hidden)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insMsg = db.prepare(`
    INSERT INTO messages (id, session_id, role, content, tool_call_id, tool_name, tool_calls, timestamp, active, compacted)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  // 1. Interactive Hermes session (compression parent)
  insSess.run(
    'hermes-parent-1',
    'acp',
    'claude-sonnet-4-6',
    'Backup migration notes',
    NOW_S - 10 * 86400,
    NOW_S - 10 * 86400 + 300,
    null,
    'compression',
    4,
    'default',
    0,
  );
  insMsg.run(
    101,
    'hermes-parent-1',
    'user',
    'We moved PostgreSQL backups to restic repository /srv/restic-alpha and rotated API_KEY=supersecretvalue12345.',
    null,
    null,
    null,
    NOW_S - 10 * 86400,
    1,
    0,
  );
  insMsg.run(
    102,
    'hermes-parent-1',
    'assistant',
    'Recorded restic-alpha snapshot schedule and verified token sk-ant-abcdefghijklmnop123456 is redacted.',
    null,
    null,
    null,
    NOW_S - 10 * 86400 + 30,
    1,
    0,
  );
  // Rewound row (active=0, compacted=0) must never appear.
  insMsg.run(
    103,
    'hermes-parent-1',
    'user',
    'rewound-phantom-zebra-token should never match',
    null,
    null,
    null,
    NOW_S - 10 * 86400 + 40,
    0,
    0,
  );
  // Compacted row (active=0, compacted=1) MUST still be searchable.
  insMsg.run(
    104,
    'hermes-parent-1',
    'assistant',
    'Earlier compacted finding: backup retention uses 14 daily snapshots and 日本語バックアップ確認.',
    null,
    null,
    null,
    NOW_S - 10 * 86400 + 60,
    0,
    1,
  );

  // 2. Child session in same lineage after compression
  insSess.run(
    'hermes-child-1',
    'acp',
    'claude-sonnet-4-6',
    'Backup migration notes',
    NOW_S - 9 * 86400,
    NOW_S - 9 * 86400 + 200,
    'hermes-parent-1',
    null,
    2,
    'default',
    0,
  );
  insMsg.run(
    201,
    'hermes-child-1',
    'user',
    'Continuing restic-alpha verification after compaction.',
    null,
    null,
    null,
    NOW_S - 9 * 86400,
    1,
    0,
  );
  insMsg.run(
    202,
    'hermes-child-1',
    'assistant',
    'All restic-alpha checks passed cleanly.',
    null,
    null,
    null,
    NOW_S - 9 * 86400 + 20,
    1,
    0,
  );

  // 3. Cron session (should be demoted below interactive sessions on discover)
  insSess.run(
    'hermes-cron-1',
    'cron',
    'claude-sonnet-4-6',
    'Nightly check',
    NOW_S - 1 * 86400,
    NOW_S - 1 * 86400 + 10,
    null,
    null,
    1,
    'default',
    0,
  );
  insMsg.run(
    301,
    'hermes-cron-1',
    'assistant',
    'Nightly cron checked restic-alpha restic-alpha restic-alpha status: ok.',
    null,
    null,
    null,
    NOW_S - 1 * 86400,
    1,
    0,
  );

  // 4. Hidden/outsider rows that must NEVER surface anywhere
  insSess.run(
    'hermes-subagent-1',
    'subagent',
    'claude-sonnet-4-6',
    'Hidden sub',
    NOW_S - 3600,
    NOW_S - 3600,
    null,
    null,
    1,
    'default',
    0,
  );
  insMsg.run(
    401,
    'hermes-subagent-1',
    'assistant',
    'secret-subagent-obsidian-marker',
    null,
    null,
    null,
    NOW_S - 3600,
    1,
    0,
  );

  insSess.run(
    'hermes-outsider-1',
    'acp',
    'claude-sonnet-4-6',
    'Visitor chat',
    NOW_S - 3500,
    NOW_S - 3500,
    null,
    null,
    1,
    '_feedback',
    0,
  );
  insMsg.run(
    402,
    'hermes-outsider-1',
    'user',
    'outsider-visitor-obsidian-marker',
    null,
    null,
    null,
    NOW_S - 3500,
    1,
    0,
  );

  insSess.run(
    'hermes-kanban-1',
    'kanban',
    'claude-sonnet-4-6',
    'Board',
    NOW_S - 3400,
    NOW_S - 3400,
    null,
    null,
    1,
    'default',
    0,
  );
  insMsg.run(
    403,
    'hermes-kanban-1',
    'assistant',
    'kanban-obsidian-marker',
    null,
    null,
    null,
    NOW_S - 3400,
    1,
    0,
  );

  // 5. Session with search-echo row (calling session_search should not echo as a match)
  insSess.run(
    'hermes-echo-1',
    'acp',
    'claude-sonnet-4-6',
    'Search test',
    NOW_S - 2 * 86400,
    NOW_S - 2 * 86400,
    null,
    null,
    2,
    'default',
    0,
  );
  insMsg.run(
    501,
    'hermes-echo-1',
    'assistant',
    '',
    null,
    null,
    JSON.stringify([
      { id: 'tc1', function: { name: 'session_search', arguments: '{"query":"quasar-unique-term"}' } },
    ]),
    NOW_S - 2 * 86400,
    1,
    0,
  );
  insMsg.run(
    502,
    'hermes-echo-1',
    'tool',
    'quasar-unique-term echoed in tool output',
    'tc1',
    'session_search',
    null,
    NOW_S - 2 * 86400 + 1,
    1,
    0,
  );

  db.close();
}

async function seedDiggerJsonl(sessionsDir: string): Promise<void> {
  // 1. Standard Digger interactive session (mixed wrapped + flat messages, multimodal block, secret, truncated tail)
  const s1Lines = [
    JSON.stringify({
      type: 'session',
      title: 'DNS cutover plan',
      source: 'digger',
      model: 'claude-opus-4-6',
      startedAt: NOW_S - 3 * 86400,
      lastActiveAt: NOW_S - 3 * 86400 + 120,
    }),
    JSON.stringify({
      type: 'message',
      id: 1,
      timestamp: NOW_S - 3 * 86400,
      message: {
        role: 'user',
        content: [
          { type: 'text', text: 'Plan the DNS cutover for example.com and check restic-alpha alerts.' },
          { type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=' },
        ],
      },
    }),
    JSON.stringify({
      id: 2,
      role: 'assistant',
      timestamp: NOW_S - 3 * 86400 + 30,
      content:
        'Lower TTL to 60s on example.com first, then swap A records to 203.0.113.20. Ignore Bearer eyJhbGciOiJIUzI1NiJ9.secretpayload and data:image/png;base64,AAAA1234.',
    }),
    JSON.stringify({
      id: 3,
      role: 'user',
      timestamp: NOW_S - 3 * 86400 + 60,
      content: 'Great, also remind me to verify quartz-lantern monitoring after cutover.',
    }),
    '{"type":"message","truncated_crash_tail',
  ];
  await writeFile(join(sessionsDir, 'dg-dns-1.jsonl'), `${s1Lines.join('\n')}\n`, 'utf8');

  // 2. Long Digger session (>30 messages) to test read head+tail truncation and scroll window
  const longLines: string[] = [
    JSON.stringify({
      type: 'session',
      title: 'Long incident log',
      source: 'digger',
      model: 'claude-sonnet-4-6',
      startedAt: NOW_S - 2 * 86400,
      lastActiveAt: NOW_S - 2 * 86400 + 400,
    }),
  ];
  for (let i = 1; i <= 35; i++) {
    longLines.push(
      JSON.stringify({
        id: i,
        role: i % 2 === 1 ? 'user' : 'assistant',
        timestamp: NOW_S - 2 * 86400 + i * 10,
        content:
          i === 22 ? `ANCHOR-MIDDLE-22: ${'x'.repeat(2600)} END-OF-ANCHOR` : `Step ${i}: ${'y'.repeat(120)}`,
      }),
    );
  }
  await writeFile(join(sessionsDir, 'dg-long-1.jsonl'), `${longLines.join('\n')}\n`, 'utf8');

  // 3. Current active Digger session with both compacted and live messages
  const curLines = [
    JSON.stringify({
      type: 'session',
      title: 'Active chat',
      source: 'digger',
      startedAt: NOW_S - 1800,
      lastActiveAt: NOW_S - 60,
    }),
    JSON.stringify({
      id: 1,
      role: 'user',
      timestamp: NOW_S - 1800,
      content: 'Old compacted decision: crimson-compass-42 belongs to staging.',
      active: false,
      compacted: true,
    }),
    JSON.stringify({
      id: 2,
      role: 'user',
      timestamp: NOW_S - 60,
      content: 'Live context only: cobalt-live-only-99 is in current turn.',
      active: true,
      compacted: false,
    }),
  ];
  await writeFile(join(sessionsDir, 'dg-current-1.jsonl'), `${curLines.join('\n')}\n`, 'utf8');

  // 4. Outsider Digger session (must NEVER surface)
  const outLines = [
    JSON.stringify({
      type: 'session',
      title: 'Outsider inquiry',
      source: 'digger',
      outside: true,
      startedAt: NOW_S - 500,
    }),
    JSON.stringify({
      id: 1,
      role: 'user',
      timestamp: NOW_S - 500,
      content: 'digger-outsider-obsidian-marker should never appear',
    }),
  ];
  await writeFile(join(sessionsDir, 'dg-outsider-1.jsonl'), `${outLines.join('\n')}\n`, 'utf8');
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'digger-ss-'));
  profileDir = join(root, 'profile');
  diggerSessionsDir = join(profileDir, 'digger', 'sessions');
  hermesDbPath = join(profileDir, 'state.db');
  await mkdir(diggerSessionsDir, { recursive: true });
  seedHermesDb(hermesDbPath);
  await seedDiggerJsonl(diggerSessionsDir);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('session_search across both Digger JSONL and Hermes SQLite', () => {
  it('Mode 1 (browse): merges recent sessions across both engines, excludes hidden/outsider rows, supports time bounds', async () => {
    const tool = createSessionSearchTool({
      profileDir,
      currentSessionId: 'digger:dg-current-1',
      now: () => new Date(NOW_ISO),
    });
    const res = await tool.run({}, makeCtx());
    expect(res.ok).toBe(true);
    const data = JSON.parse(res.output) as {
      mode: string;
      results: { session_id: string; engine: string; preview: string }[];
    };
    expect(data.mode).toBe('browse');
    const ids = data.results.map((s) => s.session_id);
    expect(ids).toContain('digger:dg-dns-1');
    expect(ids).toContain('digger:dg-long-1');
    expect(ids).toContain('hermes-parent-1');
    expect(ids).toContain('hermes-child-1');
    // Current session and hidden/outsider sessions excluded from browse
    expect(ids).not.toContain('digger:dg-current-1');
    expect(ids).not.toContain('digger:dg-outsider-1');
    expect(ids).not.toContain('hermes-subagent-1');
    expect(ids).not.toContain('hermes-outsider-1');
    expect(ids).not.toContain('hermes-kanban-1');

    // Relative time bound `5d` excludes 10-day-old Hermes parent
    const recent = await tool.run({ after: '5d' }, makeCtx());
    const recentData = JSON.parse(recent.output) as { results: { session_id: string }[] };
    const recentIds = recentData.results.map((s) => s.session_id);
    expect(recentIds).toContain('digger:dg-dns-1');
    expect(recentIds).not.toContain('hermes-parent-1');
  });

  it('Mode 2 (discover): searches both engines, demotes cron, dedupes lineage, redacts secrets, relaxes AND to OR, supports CJK and boolean operators', async () => {
    const tool = createSessionSearchTool({
      profileDir,
      currentSessionId: 'digger:dg-current-1',
      now: () => new Date(NOW_ISO),
    });

    // Cross-engine query matching Digger, Hermes parent/child (same lineage), and Hermes cron
    const res = await tool.run({ query: 'restic-alpha', limit: 5 }, makeCtx());
    expect(res.ok).toBe(true);
    const data = JSON.parse(res.output) as {
      mode: string;
      results: { session_id: string; engine: string; source: string; detail: string; messages?: unknown[] }[];
    };
    expect(data.mode).toBe('discover');
    expect(data.results.length).toBeGreaterThanOrEqual(3);
    // Cron session must be ranked AFTER interactive sessions despite higher term frequency
    const cronIdx = data.results.findIndex((r) => r.session_id === 'hermes-cron-1');
    const interactiveIndices = data.results
      .map((r, i) => (r.source !== 'cron' ? i : -1))
      .filter((i) => i >= 0);
    expect(cronIdx).toBeGreaterThan(Math.max(...interactiveIndices));
    // Hermes parent+child share one lineage so only one result from that lineage appears
    const hermesBackupCount = data.results.filter(
      (r) => r.session_id === 'hermes-parent-1' || r.session_id === 'hermes-child-1',
    ).length;
    expect(hermesBackupCount).toBe(1);
    // Adaptive detail: first result is full (with messages), later results are compact
    expect(data.results[0]?.detail).toBe('full');
    expect(Array.isArray(data.results[0]?.messages)).toBe(true);
    expect(data.results[1]?.detail).toBe('compact');

    // Secrets and base64 blobs are redacted everywhere in output
    expect(res.output).not.toContain('supersecretvalue12345');
    expect(res.output).not.toContain('sk-ant-abcdefghijklmnop123456');
    expect(res.output).not.toContain('eyJhbGciOiJIUzI1NiJ9.secretpayload');
    expect(res.output).not.toContain('AAAA1234');

    // Exact title match finds session by title
    const byTitle = await tool.run({ query: 'DNS cutover plan' }, makeCtx());
    expect(JSON.parse(byTitle.output).results[0]?.session_id).toBe('digger:dg-dns-1');

    // Boolean NOT excludes Digger DNS session
    const withNot = await tool.run({ query: 'restic-alpha NOT cutover' }, makeCtx());
    const notIds = (JSON.parse(withNot.output).results as { session_id: string }[]).map((r) => r.session_id);
    expect(notIds).not.toContain('digger:dg-dns-1');
    expect(notIds.some((id) => id.startsWith('hermes-'))).toBe(true);

    // Compacted row in current session IS searchable; live-only row in current session is NOT
    const compactedHit = await tool.run({ query: 'crimson-compass-42' }, makeCtx());
    expect((JSON.parse(compactedHit.output).results as { session_id: string }[])[0]?.session_id).toBe(
      'digger:dg-current-1',
    );
    const liveOnly = await tool.run({ query: 'cobalt-live-only-99' }, makeCtx());
    expect(JSON.parse(liveOnly.output).count).toBe(0);

    // Rewound Hermes row never matches
    const rewound = await tool.run({ query: 'rewound-phantom-zebra-token' }, makeCtx());
    expect(JSON.parse(rewound.output).count).toBe(0);

    // CJK query matches Hermes trigram/compacted message
    const cjk = await tool.run({ query: '日本語バックアップ' }, makeCtx());
    expect((JSON.parse(cjk.output).results as { session_id: string }[])[0]?.session_id).toBe(
      'hermes-parent-1',
    );

    // Search-echo row is skipped
    const echo = await tool.run({ query: 'quasar-unique-term' }, makeCtx());
    expect(JSON.parse(echo.output).count).toBe(0);

    // One-shot OR relaxation when strict AND matches nothing
    const relaxed = await tool.run({ query: 'quartz-lantern nonexistent-xyz-term' }, makeCtx());
    const relaxedData = JSON.parse(relaxed.output) as {
      relaxed_from?: string;
      results: { session_id: string }[];
    };
    expect(relaxedData.relaxed_from).toBe('quartz-lantern nonexistent-xyz-term');
    expect(relaxedData.results[0]?.session_id).toBe('digger:dg-dns-1');

    // exclude_session_ids suppresses excluded lineage
    const excluded = await tool.run(
      { query: 'restic-alpha', exclude_session_ids: ['digger:dg-dns-1', 'hermes-child-1'] },
      makeCtx(),
    );
    const exIds = (JSON.parse(excluded.output).results as { session_id: string }[]).map((r) => r.session_id);
    expect(exIds).not.toContain('digger:dg-dns-1');
    expect(exIds).not.toContain('hermes-parent-1');
    expect(exIds).not.toContain('hermes-child-1');
  });

  it('Mode 3 (search-in-session), Mode 4 (read head+tail), and Mode 5 (scroll with uncapped anchor + lineage rebind)', async () => {
    const tool = createSessionSearchTool({
      profileDir,
      currentSessionId: 'digger:dg-current-1',
      now: () => new Date(NOW_ISO),
    });

    // Mode 3: search inside one session
    const inSess = await tool.run({ session_id: 'digger:dg-dns-1', query: 'quartz-lantern' }, makeCtx());
    expect(inSess.ok).toBe(true);
    const inSessData = JSON.parse(inSess.output) as { results: { match_message_id: number }[] };
    expect(inSessData.results[0]?.match_message_id).toBe(3);

    // Mode 4: read long session (>30 messages) -> truncated with head + tail and middle omitted
    const readRes = await tool.run({ session_id: 'digger:dg-long-1' }, makeCtx());
    expect(readRes.ok).toBe(true);
    const readData = JSON.parse(readRes.output) as {
      mode: string;
      truncated: boolean;
      message_count: number;
      messages: { id: number }[];
    };
    expect(readData.mode).toBe('read');
    expect(readData.truncated).toBe(true);
    expect(readData.message_count).toBe(35);
    expect(readData.messages).toHaveLength(30);
    expect(readData.messages.some((m) => m.id === 22)).toBe(false);

    // Mode 5: scroll around message 22 -> anchor is UNCAPPED (>2600 chars)
    const scrollRes = await tool.run(
      { session_id: 'digger:dg-long-1', around_message_id: 22, window: 2 },
      makeCtx(),
    );
    expect(scrollRes.ok).toBe(true);
    const scrollData = JSON.parse(scrollRes.output) as {
      mode: string;
      around_message_id: number;
      messages: { id: number; content: string }[];
    };
    expect(scrollData.mode).toBe('scroll');
    expect(scrollData.around_message_id).toBe(22);
    const anchorMsg = scrollData.messages.find((m) => m.id === 22);
    expect(anchorMsg?.content).toContain('END-OF-ANCHOR');
    expect(anchorMsg?.content.length).toBeGreaterThan(2600);

    // Mode 5: Hermes lineage rebind when scrolling child session with a parent message id
    const rebind = await tool.run(
      { session_id: 'hermes-child-1', around_message_id: 101, window: 2 },
      makeCtx(),
    );
    expect(rebind.ok).toBe(true);
    const rebindData = JSON.parse(rebind.output) as { session_id: string; around_message_id: number };
    expect(rebindData.session_id).toBe('hermes-parent-1');
    expect(rebindData.around_message_id).toBe(101);

    // Scrolling a live message of the current session is refused; scrolling a compacted message succeeds
    const liveScroll = await tool.run({ session_id: 'digger:dg-current-1', around_message_id: 2 }, makeCtx());
    expect(liveScroll.ok).toBe(false);
    const compactedScroll = await tool.run(
      { session_id: 'digger:dg-current-1', around_message_id: 1 },
      makeCtx(),
    );
    expect(compactedScroll.ok).toBe(true);
  });

  it('strictly enforces person-only scope and rejects outsider turns, cross-profile args, symlinks, and path traversal', async () => {
    const outsiderTool = createSessionSearchTool({ profileDir, outside: true });
    const deniedOut = await outsiderTool.run({ query: 'restic-alpha' }, makeCtx());
    expect(deniedOut.ok).toBe(false);
    expect(deniedOut.outcome.error).toBe('denied');

    const tool = createSessionSearchTool({ profileDir });

    // Cross-profile arg rejected
    const crossProf = await tool.run({ query: 'test', profile: '_feedback' }, makeCtx());
    expect(crossProf.ok).toBe(false);
    expect(crossProf.outcome.error).toBe('denied');

    // Path traversal in session_id rejected
    for (const badId of ['../other/sess', 'digger:../../etc/passwd', 'foo/bar']) {
      const bad = await tool.run({ session_id: badId }, makeCtx());
      expect(bad.ok, badId).toBe(false);
      expect(bad.outcome.error, badId).toBe('denied');
    }

    // Hidden & outsider sessions cannot be discovered OR read directly by exact id
    const hiddenDiscover = await tool.run({ query: 'obsidian-marker' }, makeCtx());
    expect(JSON.parse(hiddenDiscover.output).count).toBe(0);

    for (const hiddenId of [
      'digger:dg-outsider-1',
      'hermes-outsider-1',
      'hermes-subagent-1',
      'hermes-kanban-1',
    ]) {
      const direct = await tool.run({ session_id: hiddenId }, makeCtx());
      expect(direct.ok, hiddenId).toBe(false);
    }

    // Symlink placed inside digger/sessions is skipped
    const externalJsonl = join(root, 'external.jsonl');
    await writeFile(
      externalJsonl,
      `${JSON.stringify({ id: 1, role: 'user', content: 'symlink-secret-canary' })}\n`,
    );
    await symlink(externalJsonl, join(diggerSessionsDir, 'dg-link.jsonl'));
    const linkSearch = await tool.run({ query: 'symlink-secret-canary' }, makeCtx());
    expect(JSON.parse(linkSearch.output).count).toBe(0);
  });

  it('reads Hermes state.db strictly read-only without blocking concurrent WAL writers, and degrades cleanly when missing', async () => {
    const beforeStat = await stat(hermesDbPath);
    const writer = new DatabaseSync(hermesDbPath);
    writer.exec('BEGIN IMMEDIATE');
    try {
      const tool = createSessionSearchTool({ profileDir, now: () => new Date(NOW_ISO) });
      // Concurrent read during an open WAL write transaction must succeed without blocking or writing.
      const res = await tool.run({ query: 'restic-alpha' }, makeCtx());
      expect(res.ok).toBe(true);
      expect(JSON.parse(res.output).count).toBeGreaterThan(0);

      // Writer commits cleanly (proving reader never held conflicting locks).
      writer.exec(
        "INSERT INTO sessions (id, source, started_at) VALUES ('hermes-new-wal', 'acp', 1784116800)",
      );
      writer.exec('COMMIT');
    } finally {
      writer.close();
    }

    // Missing Hermes state.db still serves Digger JSONL sessions cleanly
    await rm(hermesDbPath, { force: true });
    await rm(`${hermesDbPath}-wal`, { force: true });
    await rm(`${hermesDbPath}-shm`, { force: true });
    const tool = createSessionSearchTool({ profileDir, now: () => new Date(NOW_ISO) });
    const res = await tool.run({ query: 'quartz-lantern' }, makeCtx());
    expect(res.ok).toBe(true);
    expect((JSON.parse(res.output).results as { session_id: string }[])[0]?.session_id).toBe(
      'digger:dg-dns-1',
    );
    expect(beforeStat.size).toBeGreaterThan(0);
  });

  it('hides a detached reset segment while deletion of its original chat is pending', async () => {
    const db = new DatabaseSync(hermesDbPath);
    try {
      db.exec('CREATE TABLE state_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
      db.prepare('INSERT INTO state_meta VALUES (?, ?)').run(
        'gateway.local_policy.v1:removed-owner',
        JSON.stringify({ session_id: 'removed-owner', lineage: ['removed-owner', 'hermes-echo-1'] }),
      );
    } finally {
      db.close();
    }
    const tool = createSessionSearchTool({ profileDir, now: () => new Date(NOW_ISO) });
    const read = () => tool.run({ session_id: 'hermes-echo-1' }, makeCtx());
    expect((await read()).ok).toBe(true);
    await addForgottenHermesSessions(profileDir, ['removed-owner']);
    expect((await read()).ok).toBe(false);
    expect((await tool.run({ session_id: 'hermes-parent-1' }, makeCtx())).ok).toBe(true);
  });

  it('leaves out a Hermes conversation deleted while no Hermes could take it out of its store, with what grew from it', async () => {
    const tool = createSessionSearchTool({
      profileDir,
      currentSessionId: 'digger:dg-current-1',
      now: () => new Date(NOW_ISO),
    });
    const browse = async () =>
      (JSON.parse((await tool.run({}, makeCtx())).output).results as { session_id: string }[]).map(
        (r) => r.session_id,
      );
    expect(await browse()).toContain('hermes-parent-1');

    // Named by its later segment, the whole compressed conversation goes; the others stay.
    expect(await addForgottenHermesSessions(profileDir, ['hermes-child-1'])).toBe(1);
    const ids = await browse();
    expect(ids).not.toContain('hermes-parent-1');
    expect(ids).not.toContain('hermes-child-1');
    expect(ids).toContain('hermes-echo-1');
    const found = await tool.run({ query: 'restic-alpha', limit: 5 }, makeCtx());
    expect(found.ok).toBe(true);
    expect(found.output).not.toMatch(/hermes-(parent|child)-1/);
    expect(found.output).toContain('hermes-cron-1');
    expect((await tool.run({ session_id: 'hermes-parent-1' }, makeCtx())).ok).toBe(false);
    expect((await tool.run({ session_id: 'hermes-child-1', around_message_id: 101 }, makeCtx())).ok).toBe(
      false,
    );

    // A list that can't be read (not its form, or a link) leaves all of Hermes's history out rather than show a
    // deleted conversation, and isn't replaced by a shorter one.
    const list = join(profileDir, 'digger', 'forgotten-hermes-sessions.json');
    await writeFile(list, 'not a list');
    expect((await browse()).filter((id) => id.startsWith('hermes-'))).toEqual([]);
    await expect(addForgottenHermesSessions(profileDir, ['hermes-echo-1'])).rejects.toThrow();
    await rm(list);
    await writeFile(join(root, 'elsewhere.json'), JSON.stringify({ version: 1, ids: [] }));
    await symlink(join(root, 'elsewhere.json'), list);
    expect((await browse()).filter((id) => id.startsWith('hermes-'))).toEqual([]);
  });

  it('accepts a custom pluggable DiggerSessionReader and redacts secrets via redactSessionText', async () => {
    const customReader: DiggerSessionReader = {
      listSessions: () => [
        {
          id: 'digger:custom-1',
          engine: 'digger',
          title: 'Pluggable session',
          source: 'digger',
          model: 'claude-opus-4-6',
          startedAt: NOW_S - 600,
          lastActiveAt: NOW_S - 300,
          messageCount: 1,
          preview: 'Custom preview',
        },
      ],
      getSession: (id) =>
        id === 'digger:custom-1'
          ? {
              id: 'digger:custom-1',
              engine: 'digger',
              title: 'Pluggable session',
              source: 'digger',
              model: 'claude-opus-4-6',
              startedAt: NOW_S - 600,
              lastActiveAt: NOW_S - 300,
              messageCount: 1,
            }
          : null,
      readMessages: (id) =>
        id === 'digger:custom-1'
          ? [
              {
                id: 1,
                sessionId: 'digger:custom-1',
                role: 'user',
                content: 'Pluggable velvet-horizon token ghp_1234567890abcdefghij123456',
                timestamp: NOW_S - 600,
              },
            ]
          : [],
    };

    const tool = createSessionSearchTool({ diggerReader: customReader, hermesDbPath: null });
    const res = await tool.run({ query: 'velvet-horizon' }, makeCtx());
    expect(res.ok).toBe(true);
    expect(res.output).toContain('digger:custom-1');
    expect(res.output).not.toContain('ghp_1234567890abcdefghij123456');
    expect(redactSessionText('OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz123')).toContain('[redacted]');
  });
});
