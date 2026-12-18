/**
 * The passkey backup key's pure parts (backup-passkey.md): what makes the box lock again, where bringing it back
 * stands, how pushes are split, and the Inbox's one ask.
 */
import { createHash } from 'node:crypto';
import { BACKUP_PASSKEY_HREF, isBackupPasskeyHref } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import {
  bringBackFrom,
  isPushRetryDue,
  lockDigest,
  nasDigest,
  nextSkippedEnvelopeState,
  pushBatches,
  relockDue,
  reportOf,
  SKIP_RETRY_BACKOFF_MS,
  secretsDigest,
  somethingWaits,
} from './backup-key';
import { backupPasskeyItem } from './backup-key-inbox';

const material = {
  kind: 'whombat.backup-recovery-material/1' as const,
  applianceId: 'wb-home',
  generation: 3,
  createdAt: '2026-11-04T10:00:00Z',
  repository: 'rest:http://192.168.1.40:8747/home-3fkq/',
  restUser: 'home-3fkq',
  restPassword: 'rest-secret',
  repositoryPassword: 'repo-secret',
  repositoryId: 'repo-1',
  manifestKey: 'ed25519:abc',
  head: { seq: 7, manifestSha256: 'a'.repeat(64), at: '2026-11-04T09:00:00Z' },
};

