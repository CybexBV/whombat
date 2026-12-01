/**
 * Which mailboxes can be read one folder or label at a time (`FolderMailReader`), for Finance's own mail intake. Gmail
 * (real and fake) and Email (IMAP) can; Outlook can't yet, so its connections answer null.
 */
import type { ConnectorProvider } from '@whombat/core';
import type { Services } from '../services';
import { providerWorkspace } from './providers';
import type { FolderMailReader } from './types';

function isFolderMailReader(value: unknown): value is FolderMailReader {
  const v = value as Partial<FolderMailReader> | null;
  return (
    typeof v?.mailFolders === 'function' &&
    typeof v.folderFeedStart === 'function' &&
    typeof v.folderPage === 'function' &&
    typeof v.folderChanges === 'function' &&
    typeof v.folderMessage === 'function'
  );
}

/** The reader of one folder or label for a provider, or null when that kind of mailbox can't be read that way yet. */
export function folderMailReader(services: Services, provider: ConnectorProvider): FolderMailReader | null {
  if (provider === 'microsoft') return null;
  const workspace = providerWorkspace(services, provider);
  return isFolderMailReader(workspace) ? workspace : null;
}
