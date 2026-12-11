/**
 * Fake `appliance.status` answers for unit tests and fixture mode: all-fine by default (`fine`), or an opt-in
 * `attention` scenario with a failing copy away from home and an update waiting for the owner's yes.
 */
import type {
  ApplianceStatusOutput,
  BackupOffsite,
  BackupStatus,
  UpdateStatus,
} from '@whombat/protocol/session';
import { FAKE_PEER_ID } from '../session/fake';

/** Named Whombat health scenarios for fixture mode and tests. */
export const FAKE_WHOMBAT_HEALTH_SCENARIOS = ['fine', 'attention'] as const;
export type FakeWhombatHealthScenario = (typeof FAKE_WHOMBAT_HEALTH_SCENARIOS)[number];

export function isFakeWhombatHealthScenario(value: unknown): value is FakeWhombatHealthScenario {
  return typeof value === 'string' && (FAKE_WHOMBAT_HEALTH_SCENARIOS as readonly string[]).includes(value);
}

export interface FakeApplianceStatusOptions {
  /** `fine` (default): backups on time, no away problem, up to date. `attention`: failing away copy and update waiting. */
  scenario?: FakeWhombatHealthScenario;
  now?: () => number;
  peerId?: string;
  runtimeVersion?: string;
  /** Override any fields of `backup`. */
  backup?: Partial<BackupStatus>;
  /** Override `update`, or `null` for a box without update facts. */
  update?: Partial<UpdateStatus> | null;
}

const HOUR = 3_600_000;
const DAY = 86_400_000;

const COVERED_SCOPES: BackupStatus['coverage'] = [
  'database',
  'memory',
  'attachments',
  'packs',
  'home',
  'workspaces',
  'configuration',
  'provider-sessions',
  'recovery-references',
];

function failingOffsite(now: number): BackupOffsite {
  return {
    provider: 'b2',
    display: 's3.eu-central-003.backblazeb2.com/blackbox-copy/home',
    endpoint: 's3.eu-central-003.backblazeb2.com',
    bucket: 'blackbox-copy',
    folder: 'home',
    region: null,
    state: 'failing',
    configuredAt: new Date(now - 20 * DAY).toISOString(),
    lastCopyAt: new Date(now - 2 * DAY).toISOString(),
    newestInCopyAt: new Date(now - 2 * DAY).toISOString(),
    newestBackupAt: new Date(now - 2 * HOUR).toISOString(),
    backupsInCopy: 22,
    failedAttempts: 3,
    lastFailure: { at: new Date(now - HOUR).toISOString(), step: 'keys' },
    nextTryAt: new Date(now + 2 * HOUR).toISOString(),
    lastClearedAt: null,
  };
}

/** Builds a valid `ApplianceStatusOutput` for tests and fixture mode. */
export function fakeApplianceStatus(options: FakeApplianceStatusOptions = {}): ApplianceStatusOutput {
  const now = (options.now ?? Date.now)();
  const scenario = options.scenario ?? 'fine';
  const runtimeVersion = options.runtimeVersion ?? '2026.12.1';
  const lastGoodAt = new Date(now - 2 * HOUR).toISOString();

  const baseBackup: BackupStatus = {
    state: 'protected',
    lastSuccessAt: lastGoodAt,
    ageS: 7_200,
    coverage: COVERED_SCOPES,
    unprotected: ['identity'],
    relogin: ['provider-sessions'],
    lastFailure: null,
    recoverable: true,
    offsite: scenario === 'attention' ? failingOffsite(now) : null,
  };

  const baseUpdate: UpdateStatus =
    scenario === 'attention'
      ? {
          state: 'Staged',
          current: runtimeVersion,
          candidate: '2026.12.2',
          lastCheckedAt: new Date(now - 15 * 60_000).toISOString(),
          deferredReason: null,
          failure: null,
          askFirst: true,
          waiting: {
            reason: 'owner',
            since: new Date(now - HOUR).toISOString(),
            blockers: [],
          },
        }
      : {
          state: 'Healthy',
          current: runtimeVersion,
          candidate: null,
          lastCheckedAt: new Date(now - 15 * 60_000).toISOString(),
          deferredReason: null,
          failure: null,
        };

  const update: UpdateStatus | null =
    options.update === null ? null : options.update ? { ...baseUpdate, ...options.update } : baseUpdate;

  return {
    claimed: true,
    claimReported: true,
    recovery: {
      enrolled: true,
      kitVerified: true,
      rotationPending: false,
    },
    revocationsPending: 0,
    revocationsApplied: 0,
    draining: false,
    policy: {},
    backup: options.backup ? { ...baseBackup, ...options.backup } : baseBackup,
    update,
    appliance: {
      peerId: options.peerId ?? FAKE_PEER_ID,
      runtimeVersion,
      schemaVersion: 140,
      protocol: { major: 1, minor: 0 },
    },
    providers: [],
    licence: null,
  };
}

/** Session fake fragment answering `appliance.status` from `fakeApplianceStatus`. */
export function createFakeApplianceStatus(options: FakeApplianceStatusOptions = {}) {
  return {
    status: () => fakeApplianceStatus(options),
    call(op: string, _input: unknown): Promise<{ status: number; body: unknown }> | null {
      if (op !== 'appliance.status') return null;
      return Promise.resolve({ status: 200, body: fakeApplianceStatus(options) });
    },
  };
}