describe('what makes the box lock again', () => {
  it('a new head locks again, a new read of the same details doesn’t', () => {
    expect(lockDigest({ ...material, createdAt: '2026-11-05T10:00:00Z' })).toBe(lockDigest(material));
    expect(lockDigest({ ...material, head: { ...material.head, seq: 8 } })).not.toBe(lockDigest(material));
  });

  it('the copy next to the backups follows the details but not every backup', () => {
    expect(nasDigest({ ...material, head: { ...material.head, seq: 8 } })).toBe(nasDigest(material));
    expect(nasDigest({ ...material, generation: 4 })).not.toBe(nasDigest(material));
    expect(nasDigest({ ...material, repository: 'rest:http://192.168.1.41:8747/home-3fkq/' })).not.toBe(
      nasDigest(material),
    );
  });

  it('a paper copy stays good when the place moves, not when a password changes', () => {
    const moved = { ...material, generation: 4, repository: 'rest:http://192.168.1.41:8747/home-3fkq/' };
    expect(secretsDigest(moved)).toBe(secretsDigest(material));
    expect(secretsDigest({ ...material, restPassword: 'new' })).not.toBe(secretsDigest(material));
    expect(secretsDigest({ ...material, manifestKey: 'ed25519:new' })).not.toBe(secretsDigest(material));
  });

  it('a copy somewhere else asks for a new paper copy; without one a saved paper copy stays good', () => {
    // The digest of a box without a second place is the one it had before there were second places.
    const before = [
      ...['repo-1', 'repo-secret', 'ed25519:abc', 'home-3fkq', 'rest-secret'],
      ...[null, null, null, null, null, null],
    ];
    expect(secretsDigest(material)).toBe(createHash('sha256').update(JSON.stringify(before)).digest('hex'));
    const offsite = {
      provider: 'b2',
      repository: 's3:https://s3.eu-central-003.backblazeb2.com/my-backups/home',
      s3AccessKeyId: 'KEYID',
      s3SecretAccessKey: 'b2-secret',
      repositoryId: 'copy-1',
    };
    const withCopy = { ...material, offsite };
    expect(secretsDigest(withCopy)).not.toBe(secretsDigest(material));
    expect(secretsDigest({ ...material, offsite: { ...offsite, s3SecretAccessKey: 'new' } })).not.toBe(
      secretsDigest(withCopy),
    );
    expect(lockDigest(withCopy)).not.toBe(lockDigest(material));
  });

  it('the job locks at once, after the report changes, and when the retry is due', () => {
    const status = {
      destination: { configured: true, repositoryId: 'repo-1' },
      kitGeneration: 3,
      lastSuccess: { id: 'ck-1' },
    } as Parameters<typeof reportOf>[0];
    const report = reportOf(status);
    const next = reportOf({ ...status, lastSuccess: { id: 'ck-2' } } as Parameters<typeof reportOf>[0]);
    const base = { lastRun: 1_000, retryMs: 300_000 };
    expect(relockDue({ ...base, seen: undefined, report, now: 1_000 })).toBe(true);
    expect(relockDue({ ...base, seen: report, report, now: 61_000 })).toBe(false);
    expect(relockDue({ ...base, seen: report, report: next, now: 61_000 })).toBe(true);
    // The retry is due: only when something waits.
    expect(relockDue({ ...base, seen: report, report, now: 301_000, waits: true })).toBe(true);
    expect(relockDue({ ...base, seen: report, report, now: 301_000, waits: false })).toBe(false);
    expect(reportOf(null)).toBe(null);
  });

  it('something waits: an envelope control hasn’t kept, the old Whombat untold, or the copy next to the backups due', () => {
    const now = Date.parse('2026-11-04T12:00:00Z');
    const kept = { envelope: 'wbkit1.a.b', storedAt: new Date(now - 60_000) };
    const fresh = {
      adoptedFrom: null,
      adoptedReportedAt: null,
      nasAt: new Date(now - 3_600_000),
      nasTriedAt: null,
    };
    expect(somethingWaits({ keys: [], state: null, now })).toBe(false);
    expect(somethingWaits({ keys: [kept], state: fresh, now })).toBe(false);
    expect(somethingWaits({ keys: [{ ...kept, storedAt: null }], state: fresh, now })).toBe(true);
    expect(somethingWaits({ keys: [kept], state: { ...fresh, adoptedFrom: 'wb-old' }, now })).toBe(true);
    // Brought back and nothing locked yet: the old Whombat still waits to be named.
    expect(somethingWaits({ keys: [], state: { ...fresh, adoptedFrom: 'wb-old' }, now })).toBe(true);
    expect(
      somethingWaits({ keys: [kept], state: { ...fresh, nasAt: new Date(now - 25 * 3_600_000) }, now }),
    ).toBe(true);
    const failed = { ...fresh, nasAt: null, nasTriedAt: new Date(now - 10 * 60_000) };
    expect(somethingWaits({ keys: [kept], state: failed, now })).toBe(false);
    expect(
      somethingWaits({ keys: [kept], state: { ...failed, nasTriedAt: new Date(now - 2 * 3_600_000) }, now }),
    ).toBe(true);
  });

  it('backs off skipped envelopes, logs only on the first skip, and stops retrying after the schedule ends', () => {
    const [delay0 = 0, delay1 = 0, delay2 = 0] = SKIP_RETRY_BACKOFF_MS;
    const t0 = Date.parse('2026-12-18T12:00:00Z');
    const first = nextSkippedEnvelopeState(undefined, t0);
    expect(first.firstSkip).toBe(true);
    expect(first.state).toEqual({ attempts: 1, nextRetryAt: t0 + delay0 });

    const skipped = new Map([['cred-dead', first.state]]);
    expect(isPushRetryDue('cred-dead', skipped, t0 + 60_000)).toBe(false);
    expect(isPushRetryDue('cred-dead', skipped, t0 + delay0)).toBe(true);
    expect(isPushRetryDue('cred-good', skipped, t0 + 60_000)).toBe(true);

    const second = nextSkippedEnvelopeState(first.state, t0 + delay0);
    expect(second.firstSkip).toBe(false);
    expect(second.state.attempts).toBe(2);
    expect(second.state.nextRetryAt).toBe(t0 + delay0 + delay1);

    const thirdAt = second.state.nextRetryAt ?? 0;
    const third = nextSkippedEnvelopeState(second.state, thirdAt);
    expect(third.firstSkip).toBe(false);
    expect(third.state.attempts).toBe(3);
    expect(third.state.nextRetryAt).toBe(thirdAt + delay2);

    const stopped = nextSkippedEnvelopeState(third.state, third.state.nextRetryAt ?? 0);
    expect(stopped.firstSkip).toBe(false);
    expect(stopped.state).toEqual({ attempts: 4, nextRetryAt: null });

    const stoppedMap = new Map([['cred-dead', stopped.state]]);
    expect(isPushRetryDue('cred-dead', stoppedMap, t0 + 365 * 24 * 60 * 60_000)).toBe(false);

    const fresh = {
      adoptedFrom: null,
      adoptedReportedAt: null,
      nasAt: new Date(t0 - 60_000),
      nasTriedAt: null,
    };
    const deadKey = { credentialId: 'cred-dead', envelope: 'wbkit1.a.b', storedAt: null };
    const goodKey = { credentialId: 'cred-good', envelope: 'wbkit1.c.d', storedAt: new Date(t0 - 60_000) };
    // While backed off or stopped, the skipped credential does not keep the 5-minute job waking up.
    expect(somethingWaits({ keys: [goodKey, deadKey], state: fresh, now: t0 + 60_000, skipped })).toBe(false);
    expect(
      somethingWaits({
        keys: [goodKey, deadKey],
        state: fresh,
        now: t0 + delay0,
        skipped,
      }),
    ).toBe(true);
    expect(
      somethingWaits({
        keys: [goodKey, deadKey],
        state: { ...fresh, nasAt: new Date(t0 + 48 * 60 * 60_000 - 60_000) },
        now: t0 + 48 * 60 * 60_000,
        skipped: stoppedMap,
      }),
    ).toBe(false);
  });
});

