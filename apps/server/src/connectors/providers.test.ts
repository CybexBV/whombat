import { describe, expect, it } from 'vitest';
import type { Services } from '../services';
import { folderMailReader } from './folder-mail';
import { ImapWorkspace } from './imap/workspace';
import { MicrosoftWorkspace } from './microsoft-workspace';
import { providerWorkspace } from './providers';

const FOLDER_MAIL_READER_METHODS = [
  'mailFolders',
  'folderFeedStart',
  'folderPage',
  'folderChanges',
  'folderMessage',
] as const;

describe('lazy IMAP providerWorkspace proxy', () => {
  it('exposes every GoogleWorkspace and FolderMailReader method backed by ImapWorkspace', () => {
    const services = {} as Services;
    const ws = providerWorkspace(services, 'imap');

    expect(folderMailReader(services, 'imap')).toBe(ws);

    const workspaceMethods = Object.getOwnPropertyNames(MicrosoftWorkspace.prototype).filter(
      (name) =>
        name !== 'constructor' &&
        typeof (MicrosoftWorkspace.prototype as unknown as Record<string, unknown>)[name] === 'function' &&
        typeof (ImapWorkspace.prototype as unknown as Record<string, unknown>)[name] === 'function',
    );
    const expected = [...new Set([...workspaceMethods, ...FOLDER_MAIL_READER_METHODS])];
    expect(expected.length).toBeGreaterThanOrEqual(35);
    for (const method of expected) {
      expect(method in ws, `missing "${method}" in lazy IMAP proxy`).toBe(true);
      expect(
        typeof (ws as unknown as Record<string, unknown>)[method],
        `"${method}" must be a function`,
      ).toBe('function');
      expect(
        typeof (ImapWorkspace.prototype as unknown as Record<string, unknown>)[method],
        `"${method}" missing on ImapWorkspace`,
      ).toBe('function');
    }
    expect('then' in ws).toBe(false);
    expect((ws as unknown as Record<string, unknown>).then).toBeUndefined();
  });
});
