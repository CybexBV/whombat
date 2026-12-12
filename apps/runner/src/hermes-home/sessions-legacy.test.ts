import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { HermesHomeContext } from './context';
import { presentLegacySessions } from './sessions-legacy';
import { deleteLegacySession } from './sessions-legacy-delete';
import { hermesStore } from './sessions-legacy-fixture';
import { listSessions } from './sessions-list';

async function profileDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'wb-hermes-legacy-'));
  const profile = join(dir, 'root');
  mkdirSync(profile, { mode: 0o700 });
  return profile;
}

const ids = (db: DatabaseSync, sql: string, ...args: string[]) =>
  (db.prepare(sql).all(...args) as { id: string }[]).map((r) => r.id).sort();
const count = (db: DatabaseSync, sql: string, ...args: string[]) =>
  Number((db.prepare(sql).get(...args) as { n: number }).n);
const meta = (db: DatabaseSync, key: string) =>
  (db.prepare('SELECT value FROM state_meta WHERE key = ?').get(key) as { value: string } | undefined)?.value;

describe('deleting an old Hermes conversation natively (Hermes 1.0.2’s delete)', () => {
  it('takes the whole conversation with its traces, and keeps every other conversation whole', async () => {
    const profile = await profileDir();
    const s = hermesStore(profile);
    s.session({ id: 'chat-a', endReason: 'compression', endedAt: 1_790_000_050, prompt: 'hash-a' });
    s.session({ id: 'chat-a-2', parent: 'chat-a', prompt: 'hash-a' });
    s.session({
      id: 'sub-1',
      parent: 'chat-a-2',
      source: 'subagent',
      config: { _delegate_from: 'chat-a-2' },
    });
    s.session({ id: 'sub-1-deep', parent: 'sub-1', config: { _delegate_from: 'sub-1' } });
    s.session({ id: 'sub-old', parent: 'chat-a', createdSource: 'subagent' });
    s.session({ id: 'branch-b', parent: 'chat-a', config: { _branched_from: 'chat-a' } });
    s.session({ id: 'tool-t', parent: 'chat-a-2', source: 'tool', createdSource: null });
    s.session({ id: 'chat-z', prompt: 'hash-z' });
    for (const id of ['chat-a', 'chat-a-2', 'sub-1', 'sub-1-deep', 'sub-old', 'branch-b', 'tool-t'])
      s.message(id, `secretword in ${id}`);
    s.message(
      'chat-a',
      'big output, see ~/.hermes/cache/spillover/out-1.txt and cache/spillover/shared.txt',
      1,
      'tool',
    );
    s.message('chat-z', 'keepword, also cache/spillover/shared.txt');
    s.db
      .prepare("INSERT INTO session_model_usage (session_id, model) VALUES ('chat-a', 'm'), ('chat-z', 'm')")
      .run();
    // A turn that never finished, with its input's media and its result's transcript copy.
    s.db
      .prepare(
        `INSERT INTO session_admissions (admission_id, request_id, principal_id, target_session_id, lineage_json,
           payload_json, payload_digest, intent, status) VALUES ('adm-1', 'r', 'p', 'chat-a', '[]', ?, 'd', 'queue', 'queued')`,
      )
      .run(JSON.stringify({ attachments_v1: { media: [{ path: '/x/native-inputs/ab/photo.png' }] } }));
    s.meta('gateway.admission.result.v1.adm-1', { result: { messages: ['secretword'] } });
    s.db
      .prepare(`INSERT INTO worker_executions VALUES ('ex-1', 'chat-a-2', 'child', 1, 1, 'running', 'd')`)
      .run();
    s.db.prepare(`INSERT INTO worker_receipts VALUES ('ex-1', 1, 'd', '{"history":"secretword"}')`).run();
    s.meta('gateway.mutation.v1.m1', {
      digest: 'x',
      result: { session_id: 'chat-a', summary: 'secretword', title: 't' },
    });
    s.meta('gateway.mutation.v1.m2', { digest: 'y', result: { session_id: 'chat-z', summary: 'keepword' } });
    s.meta('gateway.api.settings.v1.chat-a', { model: 'm' });
    s.db
      .prepare(
        `INSERT INTO gateway_routing (session_key, entry_json, updated_at) VALUES
           ('k-a', '{"session_id":"chat-a-2"}', 1), ('k-z', '{"session_id":"chat-z"}', 1)`,
      )
      .run();
    s.db.prepare("INSERT INTO compression_locks VALUES ('chat-a-2', 'h', 1, 9999999999)").run();
    s.db.prepare("INSERT INTO telegram_dm_topic_bindings VALUES ('c', 't', 'chat-a')").run();
    s.db.prepare("INSERT INTO conversation_generations VALUES ('acp', 'k-a', 3)").run();
    s.close();
    const files = join(profile, 'sessions');
    mkdirSync(files);
    for (const name of [
      'chat-a.json',
      'session_chat-a-2.json',
      'sub-1.jsonl',
      'request_dump_chat-a_1.json',
      'request_dump_chat-ab_1.json',
      'chat-z.json',
      'branch-b.json',
    ])
      writeFileSync(join(files, name), '{}');
    mkdirSync(join(profile, 'cache', 'spillover'), { recursive: true });
    for (const name of ['out-1.txt', 'shared.txt'])
      writeFileSync(join(profile, 'cache', 'spillover', name), 'x');

    const outcome = await deleteLegacySession(profile, 'chat-a', { now: () => 1_800_000_000 });
    expect(outcome.kind).toBe('deleted');
    const gone = ['chat-a', 'chat-a-2', 'sub-1', 'sub-1-deep', 'sub-old'];
    expect(outcome.kind === 'deleted' && [...outcome.removed].sort()).toEqual([...gone].sort());
    expect(outcome.kind === 'deleted' && outcome.removed[0]).toBe('chat-a');

    const db = new DatabaseSync(join(profile, 'state.db'));
    // A branch and a tool session stay as conversations of their own; the other conversation is untouched.
    expect(ids(db, 'SELECT id FROM sessions')).toEqual(['branch-b', 'chat-z', 'tool-t']);
    expect(ids(db, 'SELECT id FROM sessions WHERE parent_session_id IS NOT NULL')).toEqual([]);
    expect(count(db, "SELECT count(*) AS n FROM messages_fts WHERE messages_fts MATCH 'secretword'")).toBe(2);
    expect(count(db, "SELECT count(*) AS n FROM messages_fts WHERE messages_fts MATCH 'keepword'")).toBe(1);
    expect(
      count(
        db,
        "SELECT count(*) AS n FROM messages_fts_trigram WHERE messages_fts_trigram MATCH 'secretword'",
      ),
    ).toBe(1);
    expect(count(db, 'SELECT count(*) AS n FROM session_model_usage')).toBe(1);
    expect(count(db, 'SELECT count(*) AS n FROM session_admissions')).toBe(0);
    expect(count(db, 'SELECT count(*) AS n FROM worker_executions')).toBe(0);
    expect(count(db, 'SELECT count(*) AS n FROM worker_receipts')).toBe(0);
    expect(count(db, 'SELECT count(*) AS n FROM telegram_dm_topic_bindings')).toBe(0);
    expect(count(db, 'SELECT count(*) AS n FROM compression_locks')).toBe(0);
    expect(count(db, 'SELECT count(*) AS n FROM conversation_generations')).toBe(1);
    expect(ids(db, 'SELECT session_key AS id FROM gateway_routing')).toEqual(['k-z']);
    expect(ids(db, 'SELECT hash AS id FROM system_prompts')).toEqual(['hash-z']);
    expect(meta(db, 'gateway.admission.result.v1.adm-1')).toBeUndefined();
    expect(meta(db, 'gateway.api.settings.v1.chat-a')).toBeUndefined();
    expect(JSON.parse(meta(db, 'gateway.mutation.v1.m1') ?? '{}')).toEqual({
      digest: 'x',
      result: { session_id: 'chat-a', summary: null, title: null },
    });
    expect(JSON.parse(meta(db, 'gateway.mutation.v1.m2') ?? '{}').result.summary).toBe('keepword');
    for (const id of gone)
      expect(JSON.parse(meta(db, `gateway.retired_session.v1.${id}`) ?? '{}')).toEqual({
        retired_at: 1_800_000_000,
        own: true,
      });
    expect(
      count(db, "SELECT count(*) AS n FROM state_meta WHERE key GLOB 'gateway.media.retired.v1.*'"),
    ).toBe(1);
    // The archives: the one only the deleted conversation used goes; the shared one stays; both candidates settled.
    expect(
      count(db, "SELECT count(*) AS n FROM state_meta WHERE key GLOB 'gateway.spillover.retired.v1.*'"),
    ).toBe(0);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    db.close();
    expect(existsSync(join(profile, 'cache', 'spillover', 'out-1.txt'))).toBe(false);
    expect(existsSync(join(profile, 'cache', 'spillover', 'shared.txt'))).toBe(true);
    for (const name of ['chat-a.json', 'session_chat-a-2.json', 'sub-1.jsonl', 'request_dump_chat-a_1.json'])
      expect(existsSync(join(files, name)), name).toBe(false);
    for (const name of ['request_dump_chat-ab_1.json', 'chat-z.json', 'branch-b.json'])
      expect(existsSync(join(files, name)), name).toBe(true);

    // Asked again: gone.
    expect(await deleteLegacySession(profile, 'chat-a')).toEqual({ kind: 'gone' });
  });

  it('deletes surviving segments when the creation row is gone', async () => {
    const profile = await profileDir();
    const s = hermesStore(profile);
    s.session({ id: 'seg-2', chatId: 'own-1' });
    s.session({ id: 'other' });
    s.meta('gateway.local_policy.v1:own-1', {
      session_id: 'own-1',
      lineage: ['own-1', 'seg-2'],
      entry: { session_id: 'own-1' },
    });
    s.close();
    expect(await presentLegacySessions(profile, ['own-1'])).toEqual({ kind: 'ok', present: ['own-1'] });
    expect(await deleteLegacySession(profile, 'own-1')).toMatchObject({ kind: 'deleted' });
    const db = new DatabaseSync(join(profile, 'state.db'));
    expect(ids(db, 'SELECT id FROM sessions')).toEqual(['other']);
    expect(meta(db, 'gateway.local_policy.v1:own-1')).toBeUndefined();
    db.close();
  });

  it('takes a local conversation whole from any of its segments, with its creation receipt', async () => {
    const profile = await profileDir();
    const s = hermesStore(profile);
    s.session({ id: 'own-1', endReason: 'session_reset', sessionKey: 'k', chatId: 'own-1' });
    s.session({ id: 'seg-2', parent: 'own-1', sessionKey: 'k', chatId: 'own-1', endReason: 'compression' });
    s.session({ id: 'seg-3', parent: 'seg-2', sessionKey: 'k', chatId: 'own-1' });
    s.session({ id: 'other', chatId: 'own-1' });
    s.meta('gateway.local_policy.v1:own-1', {
      session_id: 'own-1',
      lineage: ['own-1', 'seg-2', 'seg-3'],
      entry: { session_id: 'seg-3' },
    });
    s.close();

    expect(await deleteLegacySession(profile, 'seg-2')).toMatchObject({ kind: 'deleted' });
    const db = new DatabaseSync(join(profile, 'state.db'));
    expect(ids(db, 'SELECT id FROM sessions')).toEqual(['other']);
    expect(meta(db, 'gateway.local_policy.v1:own-1')).toBeUndefined();
    db.close();
  });

  it('works on an older Hermes’s store, and on a store without the conversation or without a store', async () => {
    const profile = await profileDir();
    const s = hermesStore(profile, { shape: 'old' });
    s.session({ id: 'old-a', endReason: 'compression' });
    s.session({ id: 'old-a-2', parent: 'old-a' });
    s.session({ id: 'old-sub', parent: 'old-a-2', config: { _delegate_from: 'old-a-2' } });
    s.session({ id: 'old-b' });
    s.message('old-a', 'oldword, cache/pruned/orig-1.json');
    s.message('old-b', 'keepword');
    s.close();
    mkdirSync(join(profile, 'cache', 'pruned'), { recursive: true });
    writeFileSync(join(profile, 'cache', 'pruned', 'orig-1.json'), '{}');

    expect(await deleteLegacySession(profile, 'old-a')).toMatchObject({ kind: 'deleted' });
    const db = new DatabaseSync(join(profile, 'state.db'));
    expect(ids(db, 'SELECT id FROM sessions')).toEqual(['old-b']);
    expect(count(db, "SELECT count(*) AS n FROM messages_fts WHERE messages_fts MATCH 'oldword'")).toBe(0);
    db.close();
    expect(existsSync(join(profile, 'cache', 'pruned', 'orig-1.json'))).toBe(false);

    expect(await deleteLegacySession(profile, 'never-was')).toEqual({ kind: 'gone' });
    const bare = await profileDir();
    mkdirSync(join(bare, 'sessions'));
    writeFileSync(join(bare, 'sessions', 'lonely.json'), '{}');
    expect(await deleteLegacySession(bare, 'lonely')).toEqual({ kind: 'gone' });
    expect(existsSync(join(bare, 'sessions', 'lonely.json'))).toBe(false);
    expect(existsSync(join(bare, 'state.db'))).toBe(false);
  });

  it('leaves a store it doesn’t know as it is, and answers busy while another connection writes', async () => {
    const newer = await profileDir();
    hermesStore(newer, { version: 36 }).close();
    expect(await deleteLegacySession(newer, 'x')).toMatchObject({ kind: 'unsupported' });

    const holding = await profileDir();
    const s = hermesStore(holding);
    s.session({ id: 'chat-a' });
    s.db.exec('CREATE TABLE notes (session_id TEXT REFERENCES sessions(id), body TEXT)');
    s.db.prepare("INSERT INTO notes VALUES ('chat-a', 'n')").run();
    s.close();
    expect(await deleteLegacySession(holding, 'chat-a')).toMatchObject({ kind: 'unsupported' });

    const cascading = await profileDir();
    const c = hermesStore(cascading);
    c.session({ id: 'chat-a' });
    c.db.exec('CREATE TABLE notes (session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE, body TEXT)');
    c.db.prepare("INSERT INTO notes VALUES ('chat-a', 'n')").run();
    c.close();
    expect(await deleteLegacySession(cascading, 'chat-a')).toMatchObject({ kind: 'deleted' });

    const unversioned = await profileDir();
    const u = hermesStore(unversioned);
    u.db.exec('DROP TABLE schema_version');
    u.close();
    expect(await deleteLegacySession(unversioned, 'x')).toMatchObject({ kind: 'unsupported' });

    const busy = await profileDir();
    const b = hermesStore(busy);
    b.session({ id: 'chat-a' });
    b.db.exec('BEGIN IMMEDIATE');
    expect(await deleteLegacySession(busy, 'chat-a', { busyMs: 10 })).toEqual({ kind: 'busy' });
    b.db.exec('ROLLBACK');
    b.close();
    expect(await deleteLegacySession(busy, 'chat-a')).toMatchObject({ kind: 'deleted' });
  });
});