describe('where bringing it back stands', () => {
  const status = { destination: { configured: true, kind: 'rest' }, kitGeneration: 3 } as Parameters<
    typeof bringBackFrom
  >[0]['status'];
  const at = new Date('2026-11-04T10:00:00Z');
  const state = { detailsDigest: 'd1', paperDigest: null, paperAt: null, nasAt: at };

  it('ready once a passkey locked the current generation and control kept it', () => {
    expect(bringBackFrom({ status, keys: [{ generation: 3, storedAt: at }], state })).toEqual({
      state: 'ready',
      setup: 'verify',
      verifiedAt: null,
      passkeys: 1,
      lockedAt: at.toISOString(),
      nasCopyAt: at.toISOString(),
      paperAt: null,
    });
  });

  it('needs a passkey with none, an older generation, or one control hasn’t kept', () => {
    for (const keys of [[], [{ generation: 2, storedAt: at }], [{ generation: 3, storedAt: null }]])
      expect(bringBackFrom({ status, keys, state }).state).toBe('needs_passkey');
  });

  it('paper only with a paper copy of the current details', () => {
    const paper = { ...state, paperDigest: 'd1', paperAt: at };
    expect(bringBackFrom({ status, keys: [], state: paper })).toMatchObject({
      state: 'paper_only',
      paperAt: at.toISOString(),
    });
    expect(bringBackFrom({ status, keys: [], state: { ...paper, detailsDigest: 'd2' } })).toMatchObject({
      state: 'needs_passkey',
      paperAt: null,
    });
  });

  it('none without backups a new Whombat could open', () => {
    expect(bringBackFrom({ status: null, keys: [], state: null }).state).toBe('none');
    const own = { destination: { configured: true, kind: 'local' }, kitGeneration: 1 } as typeof status;
    expect(bringBackFrom({ status: own, keys: [{ generation: 1, storedAt: at }], state }).state).toBe('none');
  });

  it('lists only verified keys matching the newest stored lockedDigest', () => {
    const earlier = new Date('2026-11-04T09:00:00Z');
    const res = bringBackFrom({
      status,
      keys: [
        {
          credentialId: 'stale-cred',
          generation: 3,
          storedAt: earlier,
          verifiedAt: earlier,
          lockedDigest: 'digest-old',
          lockedAt: earlier,
        },
        {
          credentialId: 'fresh-cred',
          generation: 3,
          storedAt: at,
          verifiedAt: at,
          lockedDigest: 'digest-new',
          lockedAt: at,
        },
      ],
      state,
    });
    expect(res.verifiedCredentialIds).toEqual(['fresh-cred']);
  });
});

describe('pushes', () => {
  it('split so each fits a device request, at most 20 envelopes each', () => {
    const big = Array.from({ length: 5 }, (_, i) => ({ id: i, envelope: 'x'.repeat(15_000) }));
    expect(pushBatches(big).map((b) => b.length)).toEqual([2, 2, 1]);
    const small = Array.from({ length: 25 }, (_, i) => ({ id: i, envelope: 'x'.repeat(100) }));
    expect(pushBatches(small).map((b) => b.length)).toEqual([20, 5]);
    expect(pushBatches([])).toEqual([]);
  });
});

describe('the Inbox’s ask', () => {
  it('one calm item whose button is “Touch my passkey” on the backups', () => {
    const item = backupPasskeyItem('2026-11-04T10:00:00.000Z');
    expect(item).toMatchObject({ kind: 'backup', severity: 'info', ref: { kind: 'backup', id: 'passkey' } });
    expect(item.actions).toHaveLength(1);
    expect(item.actions[0]).toMatchObject({ kind: 'open', style: 'primary', href: BACKUP_PASSKEY_HREF });
    expect(isBackupPasskeyHref(item.actions[0]?.href)).toBe(true);
    expect(isBackupPasskeyHref('/settings?tab=appliance&section=backups')).toBe(false);
  });
});
