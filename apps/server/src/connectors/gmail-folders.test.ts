/**
 * Reading one Gmail label for Finance: the inbox and all received mail first, then the person's own labels; a page of
 * the label's mail by `labelIds` and `after:`, and a change feed that asks for both new mail and labels put on later,
 * scoped to the label, resuming a long history and starting over when Gmail forgot the history id. All received mail is
 * read without a label: what came in, in the inbox or archived, never Sent, Drafts, Spam, Trash or Chats.
 */
import { MAIL_FOLDER_INBOX, MAIL_FOLDER_RECEIVED } from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import { type GmailFolderApi, GmailFolders } from './gmail-folders';
import { GoogleApiError, MailFolderGoneError, type MailHeader } from './types';

type Query = Record<string, string | number | readonly string[]>;

function header(id: string): MailHeader {
  return {
    id,
    threadId: `t-${id}`,
    messageId: null,
    from: 'billing@example.com',
    to: [],
    subject: '',
    snippet: '',
    date: '2027-01-10T10:00:00.000Z',
    hasAttachments: false,
    attachments: [],
  };
}

/** Label sets a header fetch is asked about: what it keeps of them says which folder it reads. */
const SAMPLES = {
  inbox: ['INBOX', 'UNREAD'],
  archived: ['CATEGORY_UPDATES'],
  invoices: ['Label_2'],
  sent: ['SENT'],
  draft: ['DRAFT'],
  spam: ['SPAM'],
  trash: ['TRASH'],
  chat: ['CHAT'],
} as const;

/** A Gmail that answers by path; records every GET, and every header fetch with the sample label sets it keeps. */
function fakeApi(answer: (path: string, query: Query) => unknown) {
  const gets: { path: string; query: Query }[] = [];
  const fetched: { ids: string[]; keeps: string[] }[] = [];
  const api: GmailFolderApi = {
    async get<T>(_token: string, path: string, query: Query = {}) {
      gets.push({ path, query });
      const out = answer(path, query);
      if (out instanceof Error) throw out;
      return out as T;
    },
    async headers(_token, ids, _since, keep) {
      const keeps = Object.entries(SAMPLES)
        .filter(([, labels]) => keep(labels))
        .map(([name]) => name);
      fetched.push({ ids: [...ids], keeps });
      return ids.map(header);
    },
  };
  return { api, gets, fetched };
}

const since = new Date('2027-01-01T00:00:00Z');

