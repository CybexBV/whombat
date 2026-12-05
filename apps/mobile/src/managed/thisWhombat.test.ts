/** How it's doing's lists on the phone, each row opening the Settings page that holds its part now. */
import { passkeySetupView, whombatOverview } from '@whombat/client/managed';
import type { ApplianceStatus } from '@whombat/client/session';
import { describe, expect, it } from 'vitest';
import {
  actionStep,
  diagnosticScopeLine,
  glanceLabel,
  glanceRows,
  glanceStep,
  needsRows,
  type OverviewFacts,
  overviewInput,
} from './thisWhombat';

const status = (over: Partial<ApplianceStatus> = {}): ApplianceStatus =>
  ({
    backup: { state: 'unprotected', lastSuccessAt: null, lastFailure: null },
    recovery: { kitVerified: true, rotationPending: false },
    update: {
      state: 'Healthy',
      current: '2026.9.2',
      candidate: null,
      lastCheckedAt: null,
      deferredReason: null,
      failure: null,
    },
    appliance: { runtimeVersion: '2026.9.2' },
    licence: null,
    ...over,
  }) as unknown as ApplianceStatus;

const facts = (over: Partial<OverviewFacts> = {}): OverviewFacts => ({
  status: status(),
  endpoints: [{ revocation: 'none' }, { revocation: 'pending' }, { revocation: 'none' }],
  passkeys: passkeySetupView({ hasPasskey: false, linked: false, allLinked: false, bringBack: null }),
  app: '0.74.0',
  timeZone: 'UTC',
  ...over,
});

describe('the Overview’s input on the phone (AP-1241)', () => {
  it('devices not removed, your passkeys, no Agents’ access; what couldn’t be read is left out', () => {
    const input = overviewInput(facts());
    expect(input.devices).toBe(2);
    expect(input.passkeys?.phase).toBe('empty');

    expect(input.access).toBeNull();
    expect(input.versions).toEqual({ app: '0.74.0', runtime: '2026.9.2' });
    // What couldn’t be read, or isn’t offered here, is left out.
    const unread = overviewInput(facts({ endpoints: null, passkeys: null }));
    expect(unread.devices).toBeNull();
    expect(unread.passkeys).toBeNull();
  });
});

describe('NEEDS YOU on the phone (AP-1242, AP-1243)', () => {
  it('each row has its button and the step that fixes it', () => {
    const rows = needsRows(whombatOverview(overviewInput(facts())));
    expect(rows.map((r) => r.step)).toEqual([
      { to: 'WhombatBackups', params: { setUp: true } },
      { to: 'passkey' },
    ]);
    expect(rows.every((r) => r.button)).toBe(true);
  });

  it('the recovery kit is saved from here; failing backups and the devices open their part', () => {
    expect(actionStep('saveKit')).toEqual({ to: 'kit' });
    expect(actionStep('setUpPasskey')).toEqual({ to: 'passkey' });
    expect(actionStep('openBackups')).toEqual({ to: 'WhombatBackups' });
    expect(actionStep('openDevices')).toEqual({ to: 'SettingsSecurity' });
  });
});

describe('AT A GLANCE on the phone (AP-1244)', () => {
  it('rows link to their page, read as their title and line', () => {
    const rows = glanceRows(
      whombatOverview(
        overviewInput(
          facts({
            status: status({
              backup: {
                state: 'protected',
                lastSuccessAt: new Date().toISOString(),
                lastFailure: null,
              } as never,
            }),
          }),
        ),
      ),
    );
    expect(rows.map((r) => [r.key, r.step.to])).toEqual([
      ['update', 'SettingsUpdates'],
      ['backups', 'WhombatBackups'],
      ['kit', 'WhombatBackups'],
      ['devices', 'SettingsSecurity'],
    ]);
    // Read as its title and line.
    expect(rows.find((r) => r.key === 'devices')?.label).toContain('2');
  });

  it('the pages have rows of their own in the list, so nothing is added for a part without one', () => {
    const rows = glanceRows(
      whombatOverview(
        overviewInput(
          facts({
            status: status({ recovery: { kitVerified: false, rotationPending: false } as never }),
            endpoints: null,
          }),
        ),
      ),
    );
    expect(rows.some((r) => r.key.startsWith('part:'))).toBe(false);
    // No kit is a quiet glance row, so it links Backups itself.
    expect(rows.find((r) => r.key === 'kit')?.step).toEqual({ to: 'WhombatBackups' });
  });

  it('without an update row the version links to Help and about; Agents’ access never shows on the phone', () => {
    const o = whombatOverview({
      ...overviewInput(facts({ status: status({ update: null }) })),
      access: { lan: 'open' },
    });
    const rows = glanceRows(o);
    expect(rows.find((r) => r.key === 'version')).toMatchObject({
      step: { to: 'SettingsHelp' },
    });
    expect(rows.find((r) => r.key === 'version')?.meta).toContain('0.74.0');
    expect(rows.some((r) => r.key === 'access')).toBe(false);
  });

  it('no row for the licence or the agent’s access, and a row’s label without a line', () => {
    // The licence is shown on Help and about, the agent's access is the web's: no row.
    expect(glanceStep({ key: 'plan', part: 'about' })).toBeNull();
    expect(glanceStep({ key: 'access', part: 'access' })).toBeNull();
    expect(glanceLabel('Backups', null)).toBe('Backups');
  });
});

describe('diagnostics in plain words (AP-1249)', () => {
  it('the app’s line for a scope it knows, the contract’s for a newer one', () => {
    expect(diagnosticScopeLine('connectivity', 'relay connects')).not.toBe('relay connects');
    expect(diagnosticScopeLine('newScope', 'What the contract says.')).toBe('What the contract says.');
  });
});
