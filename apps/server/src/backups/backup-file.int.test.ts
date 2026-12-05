/**
 * Backup files end to end (docs/decisions/backup-file.md): the person makes a file of every category, downloads it,
 * uploads it into a fresh burrow (the bytes as the session's streams move them, `test/backups.ts`), previews and
 * restores it — and every category comes back through the commit
 * pipeline: secrets sealed again under the master key with the new rows' AADs, automations switched off, messages with
 * their authors and times. Restoring the same file again adds nothing; keep and replace; wrong passwords and damaged
 * files are refused; the agent can't reach any of it.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalOrigin } from '@whombat/agent-runtime/local-repos';
import { scriptedHermesLauncher } from '@whombat/agent-runtime/testing/hermes';
import {
  api,
  BACKUP_CATEGORY_IDS,
  type BackupCategoryId,
  type BackupFileView,
  type BackupRestorePreview,
  type BackupRestoreView,
  type BackupUploadView,
  buildPath,
  isRetiredBackupCategory,
  newId,
} from '@whombat/core';
import { HermesHomeService } from '@whombat/runner';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAutomation, publishAutomationDraft, saveAutomationDraft } from '../automations/commands';
import { automationGrants } from '../automations/store';
import { createChannel } from '../channels/commands';
import { addTestMember } from '../channels/testing';
import { postCard } from '../commands/agent-tools';
import { requestApproval } from '../commands/approvals';
import { createBurrow } from '../commands/burrows';
import { sendMessage } from '../commands/messages';
import { openConnectionSecret } from '../connections/crypto';
import {
  attachments,
  automations,
  backupFiles,
  backupRestores,
  burrows,
  catalogConnections,
  channelMembers,
  conversations,
  financeModule,
  messages,
  principals,
  repos,
  searchDocuments,
  vaultEntries,
} from '../db/schema/index';
import { indexMessage } from '../domain/search-index';
import { saveFile } from '../files/space-commands';
import { createLocalRepo } from '../github/local-repo-command';
import { hermesHome, useHermesHome } from '../hermes-home/service';
import { tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import { agentNotesOf, setAgentNotes } from '../memory/notes';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { downloadBackup, uploadBackup } from '../test/backups';
import { insertConnection } from '../test/connections';
import { upload } from '../test/files';
import { useTestServer } from '../test/harness';
import { makeRoom } from '../test/rooms';
import { agentTokenFor, sessionFor } from '../test/tokens';
import { createVaultEntry } from '../vault/commands';
import { vaultSecretAad } from '../vault/store';
import { readBackupBody } from './body';
import { COLLECTORS } from './make';
import { backupsFor } from './service';

/**
 * Holds a started restore while `gate.hold` is pending. A small restore finishes in milliseconds, so without it a
 * restore started a moment after another one ends is rightly let through, and “one at a time” can't be seen.
 */
const gate = vi.hoisted(() => ({ hold: null as Promise<void> | null }));
vi.mock('./restore/job', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./restore/job')>();
  return {
    ...actual,
    runRestore: async (job: Parameters<typeof actual.runRestore>[0]) => {
      await gate.hold;
      return actual.runRestore(job);
    },
  };
});

const workspaces = mkdtempSync(join(tmpdir(), 'whombat-backup-ws-'));
const t = useTestServer({ seed: true, app: true, env: { WHOMBAT_WORKSPACES: workspaces } });
/** The runner's Hermes-home service on a throwaway root (HE-38), in this process. */
let hermes: HermesHomeService;
afterAll(() => rmSync(workspaces, { recursive: true, force: true }));

const PASSWORD = 'correct horse battery';
/** A word of what an approval in the channel would do: its card's words say it, and a restore must not keep them. */
const SECRET = 'zebra-ledger';
/** The words of a Finance answer in Mara's Chat (`messages.finance`). */
const BOOKS = 'Acme Supplies B.V. is owed 4.321,00 for the heat pump.';
// Servers need the hosts service (stream V's tests, BF-13).
/** The categories there are: the retired one (Whombat House's) still parses, and is never offered or shown. */
const LIVE = BACKUP_CATEGORY_IDS.filter((id) => !isRetiredBackupCategory(id));
const ALL = LIVE.filter((id) => id !== 'servers') as BackupCategoryId[];
/** What an app from Whombat House's Beta ticks: every category, the retired one among them. */
const WITH_HOUSE = [...ALL, 'house'] as BackupCategoryId[];
let maraCookie = '';
let target = { burrowId: '', principalId: '', slug: '' };
let fileBytes: Buffer = Buffer.alloc(0);
let made: BackupFileView;
let sharedConnectionId = '';
/** The approval card's message in the channel, and a message whose card comes back. */
let askedAt = new Date(0);
/** The approval card's message's own words, as the file holds them. */
let askedText = '';
let pillAt = new Date(0);

const url = (path: string, params: Record<string, string>) => `/api/v1${buildPath(path, params)}`;

