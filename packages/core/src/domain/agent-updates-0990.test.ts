/**
 * Contracts 0.99.0, server agents keep themselves up to date (Whombat agent-updates.md AU-01…AU-10, CT-510…CT-516): the
 * agent's update in the server settings, the setting, and Update now.
 */
import { describe, expect, it } from 'vitest';
import {
  HostAgentSettingsPatch,
  HostAgentUpdate,
  HostAgentUpdateAccepted,
  HostServerSettings,
} from './hosts-settings.js';

const SETTINGS = {
  id: 'pve-01',
  group: 'Lab',
  location: null,
  remoteControl: { console: true, power: true },
  agentPolicy: { console: true, power: false },
};

describe('an agent’s update in the server settings (CT-510, CT-511)', () => {
  it('reads an older hub’s update as before', () => {
    const old = { available: false, reason: 'no signed agent build', state: 'failed', message: 'timed out' };
    expect(HostAgentUpdate.parse(old)).toEqual(old);
    const parsed = HostServerSettings.parse({ ...SETTINGS, agent: { version: '1.4.0', update: old } });
    expect(parsed.agent?.update?.state).toBe('failed');
  });

  it('carries a waiting update, a failed one and the one last install', () => {
    const waiting = {
      available: true,
      version: '0.0.0-20261020101500.abc1234',
      reasonCode: 'up_to_date',
      auto: true,
      state: 'waiting',
      waitingFor: 'packages',
      updatedAt: '2026-10-19T08:00:00Z',
    };
    expect(HostAgentUpdate.parse(waiting)).toEqual(waiting);
    const failed = {
      available: true,
      state: 'failed',
      failedVersion: '0.0.0-20261020101500.abc1234',
      auto: false,
    };
    expect(HostAgentUpdate.parse(failed)).toEqual(failed);
    const keyless = { available: false, reasonCode: 'no_key', canInstall: true };
    const s = HostServerSettings.parse({ ...SETTINGS, agent: { version: null, update: keyless } });
    expect(s.agent?.update?.canInstall).toBe(true);
    expect(s.agent?.update?.reasonCode).toBe('no_key');
    expect(HostAgentUpdate.safeParse({ available: true, waitingFor: 'reboot' }).success).toBe(false);
    expect(HostAgentUpdate.safeParse({ available: true, reasonCode: 'too_old' }).success).toBe(false);
    expect(HostAgentUpdate.safeParse({ available: true, updatedAt: 'yesterday' }).success).toBe(false);
  });
});

describe('the setting and Update now (CT-512, CT-513)', () => {
  it('changes the setting only when told what, and answers whether it updates or does the last install', () => {
    expect(HostAgentSettingsPatch.safeParse({ autoUpdate: false }).success).toBe(true);
    expect(HostAgentSettingsPatch.safeParse({}).success).toBe(false);
    expect(HostAgentUpdateAccepted.safeParse({ state: 'waiting' }).success).toBe(false);
  });
});
