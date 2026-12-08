/**
 * MailTriggerService poll-loop isolation and recovery-boundary tests.
 */
import { describe, expect, it, vi } from 'vitest';
import type { MailProviderCursor } from '../connectors/types';
import { connections } from '../db/schema/index';
import { ApiError } from '../lib/errors';
import type { Services } from '../services';
import { MAIL_RECORDED_MAX_ATTACHMENTS, recordMailReceived, setMailCursor } from './commands';
import { mailItemScope } from './items';
import { MailTriggerService } from './service';
import type { ListenedMailbox } from './store';

vi.mock('./store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./store')>();
  return {
    ...actual,
    listenedMailConnections: vi.fn(),
    hasMirroredMailItem: vi.fn(async () => false),
  };
});

vi.mock('./principal', () => ({
  mailPrincipal: {
    ensure: vi.fn(async () => 'prn_mail'),
    is: () => true,
  },
}));

vi.mock('../connectors/providers', () => ({
  providerWorkspace: vi.fn(),
}));

import { providerWorkspace } from '../connectors/providers';
import { listenedMailConnections } from './store';

function makeMailbox(connectionId: string): ListenedMailbox {
  return {
    burrowId: 'bur_test',
    since: new Date('2026-10-28T10:00:00Z'),
    triggers: [{ kind: 'mail', connectionId }],
    entries: [
      {
        automationId: `aut_${connectionId}`,
        automationName: `Auto ${connectionId}`,
        trigger: { kind: 'mail', connectionId },
        activeAt: new Date('2026-10-28T10:00:00Z'),
      },
    ],
  };
}

function makeServices() {
  const emptyQuery = { from: () => ({ where: async () => [] }) };
  const warn = vi.fn();
  const services = {
    schemaAccess: 'read-write',
    clock: () => new Date('2026-10-28T10:05:00Z'),
    db: {
      select: () => emptyQuery,
      selectDistinct: () => emptyQuery,
    },
    log: { warn, debug: vi.fn(), info: vi.fn(), error: vi.fn() },
    background: { run: vi.fn() },
    housekeeping: { add: vi.fn() },
    automations: { nudge: vi.fn() },
    newerAutomations: { ready: async () => true },
  } as unknown as Services;
  return { services, warn };
}

const ACTIVATION = new Date('2026-10-28T10:00:00.000Z');
const GMAIL = {
  id: 'con_gmail',
  accountId: 'acc_1',
  provider: 'google',
  status: 'active',
  services: ['mail'],
  email: 'you@example.com',
};

interface CursorRow {
  connectionId: string;
  cursor: MailProviderCursor;
  since: Date;
  succeededAt: Date;
  problemCode: string | null;
  problem: string | null;
  readFailures: Record<string, number> | null;
}

const cursorRow = (cursor: MailProviderCursor, succeededAt = ACTIVATION): CursorRow => ({
  connectionId: 'con_gmail',
  cursor,
  since: ACTIVATION,
  succeededAt,
  problemCode: null,
  problem: null,
  readFailures: null,
});

type Command = { name: string; schema: { parse: (v: unknown) => unknown } };

/**
 * The Gmail mailbox's services: the connection and its cursor are read by table (a copy of `cursor` each time, so a
 * test may move it between syncs), and every commit goes to `commit`.
 */
function gmailServices(options: {
  cursor: CursorRow;
  clock: () => Date;
  commit: (cmd: Command, input: Record<string, unknown>) => unknown;
  store?: { stage?: (...args: unknown[]) => unknown; discard?: (...args: unknown[]) => unknown };
  background?: { run: (label: string, fn: () => Promise<unknown>) => void };
}): Services {
  return {
    schemaAccess: 'read-write',
    clock: options.clock,
    db: {
      select: () => ({
        from: (table: unknown) => ({
          where: async () => (table === connections ? [GMAIL] : [{ ...options.cursor }]),
        }),
      }),
    },
    google: { tokens: { accessFor: vi.fn(async () => 'tok') } },
    files: {
      maxBytes: 10 * 1024 * 1024,
      store: { stage: vi.fn(), discard: vi.fn(), ...options.store },
    },
    pipeline: {
      commit: vi.fn(async (cmd: Command, input: Record<string, unknown>) => options.commit(cmd, input)),
    },
    log: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() },
    background: options.background ?? { run: vi.fn() },
    housekeeping: { add: vi.fn() },
    automations: { nudge: vi.fn() },
    newerAutomations: { ready: async () => true },
  } as unknown as Services;
}

