import { describe, expect, it } from 'vitest';
import {
  debianRelease,
  type Inventory,
  isSerious,
  type Lists,
  matchInventory,
  type ServerInventory,
} from './match';
import { readCveRecord, readDebianList, readExploited } from './records';

/** A record as its maker publishes it, only the parts Whombat reads. */
const record = (
  id: string,
  affected: object[],
  more: { score?: number; title?: string; ssvc?: string } = {},
) => ({
  cveMetadata: { cveId: id, state: 'PUBLISHED', datePublished: '2026-12-22T14:07:03.513Z' },
  containers: {
    cna: {
      title: more.title ?? `${id} in something`,
      descriptions: [{ lang: 'en', value: 'What goes wrong.' }],
      affected,
      metrics:
        more.score === undefined
          ? []
          : [{ cvssV3_1: { baseScore: more.score, vectorString: 'CVSS:3.1/AV:N' } }],
    },
    adp: more.ssvc
      ? [{ metrics: [{ other: { type: 'ssvc', content: { options: [{ Exploitation: more.ssvc }] } } }] }]
      : [],
  },
});

const SPICETERM = record(
  'CVE-2026-157312',
  [
    {
      vendor: 'Proxmox Server Solutions GmbH',
      product: 'spiceterm',
      packageURL: 'pkg:deb/proxmox/spiceterm',
      versions: [{ version: '0', status: 'affected', lessThan: '3.4.3' }],
    },
  ],
  { score: 9.4, ssvc: 'poc' },
);

const lists = (records: object[], more: Partial<Lists> = {}): Lists => ({
  known: records.flatMap((r) => readCveRecord(r)?.advisory ?? []),
  exploited: new Set(),
  debian: [],
  scoreOf: () => null,
  ...more,
});

const server = (over: Partial<ServerInventory> = {}): ServerInventory => ({
  id: 'pve-01',
  name: 'pve-01',
  platform: 'proxmox',
  osName: 'Proxmox VE',
  osVersion: '9.1.2',
  containers: [],
  packages: [],
  waiting: null,
  ...over,
});
const only = (...servers: ServerInventory[]): Inventory => ({ servers, services: [] });

describe('packages of Proxmox’s own', () => {
  const pve = (version: string, vendor = 'proxmox.com') => [{ name: 'spiceterm', version, vendor }];

  it('matches the record by the package’s name, on every server that has the old version', () => {
    const [m, ...rest] = matchInventory(
      only(
        server({ packages: pve('3.4.2') }),
        server({ id: 'pve-02', name: 'pve-02', packages: pve('3.4.1') }),
        server({ id: 'pve-03', name: 'pve-03', packages: pve('3.4.3') }),
      ),
      lists([SPICETERM]),
    );
    expect(rest).toEqual([]);
    expect(m).toMatchObject({
      key: 'proxmox:spiceterm',
      name: 'spiceterm',
      severity: 'critical',
      fixed: '3.4.3',
    });
    expect(m?.targets.map((t) => [t.name, t.installed])).toEqual([
      ['pve-01', '3.4.2'],
      ['pve-02', '3.4.1'],
    ]);
    expect(m && isSerious(m)).toBe(true);
  });

  it('leaves a package of the same name by someone else alone', () => {
    expect(
      matchInventory(only(server({ packages: pve('3.4.2', 'example.com') })), lists([SPICETERM])),
    ).toEqual([]);
  });
});

