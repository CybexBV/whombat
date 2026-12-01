/**
 * Freshdesk and Freshservice (docs/decisions/freshworks.md): the key as the basic auth username, and which of their API's
 * calls always ask a person, checked against paths and bodies as their API documents them.
 */
import { describe, expect, it } from 'vitest';
import {
  type CatalogEntry,
  callAccess,
  catalogEntry,
  cutsOffReason,
  REQUEST_TOOL_NAME,
  sensitiveReason,
  tokenCredential,
} from './connections-catalog.js';

const entry = (id: string) => catalogEntry(id) as CatalogEntry;
const call = (method: string, path: string, body?: unknown) => ({ method, path, ...(body ? { body } : {}) });
const asks = (id: string, method: string, path: string, body?: unknown) =>
  sensitiveReason(entry(id), REQUEST_TOOL_NAME, call(method, path, body)) !== null;

describe('Freshworks sign-in', () => {
  it('sends the API key as the basic auth username with X as the password', () => {
    for (const id of ['freshdesk', 'freshservice']) {
      const signIn = entry(id).signIn[0];
      if (signIn?.kind !== 'token') throw new Error(`${id} signs in with a token`);
      const sent = tokenCredential(entry(id), signIn.auth, 'abc123', { url: `https://acme.${id}.com` });
      // `abc123:X` in base64.
      expect(sent?.headers.Authorization).toBe('Basic YWJjMTIzOlg=');
    }
  });
});

describe('what always asks in Freshdesk', () => {
  it.each([
    ['POST', '/api/v2/tickets/12/reply'],
    ['POST', '/api/v2/tickets/12/forward'],
    ['POST', '/api/v2/tickets/outbound_email'],
    ['PUT', '/api/v2/conversations/88'],
    ['PUT', '/api/v2/tickets/merge'],
    ['POST', '/api/v2/tickets/bulk_update'],
    ['PUT', '/api/v2/groups/5'],
    ['PUT', '/api/v2/admin/groups/5'],
    ['PATCH', '/api/v2/admin/groups/5/agents'],
    ['PUT', '/api/v2/agents/7'],
    ['PUT', '/api/v2/email/settings'],
    ['PUT', '/api/v2/notifications/email/bcc'],
    ['POST', '/api/v2/contacts/export'],
    ['POST', '/api/v2/contacts/export/d8099'],
    ['PUT', '/api/v2/contacts/imports/42/cancel'],
    ['DELETE', '/api/v2/tickets/12'],
  ])('%s %s', (method, path) => {
    expect(asks('freshdesk', method, path)).toBe(true);
  });

  it('asks for a public note or one that emails people, never for a private one', () => {
    const notes = '/api/v2/tickets/12/notes';
    expect(asks('freshdesk', 'POST', notes, { body: 'Seen', private: false })).toBe(true);
    expect(asks('freshdesk', 'POST', notes, { body: 'Seen', notify_emails: ['a@example.com'] })).toBe(true);
    expect(asks('freshdesk', 'POST', notes, { body: 'Seen' })).toBe(false);
    expect(asks('freshdesk', 'POST', notes, { body: 'Seen', private: true })).toBe(false);
  });

  it('lets ordinary work through', () => {
    expect(asks('freshdesk', 'PUT', '/api/v2/tickets/12', { status: 4 })).toBe(false);
    expect(asks('freshdesk', 'POST', '/api/v2/tickets', { subject: 'Hi' })).toBe(false);
    expect(asks('freshdesk', 'GET', '/api/v2/groups')).toBe(false);
    expect(asks('freshdesk', 'GET', '/api/v2/agents/me')).toBe(false);
  });

  it('never lets an automation alone change where customer mail goes', () => {
    for (const path of [
      '/api/v2/email/mailboxes/3',
      '/api/v2/email/settings',
      '/api/v2/notifications/email/bcc',
    ])
      expect(cutsOffReason(entry('freshdesk'), REQUEST_TOOL_NAME, call('PUT', path))).not.toBeNull();
  });
});

describe('what always asks in Freshservice', () => {
  it.each([
    ['POST', '/api/v2/tickets/12/reply'],
    ['PUT', '/api/v2/conversations/88'],
    ['POST', '/api/v2/service_catalog/items/3/place_request'],
    ['POST', '/api/v2/groups'],
    ['PUT', '/api/v2/groups/5'],
    ['PUT', '/api/v2/agents/7'],
    ['PUT', '/api/v2/requesters/9/merge'],
    ['PUT', '/api/v2/requesters/9/convert_to_agent'],
    ['POST', '/api/v2/journeys/requests'],
    ['PUT', '/api/v2/journeys/requests/1'],
    ['PUT', '/api/v2/journeys/requests/1/cancel'],
    ['POST', '/api/v2/post-incident-reports/templates/100/export'],
    ['POST', '/api/v2/audit_log/export'],
  ])('%s %s', (method, path) => {
    expect(asks('freshservice', method, path)).toBe(true);
  });

  it('asks for a public note or one that emails people, never for a private one', () => {
    const notes = '/api/v2/tickets/12/notes';
    expect(asks('freshservice', 'POST', notes, { body: 'Seen', private: false })).toBe(true);
    expect(asks('freshservice', 'POST', notes, { body: 'Seen', notify_emails: ['a@example.com'] })).toBe(
      true,
    );
    expect(asks('freshservice', 'POST', notes, { body: 'Seen' })).toBe(false);
  });

  it('reads the journeys’ requests and the audit log without asking', () => {
    const svc = entry('freshservice');
    for (const path of ['/api/v2/journeys/requests/view', '/api/v2/audit_logs']) {
      expect(callAccess(svc, REQUEST_TOOL_NAME, call('POST', path), 'write'), path).toBe('read');
      expect(asks('freshservice', 'POST', path), path).toBe(false);
    }
  });

  it('lets ordinary work through', () => {
    expect(asks('freshservice', 'PUT', '/api/v2/tickets/12', { status: 4 })).toBe(false);
    expect(asks('freshservice', 'PUT', '/api/v2/assets/7', { name: 'Laptop' })).toBe(false);
    expect(asks('freshservice', 'GET', '/api/v2/approvals')).toBe(false);
    expect(asks('freshservice', 'POST', '/api/v2/requester_groups', { name: 'HR' })).toBe(false);
  });
});
