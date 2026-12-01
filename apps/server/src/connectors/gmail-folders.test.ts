/**
 * Reading one Gmail label for Finance: the person's own labels only, a page of the label's mail by `labelIds` and
 * `after:`, and a change feed that asks for both new mail and labels put on later, scoped to the label, resuming a
 * long history and starting over when Gmail forgot the history id.
 */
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

/** A Gmail that answers by path; records every GET and every header fetch. */
function fakeApi(answer: (path: string, query: Query) => unknown) {
  const gets: { path: string; query: Query }[] = [];
  const fetched: { ids: string[]; label: string }[] = [];
  const api: GmailFolderApi = {
    async get<T>(_token: string, path: string, query: Query = {}) {
      gets.push({ path, query });
      const out = answer(path, query);
      if (out instanceof Error) throw out;
      return out as T;
    },
    async headers(_token, ids, _since, label) {
      fetched.push({ ids: [...ids], label });
      return ids.map(header);
    },
  };
  return { api, gets, fetched };
}

describe('GmailFolders', () => {
  it('lists only the person’s own labels', async () => {
    const { api } = fakeApi(() => ({
      labels: [
        { id: 'INBOX', name: 'INBOX', type: 'system' },
        { id: 'Label_2', name: 'Invoices', type: 'user' },
        { id: 'Label_1', name: 'Bills', type: 'user' },
      ],
    }));
    expect(await new GmailFolders(api).mailFolders('t')).toEqual([
      { id: 'Label_1', name: 'Bills' },
      { id: 'Label_2', name: 'Invoices' },
    ]);
  });

  it('reads a page of the label’s mail by label and day', async () => {
    const { api, gets, fetched } = fakeApi((path) =>
      path === '/messages'
        ? { messages: [{ id: 'm1' }, { id: 'm2' }], nextPageToken: 'p2' }
        : { id: 'Label_2' },
    );
    const page = await new GmailFolders(api).folderPage('t', 'Label_2', {
      since: new Date('2027-01-01T00:00:00Z'),
      pageToken: null,
      limit: 50,
    });
    expect(page.nextPageToken).toBe('p2');
    expect(page.headers.map((h) => h.id)).toEqual(['m1', 'm2']);
    const list = gets.find((g) => g.path === '/messages');
    expect(list?.query.labelIds).toBe('Label_2');
    expect(String(list?.query.q)).toMatch(/^after:\d+$/);
    expect(fetched).toEqual([{ ids: ['m1', 'm2'], label: 'Label_2' }]);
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
    expect(fetched).toEqual([{ ids: ['new', 'later'], label: 'Label_2' }]);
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