describe('Debian’s packages', () => {
  const LIST = `[22 Dec 2026] DSA-6731-1 openssl - security update
\t{CVE-2026-1111 CVE-2026-2222}
\t[bookworm] - openssl 3.0.17-1~deb12u4
\t[trixie] - openssl 3.5.4-1~deb13u3
[01 Oct 2026] DSA-6600-1 openssl - security update
\t{CVE-2026-0999}
\t[trixie] - openssl 3.5.4-1~deb13u2
[01 Oct 2026] DSA-6599-1 linux - security update
\t{CVE-2026-0998}
\t[trixie] - linux 6.12.60-1
[01 Sep 2026] DSA-6500-1 zlib - security update
\t[trixie] - zlib <not-affected>
`;
  const debian = readDebianList(LIST, new Set(['trixie']));
  const openssl = (version: string) => [
    { name: 'libssl3t64', source: 'openssl', version, vendor: 'alioth-lists.debian.net' },
    { name: 'openssl', version, vendor: 'alioth-lists.debian.net' },
  ];

  it('compares by source package and says the version that fixes everything', () => {
    const [m] = matchInventory(
      only(server({ packages: openssl('3.5.4-1~deb13u1') })),
      lists([], { debian, scoreOf: (id) => (id === 'CVE-2026-1111' ? 7.5 : null) }),
    );
    expect(m).toMatchObject({ key: 'debian:openssl', severity: 'high', fixed: '3.5.4-1~deb13u3' });
    expect(m?.targets[0]?.packages).toEqual(['libssl3t64', 'openssl']);
    expect(m?.advisories.map((a) => a.id)).toEqual(['CVE-2026-1111', 'CVE-2026-2222', 'CVE-2026-0999']);
  });

  it('a fixed version matches nothing, and one without any score isn’t called serious', () => {
    expect(
      matchInventory(only(server({ packages: openssl('3.5.4-1~deb13u3') })), lists([], { debian })),
    ).toEqual([]);
    const [m] = matchInventory(only(server({ packages: openssl('3.5.4-1~deb13u2') })), lists([], { debian }));
    expect(m?.severity).toBe('unknown');
    expect(m && isSerious(m)).toBe(false);
  });

  it('keeps an older binary in view when another from the same source is fixed', () => {
    const packages = openssl('3.5.4-1~deb13u3').map((p) =>
      p.name === 'openssl' ? { ...p, version: '3.5.4-1~deb13u2' } : p,
    );
    const [m] = matchInventory(only(server({ packages })), lists([], { debian }));
    expect(m?.targets).toMatchObject([{ installed: '3.5.4-1~deb13u2', packages: ['openssl'] }]);
    expect(m?.advisories.map((a) => a.id).sort()).toEqual(['CVE-2026-1111', 'CVE-2026-2222']);
  });

  it('counts the newest kernel, and not the headers alone', () => {
    const kernel = (name: string, version: string) => ({
      name,
      source: 'linux',
      version,
      vendor: 'lists.debian.org',
    });
    const at = (...packages: ReturnType<typeof kernel>[]) =>
      matchInventory(
        only(server({ platform: 'standard', osName: 'Debian GNU/Linux', osVersion: '13.2', packages })),
        lists([], { debian }),
      );
    expect(
      at(kernel('linux-image-6.12.57-amd64', '6.12.57-1'), kernel('linux-image-6.12.60-amd64', '6.12.60-1')),
    ).toEqual([]);
    expect(at(kernel('linux-libc-dev', '6.12.57-1'))).toEqual([]);
    expect(
      at(kernel('linux-image-6.12.57-amd64', '6.12.57-1'), kernel('linux-headers-6.12.60', '6.12.60-1')),
    ).toHaveLength(1);
    expect(at(kernel('linux-image-6.12.57-amd64', '6.12.57-1'))).toHaveLength(1);
  });

  it('knows which Debian a server is', () => {
    expect(debianRelease(server())).toBe('trixie');
    expect(debianRelease(server({ osVersion: '8.4.1' }))).toBe('bookworm');
    expect(debianRelease(server({ platform: 'standard', osName: 'Debian GNU/Linux', osVersion: '13' }))).toBe(
      'trixie',
    );
    expect(debianRelease(server({ platform: 'standard', osName: 'Ubuntu', osVersion: '24.04' }))).toBeNull();
  });
});