async function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, cookie: string, body?: unknown) {
  const res = await t.api.inject({
    method,
    url: path,
    headers: { cookie, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
  return { status: res.statusCode, body: res.body ? (JSON.parse(res.body) as Record<string, unknown>) : {} };
}

/** Stages an upload in a burrow and sends `bytes` into it as the upload stream does; returns the upload. */
async function uploadFile(slug: string, cookie: string, bytes: Buffer): Promise<BackupUploadView> {
  const staged = await call('POST', url(api.backups.stage.path, { burrow: slug }), cookie, {
    fileName: 'restore-me.wbk',
    size: bytes.length,
  });
  expect(staged.status, JSON.stringify(staged.body)).toBe(201);
  const { id } = staged.body.upload as BackupUploadView;
  await uploadBackup(t.services, slug, cookie, id, bytes);
  const got = await call(
    'GET',
    url(api.backups.getUpload.path, { burrow: slug, stagedBackupId: id }),
    cookie,
  );
  expect(got.status, JSON.stringify(got.body)).toBe(200);
  return got.body.upload as BackupUploadView;
}

async function restore(
  slug: string,
  uploadId: string,
  categories: BackupCategoryId[],
  onDifferent: 'keep' | 'replace' = 'keep',
): Promise<BackupRestoreView> {
  const res = await call(
    'POST',
    url(api.backups.restore.path, { burrow: slug, stagedBackupId: uploadId }),
    maraCookie,
    {
      password: PASSWORD,
      categories,
      onDifferent,
    },
  );
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  await backupsFor(t.services).settle();
  const done = await call(
    'GET',
    url(api.backups.getRestore.path, { burrow: slug, restoreId: (res.body.restore as BackupRestoreView).id }),
    maraCookie,
  );
  return done.body.restore as BackupRestoreView;
}

beforeAll(async () => {
  const hermesDir = mkdtempSync(join(tmpdir(), 'whombat-backup-hermes-'));
  hermes = new HermesHomeService({
    root: join(hermesDir, 'root'),
    bin: await scriptedHermesLauncher(hermesDir),
  });
  maraCookie = (await sessionFor(t.services, IDS.mara)).cookie;
  const s = t.services;
  const [mara] = await s.db.select().from(principals).where(eq(principals.id, IDS.mara));
  // Connections: two of the burrow's, each with its token (one kind, one-person.md OP-S50).
  sharedConnectionId = await insertConnection(s, {
    catalogId: 'grafana',
    burrowId: TEST_BURROW_ID,
    fields: { url: 'https://grafana.example.test' },
    secret: 'grafana-token-1',
  });
  await insertConnection(s, {
    catalogId: 'grafana',
    burrowId: TEST_BURROW_ID,
    label: 'Mara’s Grafana',
    handle: 'grafana-2',
    fields: { url: 'https://mara.example.test' },
    secret: 'mara-own-token',
  });
  // The Vault: Mara's entry.
  expect(
    (
      await t.commit(IDS.mara, createVaultEntry, {
        name: 'Stripe',
        kind: 'http',
        url: 'https://api.stripe.com/v1',
        auth: { type: 'bearer' },
        secret: 'sk_live_mara',
      })
    ).status,
  ).toBe('ok');
  // A room nobody posted in yet: the file still carries it (one-person.md OP-S75).
  await makeRoom(t.services, t.burrowId, 'dusty-only');
  // Memories, an automation, a file in Files, a repository: in Mara's Chat, a room that comes back (a branch room comes
  // back only with its repository).
  // Mara's own Hermes memory (HE-S115) and the agent's notes (HE-S120), on the runner's service in this
  // process; a skill in the shared directory (HE-41).
  useHermesHome(t.services, hermes);
  await hermesHome(t.services).call('memory.write', {
    file: 'user',
    entries: ['We deploy on Tuesdays.'],
  });
  expect((await t.commit(IDS.mara, setAgentNotes, { text: 'Deploys go out on Tuesdays.' })).status).toBe(
    'ok',
  );
  mkdirSync(join(hermes.ctx.skillsDir, 'ops', 'deploy'), { recursive: true });
  writeFileSync(
    join(hermes.ctx.skillsDir, 'ops', 'deploy', 'SKILL.md'),
    '---\nname: deploy\ndescription: Deploy the website.\n---\n# Deploy\n',
  );
  const created = await t.commit(IDS.mara, createAutomation, {
    name: 'Morning hello',
    source: { kind: 'blank', conversationId: IDS.dmDusty },
  });
  expect(created.status).toBe('ok');
  const automationId = (created as { result: { automationId: string } }).result.automationId;
  const definition = {
    version: 1,
    conversationId: IDS.dmDusty,
    triggers: [{ kind: 'manual' }],
    steps: [{ id: 'hello', kind: 'post_message', text: 'Good morning.' }],
  };
  await t.commit(IDS.mara, saveAutomationDraft, { automationId, definition });
  const { definitionHash, validateDefinition } = await import('@whombat/core');
  const check = validateDefinition(definition);
  if (!check.ok) throw new Error(check.problems.join(' '));
  expect(
    (
      await t.commit(IDS.mara, publishAutomationDraft, {
        automationId,
        enable: true,
        definitionHash: definitionHash(check.definition),
      })
    ).status,
  ).toBe('ok');
  const note = await upload(
    t.api,
    { cookie: maraCookie },
    IDS.dmDusty,
    'notes.txt',
    Buffer.from('hello from a file\n'),
    'text/plain',
  );
  expect((await t.commit(IDS.mara, saveFile, { attachmentId: note.id, folder: 'Notes' })).status).toBe('ok');
  // A file Mara saved from a Finance answer that is gone since: in her Files with the Finance mark of its own.
  const ledger = await upload(
    t.api,
    { cookie: maraCookie },
    IDS.dmDusty,
    'ledger.txt',
    Buffer.from('the books, as a file\n'),
    'text/plain',
  );
  expect((await t.commit(IDS.mara, saveFile, { attachmentId: ledger.id, folder: 'Notes' })).status).toBe(
    'ok',
  );
  await s.db.update(attachments).set({ finance: true }).where(eq(attachments.id, ledger.id));
  const origin = await createLocalOrigin({
    workspaces,
    burrowId: TEST_BURROW_ID,
    name: 'website',
    author: { name: 'Mara Okafor', email: 'mara@example.com' },
    now: new Date(),
  });
  expect(
    (await t.commit(IDS.mara, createLocalRepo, { name: 'website', originPath: origin.path })).status,
  ).toBe('ok');
  // A channel open only to the member picked for it: who sees it comes back with it.
  const noor = await addTestMember(t, 'Noor', 'ask', IDS.mara);
  const design = await t.commit(IDS.mara, createChannel, {
    name: 'design',
    visibility: 'picked',
    memberIds: [noor],
  });
  if (design.status !== 'ok') throw new Error('no channel');
  expect(
    (
      await t.commit(IDS.mara, sendMessage, {
        conversationId: design.result.conversationId,
        text: 'Sketches',
      })
    ).status,
  ).toBe('ok');
  // There the assistant asks the owner's yes for something its words name, and posts a card that comes back.
  const asked = await t.commit(IDS.dusty, requestApproval, {
    conversationId: design.result.conversationId,
    action: {
      type: 'custom',
      params: { name: `copy ${SECRET}.csv to the shared drive`, keyId: 'ci.run', data: {} },
    },
    whatHappens: ['Copy it.'],
    explainer: '',
    summary: '',
  });
  if (asked.status !== 'ok') throw new Error(`no approval: ${asked.status}`);
  const [askedRow] = await s.db
    .select()
    .from(messages)
    .where(eq(messages.id, asked.result.messageId as string));
  expect(askedRow?.text).toContain(SECRET);
  askedAt = askedRow?.createdAt as Date;
  askedText = askedRow?.text as string;
  const pill = await t.commit(IDS.dusty, postCard, {
    conversationId: design.result.conversationId,
    text: 'The sketches are signed off.',
    card: { kind: 'pill', text: 'Signed off', tone: 'ok' },
  });
  if (pill.status !== 'ok') throw new Error('no card');
  const [pillRow] = await s.db.select().from(messages).where(eq(messages.id, pill.result.messageId));
  pillAt = pillRow?.createdAt as Date;
  // Finance was here, switched off since, and the assistant's Finance answer in Mara's Chat.
  await s.db
    .insert(financeModule)
    .values({ burrowId: TEST_BURROW_ID, enabled: false, changedAt: new Date() });
  const answered = await t.commit(IDS.dusty, sendMessage, { conversationId: IDS.dmDusty, text: BOOKS });
  if (answered.status !== 'ok') throw new Error('no Finance answer');
  await s.db.update(messages).set({ finance: true }).where(eq(messages.id, answered.result.id));
  const second = await createBurrow(t.services, mara?.accountId as string, 'Restored Place', {
    besideOwn: true,
  });
  const [row] = await s.db.select().from(burrows).where(eq(burrows.id, second.burrowId));
  target = { ...second, slug: row?.slug as string };
});

describe('making a file', () => {
  it('estimates every category for its maker', async () => {
    const res = await call('GET', url(api.backups.estimate.path, { burrow: 'burrow-hq' }), maraCookie);
    expect(res.status).toBe(200);
    const cats = res.body.categories as { id: string; count: number }[];
    expect(cats.map((c) => c.id)).toEqual(LIVE);
    expect(cats.find((c) => c.id === 'vault')).toMatchObject({ count: 1 });
  });

  it('makes, signs and offers a file of every category', async () => {
    const res = await call('POST', url(api.backups.create.path, { burrow: 'burrow-hq' }), maraCookie, {
      categories: WITH_HOUSE,
      password: PASSWORD,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect((res.body.file as BackupFileView).categories).toEqual(ALL);
    expect(res.body.file).toMatchObject({ status: 'making', includesSecrets: true });
    await backupsFor(t.services).settle();
    const got = await call(
      'GET',
      url(api.backups.get.path, { burrow: 'burrow-hq', backupFileId: (res.body.file as BackupFileView).id }),
      maraCookie,
    );
    made = got.body.file as BackupFileView;
    expect(made, JSON.stringify(made)).toMatchObject({ status: 'ready', error: null });
    expect(made.name).toMatch(/^burrow-hq-\d{4}-\d{2}-\d{2}\.wbk$/);
    const listed = await call('GET', url(api.backups.list.path, { burrow: 'burrow-hq' }), maraCookie);
    expect((listed.body.files as BackupFileView[]).map((f) => f.id)).toContain(made.id);
  });

  it('downloads it whole', async () => {
    fileBytes = await downloadBackup(t.services, 'burrow-hq', maraCookie, made.id);
    expect(fileBytes.length).toBe(made.size);
    expect(createHash('sha256').update(fileBytes).digest('hex')).toBe(made.sha256);
  });

  it('holds what Mara may see, every room among it, and her sign-ins inside the encryption', async () => {
    const path = join(t.services.config.WHOMBAT_BACKUP_FILES_DIR as string, 'check.wbk');
    await import('node:fs/promises').then((fs) => fs.writeFile(path, fileBytes));
    const lines: Record<string, unknown>[] = [];
    let manifest: Record<string, unknown> = {};
    await readBackupBody(path, PASSWORD, {
      manifest: (b) => {
        manifest = JSON.parse(b.toString('utf8'));
      },
      record: (kind, v) => {
        if (kind.kind === 'records') lines.push({ category: kind.category, ...(v as object) });
      },
    });
    expect(manifest).toMatchObject({ format: 'whombat.backup-file/1', includesSecrets: true });
    const text = JSON.stringify(lines);
    expect(text).toContain('sk_live_mara');
    expect(text).toContain('grafana-token-1');
    expect(text).toContain('mara-own-token');
    // Every room is the person's (one-person.md OP-S75).
    expect(text).toContain('dusty-only');
    // The Finance answer keeps its mark, the homes say Finance was here, and no other message carries the member.
    const marked = lines.filter((l) => l.type === 'message' && 'finance' in l);
    expect(marked).toEqual([expect.objectContaining({ text: BOOKS, finance: true })]);
    // So does the Finance file in Files, and no other file.
    const files = lines.filter((l) => l.type === 'file');
    expect(files.filter((l) => 'finance' in l)).toEqual([
      expect.objectContaining({ name: 'ledger.txt', finance: true }),
    ]);
    expect(files.map((l) => l.name)).toContain('notes.txt');
    const homes = lines.filter((l) => l.type === 'hermes_home');
    expect(homes.length).toBeGreaterThan(0);
    for (const home of homes) expect(home.finance).toBe(true);
    // So the file is of the schema a release before Finance (which reads up to 8) refuses rather than drop the mark.
    expect(manifest.schemaVersion).toBe(9);
    // Nothing readable outside the encryption.
    expect(fileBytes.includes(Buffer.from('sk_live_mara'))).toBe(false);
    expect(fileBytes.includes(Buffer.from('Burrow HQ'))).toBe(false);
  });
});

describe('restoring it', () => {
  let uploadId = '';

  it('refuses a wrong password and a damaged file', async () => {
    const up = await uploadFile(target.slug, maraCookie, fileBytes);
    expect(up.status).toBe('uploaded');
    const wrong = await call(
      'POST',
      url(api.backups.inspect.path, { burrow: target.slug, stagedBackupId: up.id }),
      maraCookie,
      { password: 'not the password' },
    );
    expect(wrong.status).toBe(400);
    expect(wrong.body).toMatchObject({ error: { details: { code: 'backup_file.wrong_password' } } });
    const damaged = Buffer.from(fileBytes);
    const at = damaged.length - 40;
    damaged[at] = (damaged[at] as number) ^ 0xff;
    const bad = await uploadFile(target.slug, maraCookie, damaged);
    const refused = await call(
      'POST',
      url(api.backups.inspect.path, { burrow: target.slug, stagedBackupId: bad.id }),
      maraCookie,
      { password: PASSWORD },
    );
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ error: { details: { code: 'backup_file.damaged' } } });
    await call(
      'DELETE',
      url(api.backups.removeUpload.path, { burrow: target.slug, stagedBackupId: bad.id }),
      maraCookie,
    );
    uploadId = up.id;
  });

  it('previews every category as new', async () => {
    const res = await call(
      'POST',
      url(api.backups.inspect.path, { burrow: target.slug, stagedBackupId: uploadId }),
      maraCookie,
      { password: PASSWORD },
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const preview = res.body as unknown as BackupRestorePreview;
    expect(preview.sameBurrow).toBe(false);
    expect(preview.categories.map((c) => c.id)).toEqual(ALL);
    // The file's agent is this Whombat's own agent, never a new one (one-agent.md OA-S27).
    const agents = preview.categories.find((c) => c.id === 'agents');
    expect(agents?.new).toBe(0);
    expect((agents?.here ?? 0) + (agents?.different ?? 0)).toBeGreaterThan(0);
    expect(preview.categories.find((c) => c.id === 'automations')).toMatchObject({ new: 1, here: 0 });
  });

  it('brings every category back into a fresh burrow', async () => {
    // An older app may still choose the retired House category: nothing of it is restored or shown.
    const r = await restore(target.slug, uploadId, WITH_HOUSE);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'done', error: null, upload: null });
    expect(r.categories).toEqual(ALL);
    const summary = r.summary;
    expect(summary).not.toBeNull();
    expect(summary?.categories.map((c) => c.id)).not.toContain('house');
    const byId = new Map(summary?.categories.map((c) => [c.id, c]));
    for (const id of ALL.filter((id) => !['agents', 'memories', 'skills', 'settings'].includes(id)))
      expect(byId.get(id)?.added, id).toBeGreaterThan(0);
    // The burrow's settings land on the burrow that is there (OP-S75): nothing of them counts as added.
    expect(byId.get('settings')?.added).toBe(0);
    expect(byId.get('agents')?.added).toBe(0);
    // Mara's Hermes home is her account's and the skills are the box's, here already: what is here stays,
    // and the file's skills replace the shared directory (HE-S123).
    expect(byId.get('memories')?.kept).toBeGreaterThan(0);
    expect(byId.get('skills')?.updated).toBe(1);
    expect(summary?.automationsOff).toBe(1);
    // The restored shared connection's check fails here (nothing answers): it needs a person.
    expect(summary?.connectionsToSignIn.length).toBeGreaterThan(0);

    const db = t.services.db;
    // Still the one agent the burrow was made with.
    const agents = await db
      .select()
      .from(principals)
      .where(and(eq(principals.burrowId, target.burrowId), eq(principals.kind, 'agent')));
    expect(agents).toHaveLength(1);
    // The automation comes back switched off.
    const [auto] = await db
      .select()
      .from(automations)
      .where(and(eq(automations.burrowId, target.burrowId), eq(automations.name, 'Morning hello')));
    expect(auto?.status).toBe('disabled');
    expect(await automationGrants(db, auto?.principalId as string)).toEqual([]);
    // The connection's token opens under this Whombat's master key with the new row's AAD.
    const [conn] = await db
      .select()
      .from(catalogConnections)
      .where(
        and(
          eq(catalogConnections.burrowId, target.burrowId),
          eq(catalogConnections.catalogId, 'grafana'),
          eq(catalogConnections.label, 'Grafana'),
        ),
      );
    expect(conn?.id).not.toBe(sharedConnectionId);
    expect(
      openConnectionSecret(t.services.custody, conn?.id as string, 'secret', conn?.secretEnc as string),
    ).toBe('grafana-token-1');
    expect(conn?.status).toBe('needs_reauth');
    // Mara's Vault entry is hers here, its secret sealed again.
    const [entry] = await db
      .select()
      .from(vaultEntries)
      .where(and(eq(vaultEntries.burrowId, target.burrowId), eq(vaultEntries.name, 'Stripe')));
    expect(entry?.ownerId).toBe(target.principalId);
    expect(t.services.custody.open(vaultSecretAad(entry?.id as string), entry?.sealed as string)).toBe(
      'sk_live_mara',
    );
    // Mara's Chat with its messages, their authors and times (a branch room without its repository stays behind).
    const [chat] = await db
      .select()
      .from(conversations)
      .where(
        and(
          eq(conversations.burrowId, target.burrowId),
          eq(conversations.kind, 'dm'),
          eq(conversations.dmPersonId, target.principalId),
        ),
      );
    expect(chat).toBeDefined();
    const [sourceMsg] = await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, IDS.dmDusty))
      .limit(1);
    const restored = await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, chat?.id as string));
    const same = restored.find((m) => m.text === sourceMsg?.text);
    expect(same?.createdAt.toISOString()).toBe(sourceMsg?.createdAt.toISOString());
    const [author] = await db
      .select()
      .from(principals)
      .where(eq(principals.id, same?.authorId as string));
    const [sourceAuthor] = await db
      .select()
      .from(principals)
      .where(eq(principals.id, sourceMsg?.authorId as string));
    expect(author?.name).toBe(sourceAuthor?.name);
    // The picked channel shows only to its member (back removed, so invited again first).
    const [design] = await db
      .select()
      .from(conversations)
      .where(and(eq(conversations.burrowId, target.burrowId), eq(conversations.slug, 'design')));
    expect(design?.channelVisibility).toBe('picked');
    const picked = await db
      .select({ name: principals.name, removedAt: principals.memberRemovedAt })
      .from(channelMembers)
      .innerJoin(principals, eq(principals.id, channelMembers.principalId))
      .where(eq(channelMembers.conversationId, design?.id as string));
    expect(picked.map((p) => p.name)).toEqual(['Noor']);
    expect(picked[0]?.removedAt).not.toBeNull();
    // The agent's notes, Mara's own memory (here already: her profile is her account's), and the repository.
    expect((await agentNotesOf(db, target.burrowId))?.text).toBe('Deploys go out on Tuesdays.');
    expect((await hermesHome(t.services).call('memory.read', {})).user.entries).toEqual([
      'We deploy on Tuesdays.',
    ]);
    const [repo] = await db
      .select()
      .from(repos)
      .where(and(eq(repos.burrowId, target.burrowId), eq(repos.fullName, 'local/website')));
    expect(repo?.originPath).toBeTruthy();
    expect((await readFile(join(repo?.originPath as string, 'HEAD'), 'utf8')).trim()).toBe(
      'ref: refs/heads/main',
    );
  });

  it('brings a Finance answer back with its mark, unfound by search, and Finance as having been here, off', async () => {
    const db = t.services.db;
    await t.services.background.settle();
    const [back] = await db
      .select()
      .from(messages)
      .where(and(eq(messages.burrowId, target.burrowId), eq(messages.text, BOOKS)));
    expect(back?.finance).toBe(true);
    expect(
      await db
        .select()
        .from(searchDocuments)
        .where(eq(searchDocuments.id, back?.id as string)),
    ).toEqual([]);
    const [module] = await db.select().from(financeModule).where(eq(financeModule.burrowId, target.burrowId));
    expect(module?.enabled).toBe(false);
    // The Finance file in Files comes back the owner's alone; any other file as it was.
    const files = await db
      .select({ name: attachments.name, finance: attachments.finance, messageId: attachments.messageId })
      .from(attachments)
      .where(
        and(
          eq(attachments.burrowId, target.burrowId),
          inArray(attachments.name, ['ledger.txt', 'notes.txt']),
        ),
      );
    expect(files).toEqual(
      expect.arrayContaining([
        { name: 'ledger.txt', finance: true, messageId: null },
        { name: 'notes.txt', finance: false, messageId: null },
      ]),
    );
  });

  it('brings an approval card’s message back without what it would do; a card that comes back keeps its words', async () => {
    const db = t.services.db;
    const [design] = await db
      .select()
      .from(conversations)
      .where(and(eq(conversations.burrowId, target.burrowId), eq(conversations.slug, 'design')));
    const restored = await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, design?.id as string));
    // Approvals never come back from a file, so the card is gone and its words with it.
    const asked = restored.find((m) => m.createdAt.getTime() === askedAt.getTime());
    expect(asked?.card).toBeNull();
    expect(asked?.text).toBe(tServer(await burrowLocale(t.services), 'chat.restoredApproval'));
    const pill = restored.find((m) => m.createdAt.getTime() === pillAt.getTime());
    expect(pill?.card).toMatchObject({ kind: 'pill' });
    expect(pill?.text).toBe('The sketches are signed off.');
    expect(JSON.stringify(restored)).not.toContain(SECRET);
    // Search finds the restored messages, and nothing there names it.
    await t.services.background.settle();
    const found = await db
      .select()
      .from(searchDocuments)
      .where(eq(searchDocuments.burrowId, target.burrowId));
    expect(found.map((d) => d.id)).toEqual(expect.arrayContaining([asked?.id, pill?.id]));
    expect(JSON.stringify(found)).not.toContain(SECRET);
  });

  it('restoring the file again takes an approval’s words out of a message an older restore kept them in, unless someone changed it', async () => {
    const db = t.services.db;
    const [asked] = await db
      .select()
      .from(messages)
      .where(and(eq(messages.burrowId, target.burrowId), eq(messages.createdAt, askedAt)));
    const id = asked?.id as string;
    const restoreMessages = async () =>
      restore(target.slug, (await uploadFile(target.slug, maraCookie, fileBytes)).id, ['messages']);
    const previews = [
      { url: `https://example.com/${SECRET}`, title: SECRET, description: null, siteName: null },
    ];
    // Someone changed it since: it stays theirs.
    await db
      .update(messages)
      .set({ text: `${askedText} (changed)`, previews })
      .where(eq(messages.id, id));
    const changed = await restoreMessages();
    expect(changed.summary?.categories.find((c) => c.id === 'messages')?.updated).toBe(0);
    const [kept] = await db.select().from(messages).where(eq(messages.id, id));
    expect(kept?.text).toBe(`${askedText} (changed)`);
    // As an older release left it: no card, the record's words and a preview made from them, and search finds them.
    await db.update(messages).set({ text: askedText }).where(eq(messages.id, id));
    await indexMessage(db, id);
    const [indexed] = await db.select().from(searchDocuments).where(eq(searchDocuments.id, id));
    expect(indexed?.text).toContain(SECRET);
    // A preview counts it as a change, then the restore makes it.
    const staged = await uploadFile(target.slug, maraCookie, fileBytes);
    const inspected = await call(
      'POST',
      url(api.backups.inspect.path, { burrow: target.slug, stagedBackupId: staged.id }),
      maraCookie,
      { password: PASSWORD },
    );
    const preview = inspected.body as unknown as BackupRestorePreview;
    expect(preview.categories.find((c) => c.id === 'messages')?.different).toBe(1);
    const again = await restore(target.slug, staged.id, ['messages']);
    expect(again.summary?.categories.find((c) => c.id === 'messages')).toMatchObject({
      added: 0,
      updated: 1,
    });
    const [repaired] = await db.select().from(messages).where(eq(messages.id, id));
    expect(repaired?.text).toBe(tServer(await burrowLocale(t.services), 'chat.restoredApproval'));
    expect(repaired?.previews).toBeNull();
    await t.services.background.settle();
    const found = await db
      .select()
      .from(searchDocuments)
      .where(eq(searchDocuments.burrowId, target.burrowId));
    expect(found.map((d) => d.id)).toContain(id);
    expect(JSON.stringify(found)).not.toContain(SECRET);
  });

  it('restoring the same file again adds nothing', async () => {
    const up = await uploadFile(target.slug, maraCookie, fileBytes);
    const r = await restore(target.slug, up.id, ALL);
    expect(r.status, JSON.stringify(r)).toBe('done');
    for (const c of r.summary?.categories ?? []) expect(c.added, c.id).toBe(0);
    expect(r.summary?.automationsOff).toBe(0);
  });

  it('keeps what is here, or uses the backup', async () => {
    const memory = () =>
      hermesHome(t.services)
        .call('memory.read', {})
        .then((m) => m.user.entries);
    await hermesHome(t.services).call('memory.write', {
      file: 'user',
      entries: ['We deploy on Fridays now.'],
    });
    const keep = await restore(target.slug, (await uploadFile(target.slug, maraCookie, fileBytes)).id, [
      'memories',
    ]);
    expect(keep.summary?.categories[0]).toMatchObject({ id: 'memories', kept: 1, updated: 0 });
    expect(await memory()).toEqual(['We deploy on Fridays now.']);
    const replace = await restore(
      target.slug,
      (await uploadFile(target.slug, maraCookie, fileBytes)).id,
      ['memories'],
      'replace',
    );
    expect(replace.summary?.categories[0]).toMatchObject({ id: 'memories', updated: 1 });
    expect(await memory()).toEqual(['We deploy on Tuesdays.']);
  });
});