describe('GmailFolders', () => {
  it('lists the inbox and all received mail first, then the person’s own labels', async () => {
    const { api } = fakeApi(() => ({
      labels: [
        { id: 'INBOX', name: 'INBOX', type: 'system' },
        { id: 'SENT', name: 'SENT', type: 'system' },
        { id: 'Label_2', name: 'Invoices', type: 'user' },
        { id: 'Label_1', name: 'Bills', type: 'user' },
      ],
    }));
    const ids = (await new GmailFolders(api).mailFolders('t')).map((f) => f.id);
    expect(ids).toEqual([MAIL_FOLDER_INBOX, MAIL_FOLDER_RECEIVED, 'Label_1', 'Label_2']);
  });

  it('reads the inbox as a label', async () => {
    const { api, gets, fetched } = fakeApi((path) =>
      path === '/messages' ? { messages: [{ id: 'm1' }] } : { id: 'INBOX' },
    );
    const folders = new GmailFolders(api);
    await folders.folderPage('t', MAIL_FOLDER_INBOX, { since, pageToken: null, limit: 50 });
    expect(gets.map((g) => g.path)).toEqual(['/labels/INBOX', '/messages']);
    expect(gets[1]?.query.labelIds).toBe('INBOX');
    expect(fetched).toEqual([{ ids: ['m1'], keeps: ['inbox'] }]);
  });

  it('reads all received mail without a label, and none that wasn’t received', async () => {
    const { api, gets, fetched } = fakeApi((path) =>
      path === '/messages' ? { messages: [{ id: 'm1' }, { id: 'm2' }] } : { historyId: '700' },
    );
    const folders = new GmailFolders(api);
    expect(await folders.folderFeedStart('t', MAIL_FOLDER_RECEIVED)).toEqual({
      kind: 'gmail',
      historyId: '700',
    });
    const page = await folders.folderPage('t', MAIL_FOLDER_RECEIVED, { since, pageToken: null, limit: 50 });
    expect(page.headers.map((h) => h.id)).toEqual(['m1', 'm2']);
    expect(gets.some((g) => g.path.startsWith('/labels'))).toBe(false);
    const list = gets.find((g) => g.path === '/messages');
    expect(list?.query.labelIds).toBeUndefined();
    expect(String(list?.query.q)).toMatch(/^after:\d+ -in:sent -in:drafts -in:chats$/);
    expect(fetched).toEqual([{ ids: ['m1', 'm2'], keeps: ['inbox', 'archived', 'invoices'] }]);
  });

  it('follows new received mail without a label, leaving out mail sent and labels put on later', async () => {
    const { api, gets, fetched } = fakeApi((path) =>
      path === '/history'
        ? {
            historyId: '900',
            history: [
              { messagesAdded: [{ message: { id: 'new', labelIds: ['INBOX', 'UNREAD'] } }] },
              { messagesAdded: [{ message: { id: 'archived', labelIds: ['CATEGORY_UPDATES'] } }] },
              { messagesAdded: [{ message: { id: 'mine', labelIds: ['SENT'] } }] },
              { messagesAdded: [{ message: { id: 'junk', labelIds: ['SPAM'] } }] },
              { labelsAdded: [{ message: { id: 'later' }, labelIds: ['Label_2'] }] },
            ],
          }
        : {},
    );
    const changes = await new GmailFolders(api).folderChanges(
      't',
      MAIL_FOLDER_RECEIVED,
      { kind: 'gmail', historyId: '800' },
      { since: new Date(0) },
    );
    const q = gets[0]?.query;
    expect(q?.labelId).toBeUndefined();
    expect(q?.historyTypes).toEqual(['messageAdded']);
    expect(fetched).toEqual([{ ids: ['new', 'archived'], keeps: ['inbox', 'archived', 'invoices'] }]);
    expect(changes.cursor).toEqual({ kind: 'gmail', historyId: '900' });
  });

  it('reads a page of the label’s mail by label and day', async () => {
    const { api, gets, fetched } = fakeApi((path) =>
      path === '/messages'
        ? { messages: [{ id: 'm1' }, { id: 'm2' }], nextPageToken: 'p2' }
        : { id: 'Label_2' },
    );
    const page = await new GmailFolders(api).folderPage('t', 'Label_2', {
      since,
      pageToken: null,
      limit: 50,
    });
    expect(page.nextPageToken).toBe('p2');
    expect(page.headers.map((h) => h.id)).toEqual(['m1', 'm2']);
    const list = gets.find((g) => g.path === '/messages');
    expect(list?.query.labelIds).toBe('Label_2');
    expect(String(list?.query.q)).toMatch(/^after:\d+$/);
    expect(fetched).toEqual([{ ids: ['m1', 'm2'], keeps: ['invoices'] }]);
  });

  it('says the label is gone', async () => {
    const { api } = fakeApi(() => new GoogleApiError(404, 'gone', 'not_found'));
    await expect(new GmailFolders(api).folderFeedStart('t', 'Label_9')).rejects.toBeInstanceOf(
      MailFolderGoneError,
    );
  });

  it('asks the history for new mail and later labels in the label only, and takes both', async () => {
    const { api, gets, fetched } = fakeApi((path) =>
      path === '/history'
        ? {
            historyId: '900',
            history: [
              { messagesAdded: [{ message: { id: 'new', labelIds: ['INBOX', 'Label_2'] } }] },
              { labelsAdded: [{ message: { id: 'later' }, labelIds: ['Label_2'] }] },
              { labelsAdded: [{ message: { id: 'other' }, labelIds: ['Label_7'] }] },
            ],
          }
        : {},
    );
    const changes = await new GmailFolders(api).folderChanges(
      't',
      'Label_2',
      { kind: 'gmail', historyId: '800' },
      { since: new Date(0) },
    );
    const q = gets[0]?.query;
    expect(q?.labelId).toBe('Label_2');
    expect(q?.historyTypes).toEqual(['messageAdded', 'labelAdded']);
    expect(q?.startHistoryId).toBe('800');
    expect(fetched).toEqual([{ ids: ['new', 'later'], keeps: ['invoices'] }]);
    expect(changes.cursor).toEqual({ kind: 'gmail', historyId: '900' });
    expect(changes.more).toBeUndefined();
  });

  it('resumes a long history at its page', async () => {
    let n = 0;
    const { api, gets } = fakeApi(() => ({
      historyId: '950',
      nextPageToken: `page${++n}`,
      history: [{ messagesAdded: Array.from({ length: 20 }, (_, i) => ({ message: { id: `m${n}-${i}` } })) }],
    }));
    const changes = await new GmailFolders(api).folderChanges(
      't',
      'Label_2',
      { kind: 'gmail', historyId: '800' },
      { since: new Date(0) },
    );
    expect(changes.more).toBe(true);
    expect(changes.cursor).toEqual({ kind: 'gmail', historyId: '800', pageToken: `page${n}` });
    expect(gets.every((g) => g.query.startHistoryId === '800')).toBe(true);
  });

  it('starts over from now when Gmail forgot the history id', async () => {
    const { api, fetched } = fakeApi((path) => {
      if (path === '/history') return new GoogleApiError(404, 'expired', 'not_found');
      if (path === '/profile') return { historyId: '1200' };
      return { id: 'Label_2' };
    });
    const changes = await new GmailFolders(api).folderChanges(
      't',
      'Label_2',
      { kind: 'gmail', historyId: '5' },
      { since: new Date(0) },
    );
    expect(changes).toEqual({ cursor: { kind: 'gmail', historyId: '1200' }, headers: [], reset: true });
    expect(fetched).toEqual([]);
  });
});
