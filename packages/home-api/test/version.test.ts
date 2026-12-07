import { describe, expect, it } from 'vitest';
import { formatHomeApiVersion, HOME_API, homeApiAgreement, parseHomeApiVersion } from '../src/index.js';

describe('the version', () => {
  it('is at 1.1: setting a Home box up from Whombat, its backups and Whombat reading Home Assistant for it', () => {
    expect(HOME_API).toEqual({ major: 1, minor: 1 });
  });

  it('talks at the lower minor of one major', () => {
    expect(homeApiAgreement({ major: 1, minor: 3 }, { major: 1, minor: 1 })).toEqual({ ok: true, minor: 1 });
    expect(homeApiAgreement({ major: 1, minor: 0 }, { major: 1, minor: 4 })).toEqual({ ok: true, minor: 0 });
  });

  it('says who must update when the majors differ', () => {
    expect(homeApiAgreement({ major: 1, minor: 9 }, { major: 2, minor: 0 })).toEqual({
      ok: false,
      whoMustUpdate: 'whombat',
    });
    expect(homeApiAgreement({ major: 2, minor: 0 }, { major: 1, minor: 9 })).toEqual({
      ok: false,
      whoMustUpdate: 'home_box',
    });
  });

  it('writes and reads the version as the Home box announces it', () => {
    expect(formatHomeApiVersion(HOME_API)).toBe('1.1');
    expect(parseHomeApiVersion('1.12')).toEqual({ major: 1, minor: 12 });
    for (const bad of ['1', '1.0.0', '01.0', 'v1.0', '0.1']) expect(parseHomeApiVersion(bad)).toBeNull();
  });
});