const header = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  threadId: `t_${id}`,
  messageId: `<${id}@example.com>`,
  from: 'billing@example.com',
  to: ['you@example.com'],
  subject: 'Invoice',
  snippet: '',
  date: '2026-10-28T10:04:55.000Z',
  hasAttachments: false,
  attachments: [],
  ...over,
});

const message = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  threadId: `t_${id}`,
  from: 'billing@example.com',
  to: ['you@example.com'],
  cc: [],
  subject: 'Invoice',
  snippet: '',
  body: 'Body text',
  bodyTruncated: false,
  date: '2026-10-28T10:04:55.000Z',
  unread: true,
  labels: ['INBOX'],
  attachments: [],
  ...over,
});

const PDF = Buffer.from('%PDF-1.4\nhello\n%%EOF').toString('base64');
const staged = (token: string) =>
  vi.fn(async () => ({ token, size: 16, sha256: token.slice(-1).repeat(64) }));

describe('MailTriggerService.pollOnce', () => {
  it('isolates one mailbox failure and runs mailboxes concurrently so a stalled mailbox never blocks others', async () => {
    const mailboxes = new Map<string, ListenedMailbox>([
      ['conn_broken', makeMailbox('conn_broken')],
      ['conn_slow', makeMailbox('conn_slow')],
      ['conn_healthy', makeMailbox('conn_healthy')],
    ]);
    vi.mocked(listenedMailConnections).mockResolvedValueOnce(mailboxes);

    const { services, warn } = makeServices();
    const svc = new MailTriggerService(services);

    let releaseSlow!: () => void;
    const slowGate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    let healthyFinishedWhileSlowBlocked = false;
    let slowReleased = false;

    const spy = vi.spyOn(svc, 'syncConnection').mockImplementation(async (connectionId) => {
      if (connectionId === 'conn_broken') {
        throw new Error('unexpected mailbox failure');
      }
      if (connectionId === 'conn_slow') {
        await slowGate;
        return 1;
      }
      if (connectionId === 'conn_healthy') {
        healthyFinishedWhileSlowBlocked = !slowReleased;
        return 2;
      }
      return 0;
    });

    const pollPromise = svc.pollOnce();
    // Wait until conn_healthy has finished while conn_slow is still waiting on slowGate.
    await vi.waitFor(() => {
      expect(healthyFinishedWhileSlowBlocked).toBe(true);
    });
    slowReleased = true;
    releaseSlow();

    const triggered = await pollPromise;
    expect(triggered).toBe(3);
    expect(spy).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ connectionId: 'conn_broken', err: 'unexpected mailbox failure' }),
      'mail trigger sync failed for mailbox',
    );
  });

  it('records succeededAt from before the provider read rather than after slow body/attachment processing', async () => {
    const beforeRead = new Date('2026-10-28T10:05:00.000Z');
    const afterBodies = new Date('2026-10-28T10:07:30.000Z');
    let now = beforeRead;
    const existing = cursorRow({ kind: 'gmail', historyId: '500' }, new Date('2026-10-28T10:04:00.000Z'));
    const committed: { name: string; input: Record<string, unknown> }[] = [];
    const services = gmailServices({
      cursor: existing,
      clock: () => now,
      commit: (cmd, input) => {
        committed.push({ name: cmd.name, input });
        return { status: 'ok', result: { created: true, rowId: 'mti_1' } };
      },
    });

    vi.mocked(providerWorkspace).mockReturnValue({
      mailChanges: vi.fn(async () => {
        // Clock advances slightly during provider read; recovery boundary was captured before it.
        now = new Date('2026-10-28T10:05:02.000Z');
        return { cursor: { kind: 'gmail', historyId: '505' }, headers: [header('m_1')] };
      }),
      mailRead: vi.fn(async () => {
        // Downloading full body and attachments takes 2.5 minutes.
        now = afterBodies;
        return [message('m_1')];
      }),
      mailAttachment: vi.fn(),
    } as unknown as ReturnType<typeof providerWorkspace>);

    const svc = new MailTriggerService(services);
    const created = await svc.syncConnection('con_gmail', makeMailbox('con_gmail'));
    expect(created).toBe(1);

    const cursorCommit = committed.find((c) => c.name === setMailCursor.name);
    expect(cursorCommit?.input).toMatchObject({
      connectionId: 'con_gmail',
      succeeded: true,
      succeededAt: beforeRead.toISOString(),
    });

    // Verify setMailCursor.apply stores the supplied pre-read succeededAt instead of the later commit ctx.now.
    let savedValues: Record<string, unknown> | null = null;
    const tx = {
      select: () => ({
        from: () => ({
          where: async () => [existing],
        }),
      }),
      insert: () => ({
        values: (vals: Record<string, unknown>) => {
          savedValues = vals;
          return { onConflictDoUpdate: async () => undefined };
        },
      }),
    };
    await setMailCursor.apply(
      tx as unknown as Parameters<typeof setMailCursor.apply>[0],
      {
        actor: { id: 'prn_mail' },
        burrow: { id: 'bur_test' },
        now: afterBodies,
        emit: vi.fn(async () => undefined),
      } as unknown as Parameters<typeof setMailCursor.apply>[1],
      setMailCursor.schema.parse(cursorCommit?.input),
    );
    expect((savedValues as unknown as { succeededAt: Date })?.succeededAt).toEqual(beforeRead);
  });

  it('keeps the pre-backfill recovery boundary when finishing a multi-page Gmail backfill', async () => {
    const priorSucceededAt = new Date('2026-10-28T10:01:00.000Z');
    const committed: { name: string; input: Record<string, unknown> }[] = [];
    const services = gmailServices({
      cursor: cursorRow(
        {
          kind: 'gmail',
          historyId: '500',
          backfill: { pageToken: 'page_2', afterSeconds: 1761645500, sinceMs: ACTIVATION.getTime() },
        },
        priorSucceededAt,
      ),
      clock: () => new Date('2026-10-28T10:06:00.000Z'),
      commit: (cmd, input) => {
        committed.push({ name: cmd.name, input });
        return { status: 'ok', result: { created: false, rowId: null } };
      },
    });

    vi.mocked(providerWorkspace).mockReturnValue({
      mailChanges: vi.fn(async () => ({ cursor: { kind: 'gmail', historyId: '500' }, headers: [] })),
    } as unknown as ReturnType<typeof providerWorkspace>);

    const svc = new MailTriggerService(services);
    await svc.syncConnection('con_gmail', makeMailbox('con_gmail'));

    const cursorCommit = committed.find((c) => c.name === setMailCursor.name);
    expect(cursorCommit?.input).toMatchObject({
      connectionId: 'con_gmail',
      succeeded: true,
      succeededAt: priorSucceededAt.toISOString(),
    });
  });

  it('caps attachment metadata at 100, clips oversized fields, records omitted count, and advances the cursor', async () => {
    const now = new Date('2026-10-28T10:05:00.000Z');
    const committed: { name: string; input: Record<string, unknown> }[] = [];
    const services = gmailServices({
      cursor: cursorRow({ kind: 'gmail', historyId: '500' }),
      clock: () => now,
      store: { stage: staged('00000000-0000-4000-8000-000000000001'), discard: vi.fn(async () => undefined) },
      commit: (cmd, input) => {
        committed.push({ name: cmd.name, input: cmd.schema.parse(input) as Record<string, unknown> });
        return { status: 'ok', result: { created: true, rowId: 'mti_many' } };
      },
    });

    const hugeAttachments = Array.from({ length: 105 }, (_, i) => ({
      id: `att_${i + 1}`,
      name: `${'x'.repeat(600)}-${i + 1}.pdf`,
      mimeType: `application/${'y'.repeat(250)}`,
      size: 20,
    }));
    const oversized = { subject: 's'.repeat(1500), snippet: 'n'.repeat(800) };

    vi.mocked(providerWorkspace).mockReturnValue({
      mailChanges: vi.fn(async () => ({
        cursor: { kind: 'gmail', historyId: '506' },
        headers: [
          header('m_many', {
            messageId: `<${'m'.repeat(600)}@example.com>`,
            hasAttachments: true,
            ...oversized,
          }),
        ],
      })),
      mailRead: vi.fn(async () => [
        message('m_many', {
          from: `${'A'.repeat(600)} <billing@example.com>`,
          body: 'b'.repeat(60_000),
          attachments: hugeAttachments,
          ...oversized,
        }),
      ]),
      mailAttachment: vi.fn(async () => ({
        name: 'doc.pdf',
        mimeType: 'application/pdf',
        contentBase64: PDF,
      })),
    } as unknown as ReturnType<typeof providerWorkspace>);

    const svc = new MailTriggerService(services);
    expect(await svc.syncConnection('con_gmail', makeMailbox('con_gmail'))).toBe(1);

    const received = committed.find((c) => c.name === recordMailReceived.name)?.input as {
      attachments: { name: string; missingReason?: string }[];
      omittedAttachmentCount: number;
      stagedAttachments: unknown[];
      messageId: string | null;
      bodyTruncated: boolean;
    };
    expect(received).toBeDefined();
    expect(received.attachments).toHaveLength(MAIL_RECORDED_MAX_ATTACHMENTS);
    expect(received.omittedAttachmentCount).toBe(5);
    expect(received.stagedAttachments).toHaveLength(10);
    expect(received.messageId?.length).toBeLessThanOrEqual(500);
    expect(received.bodyTruncated).toBe(true);

    // Cursor moved past the 105-attachment message cleanly.
    const cursorCommit = committed.find((c) => c.name === setMailCursor.name);
    expect(cursorCommit?.input).toMatchObject({
      connectionId: 'con_gmail',
      cursor: { kind: 'gmail', historyId: '506' },
      succeeded: true,
    });

    // Run scope and fenced prompt both reflect the 5 omitted attachments alongside the 90 capped records.
    const scope = mailItemScope({
      id: 'mti_many',
      burrowId: 'bur_test',
      connectionId: 'con_gmail',
      provider: 'google',
      mailbox: 'you@example.com',
      externalId: 'm_many',
      threadId: 't_many',
      fromHeader: 'billing@example.com',
      fromAddress: 'billing@example.com',
      subject: 'Many files',
      snippet: '',
      body: 'See files.',
      bodyTruncated: false,
      attachments: received.attachments.map((a) => ({
        name: a.name,
        mimeType: 'application/pdf',
        size: 20,
        ...(a.missingReason ? { missingReason: a.missingReason as 'too_many' } : {}),
      })),
      omittedAttachmentCount: received.omittedAttachmentCount,
      attachmentIds: Array.from({ length: 10 }, (_, i) => `att_${i + 1}`),
      receivedAt: now,
    });
    expect(scope.attachmentCount).toBe(105);
    expect((scope.missingAttachments as unknown[]).length).toBe(20);
    expect(scope.missingAttachmentsOmitted).toBe(75);
    // The prompt carries both counts.
    expect(String(scope.text)).toContain('85 more');
    expect(String(scope.text)).toContain('75 more');
  });

  it('keeps the link the provider gave the email, for the run to hand on', async () => {
    const committed: { name: string; input: Record<string, unknown> }[] = [];
    const link = 'https://outlook.office365.com/owa/?ItemID=AAMkAD1&exvsurl=1&viewmodel=ReadMessageItem';
    const services = gmailServices({
      cursor: cursorRow({ kind: 'gmail', historyId: '550' }),
      clock: () => new Date('2026-10-28T10:05:00.000Z'),
      commit: (cmd, input) => {
        committed.push({ name: cmd.name, input: cmd.schema.parse(input) as Record<string, unknown> });
        return { status: 'ok', result: { created: true, rowId: 'mti_link' } };
      },
    });
    vi.mocked(providerWorkspace).mockReturnValue({
      mailChanges: vi.fn(async () => ({
        cursor: { kind: 'gmail', historyId: '551' },
        headers: [header('m_link')],
      })),
      mailRead: vi.fn(async () => [message('m_link', { webUrl: link })]),
    } as unknown as ReturnType<typeof providerWorkspace>);
    expect(await new MailTriggerService(services).syncConnection('con_gmail', makeMailbox('con_gmail'))).toBe(
      1,
    );
    const received = committed.find((c) => c.name === recordMailReceived.name)?.input;
    expect(received?.webUrl).toBe(link);
  });

  it('routes commit validation failures through the 3-attempt bounded skip logic so one bad message never stalls a mailbox', async () => {
    const row = cursorRow({ kind: 'gmail', historyId: '600' });
    const discarded: unknown[] = [];
    let goodCommitted = 0;
    const services = gmailServices({
      cursor: row,
      clock: () => new Date('2026-10-28T10:05:00.000Z'),
      store: {
        stage: staged('00000000-0000-4000-8000-000000000002'),
        discard: vi.fn(async (s: unknown) => {
          discarded.push(s);
        }),
      },
      commit: (cmd, input) => {
        if (cmd.name === recordMailReceived.name) {
          if (input.externalId === 'm_bad')
            throw new ApiError('validation_failed', 'Some fields are not valid.');
          goodCommitted += 1;
          return { status: 'ok', result: { created: true, rowId: 'mti_good' } };
        }
        if (cmd.name === setMailCursor.name) {
          if (input.cursor) row.cursor = input.cursor as MailProviderCursor;
          if ('readFailures' in input)
            row.readFailures = (input.readFailures as Record<string, number> | null) ?? null;
          if ('problemCode' in input) row.problemCode = (input.problemCode as string | null) ?? null;
          if ('problem' in input) row.problem = (input.problem as string | null) ?? null;
        }
        return { status: 'ok', result: { connectionId: 'con_gmail', cleared: false } };
      },
    });

    vi.mocked(providerWorkspace).mockReturnValue({
      mailChanges: vi.fn(async () => ({
        cursor: { kind: 'gmail', historyId: '605' },
        headers: [
          header('m_bad', { subject: 'Bad message', hasAttachments: true }),
          header('m_good', { subject: 'Good message', date: '2026-10-28T10:04:56.000Z' }),
        ],
      })),
      mailRead: vi.fn(async (_tok: string, q: { messageId?: string }) => [
        q.messageId === 'm_good'
          ? message('m_good', { subject: 'Good message', body: 'Body' })
          : message('m_bad', {
              subject: 'Bad message',
              body: 'Body',
              attachments: [{ id: 'a1', name: 'a.pdf', mimeType: 'application/pdf', size: 20 }],
            }),
      ]),
      mailAttachment: vi.fn(async () => ({ name: 'a.pdf', mimeType: 'application/pdf', contentBase64: PDF })),
    } as unknown as ReturnType<typeof providerWorkspace>);

    const svc = new MailTriggerService(services);
    // Attempts 1 and 2 hold the cursor back and increment readFailures while discarding staged files.
    expect(await svc.syncConnection('con_gmail', makeMailbox('con_gmail'))).toBe(0);
    expect(row.readFailures).toEqual({ m_bad: 1 });
    expect(row.cursor).toEqual({ kind: 'gmail', historyId: '600' });

    expect(await svc.syncConnection('con_gmail', makeMailbox('con_gmail'))).toBe(0);
    expect(row.readFailures).toEqual({ m_bad: 2 });
    expect(row.cursor).toEqual({ kind: 'gmail', historyId: '600' });

    // Attempt 3 skips m_bad, processes m_good, records the skipped-mail problem, and advances the cursor.
    expect(await svc.syncConnection('con_gmail', makeMailbox('con_gmail'))).toBe(1);
    expect(goodCommitted).toBe(1);
    expect(row.readFailures).toBeNull();
    expect(row.cursor).toEqual({ kind: 'gmail', historyId: '605' });
    expect(row.problemCode).toBe('read_failed');
    expect(discarded).toHaveLength(3);
  });

  it('commits Gmail history paging cursor with succeeded=false and schedules an immediate follow-up sync until paging finishes', async () => {
    const priorSucceededAt = new Date('2026-10-28T10:01:00.000Z');
    const poll2Time = new Date('2026-10-28T10:05:00.000Z');
    const row = cursorRow({ kind: 'gmail', historyId: '500' }, priorSucceededAt);
    const committed: Record<string, unknown>[] = [];
    const bgRuns: (() => Promise<unknown>)[] = [];
    const services = gmailServices({
      cursor: row,
      clock: () => poll2Time,
      background: {
        run: vi.fn((label: string, fn: () => Promise<unknown>) => {
          if (label === 'mail triggers resync') bgRuns.push(fn);
        }),
      },
      commit: (cmd, input) => {
        const parsed = cmd.schema.parse(input) as Record<string, unknown>;
        committed.push(parsed);
        if (cmd.name === setMailCursor.name && parsed.cursor) {
          row.cursor = parsed.cursor as MailProviderCursor;
          if (parsed.succeeded && typeof parsed.succeededAt === 'string')
            row.succeededAt = new Date(parsed.succeededAt);
        }
        return { status: 'ok', result: { connectionId: 'con_gmail', cleared: false } };
      },
    });

    const mailChanges = vi
      .fn()
      .mockResolvedValueOnce({
        cursor: {
          kind: 'gmail',
          historyId: '500',
          paging: { startHistoryId: '500', pageToken: 'hp_5' },
        },
        headers: [],
        more: true,
      })
      .mockResolvedValueOnce({
        cursor: { kind: 'gmail', historyId: '805' },
        headers: [],
      });
    vi.mocked(providerWorkspace).mockReturnValue({
      mailChanges,
    } as unknown as ReturnType<typeof providerWorkspace>);

    const svc = new MailTriggerService(services);
    svc.start();
    await svc.syncConnection('con_gmail', makeMailbox('con_gmail'));

    expect(committed).toHaveLength(1);
    expect(committed[0]).toMatchObject({
      cursor: { kind: 'gmail', historyId: '500', paging: { startHistoryId: '500', pageToken: 'hp_5' } },
      succeeded: false,
    });
    expect(committed[0]?.succeededAt).toBeUndefined();
    expect(row.succeededAt).toEqual(priorSucceededAt);
    expect(bgRuns).toHaveLength(1);

    // Running the queued follow-up sync completes paging, clears paging, and advances succeededAt.
    await svc.syncConnection('con_gmail', makeMailbox('con_gmail'));
    expect(mailChanges).toHaveBeenNthCalledWith(
      2,
      'tok',
      { kind: 'gmail', historyId: '500', paging: { startHistoryId: '500', pageToken: 'hp_5' } },
      expect.objectContaining({ resyncSince: priorSucceededAt }),
    );
    expect(committed).toHaveLength(2);
    expect(committed[1]).toMatchObject({
      cursor: { kind: 'gmail', historyId: '805' },
      succeeded: true,
      succeededAt: poll2Time.toISOString(),
    });
    await svc.stop();
  });
});