describe('one restore at a time (backup-options.md)', () => {
  it('two started at once: one runs, the other is refused, and the upload of the one refused stays usable', async () => {
    const one = await uploadFile(target.slug, maraCookie, fileBytes);
    const two = await uploadFile(target.slug, maraCookie, fileBytes);
    const start = (id: string) =>
      call('POST', url(api.backups.restore.path, { burrow: target.slug, stagedBackupId: id }), maraCookie, {
        password: PASSWORD,
        categories: ['memories'],
        onDifferent: 'keep',
      });
    // The same upload twice, and another one beside them: only one restore starts. The one that starts keeps running
    // until all three are answered.
    let release = () => {};
    gate.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const answers = await Promise.all([start(one.id), start(one.id), start(two.id)]).finally(() => {
      release();
      gate.hold = null;
    });
    const started = answers.filter((a) => a.status === 201);
    expect(started, JSON.stringify(answers.map((a) => a.body))).toHaveLength(1);
    for (const refused of answers.filter((a) => a.status !== 201))
      expect(JSON.stringify(refused.body)).toMatch(/restore_running|upload_expired/);
    await backupsFor(t.services).settle();
    const running = await t.services.db
      .select()
      .from(backupRestores)
      .where(and(eq(backupRestores.burrowId, target.burrowId), eq(backupRestores.status, 'restoring')));
    expect(running).toEqual([]);
  });
});

