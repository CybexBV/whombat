import { describe, expect, it } from 'vitest';
import { compareApk, compareDistro, compareRpm } from './versions';

type Order = (a: string, b: string) => number | null;
const ascending = (order: Order, versions: string[]) => {
  for (let i = 1; i < versions.length; i++) {
    const [a, b] = [versions[i - 1] as string, versions[i] as string];
    expect([a, b, order(a, b), order(b, a), order(a, a)]).toEqual([a, b, -1, 1, 0]);
  }
};

describe('RPM’s order', () => {
  it('sorts tildes, carets, letters, numbers and epochs as rpm does', () => {
    ascending(compareRpm, ['1.0~rc1', '1.0~rc2', '1.0', '1.0^git1', '1.0^git2', '1.0a', '1.0.1', '1.01.2']);
    ascending(compareRpm, ['9.9-1.el9', '9.10-1.el9', '9.10-1.el9_4', '9.10-1.el9_4.2', '1:1.0-1.el9']);
    ascending(compareRpm, ['5.5p1', '5.5p2', '5.5p10', '5.6p1']);
    expect(compareRpm('0:3.5.1-4.el9', '3.5.1-4.el9')).toBe(0);
    expect(compareRpm('2.0_1', '2.0.1')).toBe(0);
    expect(compareRpm('20260221000000000001-1', '20260221000000000002-1')).toBe(-1);
  });
  it('says when a version can’t be read', () => {
    expect(compareRpm('', '1.0-1')).toBeNull();
    expect(compareRpm('1.0-1-1', '1.0-1')).toBeNull();
  });
});

describe('Alpine’s order', () => {
  it('sorts suffixes, letters and revisions as apk does', () => {
    ascending(compareApk, [
      '1.2_alpha1-r0',
      '1.2_beta2-r0',
      '1.2_pre1-r0',
      '1.2_rc1-r0',
      '1.2_rc1_p1-r0',
      '1.2-r0',
      '1.2-r10',
      '1.2_git20260101-r0',
      '1.2_p1-r0',
      '1.2a-r0',
      '1.2b-r0',
      '1.2.0-r0',
      '1.10-r0',
    ]);
    ascending(compareApk, ['1.05-r0', '1.1-r0']);
  });
  it('says when a version can’t be read', () => {
    expect(compareApk('2021-03-27-r5', '1.0-r0')).toBeNull();
  });
});

it('compares each release in its own order', () => {
  expect(compareDistro('ubuntu:noble', '1.7.17-1ubuntu0.1~esm2', '1.7.17-1ubuntu0.1')).toBe(-1);
  expect(compareDistro('ubuntu:noble', 'unknown', '1.0')).toBeNull();
  expect(compareDistro('alpine:3.22', '3.5.4-r0', '3.5.4-r1')).toBe(-1);
  expect(compareDistro('rhel:9', '3.5.1-4.el9_7', '1:3.5.1-3.el9')).toBe(-1);
  expect(compareDistro('arch:rolling', '1', '2')).toBeNull();
});
