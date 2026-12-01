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
    ['POST', '/api/v2/collaboration/threads'],
    ['POST', '/api/v2/collaboration/messages'],
    ['PUT', '/api/v2/collaboration/messages/2'],
    ['POST', '/api/v2/discussions/categories'],
    ['POST', '/api/v2/discussions/categories/3/forums'],
    ['PUT', '/api/v2/discussions/forums/5'],
    ['POST', '/api/v2/discussions/forums/5/topics'],
    ['PUT', '/api/v2/discussions/topics/1'],
    ['POST', '/api/v2/discussions/topics/1/comments'],
    ['PUT', '/api/v2/discussions/comments/4'],
    ['PUT', '/api/v2/conversations/88'],
    ['PUT', '/api/v2/tickets/merge'],
    ['POST', '/api/v2/tickets/bulk_update'],
    ['PUT', '/api/v2/tickets/bulk_watch'],
    ['PUT', '/api/v2/tickets/bulk_unwatch'],
    ['POST', '/api/v2/tickets/1/accesses'],
    ['PATCH', '/api/v2/tickets/1/accesses'],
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

  it('asks for a note sent as a form, which can say it is public where Whombat doesn’t look', () => {
    for (const id of ['freshdesk', 'freshservice']) {
      const form = {
        method: 'POST',
        path: '/api/v2/tickets/12/notes',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'body=Seen&private=false',
      };
      expect(sensitiveReason(entry(id), REQUEST_TOOL_NAME, form), id).not.toBeNull();
      const multipart = { ...form, headers: { 'content-type': 'multipart/form-data; boundary=x' } };
      expect(sensitiveReason(entry(id), REQUEST_TOOL_NAME, multipart), id).not.toBeNull();
    }
  });

  it('asks before a customer may see all their company’s tickets', () => {
    expect(asks('freshdesk', 'PUT', '/api/v2/contacts/9', { view_all_tickets: true })).toBe(true);
    expect(asks('freshdesk', 'POST', '/api/v2/contacts', { name: 'Ann', view_all_tickets: true })).toBe(true);
    const others = { other_companies: [{ company_id: 25, view_all_tickets: true }] };
    expect(asks('freshdesk', 'PUT', '/api/v2/contacts/9', others)).toBe(true);
    const form = {
      method: 'POST',
      path: '/api/v2/contacts',
      headers: { 'content-type': 'multipart/form-data; boundary=x' },
      body: 'x',
    };
    expect(sensitiveReason(entry('freshdesk'), REQUEST_TOOL_NAME, form)).not.toBeNull();
    expect(asks('freshdesk', 'PUT', '/api/v2/contacts/9', { phone: '555', view_all_tickets: false })).toBe(
      false,
    );
    expect(asks('freshdesk', 'PUT', '/api/v2/contacts/9', { other_companies: [{ company_id: 25 }] })).toBe(
      false,
    );
  });

  it('asks before a ticket goes to another customer, however they are named', () => {
    for (const body of [
      { requester_id: 9 },
      { email: 'someone@example.com' },
      { phone: '555 0100' },
      { twitter_id: 'someone' },
      { facebook_id: 'someone' },
      { unique_external_id: 'x-1' },
      { company_id: 25 },
    ])
      expect(
        asks('freshdesk', 'PUT', '/api/v2/tickets/12', { status: 2, ...body }),
        JSON.stringify(body),
      ).toBe(true);
    const form = {
      method: 'PUT',
      path: '/api/v2/tickets/12',
      headers: { 'content-type': 'multipart/form-data; boundary=x' },
      body: 'x',
    };
    expect(sensitiveReason(entry('freshdesk'), REQUEST_TOOL_NAME, form)).not.toBeNull();
  });

  it('lets ordinary work through', () => {
    expect(asks('freshdesk', 'PUT', '/api/v2/tickets/12', { status: 4 })).toBe(false);
    expect(asks('freshdesk', 'POST', '/api/v2/tickets', { subject: 'Hi' })).toBe(false);
    expect(asks('freshdesk', 'GET', '/api/v2/groups')).toBe(false);
    expect(asks('freshdesk', 'GET', '/api/v2/agents/me')).toBe(false);
    expect(asks('freshdesk', 'POST', '/api/v2/tickets/569/watch', { user_id: 3 })).toBe(false);
    expect(asks('freshdesk', 'GET', '/api/v2/tickets/1/accesses')).toBe(false);
    expect(asks('freshdesk', 'POST', '/api/v2/discussions/topics/1/follow')).toBe(false);
    expect(asks('freshdesk', 'GET', '/api/v2/discussions/topics/1/comments')).toBe(false);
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
    ['PUT', '/api/v2/requesters/9/reactivate'],
    ['POST', '/api/v2/journeys/requests'],
    ['PUT', '/api/v2/journeys/requests/1'],
    ['PUT', '/api/v2/journeys/requests/1/cancel'],
    ['POST', '/api/v2/post-incident-reports/templates/100/export'],
    ['POST', '/api/v2/audit_log/export'],
    ['PUT', '/api/v2/contracts/4?operation=approve'],
    ['PUT', '/api/v2/contracts/4'],
    ['PUT', '/api/v2/solutions/articles/8/send_for_approval'],
    ['GET', '/api/v2/oncall/shift-events/export?user_id=47&export_type=webcal'],
  ])('%s %s', (method, path) => {
    expect(asks('freshservice', method, path)).toBe(true);
  });

  it('asks for a public note or one that emails people, never for a private one', () => {
    for (const notes of [
      '/api/v2/tickets/12/notes',
      '/api/v2/changes/12/notes',
      '/api/v2/problems/12/notes',
      '/api/v2/releases/12/notes',
    ]) {
      expect(asks('freshservice', 'POST', notes, { body: 'Seen', private: false }), notes).toBe(true);
      const emailed = { body: 'Seen', notify_emails: ['a@example.com'] };
      expect(asks('freshservice', 'POST', notes, emailed), notes).toBe(true);
      expect(asks('freshservice', 'POST', notes, { body: 'Seen' }), notes).toBe(false);
    }
    expect(asks('freshservice', 'PUT', '/api/v2/changes/12/notes/3', { body: 'Edited' })).toBe(true);
  });

  it('asks before a requester may see other people’s tickets', () => {
    const dept = { can_see_all_tickets_from_associated_departments: true };
    expect(asks('freshservice', 'PUT', '/api/v2/requesters/9', dept)).toBe(true);
    expect(asks('freshservice', 'POST', '/api/v2/requesters', { ...dept, first_name: 'Ron' })).toBe(true);
    const workspaces = { can_see_all_tickets_from_associated_workspace_ids: [2] };
    expect(asks('freshservice', 'PUT', '/api/v2/requesters/9', workspaces)).toBe(true);
    const plain = { first_name: 'Ron', can_see_all_tickets_from_associated_departments: false };
    expect(asks('freshservice', 'POST', '/api/v2/requesters', plain)).toBe(false);
    const none = { first_name: 'Ron', can_see_all_tickets_from_associated_workspace_ids: [] };
    expect(asks('freshservice', 'POST', '/api/v2/requesters', none)).toBe(false);
  });

  it('asks before a ticket goes to someone else or another workspace', () => {
    for (const body of [
      { requester_id: 9 },
      { requested_for_id: 9 },
      { email: 'someone@example.com' },
      { phone: '555' },
      { workspace_id: 3 },
    ])
      expect(asks('freshservice', 'PUT', '/api/v2/tickets/12', body), JSON.stringify(body)).toBe(true);
    expect(asks('freshservice', 'PUT', '/api/v2/tickets/12/move_workspace', { workspace_id: 3 })).toBe(true);
    const form = {
      method: 'PUT',
      path: '/api/v2/tickets/12',
      headers: { 'content-type': 'multipart/form-data; boundary=x' },
      body: 'x',
    };
    expect(sensitiveReason(entry('freshservice'), REQUEST_TOOL_NAME, form)).not.toBeNull();
  });

  it('asks before any change to a requester, which can clear what they may see', () => {
    expect(asks('freshservice', 'PUT', '/api/v2/requesters/9', { job_title: 'Student' })).toBe(true);
    expect(asks('freshservice', 'GET', '/api/v2/requesters/9')).toBe(false);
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
    expect(asks('freshservice', 'GET', '/api/v2/contracts/4')).toBe(false);
    expect(asks('freshservice', 'GET', '/api/v2/oncall/schedules')).toBe(false);
    expect(asks('freshservice', 'POST', '/api/v2/requester_groups', { name: 'HR' })).toBe(false);
  });
});
