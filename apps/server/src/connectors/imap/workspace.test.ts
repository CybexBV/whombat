import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ApiError } from '../../lib/errors';
import { type FakeSmtp, startFakeSmtp } from '../../test/mail';
import { MAIL_CERT } from '../../test/self-signed';
import { ConnectionUnavailableError } from '../types';
import { gmailThreadIdOf, parseMessageId, parseThreadId } from './ids';
import { MemoryMailServer } from './memory';
import { MAIL_IDLE_REFRESH_MS, MAIL_IDLE_SOCKET_TIMEOUT_MS, MAIL_TIMEOUTS } from './session';
import { nodemailerSmtp, type SmtpConnectOptions } from './smtp';
import {
  IMAP_ONLY_MAIL_TEXT,
  type ImapAccount,
  type ImapOpenOptions,
  ImapWorkspace,
  type MailConnector,
  MESSAGE_GONE_TEXT,
  NEEDS_PASSWORD_TEXT,
  ONE_FOLDER_TEXT,
} from './workspace';

const user = 'jo@home.test';
const pass = 'app-password-1';
const now = new Date('2026-10-19T09:00:00Z');
const TOKEN = 'conn_imap1';

function mail(o: {
  from: string;
  to?: string;
  subject: string;
  body: string;
  id: string;
  refs?: string;
  html?: boolean;
  date?: string;
}): string {
  return [
    `From: ${o.from}`,
    `To: ${o.to ?? 'Jo <jo@home.test>'}`,
    `Subject: ${o.subject}`,
    `Date: ${o.date ?? 'Mon, 19 Oct 2026 08:00:00 +0000'}`,
    `Message-ID: ${o.id}`,
    ...(o.refs ? [`References: ${o.refs}`, `In-Reply-To: ${o.refs.split(' ').at(-1)}`] : []),
    `Content-Type: ${o.html ? 'text/html' : 'text/plain'}; charset=utf-8`,
    '',
    o.body,
  ].join('\r\n');
}

const withFile = [
  'From: Shop <shop@example.com>',
  'To: jo@home.test',
  'Subject: Your receipt',
  'Date: Mon, 19 Oct 2026 07:00:00 +0000',
  'Message-ID: <receipt@example.com>',
  'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary="b1"',
  '',
  '--b1',
  'Content-Type: text/plain; charset=utf-8',
  '',
  'Thanks for your order.',
  '--b1',
  'Content-Type: application/pdf',
  'Content-Transfer-Encoding: base64',
  'Content-Disposition: attachment; filename="receipt.pdf"',
  '',
  Buffer.from('%PDF-1.4 receipt').toString('base64'),
  '--b1--',
  '',
].join('\r\n');

async function rejection(p: Promise<unknown>): Promise<Error> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(Error);
  return err as Error;
}

