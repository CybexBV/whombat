/**
 * Opening one of the owner's mailboxes for Finance from a request (choosing a folder, a test run): its reader and a
 * fresh sign-in, with the refusals the apps show. The mail intake opens its own, and records problems instead.
 */
import { folderMailReader } from '../../connectors/folder-mail';
import { providerWorkspace } from '../../connectors/providers';
import {
  ConnectionUnavailableError,
  type FolderMailReader,
  type GoogleWorkspace,
  type MailFolder,
} from '../../connectors/types';
import { ApiError } from '../../lib/errors';
import type { Services } from '../../services';
import { loggedError } from '../log';
import { financeError } from '../module';
import type { ConnectionRow } from './sources';

export interface OpenMailbox {
  reader: FolderMailReader;
  workspace: GoogleWorkspace;
  token: string;
}

/** A request's refusal for what went wrong reaching a mailbox. */
function refusal(services: Services, err: unknown): unknown {
  if (err instanceof ConnectionUnavailableError)
    return new ApiError('sign_in_required', 'Sign in to this mailbox again in Settings → Connections.', {
      details: { reason: err.reason },
    });
  if (err instanceof ApiError) return err;
  services.log.warn({ err: loggedError(err) }, 'finance mail: mailbox unread');
  return new ApiError(
    'unavailable',
    'This mailbox’s folders can’t be read right now. Try again in a moment.',
  );
}

/** The mailbox's reader and a sign-in for it; refused when Finance can't read that kind of mailbox or can't sign in. */
export async function openMailbox(services: Services, conn: ConnectionRow): Promise<OpenMailbox> {
  const reader = folderMailReader(services, conn.provider);
  if (!reader)
    throw financeError('not_built', 'Finance can’t read this kind of mailbox yet.', {
      provider: conn.provider,
    });
  try {
    const token = await services.google.tokens.accessFor(conn.accountId, conn.provider);
    return { reader, workspace: providerWorkspace(services, conn.provider), token };
  } catch (err) {
    throw refusal(services, err);
  }
}

/** The folders or labels of one of the owner's mail connections, as the provider lists them now. */
export async function foldersOf(services: Services, conn: ConnectionRow): Promise<MailFolder[]> {
  const { reader, token } = await openMailbox(services, conn);
  try {
    return await reader.mailFolders(token);
  } catch (err) {
    throw refusal(services, err);
  }
}

/** A folder as the apps get it: its id and name cut to the contract's lengths. */
export const folderChoice = (f: MailFolder): MailFolder => ({
  id: f.id.slice(0, 300),
  name: f.name.slice(0, 200),
});
