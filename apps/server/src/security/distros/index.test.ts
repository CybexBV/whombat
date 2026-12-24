import { gzipSync } from 'node:zlib';
import { beforeEach, describe, expect, it } from 'vitest';
import { type OpenDataAnswer, useOpenDataForTests } from '../../lib/open-data';
import { OutboundError } from '../../lib/outbound';
import type { Services } from '../../services';
import { bunzip2 } from './bunzip2';
import { distroRelease, readDistro, refreshDistro } from './index';
import { redhatListFixes, redhatOvalFixes } from './redhat';
import { ubuntuFixes } from './ubuntu';

/** One notice for curl in Ubuntu 24.04's OVAL file, packed. */
const UBUNTU = Buffer.from(
  [
    'QlpoOTFBWSZTWdicXDEAAFtfgAAQUOf3dwoHDwC/7//gMAGGUFCVNGkmJ6nko81QeiD0gN6kPSPUAxoaGgAyGgAAAAAlGkTR',
    'FPYJpok9NTaaTIGAno0mxl+3wpdWzSN/TppYmozwra9DhVOarysHSUXN4uMObFMj+z3iiMDDayO5GzS3zyIDjonkY7x5juPk',
    'gzxYDzMyZOzm0jCOP3NApNJyxCHpQclsg2ehvEcjuwWD51zaHZ2OJQocqIeXY673qTplCyJTkoCviFzfJtONHi0C8wPvR/D8',
    'CbqViVO5ezDKSBrmIW7KVnaPubunG50WOcwoVG8f2EKfPm2Ra4hwy29Jyx5/HIgHAlpg79616TRINdhBmWBU5tcDNYKrhmQR',
    'eqwH3XTbSOAm6pixwAmEF1mohrQR9gqCtXz07x9axd3JuzInSQHxd4CoEqFjC6f/EL72mM18tbZHDhfD0bUamUEyQn0A5NuK',
    'LqXpgsDYREJqSjcSZrNVQ5zrGwlsttrcyKCCAoogssHYRqYjI/p066sGLWtZw0XlzeFMbT6F3JFOFCQ2JxcMQA==',
  ].join(''),
  'base64',
);
/** One advisory for openssl in RHEL 9's OVAL file, packed. */
const REDHAT = Buffer.from(
  [
    'QlpoOTFBWSZTWdVSV8wAADjfgAAQUGP/typgGQC/79+gMAEhlsNECnk0aaRplPKPCnlNHlPUeUPUGjUp6m1M1NNGjRpiNNBk',
    'aAyCSgmkZqGI0AAAAaaKQWXzn7oLdpiNfDdls45Q9/eu1mN6zBdoei8GTi66Xd0SxBNwrI1X3z2UWKSbg0kuEFm5JfFEZdnq',
    '1vwPsfqkkGDLHrewHiq7JIYhBGfkpWiRqNfPxMEaaDSkVQ/i0pEQxyv3ujgVbOnzMeBKXQSLVYeIQwN3oOIeaa4QETBgs2mB',
    'dCmu8VphOWUIIPoZEnwFVLZoilgOaiQcfqRPHJ8ijvUYDupLbUMLC41ELahOByeMJk9BLkKhBFlqOXlAPTbIOnVajEwYgQNw',
    'hyDhSJAYvbNGM63IWwI8EqqNBEIc4wKEYwjI4FGvjVIQwPKn8XckU4UJDVUlfMA=',
  ].join(''),
  'base64',
);
/** `aaabbbbccccc`, 259 times `d` and 700 times `e`, packed. */
const RUNS = Buffer.from(
  ['QlpoOTFBWSZTWWTJGQ8AAAHBCOAAPgAAEAAIIAAhJGp6mCDJiHJnzypqRblqx6IdHC7kinChIMmSMh4='].join(''),
  'base64',
);
const NOW = new Date('2026-12-24T08:00:00Z');

const asked: { url: string; headers: Record<string, string> }[] = [];
let answer: (url: URL, headers: Record<string, string>) => Partial<OpenDataAnswer>;
const services = { config: { NODE_ENV: 'test' } } as unknown as Services;
useOpenDataForTests(services, async (url, headers) => {
  asked.push({ url, headers });
  return { status: 200, headers: {}, body: Buffer.alloc(0), ...answer(new URL(url), headers) };
});
beforeEach(() => {
  asked.length = 0;
});

