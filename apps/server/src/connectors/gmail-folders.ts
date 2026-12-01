/**
 * Reading one Gmail label, for Finance's own mail intake (docs/architecture/finance.md, "Mail intake"): the person's
 * own labels to pick from, the label's mail since a day (`messages.list` with `labelIds` and `after:`), and what came
 * into the label since a history id (`history.list` with `labelId`, both `messageAdded` and `labelAdded`, so a label a
 * filter or the person puts on after delivery is seen). Only messages that carry the label are fetched, and nothing is
 * sent, marked, moved or labelled. The inbox's own feed for mail automations stays in `workspace-real.ts`.
 */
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
  /** Headers of `ids` that carry `label` now (drafts, trash and spam left out), received at or after `since`. */
  headers(token: string, ids: readonly string[], since: Date | null, label: string): Promise<MailHeader[]>;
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

export class GmailFolders {
  constructor(private readonly api: GmailFolderApi) {}

  async mailFolders(token: string): Promise<MailFolder[]> {
    const res = await this.api.get<{ labels?: { id: string; name: string; type?: string }[] }>(
      token,
      '/labels',
    );
    return (res.labels ?? [])
      .filter((l) => l.type === 'user' && l.id && l.name)
      .map((l) => ({ id: l.id, name: l.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Throws `MailFolderGoneError` when the label isn't there any more. */
  private async requireLabel(token: string, label: string): Promise<void> {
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
    const list = await this.api.get<{ messages?: { id: string }[]; nextPageToken?: string }>(
      token,
      '/messages',
      {
        labelIds: label,
        q: `after:${afterSeconds}`,
        maxResults: Math.max(1, Math.min(100, input.limit)),
        ...(input.pageToken ? { pageToken: input.pageToken } : {}),
      },
    );
    const ids = (list.messages ?? []).map((m) => m.id).filter(Boolean);
    const headers = await this.api.headers(token, ids, input.since, label);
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
        const res = await this.api.get<HistoryPage>(token, '/history', {
          startHistoryId: cursor.historyId,
          historyTypes: ['messageAdded', 'labelAdded'],
          labelId: label,
          maxResults: 100,
          ...(pageToken ? { pageToken } : {}),
        });
        for (const h of res.history ?? []) {
          for (const added of h.messagesAdded ?? []) {
            const labels = added.message?.labelIds;
            if (!labels || labels.includes(label)) add(added.message?.id);
          }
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
    const headers = await this.api.headers(token, ids, input.since, label);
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
    const [header] = await this.api.headers(token, [messageId], null, label);
    return header ?? null;
  }
}