describe('a mail run’s link to the email', () => {
  const item = (over: Partial<Parameters<typeof mailItemScope>[0]>) =>
    mailItemScope({
      id: 'mti_1',
      burrowId: 'bur_test',
      connectionId: 'con_mail',
      provider: 'google',
      mailbox: 'you@example.com',
      externalId: 'm_1',
      threadId: '18c2f0a9b7e4d5c1',
      fromHeader: 'billing@example.com',
      fromAddress: 'billing@example.com',
      subject: 'Invoice',
      snippet: '',
      body: 'Please pay.',
      bodyTruncated: false,
      attachments: [],
      attachmentIds: [],
      receivedAt: new Date('2026-10-28T10:05:00.000Z'),
      ...over,
    });

  it('is the one the provider gave, else Gmail’s conversation in that account, else none', () => {
    const outlook = 'https://outlook.office365.com/owa/?ItemID=AAMkAD1&exvsurl=1&viewmodel=ReadMessageItem';
    expect(item({ provider: 'microsoft', webUrl: outlook }).url).toBe(outlook);
    const gmail = String(item({}).url);
    expect(gmail).toMatch(/^https:\/\/mail\.google\.com\//);
    expect(gmail).toContain(encodeURIComponent('you@example.com'));
    expect(gmail).toContain('18c2f0a9b7e4d5c1');
    expect(item({ provider: 'imap' }).url).toBeUndefined();
  });
});
