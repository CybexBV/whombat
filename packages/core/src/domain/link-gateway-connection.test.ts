import { describe, expect, it } from 'vitest';
import { catalogEntry, toolAlwaysAsks } from './connections-catalog.js';
import { LINK_GATEWAY_ACTIONS, LINK_GATEWAY_CONTROL_REQUESTS } from './link-gateway.js';
import {
  LINK_GATEWAY_ACTION_TOOLS,
  LINK_GATEWAY_CATALOG_ID,
  LINK_GATEWAY_TOOLS,
  LinkGatewayArgsError,
  linkGatewayActionAlwaysAsks,
  linkGatewayActionFor,
  linkGatewayBackupFor,
} from './link-gateway-connection.js';

const secret = '3f9a0c47b2e81d65a4c39e07d1f2b856';

describe('the Link Gateway connection', () => {
  it('offers exactly the status, the seven actions and the backup, with no address or request tool', () => {
    const entry = catalogEntry(LINK_GATEWAY_CATALOG_ID);
    expect(entry?.tools.map((t) => t.name).sort()).toEqual(Object.values(LINK_GATEWAY_TOOLS).sort());
    expect(Object.keys(LINK_GATEWAY_ACTION_TOOLS)).toEqual([...LINK_GATEWAY_ACTIONS]);
    expect(entry?.request).toBeNull();
    expect(entry?.fields).toEqual([]);
    expect(entry?.tools.find((t) => t.name === LINK_GATEWAY_TOOLS.status)?.access).toBe('read');
  });

  it('asks a person before anything that could stop calls or the backup internet', () => {
    const entry = catalogEntry(LINK_GATEWAY_CATALOG_ID);
    if (!entry) throw new Error('no entry');
    for (const action of LINK_GATEWAY_ACTIONS) {
      const tool = LINK_GATEWAY_ACTION_TOOLS[action];
      expect(toolAlwaysAsks(entry, tool), action).toBe(linkGatewayActionAlwaysAsks(action));
    }
    expect(toolAlwaysAsks(entry, LINK_GATEWAY_TOOLS.backup)).toBe(true);
    expect(linkGatewayActionAlwaysAsks('phone_reboot')).toBe(true);
    expect(linkGatewayActionAlwaysAsks('update_check')).toBe(false);
  });

  it('turns each tool call into the one fixed action the daemon takes', () => {
    for (const action of ['gateway_restart', 'phone_reboot', 'update_check', 'mobile_reconnect'] as const) {
      const made = linkGatewayActionFor(LINK_GATEWAY_ACTION_TOOLS[action], {});
      expect(LINK_GATEWAY_CONTROL_REQUESTS.action.safeParse({ secret, action: made }).success).toBe(true);
    }
    expect(linkGatewayActionFor(LINK_GATEWAY_TOOLS.chargeLimit, { care: true, limit_percent: 80 })).toEqual({
      action: 'charge_limit',
      care: true,
      limit_percent: 80,
    });
    expect(linkGatewayActionFor(LINK_GATEWAY_TOOLS.chargeLimit, { care: false })).toEqual({
      action: 'charge_limit',
      care: false,
    });
    expect(linkGatewayActionFor(LINK_GATEWAY_TOOLS.switches, { silent: true })).toEqual({
      action: 'switches',
      silent: true,
    });
  });

  it('refuses arguments the contract has no room for', () => {
    const refuses = (tool: string, args: unknown) =>
      expect(() => linkGatewayActionFor(tool, args)).toThrow(LinkGatewayArgsError);
    refuses(LINK_GATEWAY_TOOLS.chargeLimit, { care: true });
    refuses(LINK_GATEWAY_TOOLS.chargeLimit, { care: true, limit_percent: 82 });
    refuses(LINK_GATEWAY_TOOLS.chargeLimit, { care: false, limit_percent: 80 });
    refuses(LINK_GATEWAY_TOOLS.switches, {});
    refuses(LINK_GATEWAY_TOOLS.reboot, { now: true });
    refuses(LINK_GATEWAY_TOOLS.status, {});
    refuses('shell', { command: 'reboot' });
  });

  it('reads the backup settings with both fields, a budget or none', () => {
    expect(linkGatewayBackupFor({ enabled: true, budget_mb: 2048 })).toEqual({
      enabled: true,
      budget_mb: 2048,
    });
    expect(linkGatewayBackupFor({ enabled: false, budget_mb: null })).toEqual({
      enabled: false,
      budget_mb: null,
    });
    expect(() => linkGatewayBackupFor({ enabled: true })).toThrow(LinkGatewayArgsError);
    expect(() => linkGatewayBackupFor({ enabled: true, budget_mb: 0 })).toThrow(LinkGatewayArgsError);
  });
});