describe('other systems', () => {
  it('lists the waiting security updates of a system without advisories Whombat can compare', () => {
    const ubuntu = server({
      id: 'web-01',
      name: 'web-01',
      platform: 'standard',
      osName: 'Ubuntu',
      osVersion: '24.04',
    });
    const [m] = matchInventory(
      only({ ...ubuntu, waiting: [{ name: 'openssl', to: '3.0.13-0ubuntu3.9' }] }),
      lists([]),
    );
    expect(m).toMatchObject({ key: 'updates:web-01', severity: 'unknown', exploited: false });
    expect(matchInventory(only({ ...ubuntu, waiting: [] }), lists([]))).toEqual([]);
  });
});

describe('services and containers', () => {
  const GRAFANA = record(
    'CVE-2026-3333',
    [
      {
        vendor: 'Grafana',
        product: 'Grafana OSS',
        versions: [{ version: '12.0.0', status: 'affected', lessThan: '12.4.14' }],
      },
    ],
    { score: 8.1 },
  );
  const container = (image: string, version?: string) => ({
    id: 'docker:grafana',
    name: 'grafana',
    image,
    ...(version ? { version } : {}),
  });

  it('compares a connected service by the version it says', () => {
    const [m] = matchInventory(
      { servers: [], services: [{ id: 'con_g', name: 'Grafana', catalogId: 'grafana', version: '12.4.1' }] },
      lists([GRAFANA], {
        exploited: readExploited({ vulnerabilities: [{ cveID: 'CVE-2026-3333' }] }) ?? new Set(),
      }),
    );
    expect(m).toMatchObject({ key: 'grafana', name: 'Grafana', exploited: true, fixed: '12.4.14' });
    expect(m?.targets).toEqual([
      { thing: 'connection:con_g', name: 'Grafana', how: 'service', installed: '12.4.1', fixed: '12.4.14' },
    ]);
  });

  it('counts a service and its own container once', () => {
    const [m] = matchInventory(
      {
        servers: [server({ containers: [container('docker.io/grafana/grafana:12.4.1')] })],
        services: [
          { id: 'con_g', name: 'Grafana', catalogId: 'grafana', version: '12.4.1', serverId: 'pve-01' },
        ],
      },
      lists([GRAFANA]),
    );
    expect(m?.targets.map((t) => t.how)).toEqual(['container']);
  });

  it('says nothing about a tag that is only a release line, or a private copy', () => {
    for (const image of [
      'grafana/grafana:12',
      'grafana/grafana:latest',
      'registry.example.com/team/dashboards:12.4.1',
    ])
      expect(matchInventory(only(server({ containers: [container(image)] })), lists([GRAFANA]))).toEqual([]);
    expect(
      matchInventory(
        only(server({ containers: [container('grafana/grafana:latest', '12.4.1')] })),
        lists([GRAFANA]),
      ),
    ).toHaveLength(1);
  });

  it('takes an app’s own version only when it is one', () => {
    const at = (image: string, version: string) =>
      matchInventory(only(server({ containers: [container(image, version)] })), lists([GRAFANA]));
    expect(at('grafana/grafana:12', '12')).toEqual([]);
    expect(at('grafana/grafana:12.4.1', '12')).toHaveLength(1);
  });

  it('keeps to records about Nextcloud’s server, not its apps', () => {
    const nextcloud = (title: string) =>
      record(
        'CVE-2026-4444',
        [
          {
            vendor: 'nextcloud',
            product: 'security-advisories',
            versions: [{ version: '< 32.0.4', status: 'affected' }],
          },
        ],
        { title },
      );
    const at = (r: object) =>
      matchInventory(
        {
          servers: [],
          services: [{ id: 'con_n', name: 'Nextcloud', catalogId: 'nextcloud', version: '32.0.1' }],
        },
        lists([r]),
      );
    expect(at(nextcloud('Nextcloud Server shows file names to guests'))).toHaveLength(1);
    expect(at(nextcloud('Nextcloud Deck shows cards to guests'))).toEqual([]);
  });
});

