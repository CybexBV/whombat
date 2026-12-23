import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { selectReaders, unitTests } from '../ci/tests-that-read-files.mjs';

const TESTS = unitTests(fileURLToPath(new URL('../..', import.meta.url)));

describe('the tests that read the repository’s files', () => {
  it('runs the phone’s source audits for any screen of the phone, not for the server', () => {
    const audits = ['touch-targets', 'dynamic-type', 'home-text-size'].map(
      (t) => `apps/mobile/src/test/${t}.test.ts`,
    );
    expect(selectReaders(TESTS, ['apps/mobile/src/screens/homeBox/dashboards/luminous.tsx'])).toEqual(
      expect.arrayContaining(audits),
    );
    const server = selectReaders(TESTS, ['apps/server/src/members/service.ts']);
    for (const audit of audits) expect(server).not.toContain(audit);
  });

  it('runs a test of another package that names the changed one’s folder', () => {
    expect(selectReaders(TESTS, ['apps/mobile/assets/home-icon.png'])).toContain(
      'packages/brand/src/homeIcon.test.ts',
    );
  });

  it('leaves tests that read nothing of the tree, and changes outside the apps and packages', () => {
    const text = "readFileSync(join(tmp, 'a'))";
    expect(selectReaders([{ path: 'apps/web/src/a.test.ts', text }], ['apps/web/src/a.ts'])).toEqual([]);
    expect(selectReaders(TESTS, ['docs/changelog.md'])).toEqual([]);
  });
});
