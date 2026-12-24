import { describe, expect, it } from 'vitest';
import type { InstalledPackage } from '../match';
import { neededFixes } from './needed';
import type { DistroFix } from './types';

const ubuntu = (source: string, fixed: string): DistroFix => ({
  release: 'ubuntu:noble',
  source,
  fixed,
  cves: ['CVE-2026-1001'],
  vendor: 'ubuntu.com',
});
const redhat = (source: string, fixed: string, more: Partial<DistroFix> = {}): DistroFix => ({
  release: 'rhel:9',
  source,
  fixed,
  cves: ['CVE-2026-1001'],
  binary: true,
  vendor: 'Red Hat, Inc.',
  ...more,
});
const names = (release: string, packages: InstalledPackage[], fixes: DistroFix[]) =>
  neededFixes(release, packages, fixes).map((n) => [
    n.fix.source,
    n.installed,
    n.packages.map((p) => p.name),
  ]);

describe('Ubuntu', () => {
  const vendor = 'lists.ubuntu.com';

  it('compares the source package’s version, of Ubuntu’s own packages only', () => {
    const curl = { name: 'libcurl4t64', version: '8.5.0-2ubuntu10.8', source: 'curl', vendor };
    const fix = ubuntu('curl', '8.5.0-2ubuntu10.9');
    expect(names('ubuntu:noble', [curl], [fix])).toEqual([['curl', '8.5.0-2ubuntu10.8', ['libcurl4t64']]]);
    expect(names('ubuntu:noble', [{ ...curl, sourceVersion: '8.5.0-2ubuntu10.9' }], [fix])).toEqual([]);
    for (const other of ['debian.org', 'notubuntu.com', 'example.com', undefined])
      expect(names('ubuntu:noble', [{ ...curl, vendor: other }], [fix])).toEqual([]);
    expect(names('ubuntu:jammy', [curl], [fix])).toEqual([]);
    expect(names('ubuntu:noble', [{ ...curl, version: 'unreadable' }], [fix])).toEqual([]);
  });

  it('looks at the newest kernel image only, signed or not', () => {
    const image = (version: string, source = 'linux-signed') => ({
      name: `linux-image-${version.replace(/\.\d+$/, '')}-generic`,
      version,
      source,
      vendor,
    });
    const headers = { name: 'linux-headers-6.8.0-35', version: '6.8.0-35.35', source: 'linux', vendor };
    const fixes = [
      { ...ubuntu('linux', '6.8.0-50.51'), kernel: true },
      { ...ubuntu('linux-hwe-6.17', '6.17.0-20.20~24.04.1'), kernel: true },
    ];
    const old = image('6.8.0-35.35');
    expect(names('ubuntu:noble', [old, headers], fixes)).toEqual([
      ['linux', '6.8.0-35.35', ['linux-image-6.8.0-35-generic']],
    ]);
    expect(names('ubuntu:noble', [old, headers, image('6.8.0-50.51')], fixes)).toEqual([]);
    const hwe = image('6.17.0-19.19~24.04.1', 'linux-signed-hwe-6.17');
    expect(names('ubuntu:noble', [old, hwe], fixes).map((n) => n[0])).toEqual(['linux-hwe-6.17']);
  });
});

it('takes Alpine’s packages, which name no maker', () => {
  const fix = { release: 'alpine:3.22', source: 'openssl', fixed: '3.5.4-r1', cves: ['CVE-2026-1001'] };
  const packages = [{ name: 'libssl3', version: '3.5.4-r0', source: 'openssl' }];
  expect(names('alpine:3.22', packages, [fix])).toEqual([['openssl', '3.5.4-r0', ['libssl3']]]);
});

describe('Red Hat', () => {
  const vendor = 'Red Hat, Inc.';

  it('compares the installed package itself, built by Red Hat', () => {
    const libs = { name: 'openssl-libs', version: '1:3.5.1-3.el9', source: 'openssl', vendor };
    const fix = redhat('openssl-libs', '1:3.5.1-4.el9_7');
    expect(names('rhel:9', [libs], [fix])).toHaveLength(1);
    expect(names('rhel:9', [libs], [redhat('openssl', '1:3.5.1-4.el9_7')])).toEqual([]);
    expect(names('rhel:9', [{ ...libs, vendor: 'Fedora Project' }], [fix])).toEqual([]);
  });

  it('keeps the streams of a module apart', () => {
    const node = (version: string) => [{ name: 'nodejs', version, vendor }];
    const fix = redhat('nodejs', '1:22.16.0-2.module+el9.6.0+1+aa', { module: '22' });
    expect(names('rhel:9', node('1:22.15.0-1.module+el9.6.0+1+aa'), [fix])).toHaveLength(1);
    expect(names('rhel:9', node('1:20.19.0-1.module+el9.6.0+1+aa'), [fix])).toEqual([]);
    expect(names('rhel:9', node('1:16.20.2-1.el9'), [fix])).toEqual([]);
    expect(
      names('rhel:9', node('1:16.20.2-1.module+el9.1+1+aa'), [redhat('nodejs', '1:16.20.2-8.el9')]),
    ).toEqual([]);
  });

  it('looks at the newest of each kernel', () => {
    const core = (version: string) => ({ name: 'kernel-core', version, source: 'kernel', vendor });
    const fix = redhat('kernel-core', '5.14.0-687.10.1.el9_8');
    const old = core('5.14.0-570.12.1.el9_6');
    expect(names('rhel:9', [old], [fix])).toHaveLength(1);
    expect(names('rhel:9', [core('5.14.0-687.10.1.el9_8'), old], [fix])).toEqual([]);
  });
});
