/**
 * Development's stand-in 1Password (docs/decisions/onepassword-sync.md): on in development, never in
 * production; it answers only `ops_dev_` tokens and leaves every other token to the worker.
 */
import { describe, expect, it, vi } from 'vitest';
import { loadConfig, productionIssues } from '../../config';
import type { OnePasswordApi } from './pool';
import { onePasswordStandInOn, StandInOnePassword } from './testing/standin';

describe('when the stand-in answers', () => {
  it('is on in development unless asked for the real one, and in tests only when asked', () => {
    expect(onePasswordStandInOn({ NODE_ENV: 'development' })).toBe(true);
    expect(onePasswordStandInOn({ NODE_ENV: 'development', WHOMBAT_ONEPASSWORD: 'real' })).toBe(false);
    expect(onePasswordStandInOn({ NODE_ENV: 'test' })).toBe(false);
    expect(onePasswordStandInOn({ NODE_ENV: 'test', WHOMBAT_ONEPASSWORD: 'fake' })).toBe(true);
  });

  it('is never on in production, and production refuses to start asked for it', () => {
    expect(onePasswordStandInOn({ NODE_ENV: 'production' })).toBe(false);
    expect(onePasswordStandInOn({ NODE_ENV: 'production', WHOMBAT_ONEPASSWORD: 'fake' })).toBe(false);
    const cfg = loadConfig({ NODE_ENV: 'test', WHOMBAT_ONEPASSWORD: 'fake' });
    expect(productionIssues({}, { ...cfg, NODE_ENV: 'production' })).toEqual(
      expect.arrayContaining([expect.stringMatching(/^WHOMBAT_ONEPASSWORD:/)]),
    );
  });
});

/** A worker that records which tokens reached it. */
function realWorker() {
  const reached = vi.fn();
  const fail = async (token: string) => {
    reached(token);
    throw new Error('the real worker');
  };
  const api: OnePasswordApi = {
    check: fail,
    overview: fail,
    list: fail,
    get: fail,
    create: fail,
    put: fail,
    archive: fail,
  };
  return { api, reached };
}

describe('the stand-in 1Password', () => {
  it('answers development tokens with its vaults, and leaves every other token to the worker', async () => {
    const real = realWorker();
    const standIn = new StandInOnePassword(() => real.api);
    expect((await standIn.check('ops_dev_mara')).vaults.map((v) => v.title)).toEqual([
      'Whombat',
      'Team logins',
    ]);
    expect((await standIn.check('ops_dev_one')).vaults.map((v) => v.title)).toEqual(['Whombat']);
    await expect(standIn.check('ops_eyJhbGciOi')).rejects.toThrow('the real worker');
    expect(real.reached).toHaveBeenCalledTimes(1);
    expect(real.reached).not.toHaveBeenCalledWith(expect.stringMatching(/^ops_dev_/));
  });
});