describe('Email (IMAP) behind the mail tools', () => {
  let smtp: FakeSmtp;
  let server: MemoryMailServer;
  let account: ImapAccount;
  let refused: string[];
  let connector: MailConnector;
  let ws: ImapWorkspace;

  const smtpOptions = (a: ImapAccount): SmtpConnectOptions => ({
    address: '127.0.0.1',
    host: 'mail.home.test',
    port: smtp.port,
    security: 'tls',
    user: a.user,
    pass: a.password,
    ca: MAIL_CERT,
  });

  beforeAll(async () => {
    smtp = await startFakeSmtp({ user, pass, security: 'tls' });
  });
  afterAll(() => smtp.close());

  beforeEach(() => {
    server = new MemoryMailServer({ user, pass });
    account = {
      email: user,
      name: 'Jo Smith',
      user,
      password: pass,
      imap: { host: 'mail.home.test', port: 993, security: 'tls' },
      smtp: { host: 'mail.home.test', port: 465, security: 'tls' },
      savesSent: false,
    };
    refused = [];
    connector = {
      imap: (a) => server.connect({ user: a.user, pass: a.password }),
      smtpVerify: (a) => nodemailerSmtp.verify(smtpOptions(a)),
      smtpSend: (a, envelope, raw) => nodemailerSmtp.send(smtpOptions(a), envelope, raw),
    };
    ws = new ImapWorkspace({
      account: async () => account,
      refused: async (t) => {
        refused.push(t);
      },
      connector,
      now: () => now,
    });
    server.add(
      'INBOX',
      mail({
        from: 'Mara <mara@example.com>',
        subject: 'Budget',
        body: 'The budget is attached.',
        id: '<a@example.com>',
      }),
      {
        flags: ['\\Seen'],
        date: new Date('2026-10-18T08:00:00Z'),
      },
    );
    server.add(
      'INBOX',
      mail({
        from: 'Bo <bo@example.com>',
        subject: 'Lunch?',
        body: '<p>Lunch <b>today</b>?</p>',
        id: '<b@example.com>',
        html: true,
      }),
      {
        flags: ['\\Flagged'],
        date: new Date('2026-10-19T08:00:00Z'),
      },
    );
    server.add('INBOX', withFile, { flags: ['\\Seen'], date: new Date('2026-10-17T08:00:00Z') });
  });

  it('counts the inbox’s unread with STATUS and lists the newest unread without marking them read', async () => {
    expect(await ws.inboxUnread(TOKEN)).toEqual({ count: 1, newest: [] });
    const got = await ws.inboxUnread(TOKEN, { newest: 3 });
    expect(got.count).toBe(1);
    expect(got.newest.map((m) => [m.subject, m.unread])).toEqual([['Lunch?', true]]);
    expect(got.newest[0]?.from).toContain('bo@example.com');
    expect((await ws.inboxUnread(TOKEN)).count).toBe(1);
  });

  it('searches with Gmail’s words, newest first, with snippets and labels', async () => {
    const all = await ws.mailSearch(TOKEN, { query: '', limit: 10 });
    expect(all.map((m) => m.subject)).toEqual(['Lunch?', 'Budget', 'Your receipt']);
    const lunch = all[0];
    expect(lunch?.from).toBe('Bo <bo@example.com>');
    expect(lunch?.snippet).toBe('Lunch today?');
    expect(lunch?.unread).toBe(true);
    expect(lunch?.labels).toEqual(['INBOX', 'STARRED', 'UNREAD']);
    expect(parseMessageId(lunch?.id ?? '')).toMatchObject({ mailbox: 'INBOX', uid: 2 });

    expect(
      (await ws.mailSearch(TOKEN, { query: 'from:mara is:read', limit: 10 })).map((m) => m.subject),
    ).toEqual(['Budget']);
    expect((await ws.mailSearch(TOKEN, { query: '-is:starred', limit: 1 })).map((m) => m.subject)).toEqual([
      'Your receipt',
    ]);
    expect(await ws.mailSearch(TOKEN, { query: 'in:sent', limit: 10 })).toEqual([]);
    const err = await rejection(ws.mailSearch(TOKEN, { query: 'in:Receipts', limit: 10 }));
    expect(err).toBeInstanceOf(ApiError);
    expect(err.message).toContain('Receipts');
    expect(err.message).toContain('Archive');
  });

  it('reads a message as text, lists its files and downloads one', async () => {
    const [found] = await ws.mailSearch(TOKEN, { query: 'subject:receipt', limit: 1 });
    const [message] = await ws.mailRead(TOKEN, { messageId: found?.id ?? '' });
    expect(message?.body).toBe('Thanks for your order.');
    expect(message?.attachments).toEqual([
      { id: '1', name: 'receipt.pdf', mimeType: 'application/pdf', size: 16 },
    ]);
    const file = await ws.mailAttachment(TOKEN, { messageId: found?.id ?? '', attachmentId: '1' });
    expect(Buffer.from(file.contentBase64, 'base64').toString()).toBe('%PDF-1.4 receipt');
    await expect(ws.mailAttachment(TOKEN, { messageId: found?.id ?? '', attachmentId: '2' })).rejects.toThrow(
      'isn’t on this message',
    );
    const [html] = await ws.mailRead(TOKEN, {
      messageId: (await ws.mailSearch(TOKEN, { query: 'lunch', limit: 1 }))[0]?.id ?? '',
    });
    expect(html?.body).toBe('Lunch today?');
    // Reading never marks a message read.
    expect([...(server.folder('INBOX').messages[1]?.flags ?? [])]).toEqual(['\\Flagged']);
  });

  it('answers a message whose folder was renumbered as gone', async () => {
    const [found] = await ws.mailSearch(TOKEN, { query: 'budget', limit: 1 });
    server.renumber('INBOX');
    const err = await rejection(ws.mailRead(TOKEN, { messageId: found?.id ?? '' }));
    expect(err.message).toBe(MESSAGE_GONE_TEXT);
  });

  it('reads a thread from its folder and Sent, oldest first', async () => {
    server.add(
      'Sent',
      mail({
        from: user,
        to: 'mara@example.com',
        subject: 'Re: Budget',
        body: 'Looks good.',
        id: '<r1@home.test>',
        refs: '<a@example.com>',
      }),
      { flags: ['\\Seen'], date: new Date('2026-10-18T09:00:00Z') },
    );
    server.add(
      'INBOX',
      mail({
        from: 'Mara <mara@example.com>',
        subject: 'Re: Budget',
        body: 'Great, thanks.',
        id: '<r2@example.com>',
        refs: '<a@example.com> <r1@home.test>',
      }),
      { date: new Date('2026-10-18T10:00:00Z') },
    );
    const results = await ws.mailSearch(TOKEN, { query: 'budget', limit: 10 });
    expect(new Set(results.map((m) => m.threadId)).size).toBe(1);
    const thread = await ws.mailRead(TOKEN, { threadId: results[0]?.threadId ?? '' });
    expect(thread.map((m) => m.body)).toEqual(['The budget is attached.', 'Looks good.', 'Great, thanks.']);
    expect(thread[1]?.labels[0]).toBe('SENT');
  });

  it('drafts a reply in Drafts, threads it, and shows every recipient', async () => {
    const [original] = await ws.mailSearch(TOKEN, { query: 'budget', limit: 1 });
    const { draftId } = await ws.mailDraft(TOKEN, {
      to: ['mara@example.com'],
      cc: [],
      bcc: ['boss@home.test'],
      subject: '',
      body: 'Thanks, Mara.\nSee you.',
      replyToMessageId: original?.id ?? '',
      attachments: [
        { name: 'notes.txt', mimeType: 'text/plain', contentBase64: Buffer.from('notes').toString('base64') },
      ],
    });
    expect(parseMessageId(draftId)?.mailbox).toBe('Drafts');
    const stored = server.folder('Drafts').messages[0];
    expect([...(stored?.flags ?? [])]).toContain('\\Draft');
    const raw = stored?.raw.toString() ?? '';
    expect(raw).toMatch(/^From: Jo Smith <jo@home\.test>\r\n/);
    expect(raw).toContain('In-Reply-To: <a@example.com>');
    expect(raw).toContain('Bcc: boss@home.test');

    const draft = await ws.mailGetDraft(TOKEN, draftId);
    expect(draft).toMatchObject({
      draftId,
      to: ['mara@example.com'],
      cc: [],
      bcc: ['boss@home.test'],
      subject: 'Re: Budget',
      body: 'Thanks, Mara.\nSee you.',
    });
    expect(draft.attachments).toEqual([expect.objectContaining({ name: 'notes.txt', size: 5 })]);
    expect(draft.threadId).toBe(original?.threadId);
  });

  it('sends a draft over SMTP without its Bcc header, keeps a copy in Sent and removes the draft', async () => {
    const before = smtp.messages.length;
    const { draftId } = await ws.mailDraft(TOKEN, {
      to: ['mara@example.com'],
      cc: ['bo@example.com'],
      bcc: ['boss@home.test'],
      subject: 'Plan',
      body: 'Here is the plan.',
    });
    const sent = await ws.mailSendDraft(TOKEN, draftId);
    const taken = smtp.messages[before];
    expect(taken?.from).toBe(user);
    expect(taken?.to).toEqual(['mara@example.com', 'bo@example.com', 'boss@home.test']);
    expect(taken?.raw).not.toMatch(/^Bcc:/im);
    expect(taken?.raw).toContain('Subject: Plan');
    const copy = server.folder('Sent').messages.at(-1);
    expect(copy?.raw.toString()).toContain('Bcc: boss@home.test');
    expect([...(copy?.flags ?? [])]).toEqual(['\\Seen']);
    expect(parseMessageId(sent.messageId)?.mailbox).toBe('Sent');
    expect(server.folder('Drafts').messages).toEqual([]);

    // A provider that keeps its own copy gets none from Whombat.
    account = { ...account, savesSent: true };
    const second = await ws.mailDraft(TOKEN, {
      to: ['mara@example.com'],
      cc: [],
      bcc: [],
      subject: 'Two',
      body: 'x',
    });
    const copies = server.folder('Sent').messages.length;
    await ws.mailSendDraft(TOKEN, second.draftId);
    expect(server.folder('Sent').messages.length).toBe(copies);
  });

  it('adds no Sent copy when the provider kept one itself, whatever the hints say', async () => {
    const send = connector.smtpSend;
    // This provider files what it sends in Sent on its own.
    connector.smtpSend = async (a, envelope, raw) => {
      server.add('Sent', raw, { flags: ['\\Seen'] });
      return send(a, envelope, raw);
    };
    const { draftId } = await ws.mailDraft(TOKEN, {
      to: ['mara@example.com'],
      cc: [],
      bcc: [],
      subject: 'Once',
      body: 'x',
    });
    const sent = await ws.mailSendDraft(TOKEN, draftId);
    expect(server.folder('Sent').messages).toHaveLength(1);
    expect(parseMessageId(sent.messageId)).toMatchObject({ mailbox: 'Sent', uid: 1 });
  });

  it('finds a new draft by its Message-ID on a server without UIDPLUS', async () => {
    server.capabilities = new Set(['IMAP4REV1']);
    const { draftId } = await ws.mailDraft(TOKEN, {
      to: ['a@example.com'],
      cc: [],
      bcc: [],
      subject: 'S',
      body: 'B',
    });
    expect(parseMessageId(draftId)).toMatchObject({ mailbox: 'Drafts', uid: 1 });
  });

  it('organises: read and unread, stars, folders as labels, archive', async () => {
    const ids = (await ws.mailSearch(TOKEN, { query: '', limit: 10 })).map((m) => m.id);
    const [lunch, budget, receipt] = ids as [string, string, string];
    await ws.mailOrganize(TOKEN, {
      messageIds: [lunch],
      addLabels: [],
      removeLabels: ['STARRED'],
      read: true,
    });
    expect([...(server.folder('INBOX').messages[1]?.flags ?? [])]).toEqual(['\\Seen']);
    await ws.mailOrganize(TOKEN, {
      messageIds: [budget],
      addLabels: ['STARRED', 'UNREAD'],
      removeLabels: [],
    });
    expect([...(server.folder('INBOX').messages[0]?.flags ?? [])]).toEqual(['\\Flagged']);

    expect(
      await ws.mailOrganize(TOKEN, { messageIds: [receipt], addLabels: ['Receipts'], removeLabels: [] }),
    ).toEqual({ updated: 1 });
    expect(server.folder('Receipts').messages).toHaveLength(1);
    expect(
      await ws.mailOrganize(TOKEN, { messageIds: [budget], addLabels: [], removeLabels: ['INBOX'] }),
    ).toEqual({ updated: 1 });
    expect(
      await ws.mailOrganize(TOKEN, { messageIds: [lunch], addLabels: [], removeLabels: [], archive: true }),
    ).toEqual({ updated: 1 });
    expect(server.folder('Archive').messages).toHaveLength(2);
    expect(server.folder('INBOX').messages).toHaveLength(0);

    const two = await rejection(
      ws.mailOrganize(TOKEN, { messageIds: [lunch], addLabels: ['A', 'B'], removeLabels: [] }),
    );
    expect(two.message).toBe(ONE_FOLDER_TEXT);
    const important = await rejection(
      ws.mailOrganize(TOKEN, { messageIds: [lunch], addLabels: ['IMPORTANT'], removeLabels: [] }),
    );
    expect(important.message).toContain('labels are folders');
    // The moved message's old id is gone.
    const gone = await rejection(
      ws.mailOrganize(TOKEN, { messageIds: [lunch], addLabels: [], removeLabels: [], read: false }),
    );
    expect(gone.message).toBe(MESSAGE_GONE_TEXT);
  });

  it('marks the connection when the server refuses the password', async () => {
    server.options.pass = 'changed';
    const err = await rejection(ws.mailSearch(TOKEN, { query: '', limit: 5 }));
    expect(err).toBeInstanceOf(ConnectionUnavailableError);
    expect(err.message).toBe(NEEDS_PASSWORD_TEXT);
    expect(refused).toEqual([TOKEN]);
  });

  it('checks both sides and says which one failed', async () => {
    expect(await ws.checkService(TOKEN, 'mail')).toEqual({ service: 'mail', state: 'ok' });
    expect(await ws.checkService(TOKEN, 'calendar')).toEqual({
      service: 'calendar',
      state: 'error',
      message: IMAP_ONLY_MAIL_TEXT,
    });
    account = { ...account, password: 'only-imap-knows-this' };
    server.options.pass = 'only-imap-knows-this';
    const check = await ws.checkService(TOKEN, 'mail');
    expect(check.state).toBe('error');
    expect(check.message).toContain('sending server');
    expect(check.side).toBe('smtp');
    expect(refused).toEqual([]);
    await expect(ws.calendarEvents()).rejects.toThrow(IMAP_ONLY_MAIL_TEXT);
  });

  it('tracks new inbox mail via UIDVALIDITY/lastUid and BODYSTRUCTURE without reading message bodies', async () => {
    const baseline = await ws.mailBaseline(TOKEN);
    expect(baseline.cursor).toMatchObject({ kind: 'imap', mailbox: 'INBOX', lastUid: 3 });

    const beforeReads = server.sourceReads;
    const empty = await ws.mailChanges(TOKEN, baseline.cursor);
    expect(empty.headers).toEqual([]);
    expect(server.sourceReads).toBe(beforeReads);

    const newInvoice = [
      'From: Billing <billing@example.com>',
      'To: jo@home.test',
      'Subject: October Invoice',
      'Date: Mon, 19 Oct 2026 10:00:00 +0000',
      'Message-ID: <inv-oct@example.com>',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="invb"',
      '',
      '--invb',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Please find attached your invoice.',
      '--invb',
      'Content-Type: application/pdf',
      'Content-Transfer-Encoding: base64',
      'Content-Disposition: attachment; filename="october.pdf"',
      '',
      Buffer.from('%PDF-1.4 october').toString('base64'),
      '--invb--',
      '',
    ].join('\r\n');
    server.add('INBOX', newInvoice, { date: new Date('2026-10-19T10:00:00Z') });

    const delta = await ws.mailChanges(TOKEN, baseline.cursor, { needAttachmentTypes: true });
    expect(delta.headers).toHaveLength(1);
    expect(delta.headers[0]).toMatchObject({
      messageId: '<inv-oct@example.com>',
      from: 'Billing <billing@example.com>',
      subject: 'October Invoice',
      hasAttachments: true,
      attachments: [expect.objectContaining({ name: 'october.pdf', mimeType: 'application/pdf' })],
    });
    // Headers + BODYSTRUCTURE only: zero full message sources downloaded.
    expect(server.sourceReads).toBe(beforeReads);

    // Polling again with the advanced cursor sees nothing twice.
    const again = await ws.mailChanges(TOKEN, delta.cursor);
    expect(again.headers).toEqual([]);

    // Old message moved back into INBOX (gets a brand-new UID) is dropped by `since` (5 s skew margin).
    const activation = new Date('2026-10-19T09:50:00Z');
    server.add(
      'INBOX',
      mail({
        from: 'Old <old@example.com>',
        subject: 'Moved back from Archive',
        body: 'Ancient email',
        id: '<ancient@example.com>',
      }),
      { date: new Date('2026-10-18T12:00:00Z') },
    );
    const moved = await ws.mailChanges(TOKEN, delta.cursor, { since: activation });
    expect(moved.headers).toEqual([]);

    // First poll with `since` backfills post-activation mail and drops older mail without reading bodies.
    const backfilled = await ws.mailBaseline(TOKEN, { since: activation });
    expect(backfilled.headers.map((h) => h.messageId)).toEqual(['<inv-oct@example.com>']);
    expect(server.sourceReads).toBe(beforeReads);

    // UIDVALIDITY renumbering resyncs from resyncSince (last successful poll time) instead of losing mail.
    server.renumber('INBOX');
    server.add(
      'INBOX',
      mail({
        from: 'Billing <billing@example.com>',
        subject: 'Arrived during renumber',
        body: 'Fresh after renumber',
        id: '<after-renum@example.com>',
      }),
      { date: new Date('2026-10-19T10:30:00Z') },
    );
    const reset = await ws.mailChanges(TOKEN, moved.cursor, {
      since: activation,
      resyncSince: new Date('2026-10-19T10:15:00Z'),
    });
    expect(reset.reset).toBe(true);
    expect(reset.headers.map((h) => h.messageId)).toEqual(['<after-renum@example.com>']);
    expect(server.sourceReads).toBe(beforeReads);
  });

  it('resumes IMAP backfill across UID batches when more than 50 messages arrive before baseline or renumber', async () => {
    const activation = new Date('2026-10-22T10:00:00Z');
    // Put an invoice right after activation, followed by 114 newer messages (115 total post-activation).
    const total = 115;
    for (let i = 1; i <= total; i++) {
      server.add(
        'INBOX',
        mail({
          from: i === 1 ? 'Billing <billing@example.com>' : 'News <news@example.com>',
          subject: i === 1 ? 'Invoice #1' : `Update ${i}`,
          body: `Body ${i}`,
          id: `<burst-${i}@example.com>`,
        }),
        { date: new Date(activation.getTime() + i * 1_000) },
      );
    }
    const beforeReads = server.sourceReads;

    // Initial baseline processes 50-UID batches without losing <burst-1@example.com> or reading bodies.
    const seen = new Set<string>();
    const b1 = await ws.mailBaseline(TOKEN, { since: activation });
    expect(b1.more).toBe(true);
    expect(b1.cursor.kind).toBe('imap');
    if (b1.cursor.kind === 'imap') expect(b1.cursor.backfill).toBeDefined();
    expect(b1.headers).toHaveLength(50);
    for (const h of b1.headers) if (h.messageId) seen.add(h.messageId);
    expect(seen.has('<burst-1@example.com>')).toBe(true);

    // One more message arrives while backfill is mid-way.
    server.add(
      'INBOX',
      mail({
        from: 'Billing <billing@example.com>',
        subject: 'Invoice during backfill',
        body: 'Arrived mid-backfill',
        id: '<mid-backfill@example.com>',
      }),
      { date: new Date(activation.getTime() + 200_000) },
    );

    const b2 = await ws.mailChanges(TOKEN, b1.cursor, { since: activation });
    expect(b2.more).toBe(true);
    expect(b2.headers).toHaveLength(50);
    for (const h of b2.headers) if (h.messageId) seen.add(h.messageId);

    const b3 = await ws.mailChanges(TOKEN, b2.cursor, { since: activation });
    // Backfill window finished (no backfill property left), and `more` flags the mid-backfill arrival.
    if (b3.cursor.kind === 'imap') expect(b3.cursor.backfill).toBeUndefined();
    expect(b3.headers).toHaveLength(15);
    for (const h of b3.headers) if (h.messageId) seen.add(h.messageId);
    expect(seen.size).toBe(total);
    expect(seen.has('<burst-1@example.com>')).toBe(true);

    const steady = await ws.mailChanges(TOKEN, b3.cursor, { since: activation });
    expect(steady.headers.map((h) => h.messageId)).toEqual(['<mid-backfill@example.com>']);
    expect(server.sourceReads).toBe(beforeReads);

    // UIDVALIDITY renumber with >50 eligible messages also backfills every batch without skipping any.
    server.renumber('INBOX');
    const resyncSeen = new Set<string>();
    let step = await ws.mailChanges(TOKEN, steady.cursor, { since: activation, resyncSince: activation });
    expect(step.reset).toBe(true);
    expect(step.more).toBe(true);
    for (const h of step.headers) if (h.messageId) resyncSeen.add(h.messageId);
    while (step.more) {
      step = await ws.mailChanges(TOKEN, step.cursor, { since: activation, resyncSince: activation });
      for (const h of step.headers) if (h.messageId) resyncSeen.add(h.messageId);
    }
    expect(resyncSeen.size).toBe(total + 1);
    expect(resyncSeen.has('<burst-1@example.com>')).toBe(true);
    expect(resyncSeen.has('<mid-backfill@example.com>')).toBe(true);
    expect(server.sourceReads).toBe(beforeReads);
  });

  it('wakes on IMAP IDLE when new mail arrives, uses a multi-minute socket timeout, and reports unsupported when IDLE is absent', async () => {
    const openOpts: (ImapOpenOptions | undefined)[] = [];
    const baseImap = connector.imap;
    connector.imap = (a, opts) => {
      openOpts.push(opts);
      return baseImap(a, opts);
    };
    // Wait for IDLE to listen on INBOX before mail arrives, rather than for a fixed time.
    let attached!: () => void;
    const idling = new Promise<void>((resolve) => {
      attached = resolve;
    });
    const listen = server.onFolderExists.bind(server);
    server.onFolderExists = (path, fn) => {
      const off = listen(path, fn);
      attached();
      return off;
    };
    const ac = new AbortController();
    let woke!: () => void;
    const woken = new Promise<void>((resolve) => {
      woke = resolve;
    });
    const watching = ws.watchInbox(
      TOKEN,
      () => {
        woke();
        ac.abort();
      },
      ac.signal,
    );
    await idling;
    server.add(
      'INBOX',
      mail({
        from: 'Alert <alerts@example.com>',
        subject: 'Wake up',
        body: 'New arrival',
        id: '<wake@example.com>',
      }),
    );
    await woken;
    expect(await watching).toBe('idle');
    expect(openOpts[0]?.timeouts?.socketMs).toBe(MAIL_IDLE_SOCKET_TIMEOUT_MS);
    expect(openOpts[0]?.timeouts?.socketMs).toBeGreaterThan(MAIL_TIMEOUTS.socketMs);
    expect(openOpts[0]?.maxIdleTimeMs).toBe(MAIL_IDLE_REFRESH_MS);

    await ws.mailBaseline(TOKEN);
    expect(openOpts[1]).toBeUndefined();

    server.capabilities = new Set(['IMAP4REV1']);
    expect(await ws.watchInbox(TOKEN, () => {}, new AbortController().signal)).toBe('unsupported');
  });

  it('clips oversized subjects and long folder labels so one email never fails MailSummary/MailMessage parsing', async () => {
    const longFolder = `Archive/${'f'.repeat(240)}`;
    server.addFolder(longFolder);
    server.add(
      longFolder,
      mail({
        from: 'Alert <alerts@example.com>',
        subject: 'X'.repeat(1500),
        body: 'Oversized subject body',
        id: `<${'i'.repeat(550)}@example.com>`,
      }),
    );
    const found = await ws.mailSearch(TOKEN, { query: `in:"${longFolder}"`, limit: 5 });
    expect(found).toHaveLength(1);
    expect(found[0]?.subject.length).toBe(1000);
    expect(found[0]?.labels.every((l) => l.length <= 200)).toBe(true);

    const [read] = await ws.mailRead(TOKEN, { messageId: found[0]?.id ?? '' });
    expect(read?.subject.length).toBe(1000);
    expect(read?.labels.every((l) => l.length <= 200)).toBe(true);
  });

  it('advances IMAP lastUid with more: true when a 50-UID steady-state batch has zero included messages', async () => {
    const activation = new Date('2026-10-25T10:00:00Z');
    const baseline = await ws.mailBaseline(TOKEN);

    // Add 55 pre-activation messages moved into INBOX (all filtered out by `since`), followed by 1 fresh invoice.
    for (let i = 1; i <= 55; i++) {
      server.add(
        'INBOX',
        mail({
          from: 'Archive <old@example.com>',
          subject: `Moved old mail ${i}`,
          body: 'Old',
          id: `<moved-old-${i}@example.com>`,
        }),
        { date: new Date('2026-10-20T10:00:00Z') },
      );
    }
    server.add(
      'INBOX',
      mail({
        from: 'Billing <billing@example.com>',
        subject: 'Fresh invoice after 55 moved old mails',
        body: 'Fresh',
        id: '<fresh-after-55@example.com>',
      }),
      { date: new Date('2026-10-25T10:05:00Z') },
    );

    const p1 = await ws.mailChanges(TOKEN, baseline.cursor, { since: activation });
    expect(p1.headers).toEqual([]);
    expect(p1.more).toBe(true);
    expect(p1.cursor.kind).toBe('imap');
    if (p1.cursor.kind === 'imap' && baseline.cursor.kind === 'imap') {
      expect(p1.cursor.lastUid).toBe(baseline.cursor.lastUid + 50);
    }

    const p2 = await ws.mailChanges(TOKEN, p1.cursor, { since: activation });
    expect(p2.more).toBeUndefined();
    expect(p2.headers.map((h) => h.messageId)).toEqual(['<fresh-after-55@example.com>']);
  });
});