describe('the retired House category in the defaults', () => {
  const defaultsPath = url(api.backups.setDefaults.path, { burrow: 'burrow-hq' });
  const stored = async () =>
    (await t.services.db.select().from(burrows).where(eq(burrows.id, TEST_BURROW_ID)))[0]?.backupDefaults;

  it('is left out of what an older app makes the default; with nothing else, none is saved', async () => {
    const some = await call('PUT', defaultsPath, maraCookie, { categories: ['house', 'vault'] });
    expect(some.status, JSON.stringify(some.body)).toBe(200);
    expect(await stored()).toEqual(['vault']);
    expect(some.body.categories).toEqual(['vault']);
    const only = await call('PUT', defaultsPath, maraCookie, { categories: ['house'] });
    expect(only.status, JSON.stringify(only.body)).toBe(200);
    expect(await stored()).toBeNull();
    expect(only.body).toMatchObject({ custom: false });
    expect(only.body.categories).not.toContain('house');
  });

  it('never comes back from a file an older box made with it among its defaults', async () => {
    // As a box of House's Beta wrote it: its defaults ticked House too.
    const collect = COLLECTORS.settings;
    COLLECTORS.settings = async (scope, out, all) => {
      const record = out.record.bind(out);
      out.record = (v) =>
        record(
          (v as { type?: string }).type === 'settings' ? { ...v, backupDefaults: ['vault', 'house'] } : v,
        );
      await collect(scope, out, all);
    };
    let fileId = '';
    try {
      const res = await call('POST', url(api.backups.create.path, { burrow: 'burrow-hq' }), maraCookie, {
        categories: ['settings'],
        password: PASSWORD,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      fileId = (res.body.file as BackupFileView).id;
      await backupsFor(t.services).settle();
    } finally {
      COLLECTORS.settings = collect;
    }
    const bytes = await downloadBackup(t.services, 'burrow-hq', maraCookie, fileId);
    const up = await uploadFile(target.slug, maraCookie, bytes);
    const inspected = await call(
      'POST',
      url(api.backups.inspect.path, { burrow: target.slug, stagedBackupId: up.id }),
      maraCookie,
      { password: PASSWORD },
    );
    expect(inspected.status, JSON.stringify(inspected.body)).toBe(200);
    await t.services.db
      .update(burrows)
      .set({ backupDefaults: null, backupDefaultsAt: null })
      .where(eq(burrows.id, target.burrowId));
    const r = await restore(target.slug, up.id, ['settings'], 'replace');
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'done', error: null });
    const [row] = await t.services.db.select().from(burrows).where(eq(burrows.id, target.burrowId));
    expect(row?.backupDefaults).toEqual(['vault']);
    await t.services.db
      .update(burrows)
      .set({ backupDefaults: null, backupDefaultsAt: null })
      .where(eq(burrows.id, target.burrowId));
    await call(
      'DELETE',
      url(api.backups.remove.path, { burrow: 'burrow-hq', backupFileId: fileId }),
      maraCookie,
    );
  });
});

