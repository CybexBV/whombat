/**
 * Google's services behind the connector tools (`GoogleWorkspace`, types.ts), picked by `WHOMBAT_GOOGLE`:
 * the real adapter (`workspace-real.ts`: plain `fetch` against *.googleapis.com, only `GOOGLE_HOSTS`), the
 * in-memory fake (`workspace-fake.ts`) for tests and the demo, or nothing (`off`).
 */
import type { GoogleMode } from '@whombat/core';
import { GoogleApiError, type GoogleWorkspace } from './types';
import { FakeGoogleWorkspace } from './workspace-fake';
import { RealGoogleWorkspace } from './workspace-real';

/** `WHOMBAT_GOOGLE=off`: every method rejects (the tools refuse before calling). */
export function offGoogleWorkspace(): GoogleWorkspace {
  const off = async (): Promise<never> => {
    throw new GoogleApiError(503, 'Google is turned off on this Whombat.', 'other');
  };
  // Every method by name: one added to `GoogleWorkspace` and left out here doesn't compile.
  const methods: Record<keyof GoogleWorkspace, typeof off> = {
    mailAttachment: off,
    filesDownload: off,
    filesOrganize: off,
    checkService: off,
    mailSearch: off,
    mailRead: off,
    mailDraft: off,
    mailGetDraft: off,
    mailSendDraft: off,
    mailDeleteDraft: off,
    mailOrganize: off,
    mailTrash: off,
    calendarEvents: off,
    calendarList: off,
    calendarGetEvent: off,
    calendarCreateEvent: off,
    calendarUpdateEvent: off,
    calendarDeleteEvent: off,
    filesSearch: off,
    filesGet: off,
    filesRead: off,
    filesCreate: off,
    filesShare: off,
    filesTrash: off,
    filesQuota: off,
    filesRecent: off,
    docsEdit: off,
    sheetsRead: off,
    sheetsWrite: off,
    contactsSearch: off,
    inboxUnread: off,
    mailBaseline: off,
    mailChanges: off,
  };
  return methods;
}

/** The `GoogleWorkspace` for a mode. */
export function createGoogleWorkspace(mode: GoogleMode, now?: () => Date): GoogleWorkspace {
  if (mode === 'real') return new RealGoogleWorkspace();
  if (mode === 'fake') return new FakeGoogleWorkspace(now);
  return offGoogleWorkspace();
}
