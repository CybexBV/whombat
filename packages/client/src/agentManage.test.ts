/** Who may change the agent, and when a card offers “Always allow” (AC-20, RA-06; AP-680, AP-4902). */
import type { Approval } from '@whombat/core';
import { approval as deployApproval, dusty, mara } from '@whombat/fixtures';
import { describe, expect, it } from 'vitest';
import { approveToastFor, canManageAgent, stopAskingServer } from './agentManage';

describe('canManageAgent (one-agent.md AP-4902; one-person.md OP-01)', () => {
  it('lets the person change the agent, nobody a system actor', () => {
    expect(canManageAgent({ kind: 'agent' })).toBe(true);
    expect(canManageAgent({ kind: 'system' })).toBe(false);
    expect(canManageAgent(undefined)).toBe(false);
  });
});

describe('approveToastFor', () => {
  const ctx = {
    names: (id: string) => (id === dusty.id ? { name: 'Dusty', shortName: 'Dusty' } : undefined),
    viewer: { id: mara.id, kind: 'person' as const },
    now: '2026-09-23T09:22:00.000Z',
    timeZone: 'Europe/Amsterdam',
  };

  it('says the row is On after “Always allow”, and the usual toast otherwise', () => {
    const always = approveToastFor(deployApproval, 'agent', ctx);
    expect(always).toContain('From now on');
    expect(always).toContain('Dusty');
    expect(approveToastFor(deployApproval, undefined, ctx)).not.toContain('From now on');
  });
});

describe('“Don’t ask again on {server}” (Whombat server-asks.md SA-07; AP-1720)', () => {
  const restart = {
    ...deployApproval,
    action: {
      type: 'connection_call',
      params: {
        connectionId: 'con_servers',
        handle: 'servers',
        tool: 'guest_power',
        toolHash: 'a'.repeat(64),
        server: { id: 'thetitan', name: 'The Titan' },
      },
    },
  } as Approval;
  const ctx = {
    names: (id: string) => (id === dusty.id ? { name: 'Dusty', shortName: 'Dusty' } : undefined),
    viewer: { id: mara.id, kind: 'person' as const },
    now: '2026-09-23T09:22:00.000Z',
    timeZone: 'Europe/Amsterdam',
  };

  it('names the server of a Servers call, and nothing else', () => {
    expect(stopAskingServer(restart.action)).toEqual({ id: 'thetitan', name: 'The Titan' });
    expect(stopAskingServer(deployApproval.action)).toBeNull();
  });

  it('says Whombat won’t ask again on that server', () => {
    const always = approveToastFor(restart, 'agent', ctx);
    expect(always).toContain('won’t ask again');
    expect(always).toContain('The Titan');
    expect(approveToastFor(restart, undefined, ctx)).not.toContain('won’t ask again');
  });
});