describe('what Whombat House left in saved ticks, files and restores', () => {
  const defaultsPath = url(api.backups.setDefaults.path, { burrow: 'burrow-hq' });
  const setDefaults = (burrowId: string, categories: BackupCategoryId[] | null) =>
    t.services.db
      .update(burrows)
      .set({ backupDefaults: categories, backupDefaultsAt: categories ? new Date() : null })
      .where(eq(burrows.id, burrowId));

  it('counts saved ticks of only House as none saved', async () => {
    await setDefaults(TEST_BURROW_ID, ['house'] as BackupCategoryId[]);
    try {
      const res = await call('GET', defaultsPath, maraCookie);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({ custom: false });
      expect((res.body.categories as string[]).length).toBeGreaterThan(0);
      expect(res.body.categories).not.toContain('house');
    } finally {
      await setDefaults(TEST_BURROW_ID, null);
    }
  });

  it('shows no file or restore of only House, and finds neither by id', async () => {
    const now = new Date();
    const fileId = newId('backupFile');
    const restoreId = newId('backupRestore');
    await t.services.db.insert(backupFiles).values({
      id: fileId,
      burrowId: TEST_BURROW_ID,
      madeById: IDS.mara,
      name: 'house-only.whombat-backup',
      status: 'failed',
      categories: ['house'] as BackupCategoryId[],
      includesSecrets: false,
      createdAt: now,
      expiresAt: new Date(now.getTime() + 3600_000),
    });
    await t.services.db.insert(backupRestores).values({
      id: restoreId,
      burrowId: TEST_BURROW_ID,
      restoredById: IDS.mara,
      fileName: 'house-only.whombat-backup',
      madeAt: now,
      sourceName: 'Old box',
      sourceBurrowId: TEST_BURROW_ID,
      categories: ['house'] as BackupCategoryId[],
      onDifferent: 'keep',
      status: 'done',
      startedAt: now,
      finishedAt: now,
    });
    try {
      const list = await call('GET', url(api.backups.list.path, { burrow: 'burrow-hq' }), maraCookie);
      expect(list.status, JSON.stringify(list.body)).toBe(200);
      expect((list.body.files as BackupFileView[]).map((f) => f.id)).not.toContain(fileId);
      expect((list.body.restores as BackupRestoreView[]).map((r) => r.id)).not.toContain(restoreId);
      const file = await call(
        'GET',
        url(api.backups.get.path, { burrow: 'burrow-hq', backupFileId: fileId }),
        maraCookie,
      );
      expect(file.status).toBe(404);
      const restored = await call(
        'GET',
        url(api.backups.getRestore.path, { burrow: 'burrow-hq', restoreId }),
        maraCookie,
      );
      expect(restored.status).toBe(404);
    } finally {
      await t.services.db.delete(backupRestores).where(eq(backupRestores.id, restoreId));
      await t.services.db.delete(backupFiles).where(eq(backupFiles.id, fileId));
    }
  });

  it('leaves the defaults as they are when a file saved only House among them', async () => {
    const collect = COLLECTORS.settings;
    COLLECTORS.settings = async (scope, out, all) => {
      const record = out.record.bind(out);
      out.record = (v) =>
        record((v as { type?: string }).type === 'settings' ? { ...v, backupDefaults: ['house'] } : v);
      await collect(scope, out, all);
    };
    let fileId = '';
    try {
      const res = await call('POST', url(api.backups.create.path, { burrow: 'burrow-hq' }), maraCookie, {
        categories: ['settings'],
        password: PASSWORD,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      fileId = (res.body.file as BackupFileView).id;
      await backupsFor(t.services).settle();
    } finally {
      COLLECTORS.settings = collect;
    }
    const bytes = await downloadBackup(t.services, 'burrow-hq', maraCookie, fileId);
    await setDefaults(target.burrowId, ['vault']);
    try {
      const done = await restore(
        target.slug,
        (await uploadFile(target.slug, maraCookie, bytes)).id,
        ['settings'],
        'replace',
      );
      expect(done, JSON.stringify(done)).toMatchObject({ status: 'done', error: null });
      const [row] = await t.services.db.select().from(burrows).where(eq(burrows.id, target.burrowId));
      expect(row?.backupDefaults).toEqual(['vault']);
    } finally {
      await setDefaults(target.burrowId, null);
      await call(
        'DELETE',
        url(api.backups.remove.path, { burrow: 'burrow-hq', backupFileId: fileId }),
        maraCookie,
      );
    }
  });
});

describe('who may', () => {
  it('the agent can’t reach any of it', async () => {
    const token = await agentTokenFor(t.services, TEST_BURROW_ID, IDS.dusty, IDS.general);
    const res = await t.api.inject({
      method: 'GET',
      url: url(api.backups.list.path, { burrow: 'burrow-hq' }),
      headers: { authorization: `Bearer ${(token as { token: string }).token}` },
    });
    expect([401, 403]).toContain(res.statusCode);
    expect(t.services.pipeline.has('backup.restore_batch')).toBe(true);
  });

  it('a restore batch runs only inside its own restore job', async () => {
    const res = await t
      .commit(IDS.mara, (await import('./commands')).restoreBatch, {
        restoreId: 'bkr_notrunning',
        category: 'settings',
        records: [],
      })
      .catch((err: unknown) => err);
    expect(res).toMatchObject({ extra: { details: { code: 'backup_file.restore_failed' } } });
  });
});

describe('housekeeping', () => {
  it('fails jobs a stopped server left running, and sweeps what expired', async () => {
    const service = backupsFor(t.services);
    const db = t.services.db;
    const now = new Date();
    await db.insert(backupFiles).values({
      id: 'bkf_leftrunning1',
      burrowId: TEST_BURROW_ID,
      madeById: IDS.mara,
      name: 'burrow-hq-2026-10-11.wbk',
      status: 'making',
      categories: ['agents'],
      includesSecrets: false,
      createdAt: now,
    });
    expect(await service.recover()).toEqual({ files: 1, restores: 0 });
    const [failed] = await db.select().from(backupFiles).where(eq(backupFiles.id, 'bkf_leftrunning1'));
    expect(failed).toMatchObject({ status: 'failed', error: { code: 'failed' } });
    await db
      .update(backupFiles)
      .set({ expiresAt: new Date(now.getTime() - 1000) })
      .where(eq(backupFiles.id, 'bkf_leftrunning1'));
    expect((await service.sweep()).files).toBeGreaterThanOrEqual(1);
    expect(await db.select().from(backupFiles).where(eq(backupFiles.id, 'bkf_leftrunning1'))).toEqual([]);
  });
});
