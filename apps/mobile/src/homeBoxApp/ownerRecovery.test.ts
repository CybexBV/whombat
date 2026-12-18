/**
 * The owner getting the Home box back on the phone: only ever a recovery straight on the home network, only the owner
 * back counts, what the form forgets after a try, and what it says, in English and Dutch.
 */
import type { JoinThroughOutcome } from '@whombat/client/home-box-app';
import { homeBoxAppWords } from '@whombat/client/home-box-app';
import { generateIdentity } from '@whombat/secure-channel';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mobileTranslator } from '../i18n/translate';
import type { HomeDevice } from './device';
import { phoneJoinDeps } from './joinDeps';
import {
  ownerRecoveredText,
  ownerRecoveryForgets,
  ownerRecoveryProblemText,
  ownerRecoveryTarget,
  recoverOwnerDirectly,
} from './ownerRecovery';
import { memoryHomeIdentityStore } from './stores';

const join = vi.hoisted(() => ({ next: null as unknown, calls: [] as unknown[] }));
vi.mock('@whombat/client/home-box-app', async (original) => ({
  ...(await original<typeof import('@whombat/client/home-box-app')>()),
  joinDirectly: vi.fn(async (input: unknown) => {
    join.calls.push(input);
    return join.next;
  }),
}));

const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const CODE = 'KXQ7-MTR4-BH29-VWNA-C3PD-YEFG-8JQA';
const back = (role: 'owner' | 'admin' | 'member'): JoinThroughOutcome => ({
  ok: true,
  box: BOX as never,
  fingerprint: 'NHZRP-4ZBFM-2NR2L-4L5XF-4M4GB',
  home: 'Linden Lane',
  person: 'hp_noor',
  you: 'Noor',
  role,
  linked: null,
});

beforeEach(() => {
  join.next = null;
  join.calls = [];
});

describe('getting the Home box back on the phone', () => {
  it('asks the Home box on the home network to recover its owner, never to join', async () => {
    join.next = back('owner');
    const device = {
      own: { list: () => [] },
      identity: memoryHomeIdentityStore(),
      appVersion: 'test',
      phoneName: () => 'Pixel',
      demo: null,
    } as unknown as HomeDevice;
    const deps = phoneJoinDeps({ device, locale: () => 'en' });
    const outcome = await deps.recoverDirect?.({
      address: '192.168.1.40',
      letters: 'KXQMTR',
      recoveryCode: CODE,
      signal: new AbortController().signal,
    });
    expect(outcome).toMatchObject({ ok: true, box: BOX, home: 'Linden Lane', person: 'hp_noor' });
    expect(join.calls).toEqual([
      expect.objectContaining({
        transport: { homeNetwork: { address: '192.168.1.40' } },
        letters: 'KXQMTR',
        as: 'recover',
        recoveryCode: CODE,
        joiner: { kind: 'phone', device: 'Pixel' },
      }),
    ]);
  });

  it('counts only the owner back: anything else, or a wait, is a failure', async () => {
    const input = {
      transport: { openPipe: async () => null as never },
      letters: 'KXQMTR' as never,
      recoveryCode: CODE,
      identity: await generateIdentity(),
      joiner: { kind: 'phone' as const, device: 'Pixel' },
    };
    join.next = back('member');
    expect(await recoverOwnerDirectly(input)).toEqual({ ok: false, error: null });
    join.next = {
      ok: 'waiting',
      box: BOX,
      fingerprint: 'x',
      home: 'Linden Lane',
      until: '2026-12-18T10:00:00Z',
    };
    expect(await recoverOwnerDirectly(input)).toEqual({ ok: false, error: null });
    join.next = { ok: false, error: { code: 'wrong_recovery_code' } };
    expect(await recoverOwnerDirectly(input)).toEqual({ ok: false, error: { code: 'wrong_recovery_code' } });
  });

  it('forgets the letters once the Home box used them, and the code once it reached the Home box', () => {
    expect(ownerRecoveryForgets({ code: 'unreachable', since: '2026-12-18T10:00:00Z' })).toEqual({
      letters: false,
      code: false,
    });
    expect(ownerRecoveryForgets({ code: 'wrong_letters' })).toEqual({ letters: true, code: false });
    expect(ownerRecoveryForgets({ code: 'wrong_recovery_code' })).toEqual({ letters: true, code: true });
    expect(ownerRecoveryForgets({ code: 'full', what: 'ways' })).toEqual({ letters: true, code: true });
    expect(ownerRecoveryForgets(null)).toEqual({ letters: true, code: true });
  });

  it.each(['en', 'nl'])('says what to do about each refusal, in %s', (locale) => {
    const { t } = mobileTranslator(locale);
    const errors = homeBoxAppWords(locale).errors;
    expect(ownerRecoveryProblemText({ code: 'wrong_recovery_code' }, locale)).toBe(
      t('homeRecover.wrongCode'),
    );
    expect(ownerRecoveryProblemText({ code: 'already_joined' }, locale)).toBe(t('homeRecover.alreadyIn'));
    expect(ownerRecoveryProblemText({ code: 'full', what: 'ways' }, locale)).toBe(t('homeRecover.full'));
    expect(ownerRecoveryProblemText({ code: 'wrong_letters' }, locale)).toBe(errors.wrongLetters);
    expect(ownerRecoveryProblemText({ code: 'unreachable', since: '2026-12-18T10:00:00Z' }, locale)).toBe(
      errors.unreachable,
    );
    expect(ownerRecoveryProblemText(null, locale)).toBe(errors.failed);
    expect(ownerRecoveredText('Linden Lane', locale).title).toContain('Linden Lane');
  });

  it('gets back only a Home box with an owner, or one at an address typed in', () => {
    expect(ownerRecoveryTarget(null)).toBe('none');
    expect(ownerRecoveryTarget({ claimed: false })).toBe('no_owner');
    expect(ownerRecoveryTarget({ claimed: true })).toBe('ready');
    expect(ownerRecoveryTarget({ claimed: false, typed: true })).toBe('ready');
  });
});
