import { describe, expect, it } from 'vitest';
import { affectedIn, compareDeb, compareLoose, upstreamOfDeb } from './versions';

describe("Debian's order", () => {
  it.each([
    ['3.4.2', '3.4.3', -1],
    ['3.4.3', '3.4.3', 0],
    ['3.5.4-1~deb13u1', '3.5.4-1~deb13u2', -1],
    ['3.5.4-1', '3.5.4-1~deb13u2', 1],
    ['1:1.43.14+dfsg-1~deb13u1', '1.99', 1],
    ['2.12-9+pmx2', '2.12-9+deb13u1', 1],
    ['7.4-18', '7.4-19', -1],
    ['1.0~rc1', '1.0', -1],
    ['1.10', '1.9', 1],
    ['9.0.10', '9.0.9', 1],
  ])('%s and %s', (a, b, want) => {
    expect(compareDeb(a, b)).toBe(want);
    expect(compareDeb(b, a)).toBe(want === 0 ? 0 : -want);
  });

  it("finds the maker's version in a package's", () => {
    expect(upstreamOfDeb('5:29.9.0-1~debian.13~trixie')).toBe('29.9.0');
    expect(upstreamOfDeb('16.9-1.pgdg13+1')).toBe('16.9');
  });
});

describe('the loose order', () => {
  it.each([
    ['v2.5.0', '2.5.0', 0],
    ['10.9.10', '10.9.2', 1],
    ['2.0.0-rc.1', '2.0.0', -1],
    ['2.0.0-beta.3', '2.0.0-rc.1', -1],
    ['2026.12.0b3', '2026.12.0', -1],
    ['7.2.1-69057-2', '7.2.1-69057', 1],
    ['7.2.1-69057-1', '7.2.1-69057-2', -1],
    ['11.6.10+security-01', '11.6.10', 1],
    ['7.4.2-alpine', '7.4.2', 0],
    ['16.3', '16', 1],
  ])('%s and %s', (a, b, want) => {
    expect(compareLoose(a, b)).toBe(want);
  });

  it("says nothing about a name that isn't a version", () => {
    expect(compareLoose('latest', '1.0')).toBeNull();
    expect(compareLoose('1.0', 'n/a')).toBeNull();
  });
});

describe('what a record calls affected', () => {
  const v = (...versions: Parameters<typeof affectedIn>[0]) => versions;

  it('a range with an end, and the version that fixes it', () => {
    const record = v({ version: '0', status: 'affected', lessThan: '3.4.3' });
    expect(affectedIn(record, '3.4.2', compareDeb)).toEqual({ affected: true, fixed: '3.4.3' });
    expect(affectedIn(record, '3.4.3', compareDeb)).toEqual({ affected: false, fixed: null });
  });

  it("GitHub's one-string ranges, each release line its own fix", () => {
    const record = v(
      { version: '< 1.123.43', status: 'affected' },
      { version: '>= 2.0.0-rc.0, < 2.20.7', status: 'affected' },
    );
    expect(affectedIn(record, '2.19.1')).toEqual({ affected: true, fixed: '2.20.7' });
    expect(affectedIn(record, '1.123.50')).toEqual({ affected: false, fixed: null });
    expect(affectedIn(v({ version: '<= 0.13.2', status: 'affected' }), '0.13.2')).toEqual({
      affected: true,
      fixed: null,
    });
  });

  it('release lines written as “5.1.x”, and an end with a build', () => {
    const record = v({ version: '5.1.x', status: 'affected', lessThan: '5.1.9.2954 build 20241120' });
    expect(affectedIn(record, '5.1.8.2823')?.affected).toBe(true);
    expect(affectedIn(record, '5.2.0.2800')?.affected).toBe(false);
  });

  it('the last affected version written twice means everything up to it', () => {
    const record = v({ version: '8.4.62', status: 'affected', lessThanOrEqual: '8.4.62' });
    expect(affectedIn(record, '8.3.32')?.affected).toBe(true);
    expect(affectedIn(record, '8.5.0')?.affected).toBe(false);
  });

  it('single versions, and one named as fixed', () => {
    const record = v({ version: '7.2.3', status: 'affected' }, { version: '7.2.4', status: 'unaffected' });
    expect(affectedIn(record, '7.2.3')?.affected).toBe(true);
    expect(affectedIn(record, '7.2.4')?.affected).toBe(false);
  });

  it('“everything unless named” ends at the version named', () => {
    const record = v({ version: '6.12.40', status: 'unaffected' });
    expect(affectedIn(record, '6.12.38', compareLoose, 'affected')).toEqual({
      affected: true,
      fixed: '6.12.40',
    });
    expect(affectedIn(record, '6.12.41', compareLoose, 'affected')?.affected).toBe(false);
  });

  it('an end in a sentence still counts, and a whole line with a star', () => {
    expect(
      affectedIn(
        v({ version: '0', status: 'affected', lessThan: 'Upgrade to version 4.0.9.2244 or higher' }),
        '4.0.8.1874',
      ),
    ).toEqual({ affected: true, fixed: '4.0.9.2244' });
    expect(affectedIn(v({ version: '4.0', status: 'affected', lessThan: '4.*' }), '4.9.1')?.affected).toBe(
      true,
    );
    expect(affectedIn(v({ version: '4.0', status: 'affected', lessThan: '4.*' }), '5.0')?.affected).toBe(
      false,
    );
  });

  it("can't tell from a record or a version it can't read", () => {
    expect(affectedIn(v({ version: 'n/a', status: 'affected' }), '1.0')).toBeNull();
    expect(affectedIn(v({ version: '< 08d33cfd8', status: 'affected' }), '1.0')).toBeNull();
    expect(affectedIn(v({ version: '0', status: 'affected', lessThan: '2.0' }), 'latest')).toBeNull();
    expect(affectedIn([], '1.0')).toBeNull();
    expect(affectedIn(v({ version: '1.0', status: 'unknown' }), '1.0')).toBeNull();
    expect(affectedIn(v({ version: '2.0', status: 'affected' }), '1.0', compareLoose, 'unknown')).toBeNull();
  });
});