describe('Gmail IMAP extensions (X-GM-EXT-1)', () => {
  function gmailSetup() {
    const gmailServer = new MemoryMailServer({
      user,
      pass,
      capabilities: ['IMAP4REV1', 'IDLE', 'MOVE', 'UIDPLUS', 'SPECIAL-USE', 'X-GM-EXT-1'],
      folders: [
        { path: '[Gmail]/All Mail', specialUse: '\\All' },
        { path: '[Gmail]/Sent Mail', specialUse: '\\Sent' },
        { path: '[Gmail]/Drafts', specialUse: '\\Drafts' },
        { path: '[Gmail]/Trash', specialUse: '\\Trash' },
        { path: '[Gmail]/Spam', specialUse: '\\Junk' },
      ],
    });
    const gmailWs = new ImapWorkspace({
      account: async () => ({
        email: user,
        name: 'Jo Smith',
        user,
        password: pass,
        imap: { host: 'imap.gmail.com', port: 993, security: 'tls' },
        smtp: { host: 'smtp.gmail.com', port: 465, security: 'tls' },
        savesSent: true,
      }),
      refused: async () => {},
      connector: {
        imap: (a) =>
          gmailServer.connect({ user: a.user, pass: a.password, host: a.imap.host, port: a.imap.port }),
        smtpVerify: async () => {},
        smtpSend: async () => ({ rejected: 0 }),
      },
      now: () => now,
    });
    return { gmailServer, gmailWs };
  }

  it('searches All Mail via X-GM-RAW, returns X-GM-LABELS and reads threads via X-GM-THRID', async () => {
    const { gmailServer, gmailWs } = gmailSetup();
    const first = mail({
      from: 'Mara <mara@example.com>',
      subject: 'Trip plan',
      body: 'Original message',
      id: '<trip-1@example.com>',
      date: 'Sun, 18 Oct 2026 09:00:00 +0000',
    });
    // Second reply intentionally omits References/In-Reply-To to prove X-GM-THRID links the thread.
    const second = mail({
      from: 'Jo <jo@home.test>',
      subject: 'Re: Trip plan',
      body: 'Sounds good',
      id: '<trip-2@example.com>',
      date: 'Mon, 19 Oct 2026 09:00:00 +0000',
    });
    gmailServer.add('[Gmail]/All Mail', first, {
      flags: ['\\Seen'],
      date: new Date('2026-10-18T09:00:00Z'),
      gmailThreadId: '17890001',
      gmailLabels: ['\\All', 'Travel'],
    });
    gmailServer.add('[Gmail]/All Mail', second, {
      flags: ['\\Seen'],
      date: new Date('2026-10-19T09:00:00Z'),
      gmailThreadId: '17890001',
      gmailLabels: ['\\All', '\\Inbox', '\\Sent', 'Travel'],
    });
    gmailServer.add(
      '[Gmail]/Trash',
      mail({ from: 'Spam <x@example.com>', subject: 'Deleted', body: 'bin', id: '<bin@example.com>' }),
      {
        gmailThreadId: '17890002',
        gmailLabels: ['\\Trash'],
      },
    );

    const found = await gmailWs.mailSearch(TOKEN, { query: 'label:Travel', limit: 10 });
    expect(found).toHaveLength(2);
    expect(found[0]?.labels).toContain('INBOX');
    expect(found[0]?.labels).toContain('Travel');
    expect(found[0]?.labels).not.toContain('\\All');
    const expectedThreadId = gmailThreadIdOf('17890001');
    expect(found[0]?.threadId).toBe(expectedThreadId);
    expect(parseThreadId(found[0]?.threadId ?? '')).toEqual({ kind: 'gmail', threadId: '17890001' });

    const thread = await gmailWs.mailRead(TOKEN, { threadId: expectedThreadId ?? '' });
    expect(thread.map((m) => m.subject)).toEqual(['Trip plan', 'Re: Trip plan']);

    // `in:trash` opens Trash directly because Gmail's All Mail excludes Trash.
    const trashed = await gmailWs.mailSearch(TOKEN, { query: 'in:trash Deleted', limit: 5 });
    expect(trashed.map((m) => m.subject)).toEqual(['Deleted']);
  });

  it('archives by removing \\Inbox without creating an Archive folder and supports multiple Gmail labels', async () => {
    const { gmailServer, gmailWs } = gmailSetup();
    const raw = mail({
      from: 'Billing <billing@example.com>',
      subject: 'Invoice',
      body: 'Amount due',
      id: '<inv-gm@example.com>',
    });
    gmailServer.add('INBOX', raw, {
      gmailThreadId: '17890003',
      gmailLabels: ['\\Inbox'],
    });
    gmailServer.add('[Gmail]/All Mail', raw, {
      gmailThreadId: '17890003',
      gmailLabels: ['\\All', '\\Inbox'],
    });

    const [inboxMsg] = await gmailWs.mailSearch(TOKEN, { query: '', limit: 5 });
    expect(inboxMsg).toBeDefined();

    await gmailWs.mailOrganize(TOKEN, {
      messageIds: [inboxMsg?.id ?? ''],
      addLabels: ['Receipts', 'Taxes', 'IMPORTANT'],
      removeLabels: [],
      archive: true,
    });

    // Archiving on Gmail removes the message from INBOX without creating a stray Archive label/folder.
    expect(gmailServer.folders.has('Archive')).toBe(false);
    expect(gmailServer.folder('INBOX').messages).toHaveLength(0);
    expect(gmailServer.folders.has('Receipts')).toBe(true);
    expect(gmailServer.folders.has('Taxes')).toBe(true);
    expect(gmailServer.folder('[Gmail]/All Mail').messages).toHaveLength(1);

    const catErr = await gmailWs
      .mailOrganize(TOKEN, {
        messageIds: [(await gmailWs.mailSearch(TOKEN, { query: 'Invoice', limit: 5 }))[0]?.id ?? ''],
        addLabels: ['CATEGORY_PROMOTIONS'],
        removeLabels: [],
      })
      .catch((e) => e);
    expect(catErr).toBeInstanceOf(ApiError);
  });

  it('archives by removing from INBOX on an All-Mail server without X-GM-EXT-1 instead of creating Archive', async () => {
    const { gmailServer, gmailWs } = gmailSetup();
    gmailServer.capabilities = new Set(['IMAP4REV1', 'MOVE', 'UIDPLUS', 'SPECIAL-USE']);
    const raw = mail({
      from: 'News <news@example.com>',
      subject: 'Weekly',
      body: 'Hello',
      id: '<weekly@example.com>',
    });
    gmailServer.add('INBOX', raw);
    gmailServer.add('[Gmail]/All Mail', raw);

    const [inboxMsg] = await gmailWs.mailSearch(TOKEN, { query: '', limit: 5 });
    await gmailWs.mailOrganize(TOKEN, {
      messageIds: [inboxMsg?.id ?? ''],
      addLabels: [],
      removeLabels: [],
      archive: true,
    });
    expect(gmailServer.folders.has('Archive')).toBe(false);
    expect(gmailServer.folder('INBOX').messages).toHaveLength(0);
    expect(gmailServer.folder('[Gmail]/All Mail').messages).toHaveLength(1);
  });
});
