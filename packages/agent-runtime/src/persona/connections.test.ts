import { describe, expect, it } from 'vitest';
import { CONNECTIONS_HEADING, connectionLines, usesConnections } from './connections';

describe('connected services in the preface (Whombat connections-catalog.md CX-35)', () => {
  it('adds nothing without connections, and serves the tools only when one is active', () => {
    expect(connectionLines({})).toEqual([]);
    expect(connectionLines({ connections: [] })).toEqual([]);
    expect(usesConnections({})).toBe(false);
    const c = { handle: 'x', catalogId: 'custom_api', name: 'API', label: 'API' };
    expect(usesConnections({ connections: [{ ...c, status: 'needs_reauth' }] })).toBe(false);
    expect(usesConnections({ connections: [{ ...c, status: 'active' }] })).toBe(true);
  });

  it('says one line per connection, and where one that needs connecting again is fixed', () => {
    const lines = connectionLines({
      connections: [
        {
          handle: 'homeassistant',
          catalogId: 'homeassistant',
          name: 'Home Assistant',
          label: 'Home Assistant · home.lan',
          status: 'active',
        },
        {
          handle: 'todoist',
          catalogId: 'todoist',
          name: 'Todoist',
          label: 'Todoist',
          status: 'needs_reauth',
        },
      ],
    });
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe(CONNECTIONS_HEADING);
    expect(lines[1]).toMatch(/^- homeassistant — Home Assistant · home\.lan\b/);
    expect(lines[1]).toContain('connection_tools');
    expect(lines[2]).toMatch(/^- todoist — Todoist\b/);
    expect(lines[2]).toContain('Settings → Connections');
  });
});