it('knows which list a system’s advisories are in', () => {
  const of = Object.fromEntries(
    [
      ['Ubuntu', '24.04 LTS'],
      ['Ubuntu', '26.10'],
      ['Ubuntu', '25.10'],
      ['Ubuntu Core', '24'],
      ['Alpine Linux', '3.22.1'],
      ['Alpine Linux', '3.21.4'],
      ['Alpine Linux', '3.26.0_alpha20260901'],
      ['Red Hat Enterprise Linux', '9.8'],
      ['Red Hat Enterprise Linux', '10.2'],
      ['Red Hat Enterprise Linux', '7.9'],
      ['Rocky Linux', '9.8'],
      ['Debian GNU/Linux', '13'],
    ].map(([name = '', version = '']) => [`${name} ${version}`, distroRelease(name, version)]),
  );
  expect(of).toEqual({
    'Ubuntu 24.04 LTS': 'ubuntu:noble',
    'Ubuntu 26.10': 'ubuntu:stonking',
    'Ubuntu 25.10': null,
    'Ubuntu Core 24': null,
    'Alpine Linux 3.22.1': 'alpine:3.22',
    'Alpine Linux 3.21.4': null,
    'Alpine Linux 3.26.0_alpha20260901': null,
    'Red Hat Enterprise Linux 9.8': 'rhel:9',
    'Red Hat Enterprise Linux 10.2': 'rhel:10',
    'Red Hat Enterprise Linux 7.9': null,
    'Rocky Linux 9.8': null,
    'Debian GNU/Linux 13': null,
  });
});

describe('unpacking bzip2', () => {
  const text = (packed: Uint8Array) =>
    [...bunzip2(packed)].map((c) => Buffer.from(c).toString('latin1')).join('');

  it('unpacks runs, and files put behind each other', () => {
    const runs = `aaabbbbccccc${'d'.repeat(259)}${'e'.repeat(700)}`;
    expect(text(RUNS)).toBe(runs);
    expect([...bunzip2(Buffer.concat([RUNS, RUNS]))]).toHaveLength(2);
  });
  it('refuses a damaged file, one cut short and anything else', () => {
    const damaged = Buffer.from(RUNS);
    damaged[40] = (damaged[40] as number) ^ 1;
    for (const bad of [damaged, RUNS.subarray(0, -6), Buffer.from('<html>')])
      expect(() => text(bad)).toThrow();
  });
});

describe('Ubuntu’s notices', () => {
  const notice = (title: string, body: string) => `<definition class="patch"><title>${title}</title>${body}`;

  it('reads a whole list once, and not again until it changes', async () => {
    answer = (_, headers) =>
      headers['if-none-match'] ? { status: 304 } : { body: UBUNTU, headers: { etag: '"a"' } };
    const first = await refreshDistro(services, 'ubuntu:noble');
    expect(first.fixes).toEqual([
      {
        release: 'ubuntu:noble',
        source: 'curl',
        fixed: '8.5.0-2ubuntu10.9',
        cves: ['CVE-2026-1001', 'CVE-2026-1002'],
        severity: 'medium',
        vendor: 'ubuntu.com',
        advisory: 'USN-1000-1',
      },
    ]);
    expect(await refreshDistro(services, 'ubuntu:noble', JSON.parse(JSON.stringify(first)))).toEqual(first);
    expect(asked.map((a) => [new URL(a.url).hostname, a.headers['if-none-match']])).toEqual([
      ['security-metadata.canonical.com', undefined],
      ['security-metadata.canonical.com', '"a"'],
    ]);
  });

  it('marks what only Ubuntu Pro gets and reads kernels', () => {
    const xml = notice(
      'USN-1-1 -- Linux kernel vulnerabilities',
      `<reference ref_id="CVE-2026-1001" /><description>Available with Ubuntu Pro</description>
       <criterion comment="Is kernel 'linux-aws' running?" />
       <criterion comment="'linux-aws' kernel in bionic was vulnerable but has been fixed (note: '4.15.0-1.1')." />`,
    );
    expect(ubuntuFixes('ubuntu:bionic', xml)).toMatchObject([
      { source: 'linux-aws', fixed: '4.15.0-1.1', pro: true, kernel: true },
    ]);
    const apps = notice(
      'USN-2-1 -- cJSON vulnerability',
      `<description>(CVE-2026-1003)</description>
       <criterion comment="cjson source package in esm-apps/noble, is affected and has been fixed (note: '1.7~esm2')." />`,
    );
    expect(ubuntuFixes('ubuntu:noble', apps)).toMatchObject([
      { source: 'cjson', cves: ['CVE-2026-1003'], pro: true },
    ]);
  });

  it('leaves out repairs of an earlier fix and updates that fix no problem', () => {
    const fix = `<criterion comment="curl source package in noble, is affected and has been fixed (note: '1.0')." />`;
    expect(ubuntuFixes('ubuntu:noble', notice('USN-1-2 -- curl regression', fix))).toEqual([]);
    expect(ubuntuFixes('ubuntu:noble', notice('USN-3-1 -- ca-certificates update', fix))).toEqual([]);
  });
});

