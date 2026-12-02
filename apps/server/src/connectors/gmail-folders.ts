/**
 * Reading one Gmail label, for Finance's own mail intake (docs/architecture/finance.md, "Mail intake"): the inbox, all
 * received mail and the person's own labels to pick from, the label's mail since a day (`messages.list` with `labelIds`
 * and `after:`), and what came into the label since a history id (`history.list` with `labelId`, both `messageAdded`
 * and `labelAdded`, so a label a filter or the person puts on after delivery is seen). Only messages that carry the
 * label are fetched, and nothing is sent, marked, moved or labelled. The inbox's own feed for mail automations stays in
 * `workspace-real.ts`.
 *
 * All received mail is no label: Gmail keeps archived mail as mail without the Inbox label. It is read without one,
 * leaving out what wasn't received (Sent, Drafts, Chats; Spam and Trash are left out of every list by default), and its
 * history asks only for new mail.
 */
import { MAIL_FOLDER_INBOX, MAIL_FOLDER_RECEIVED } from '@whombat/core/finance';
import {
  type FolderChanges,
  type FolderFeedCursor,
  type FolderPage,
  GoogleApiError,
  MAIL_SINCE_SKEW_MS,
  type MailFolder,
  MailFolderGoneError,
  type MailHeader,
} from './types';

/** What the label reader needs from the Gmail client: a GET answered as JSON, and headers of messages in a label. */
export interface GmailFolderApi {
  get<T>(
    token: string,
    path: string,
    query?: Record<string, string | number | readonly string[]>,
  ): Promise<T>;
  /**
   * Headers of `ids` whose labels `keep` takes now (drafts, trash and spam always left out), received at or after
   * `since`.
   */
  headers(
    token: string,
    ids: readonly string[],
    since: Date | null,
    keep: (labelIds: readonly string[]) => boolean,
  ): Promise<MailHeader[]>;
}

interface HistoryPage {
  historyId?: string | number;
  nextPageToken?: string;
  history?: {
    messagesAdded?: { message?: { id?: string; labelIds?: string[] } }[];
    labelsAdded?: { message?: { id?: string }; labelIds?: string[] }[];
  }[];
}

/** History pages read in one call, and the ids after which a call stops at a page boundary. */
const HISTORY_PAGES = 5;
const HISTORY_IDS = 50;

const isGoneStatus = (err: unknown) =>
  err instanceof GoogleApiError && (err.status === 400 || err.status === 404 || err.status === 410);

/** Labels of mail that wasn't received, or that Gmail keeps out of the mailbox's own mail. */
const NOT_RECEIVED = new Set(['SENT', 'DRAFT', 'SPAM', 'TRASH', 'CHAT']);

/** Whether a message with these labels is in the folder: it carries the label, or for all received mail, was received. */
export function inGmailFolder(folder: string, labelIds: readonly string[]): boolean {
  if (folder === MAIL_FOLDER_RECEIVED) return !labelIds.some((l) => NOT_RECEIVED.has(l));
  return labelIds.includes(folder);
}

/** The two choices that aren't the person's own labels, first in the list; the apps show them in the person's words. */
const SPECIAL_FOLDERS: readonly MailFolder[] = [
  { id: MAIL_FOLDER_INBOX, name: 'Inbox' },
  { id: MAIL_FOLDER_RECEIVED, name: 'All received mail (inbox and archive)' },
];

export class GmailFolders {
  constructor(private readonly api: GmailFolderApi) {}

