/**
 * Reading one IMAP folder for Finance (the in-memory IMAP server): the folders a person may pick are the inbox first,
 * then their own and Archive, never the other special ones; a page of the folder's mail is newest first, the feed follows
 * new UIDs, a renumbered folder (new UIDVALIDITY) starts over with `reset` and its old ids read as gone, a message's
 * attachments come with the ids `mailAttachment` takes, and another folder's mail never appears. The inbox read as a
 * folder gives its messages the ids Looks ahead's read of the inbox does, so Finance's record of one is found by it.
 */
import { MAIL_FOLDER_INBOX } from '@whombat/core/finance';
import { beforeEach, describe, expect, it } from 'vitest';
import { MailFolderGoneError } from '../types';
import { MemoryMailServer } from './memory';
import { type ImapAccount, ImapWorkspace } from './workspace';

const user = 'jo@home.test';
const pass = 'app-password-1';
const TOKEN = 'conn_imap1';

function invoice(id: string, date: string): string {
  return [
    'From: Acme Supplies B.V. <billing@example.com>',
    'To: jo@home.test',
    `Subject: Invoice ${id}`,
    `Date: ${date}`,
    `Message-ID: <${id}@example.com>`,
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="b1"',
    '',
    '--b1',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'Attached.',
    '--b1',
    'Content-Type: application/pdf',
    'Content-Transfer-Encoding: base64',
    `Content-Disposition: attachment; filename="${id}.pdf"`,
    '',
    Buffer.from(`%PDF-1.4 ${id}`).toString('base64'),
    '--b1--',
    '',
  ].join('\r\n');
}

const plain = (id: string) =>
  ['From: Bo <bo@example.com>', 'Subject: Hi', `Message-ID: <${id}@example.com>`, '', 'Hello.', ''].join(
    '\r\n',
  );

describe('one IMAP folder for Finance', () => {
  let server: MemoryMailServer;
  let ws: ImapWorkspace;

  beforeEach(() => {
    server = new MemoryMailServer({ user, pass });
    server.addFolder('Invoices');
    const account: ImapAccount = {
      email: user,
      name: 'Jo Smith',
      user,
      password: pass,
      imap: { host: 'mail.home.test', port: 993, security: 'tls' },
      smtp: { host: 'mail.home.test', port: 465, security: 'tls' },
      savesSent: false,
    };
    ws = new ImapWorkspace({
      account: async () => account,
      refused: async () => {},
      connector: {
        imap: (a) => server.connect({ user: a.user, pass: a.password }),
        smtpVerify: async () => {},
        smtpSend: async () => {
          throw new Error('nothing is sent');
        },
      },
      now: () => new Date('2027-01-20T09:00:00Z'),
    });
  });

  it('offers the inbox first, then the person’s own folders and Archive, never the other special ones', async () => {
    const folders = await ws.mailFolders(TOKEN);
    expect(folders[0]).toEqual({ id: MAIL_FOLDER_INBOX, name: 'Inbox' });
    const ids = folders.map((f) => f.id);
    expect(ids).toEqual([MAIL_FOLDER_INBOX, 'Archive', 'Invoices']);
    for (const special of ['Sent', 'Drafts', 'Trash', 'Junk']) expect(ids).not.toContain(special);
  });

  it('reads the inbox under the ids Looks ahead’s read of the inbox gives', async () => {
    server.add('INBOX', invoice('in-one', 'Mon, 18 Jan 2027 08:00:00 +0000'), {
      date: new Date('2027-01-18T08:00:00Z'),
    });
    server.add('INBOX', plain('in-two'), { date: new Date('2027-01-19T08:00:00Z') });
    server.add('Invoices', invoice('sorted', 'Mon, 18 Jan 2027 08:00:00 +0000'));
    const page = await ws.folderPage(TOKEN, MAIL_FOLDER_INBOX, {
      since: new Date('2027-01-01T00:00:00Z'),
      pageToken: null,
      limit: 50,
    });
    const swept = await ws.mailSearch(TOKEN, { query: 'in:INBOX', limit: 50 });
    expect(page.headers).toHaveLength(2);
    expect(page.headers.map((h) => h.id).sort()).toEqual(swept.map((m) => m.id).sort());
  });

  it('reads the folder newest first, a page at a time, and never the inbox', async () => {
    server.add('INBOX', invoice('inbox-one', 'Mon, 18 Jan 2027 08:00:00 +0000'), {
      date: new Date('2027-01-18T08:00:00Z'),
    });
    for (const [id, day] of [
      ['one', '2027-01-10'],
      ['two', '2027-01-12'],
      ['three', '2027-01-14'],
    ] as const)
      server.add('Invoices', invoice(id, `${day}T08:00:00Z`), { date: new Date(`${day}T08:00:00Z`) });
    const since = new Date('2027-01-01T00:00:00Z');
    const first = await ws.folderPage(TOKEN, 'Invoices', { since, pageToken: null, limit: 2 });
    expect(first.headers.map((h) => h.subject)).toEqual(['Invoice three', 'Invoice two']);
    expect(first.headers.every((h) => h.attachments === null)).toBe(true);
    const second = await ws.folderPage(TOKEN, 'Invoices', {
      since,
      pageToken: first.nextPageToken,
      limit: 2,
    });
    expect(second.headers.map((h) => h.subject)).toEqual(['Invoice one']);
    expect(second.nextPageToken).toBeNull();
  });

  it('follows new mail, hands over attachments by id, and starts over when the folder is renumbered', async () => {
    const start = await ws.folderFeedStart(TOKEN, 'Invoices');
    server.add('Invoices', invoice('new', 'Tue, 19 Jan 2027 08:00:00 +0000'), {
      date: new Date('2027-01-19T08:00:00Z'),
    });
    server.add('Invoices', plain('note'), { date: new Date('2027-01-19T09:00:00Z') });
    server.add('INBOX', invoice('elsewhere', 'Tue, 19 Jan 2027 08:00:00 +0000'));
    const changes = await ws.folderChanges(TOKEN, 'Invoices', start, {
      since: new Date('2027-01-01T00:00:00Z'),
    });
    expect(changes.reset).toBeUndefined();
    expect(changes.headers.map((h) => h.subject)).toEqual(['Invoice new', 'Hi']);
    const [withFile, without] = changes.headers;
    expect(without?.attachments).toEqual([]);
    const full = await ws.folderMessage(TOKEN, 'Invoices', withFile?.id ?? '');
    expect(full?.messageId).toBe('<new@example.com>');
    const pdf = full?.attachments?.find((a) => a.name === 'new.pdf');
    expect(pdf?.mimeType).toBe('application/pdf');
    const file = await ws.mailAttachment(TOKEN, { messageId: full?.id ?? '', attachmentId: pdf?.id ?? '' });
    expect(Buffer.from(file.contentBase64, 'base64').toString()).toContain('%PDF');
    expect(await ws.folderMessage(TOKEN, 'INBOX', withFile?.id ?? '')).toBeNull();

    server.renumber('Invoices');
    const reset = await ws.folderChanges(TOKEN, 'Invoices', changes.cursor, { since: new Date(0) });
    expect(reset).toMatchObject({ headers: [], reset: true });
    expect(await ws.folderMessage(TOKEN, 'Invoices', withFile?.id ?? '')).toBeNull();
  });

  it('says a folder is gone', async () => {
    await expect(ws.folderFeedStart(TOKEN, 'Old invoices')).rejects.toBeInstanceOf(MailFolderGoneError);
  });
});
