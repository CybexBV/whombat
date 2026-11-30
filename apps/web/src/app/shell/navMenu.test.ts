/** The places' right-click menus as data (chat-clear.md AP-4500, AP-4501). */
import { describe, expect, it } from 'vitest';
import { type AssistantNavRow, navMenu } from './assistantSidebarModel';

const row = (id: AssistantNavRow['id'], href: string) => ({ id, href });
const owner = { servers: { addHref: '/servers?add=1', rows: [] } };
const member = { servers: { addHref: null, rows: [] } };
const ids = (entries: ReturnType<typeof navMenu>) => entries.map((e) => e.id);

describe('navMenu', () => {
  it('opens Chat’s Settled, clears it, and settles its finished threads after that; no Feedback entries', () => {
    expect(ids(navMenu(row('chat', '/chat'), owner))).toEqual(['settled', 'clear', 'settle-finished']);
    expect(navMenu(row('chat', '/chat'), owner)[1]).toMatchObject({ label: 'Clear chats', danger: true });
  });

  it('makes a new channel first for an owner whose Whombat has channels', () => {
    const channels = { rows: [], create: 'New channel', total: null, nested: true };
    const entries = navMenu(row('chat', '/chat'), { ...owner, channels });
    expect(ids(entries)).toEqual(['new-channel', 'settled', 'clear', 'settle-finished']);
    expect(entries[0]).toMatchObject({ label: 'New channel', href: null });
    expect(entries[1]?.separated).toBe(true);
    // A member (no New channel) and an older Whombat (no channels) don't get it.
    expect(
      ids(navMenu(row('chat', '/chat'), { ...member, channels: { ...channels, create: null } })),
    ).not.toContain('new-channel');
    expect(ids(navMenu(row('chat', '/chat'), { ...owner, channels: null }))).not.toContain('new-channel');
  });

  it('adds a server from Servers and a connection from Connections (servers-connections-places.md)', () => {
    expect(navMenu(row('servers', '/servers'), owner)).toEqual([
      { id: 'add-server', label: 'Add a server', href: '/servers?add=1' },
    ]);
    expect(navMenu(row('servers', '/servers'), member)).toEqual([]);
    expect(ids(navMenu(row('connections', '/connected'), member))).toEqual(['add-connection']);
    expect(navMenu(row('connections', '/connected'), member)).toEqual([
      { id: 'add-connection', label: 'Add a connection', href: '/connections?connection=add' },
    ]);
  });

  it('starts an automation, adds to the Vault, and has nothing for the other places', () => {
    expect(navMenu(row('automations', '/automations'), owner)[0]?.href).toBe('/automations?new=1');
    expect(navMenu(row('vault', '/vault'), owner)[0]?.href).toBe('/vault?add=1');
    for (const id of ['needsYou', 'files'] as const) expect(navMenu(row(id, '/'), owner)).toEqual([]);
  });
});