  async mailFolders(token: string): Promise<MailFolder[]> {
    const res = await this.api.get<{ labels?: { id: string; name: string; type?: string }[] }>(
      token,
      '/labels',
    );
    const own = (res.labels ?? [])
      .filter((l) => l.type === 'user' && l.id && l.name)
      .map((l) => ({ id: l.id, name: l.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return [...SPECIAL_FOLDERS, ...own];
  }

  /** Throws `MailFolderGoneError` when the label isn't there any more (all received mail is always there). */
  private async requireLabel(token: string, label: string): Promise<void> {
    if (label === MAIL_FOLDER_RECEIVED) return;
    try {
      await this.api.get(token, `/labels/${encodeURIComponent(label)}`, { fields: 'id' });
    } catch (err) {
      if (isGoneStatus(err)) throw new MailFolderGoneError(label);
      throw err;
    }
  }

  private async historyNow(token: string): Promise<string> {
    const profile = await this.api.get<{ historyId?: string | number }>(token, '/profile', {
      fields: 'historyId',
    });
    return String(profile.historyId ?? '0');
  }

  async folderFeedStart(token: string, label: string): Promise<FolderFeedCursor> {
    await this.requireLabel(token, label);
    return { kind: 'gmail', historyId: await this.historyNow(token) };
  }

  async folderPage(
    token: string,
    label: string,
    input: { since: Date; pageToken: string | null; limit: number },
  ): Promise<FolderPage> {
    if (!input.pageToken) await this.requireLabel(token, label);
    // Gmail's `after:` counts whole seconds: look a minute further back and filter exactly on `internalDate`.
    const afterSeconds = Math.max(0, Math.floor((input.since.getTime() - MAIL_SINCE_SKEW_MS) / 1000) - 60);
    const scope: Record<string, string> =
      label === MAIL_FOLDER_RECEIVED
        ? { q: `after:${afterSeconds} -in:sent -in:drafts -in:chats` }
        : { labelIds: label, q: `after:${afterSeconds}` };
    const list = await this.api.get<{ messages?: { id: string }[]; nextPageToken?: string }>(
      token,
      '/messages',
      {
        ...scope,
        maxResults: Math.max(1, Math.min(100, input.limit)),
        ...(input.pageToken ? { pageToken: input.pageToken } : {}),
      },
    );
    const ids = (list.messages ?? []).map((m) => m.id).filter(Boolean);
    const headers = await this.api.headers(token, ids, input.since, (l) => inGmailFolder(label, l));
    const next = list.nextPageToken?.trim() || null;
    return { headers, nextPageToken: next && next !== input.pageToken ? next : null };
  }

  async folderChanges(
    token: string,
    label: string,
    cursor: FolderFeedCursor,
    input: { since: Date },
  ): Promise<FolderChanges> {
    if (cursor.kind !== 'gmail') return this.reset(token, label);
    const received = label === MAIL_FOLDER_RECEIVED;
    const ids: string[] = [];
    const seen = new Set<string>();
    const add = (id: string | undefined) => {
      if (!id || seen.has(id)) return;
      seen.add(id);
      ids.push(id);
    };
    let pageToken = cursor.pageToken;
    let historyId = cursor.historyId;
    let resume: string | null = null;
    try {
      for (let page = 0; page < HISTORY_PAGES; page++) {
        // All received mail has no label to scope the history to: every new message, and no labels put on later.
        const res = await this.api.get<HistoryPage>(token, '/history', {
          startHistoryId: cursor.historyId,
          historyTypes: received ? ['messageAdded'] : ['messageAdded', 'labelAdded'],
          ...(received ? {} : { labelId: label }),
          maxResults: 100,
          ...(pageToken ? { pageToken } : {}),
        });
        for (const h of res.history ?? []) {
          for (const added of h.messagesAdded ?? []) {
            const labels = added.message?.labelIds;
            if (!labels || inGmailFolder(label, labels)) add(added.message?.id);
          }
          if (received) continue;
          for (const put of h.labelsAdded ?? []) if (put.labelIds?.includes(label)) add(put.message?.id);
        }
        const next = res.nextPageToken?.trim() || undefined;
        if (!next || next === pageToken) {
          if (res.historyId !== undefined) historyId = String(res.historyId);
          break;
        }
        if (page === HISTORY_PAGES - 1 || ids.length >= HISTORY_IDS) {
          resume = next;
          break;
        }
        pageToken = next;
      }
    } catch (err) {
      // An expired history id or page answers 400, 404 or 410: start over from now, after checking the label is there.
      if (isGoneStatus(err)) return this.reset(token, label);
      throw err;
    }
    const headers = await this.api.headers(token, ids, input.since, (l) => inGmailFolder(label, l));
    if (resume)
      return {
        cursor: { kind: 'gmail', historyId: cursor.historyId, pageToken: resume },
        headers,
        more: true,
      };
    return { cursor: { kind: 'gmail', historyId }, headers };
  }

  private async reset(token: string, label: string): Promise<FolderChanges> {
    return { cursor: await this.folderFeedStart(token, label), headers: [], reset: true };
  }

  async folderMessage(token: string, label: string, messageId: string): Promise<MailHeader | null> {
    const [header] = await this.api.headers(token, [messageId], null, (l) => inGmailFolder(label, l));
    return header ?? null;
  }
}