describe('reading a record', () => {
  it('drops a withdrawn one and what names nothing Whombat knows', () => {
    expect(readCveRecord({ cveMetadata: { cveId: 'CVE-2026-5555', state: 'REJECTED' } })).toMatchObject({
      rejected: true,
    });
    const other = readCveRecord(
      record('CVE-2026-5556', [{ vendor: 'Example', product: 'Shop plugin' }], { score: 9.8 }),
    );
    expect(other?.advisory).toBeNull();
    expect(other?.score).toMatchObject({ score: 9.8 });
    expect(readCveRecord({ nonsense: true })).toBeNull();
  });
});

it('keeps the booted Debian image in view until the fixed one actually runs', () => {
  const versions = ['6.12.57', '6.12.60'];
  const packages = versions.map((v) => ({
    name: `linux-image-${v}-amd64`,
    source: 'linux-signed-amd64',
    version: v + '-1',
  }));
  const debian = [
    {
      advisory: 'DSA-1234-1',
      release: 'trixie',
      source: 'linux',
      fixed: '6.12.60-1',
      date: '',
      cves: ['CVE-2026-1111'],
    },
  ];
  const check = (kernel: string) => matchInventory(only(server({ kernel, packages })), lists([], { debian }));
  const [m] = check('6.12.57-amd64');
  expect(m?.targets).toMatchObject([{ installed: '6.12.57-1', kernel: 'restart' }]);
  expect(m?.targets[0]?.canUpdate).toBeFalsy();
  expect(check('6.12.60-amd64')).toEqual([]);
});

it('prioritizes attacks and then network risks within a severity and preserves vendor-only severity', () => {
  const cves = ['CVE-2026-1111', 'CVE-2026-2222', 'CVE-2026-3333'];
  const distros = [
    {
      release: 'ubuntu:noble',
      vendor: 'ubuntu.com',
      source: 'curl',
      fixed: '8.5.0-2ubuntu10.9',
      pro: true,
      severity: 'high' as const,
      cves,
    },
  ];
  const ubuntu = server({
    platform: 'standard',
    osName: 'Ubuntu',
    osVersion: '24.04',
    packages: [{ name: 'libcurl4', version: '8.5.0-2ubuntu10.8', vendor: 'ubuntu.com', source: 'curl' }],
  });
  const [m] = matchInventory(
    only(ubuntu),
    lists([], {
      distros,
      exploited: new Set(['CVE-2026-3333']),
      scoreOf: (id) => (id.endsWith('2222') ? 8.9 : null),
      detailOf: (id) => (id.endsWith('1111') ? { text: 'Public impact', vector: 'CVSS:3.1/AV:N' } : null),
    }),
  );
  expect(m?.severity).toBe('high');
  expect(m?.advisories.map((a) => a.id)).toEqual([cves[2], cves[0], cves[1]]);
  expect(m?.targets[0]?.canUpdate).toBeFalsy();
});

it('keeps each UniFi device of one model distinct even without a controller version', () => {
  const known = record('CVE-2024-1111', [
    {
      vendor: 'Ubiquiti',
      product: 'UDM-Pro',
      versions: [{ version: '0', status: 'affected', lessThan: '5.2.0' }],
    },
  ]);
  const devices = ['5.1.1', '5.1.2', '5.2.0', ''].map((version, i) => ({
    name: 'Gateway ' + i,
    id: String(i),
    model: 'UDM-Pro',
    version,
  }));
  const [m] = matchInventory(
    {
      servers: [],
      services: [{ id: 'one', name: 'Network', version: '', catalogId: 'unifi_network', devices }],
    },
    lists([known]),
  );
  expect(m?.targets.map((t) => t.device)).toEqual(['0', '1']);
});