describe('Alpine’s list', () => {
  const list = (name: string) =>
    Buffer.from(
      JSON.stringify({
        packages: [
          {
            pkg: {
              name,
              secfixes: {
                '3.5.4-r1': ['CVE-2026-1001 GHSA-aaaa-bbbb-cccc', 'CVE-2026-1002'],
                '3.5.3-r0': ['XSA-400'],
                '0': ['CVE-2026-9999'],
              },
            },
          },
        ],
      }),
    );

  it('reads both repositories, and both again when one changed', async () => {
    let etag = '"1"';
    answer = (url, headers) => {
      const mine = url.pathname.endsWith('main.json') ? etag : '"c"';
      if (headers['if-none-match'] === mine) return { status: 304 };
      return {
        body: list(url.pathname.endsWith('main.json') ? 'openssl' : 'podman'),
        headers: { etag: mine },
      };
    };
    const first = await refreshDistro(services, 'alpine:3.22');
    expect(first.fixes).toHaveLength(4);
    expect(first.fixes).toContainEqual({
      release: 'alpine:3.22',
      source: 'openssl',
      fixed: '3.5.4-r1',
      cves: ['CVE-2026-1001', 'CVE-2026-1002'],
    });
    expect(first.fixes).toContainEqual(expect.objectContaining({ fixed: '3.5.3-r0', advisory: 'XSA-400' }));
    expect(await refreshDistro(services, 'alpine:3.22', first)).toBe(first);
    etag = '"2"';
    expect((await refreshDistro(services, 'alpine:3.22', first)).fixes).toHaveLength(4);
  });
});

