/**
 * Which adapter a provider uses: Google (real, fake or off by `WHOMBAT_GOOGLE`), Microsoft 365 (Graph), and Email
 * (IMAP), whose adapter talks to the person's own mail servers. IMAP has no OAuth: nothing asks it for a sign-in URL,
 * a code exchange or a refresh. The IMAP stack (`imapflow`, `mailparser`, character-encoding tables) loads on first
 * IMAP call so servers without an IMAP mailbox keep those modules out of memory.
 */
import type { ConnectorProvider } from '@whombat/core';
import type { Services } from '../services';
import { MicrosoftOAuth } from './microsoft-oauth';
import { MicrosoftWorkspace } from './microsoft-workspace';
import { googleRedirectUriFor } from './setup';
import type { FolderMailReader, GoogleWorkspace } from './types';

const microsoftOAuth = new MicrosoftOAuth();
const microsoftWorkspace = new MicrosoftWorkspace();
const lazyImapWorkspaces = new WeakMap<Services, GoogleWorkspace & FolderMailReader>();

const IMAP_WORKSPACE_METHODS = new Set<string>([
  'checkService',
  'mailSearch',
  'inboxUnread',
  'mailBaseline',
  'mailChanges',
  'mailRead',
  'mailAttachment',
  'mailDraft',
  'mailGetDraft',
  'mailSendDraft',
  'mailDeleteDraft',
  'mailOrganize',
  'mailTrash',
  'mailFolders',
  'folderFeedStart',
  'folderPage',
  'folderChanges',
  'folderMessage',
  'calendarEvents',
  'calendarList',
  'calendarGetEvent',
  'calendarCreateEvent',
  'calendarUpdateEvent',
  'calendarDeleteEvent',
  'filesSearch',
  'filesGet',
  'filesRead',
  'filesDownload',
  'filesCreate',
  'filesOrganize',
  'filesShare',
  'filesTrash',
  'filesQuota',
  'filesRecent',
  'docsEdit',
  'sheetsRead',
  'sheetsWrite',
  'contactsSearch',
]);

function lazyImapWorkspace(services: Services): GoogleWorkspace & FolderMailReader {
  let cached = lazyImapWorkspaces.get(services);
  if (cached) return cached;
  let loaded: Promise<GoogleWorkspace & FolderMailReader> | null = null;
  const load = () => {
    loaded ??= import('./imap/service').then(({ imapWorkspaceOf }) => imapWorkspaceOf(services));
    return loaded;
  };
  const methods = new Map<string, (...args: unknown[]) => Promise<unknown>>();
  cached = new Proxy({} as GoogleWorkspace & FolderMailReader, {
    get(_target, prop) {
      if (typeof prop !== 'string' || !IMAP_WORKSPACE_METHODS.has(prop)) return undefined;
      let fn = methods.get(prop);
      if (!fn) {
        fn = async (...args: unknown[]) => {
          const ws = (await load()) as unknown as Record<string, (...a: unknown[]) => unknown>;
          return Reflect.apply(ws[prop] as (...a: unknown[]) => unknown, ws, args);
        };
        methods.set(prop, fn);
      }
      return fn;
    },
  });
  lazyImapWorkspaces.set(services, cached);
  return cached;
}

export const providerOAuth = (services: Services, provider: ConnectorProvider) =>
  provider === 'google' ? services.google.oauth : microsoftOAuth;
export const providerWorkspace = (services: Services, provider: ConnectorProvider): GoogleWorkspace =>
  provider === 'google'
    ? services.google.workspace
    : provider === 'imap'
      ? lazyImapWorkspace(services)
      : microsoftWorkspace;
export const providerMode = (services: Services, provider: ConnectorProvider) =>
  provider === 'google' ? services.google.mode : ('real' as const);
export const providerRedirectUri = (services: Services, provider: ConnectorProvider) =>
  googleRedirectUriFor(services.config).replace(/\/google(?=\/callback$|$)/, `/${provider}`);