describe('listing old Hermes conversations natively (as Hermes 1.0.2 listed them for an editor)', () => {
  const list = async (root: string) =>
    listSessions(new HermesHomeContext({ root, bin: '/nonexistent/hermes' }), 'person');

  it('lists a dormant profile without adding a project column or migrating its schema', async () => {
    const profile = await profileDir();
    const old = hermesStore(profile, { shape: 'old' });
    old.session({ id: 'older', source: 'acp', startedAt: 1_790_000_100 });
    old.session({ id: 'keep', source: 'cli', startedAt: 1_790_000_200 });
    old.close();
    expect((await list(profile)).sessions).toMatchObject([
      { id: 'older', source: 'acp' },
      { id: 'keep', source: 'cli' },
    ]);
    const db = new DatabaseSync(join(profile, 'state.db'), { readOnly: true });
    try {
      expect(db.prepare('SELECT version FROM schema_version').get()).toMatchObject({ version: 20 });
      expect(
        db.prepare("SELECT name FROM pragma_table_info('sessions') WHERE name = 'project_id'").get(),
      ).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it('opens a restored WAL without its shared-memory sidecar on the first read', async () => {
    const original = await profileDir();
    const restored = await profileDir();
    const s = hermesStore(original);
    s.db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; PRAGMA wal_checkpoint(TRUNCATE)');
    s.session({ id: 'wal-only' });
    for (const file of ['state.db', 'state.db-wal']) copyFileSync(join(original, file), join(restored, file));
    s.close();
    expect(existsSync(join(restored, 'state.db-shm'))).toBe(false);
    expect(await list(restored)).toMatchObject({ sessions: [{ id: 'wal-only' }] });
    expect(await presentLegacySessions(restored, ['wal-only'])).toEqual({
      kind: 'ok',
      present: ['wal-only'],
    });
  });

  it('lists one entry per conversation under the id an editor holds, least recently active first', async () => {
    const profile = await profileDir();
    const s = hermesStore(profile);
    // A compressed chat: listed under its first segment, as active as its latest continuation.
    s.session({ id: 'chat-a', endReason: 'compression', lastActivityAt: 1_790_000_100 });
    s.session({ id: 'chat-a-2', parent: 'chat-a', lastActivityAt: 1_790_009_000 });
    s.session({
      id: 'sub-1',
      parent: 'chat-a-2',
      config: { _delegate_from: 'chat-a-2' },
      lastActivityAt: 1_799_000_000,
    });
    // A branch is its own conversation; a CLI chat keeps its source; hidden and archived ones are listed too.
    s.session({
      id: 'branch-b',
      parent: 'chat-a',
      config: { _branched_from: 'chat-a' },
      lastActivityAt: 1_790_000_200,
    });
    s.session({
      id: 'cli-c',
      source: 'cli',
      createdSource: 'cli',
      lastActivityAt: 1_790_000_300,
      hidden: true,
    });
    s.session({ id: 'gone-d', archived: true, startedAt: 1_790_000_400 });
    s.message('gone-d', 'late message', 1_790_000_500);
    // A local lineage: listed once under its creation id, its earlier reset segment left out.
    s.session({
      id: 'own-1',
      endReason: 'session_reset',
      sessionKey: 'k',
      chatId: 'own-1',
      lastActivityAt: 1_790_000_600,
    });
    s.session({
      id: 'seg-2',
      parent: 'own-1',
      sessionKey: 'k',
      chatId: 'own-1',
      lastActivityAt: 1_790_000_700,
    });
    s.meta('gateway.local_policy.v1:own-1', {
      session_id: 'own-1',
      lineage: ['own-1', 'seg-2'],
      entry: { session_id: 'seg-2' },
    });
    s.session({ id: 'bad/id', lastActivityAt: 1_790_000_800 });
    s.close();

    const at = (sec: number) => new Date(sec * 1000).toISOString();
    expect(await list(profile)).toEqual({
      sessions: [
        { id: 'branch-b', source: 'acp', lastActiveAt: at(1_790_000_200) },
        { id: 'cli-c', source: 'cli', lastActiveAt: at(1_790_000_300) },
        { id: 'gone-d', source: 'acp', lastActiveAt: at(1_790_000_500) },
        { id: 'own-1', source: 'acp', lastActiveAt: at(1_790_000_700) },
        { id: 'chat-a', source: 'acp', lastActiveAt: at(1_790_009_000) },
      ],
      more: false,
    });
  });

  it('has nothing for a profile or store that isn’t there, and refuses a store it doesn’t know', async () => {
    const profile = await profileDir();
    expect(await list(join(profile, 'missing'))).toEqual({ sessions: [], more: false });
    expect(await list(profile)).toEqual({ sessions: [], more: false });
    expect(existsSync(join(profile, 'state.db'))).toBe(false);
    hermesStore(profile, { version: 40 }).close();
    await expect(list(profile)).rejects.toMatchObject({ code: 'failed' });
  });
});