describe('Red Hat’s advisories', () => {
  it('reads RHEL 9’s list, asking by date the next time', async () => {
    const date = 'Thu, 24 Dec 2026 01:18:23 GMT';
    answer = (_, headers) =>
      headers['if-modified-since'] === date
        ? { status: 304 }
        : { body: REDHAT, headers: { 'last-modified': date } };
    const first = await refreshDistro(services, 'rhel:9');
    expect(first.fixes).toEqual([
      {
        release: 'rhel:9',
        source: 'openssl-libs',
        fixed: '1:3.5.1-4.el9_7',
        cves: ['CVE-2026-1001'],
        binary: true,
        severity: 'high',
        vendor: 'Red Hat, Inc.',
        advisory: 'RHSA-2026:1234',
      },
    ]);
    expect(await refreshDistro(services, 'rhel:9', first)).toBe(first);
  });

  it('keeps a module’s stream, and of a kernel only the kernel', () => {
    const advisory = (comments: string[]) =>
      `<definition class="patch"><title>RHSA-2026:1: x</title><reference ref_id="CVE-2026-1001"/>${comments
        .map((c) => `<criterion comment="${c}"/>`)
        .join('')}`;
    const module = advisory([
      'Module nodejs:22 is enabled',
      'nodejs is earlier than 1:22.16.0-2.module+el9.6.0+1+aa',
      'nodejs-nodemon is earlier than 0:3.0.1-1.module+el9.6.0+1+aa',
    ]);
    expect(redhatOvalFixes('rhel:9', module)).toMatchObject([{ source: 'nodejs', module: '22' }]);
    const tools = advisory([
      'Module container-tools:rhel8 is enabled',
      'podman is earlier than 4:4.9.4-1.module+el8.10.0+1+aa',
    ]);
    expect(redhatOvalFixes('rhel:8', tools)).toMatchObject([{ source: 'podman', module: '' }]);
    const kernel = advisory([
      'kernel earlier than 0:5.14.0-687.el9_8 is currently running',
      'bpftool is earlier than 0:7.3.0-687.el9_8',
      'kernel-core is earlier than 0:5.14.0-687.el9_8',
      'kernel-modules is earlier than 0:5.14.0-687.el9_8',
    ]);
    expect(redhatOvalFixes('rhel:9', kernel).map((f) => [f.source, f.fixed])).toEqual([
      ['kernel-core', '5.14.0-687.el9_8'],
    ]);
  });

  it('keeps only what an advisory by date has for RHEL 10 itself', () => {
    const entry = (...released_packages: string[]) =>
      redhatListFixes('rhel:10', {
        RHSA: 'RHSA-2026:2',
        severity: 'critical',
        CVEs: ['CVE-2026-1001'],
        released_packages,
      }).map((f) => `${f.source} ${f.fixed}`);
    expect(
      entry(
        'dbus-1:1.14.10-5.el10_2.1.src',
        'dbus-1:1.14.10-5.el10_2.1.x86_64',
        'dbus-1:1.14.10-5.el10_2.1.aarch64',
        'dbus-debuginfo-1:1.14.10-5.el10_2.1.x86_64',
        'rsync-0:3.4.1-2.el10.x86_64',
        'rsync-0:3.2.5-3.el9_7.x86_64',
      ),
    ).toEqual(['dbus 1:1.14.10-5.el10_2.1', 'rsync 3.4.1-2.el10']);
    expect(entry('protobuf-0:3.19.6-12.el10.x86_64', 'gperftools-0:2.9.1-5.el10cp.x86_64')).toEqual([]);
    expect(entry('cri-o-0:1.34.15-2.rhaos4.21.git0903fe5.el10.x86_64')).toEqual([]);
  });

  it('reads RHEL 10’s list whole, then only the last weeks, and whole again after a month', async () => {
    const entry = (id: number, day: string, version: string) => ({
      RHSA: `RHSA-2026:${id}`,
      severity: 'important',
      released_on: `2026-${day}T10:00:00Z`,
      CVEs: ['CVE-2026-1001'],
      released_packages: [`rsync-0:${version}.el10_2.x86_64`],
    });
    const early = Array.from({ length: 1000 }, (_, i) => entry(i + 1, '03-01', `3.4.1-${i + 1}`));
    let recent = [entry(5000, '12-20', '3.5.0-1')];
    answer = (url) => {
      const all = url.searchParams.get('after') === '2025-05-01' ? [...early, ...recent] : recent;
      const page = Number(url.searchParams.get('page'));
      const body = gzipSync(JSON.stringify(all.slice((page - 1) * 1000, page * 1000)));
      return { body, headers: { 'content-encoding': 'gzip' } };
    };
    const first = await refreshDistro(services, 'rhel:10', null, NOW);
    expect(first.fixes).toHaveLength(1001);
    expect(asked).toHaveLength(2);

    recent = [entry(5001, '12-24', '3.5.0-2'), entry(5000, '12-20', '3.5.0-9')];
    const next = await refreshDistro(services, 'rhel:10', first, NOW);
    expect(new URL(asked[2]?.url ?? '').searchParams.get('after')).toBe('2026-12-06');
    expect(next.fixes).toHaveLength(1002);
    expect(next.fixes.find((f) => f.advisory === 'RHSA-2026:5000')?.fixed).toBe('3.5.0-9.el10_2');

    await refreshDistro(services, 'rhel:10', next, new Date('2027-01-30T08:00:00Z'));
    expect(asked).toHaveLength(5);
  });
});

describe('a list that can’t be read', () => {
  it('throws, after asking once more when the site itself stumbled', async () => {
    answer = () => ({ status: 503 });
    await expect(readDistro(services, 'ubuntu:noble')).rejects.toThrow('503');
    expect(asked).toHaveLength(2);
    answer = () => ({ status: 404 });
    await expect(readDistro(services, 'alpine:3.99')).rejects.toThrow('404');
    answer = () => {
      if (asked.length < 6) throw new OutboundError('network', 'reset');
      return { body: UBUNTU };
    };
    asked.length = 4;
    expect(await readDistro(services, 'ubuntu:noble')).toHaveLength(1);
  });
  it('throws on another page, an empty list and a release without one', async () => {
    answer = () => ({ body: Buffer.from('<html></html>') });
    for (const release of ['ubuntu:noble', 'alpine:3.22', 'rhel:9', 'rhel:10'])
      await expect(readDistro(services, release)).rejects.toThrow();
    answer = () => ({ body: Buffer.from('[]') });
    await expect(readDistro(services, 'rhel:10')).rejects.toThrow();
    asked.length = 0;
    await expect(readDistro(services, 'debian:trixie')).rejects.toThrow();
    expect(asked).toEqual([]);
  });
});
