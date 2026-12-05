import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { type CatalogEntry, catalogEntry, SERVERS_TOOLS, sensitiveReason } from './connections-catalog.js';
import { HostLibvirtDetail, LIBVIRT_NAME_PATTERN } from './hosts-platforms.js';
import { HostServerDetail } from './hosts-settings.js';

const T = '2026-10-17T09:00:00.000Z';
const GiB = 1024 ** 3;

const info = (id: string, platform: string) => ({
  id,
  group: 'Lab',
  status: 'ok',
  roles: [],
  os: { name: 'Debian GNU/Linux', version: '13', kernel: '6.12.48' },
  cpu: null,
  memory: null,
  uptimeS: 3600,
  lastBoot: null,
  address: '10.100.0.50',
  location: null,
  agent: { version: '0.10.0', lastSyncSAgo: 4 },
  platform,
  remoteControl: { console: true, power: true, manage: true },
});

const page = (server: Record<string, unknown>, extra: Record<string, unknown>) => ({
  asOf: T,
  server,
  live: null,
  banner: null,
  sensors: [],
  disks: [],
  virtualization: null,
  hints: [],
  ...extra,
});

/** A Debian host with libvirt (kvm-lab): a dir pool, the NAT network, UEFI and a TPM (IU-13). */
const LIBVIRT = {
  version: '12.2.0',
  qemu: '10.1.0',
  pools: [
    {
      name: 'default',
      type: 'dir',
      active: true,
      autostart: true,
      path: '/var/lib/libvirt/images',
      usedBytes: 64 * GiB,
      totalBytes: 900 * GiB,
      availBytes: 836 * GiB,
      volumes: 4,
    },
    {
      name: 'isos',
      type: 'dir',
      active: false,
      autostart: false,
      path: '/srv/isos',
      usedBytes: 0,
      totalBytes: 0,
      availBytes: 0,
      volumes: 0,
    },
  ],
  networks: [
    {
      name: 'default',
      active: true,
      autostart: true,
      bridge: 'virbr0',
      forward: 'nat',
      ipv4: '192.168.122.1/24',
      dhcp: true,
      usedBy: 3,
    },
  ],
  folders: null,
  firmware: { uefi: true, secureBoot: true, tpm: true },
  backupsDir: '/var/lib/libvirt/images/.whombat-backups',
};

/** BlackBox's VM Manager: no pools, the domains and ISO folders of /boot/config/domain.cfg. */
const UNRAID_LIBVIRT = {
  version: '11.6.0',
  qemu: '9.2.0',
  pools: [],
  networks: [],
  folders: { domains: '/mnt/user/domains', isos: '/mnt/user/isos' },
  firmware: { uefi: true, secureBoot: false, tpm: true },
  backupsDir: '/mnt/user/domains/.whombat-backups',
};

const servers = (): CatalogEntry => {
  const e = catalogEntry('whombat_servers');
  if (!e) throw new Error('no Servers entry');
  return e;
};
const tool = (name: string) => SERVERS_TOOLS.find((t) => t.name === name);
const schema = (name: string) => z.fromJSONSchema(tool(name)?.inputSchema as never);

describe('QEMU/KVM through libvirt (CT-369, CT-370, 0.84.0)', () => {
  it('parses a libvirt host’s page with its pools, networks and firmware', () => {
    const detail = HostServerDetail.parse(page(info('kvm-lab', 'libvirt'), { libvirt: LIBVIRT }));
    expect(detail.server.platform).toBe('libvirt');
    expect(detail.libvirt?.pools.map((p) => [p.name, p.active])).toEqual([
      ['default', true],
      ['isos', false],
    ]);
    expect(detail.libvirt?.networks[0]?.forward).toBe('nat');
    expect(detail.libvirt?.firmware).toEqual({ uefi: true, secureBoot: true, tpm: true });
    expect(detail.libvirt?.folders).toBeNull();
    expect(HostServerDetail.parse(page(info('pve-02', 'proxmox'), {})).libvirt).toBeUndefined();
    expect(HostLibvirtDetail.safeParse({ ...LIBVIRT, firmware: { uefi: true } }).success).toBe(false);
  });

  it('parses unRAID’s VM Manager: folders and no pools, next to the unRAID detail', () => {
    const detail = HostServerDetail.parse(page(info('blackbox', 'unraid'), { libvirt: UNRAID_LIBVIRT }));
    expect(detail.libvirt?.pools).toEqual([]);
    expect(detail.libvirt?.folders).toEqual({ domains: '/mnt/user/domains', isos: '/mnt/user/isos' });
  });

  it('names a libvirt domain as libvirt allows', () => {
    expect(LIBVIRT_NAME_PATTERN.test('win11.lab_2')).toBe(true);
    expect(LIBVIRT_NAME_PATTERN.test('.hidden')).toBe(false);
  });
});

describe('the Servers tools on QEMU/KVM (CT-371, 0.84.0)', () => {
  it('adds libvirt_overview, which only reads and takes nothing else', () => {
    const overview = tool('libvirt_overview');
    expect(overview?.access).toBe('read');
    expect(schema('libvirt_overview').safeParse({ server: 'kvm-lab' }).success).toBe(true);
    expect(schema('libvirt_overview').safeParse({ server: 'kvm-lab', extra: 1 }).success).toBe(false);
  });

  it('takes a QEMU/KVM call as a model would make it', () => {
    const S = { server: 'kvm-lab' };
    const G = { server: 'kvm-lab', guest: 'libvirt:win11' };
    const calls: [string, Record<string, unknown>][] = [
      [
        'guest_create',
        {
          ...S,
          kind: 'vm',
          name: 'win11',
          os_variant: 'win11',
          iso: '/srv/isos/Win11.iso',
          storage: 'default',
          disk_gb: 64,
          cores: 4,
          memory_mb: 8192,
          network: 'default',
          start: true,
        },
      ],
      [
        'guest_create',
        { server: 'blackbox', kind: 'vm', name: 'deb', storage: 'folder:domains', bridge: 'br0' },
      ],
      ['guest_config_set', { ...G, digest: 'd', set: { cdrom0: 'source=empty' } }],
      ['guest_clone', { ...G, name: 'win11-copy', storage: 'default' }],
      ['guest_rename', { ...G, name: 'win11.lab' }],
      ['guest_delete', { ...G, purge: false }],
      ['guest_disk', { ...G, action: 'resize', disk: 'disk0', size: '+20G' }],
      ['guest_backup', { ...G, action: 'create', compress: true }],
      ['guest_backup', { ...G, action: 'restore', backup: '20261017-090000', name: 'win11-restored' }],
      ['storage_contents', { ...S, storage: 'folder:isos', content: 'iso' }],
      [
        'storage_content',
        {
          ...S,
          action: 'download',
          storage: 'default',
          content: 'iso',
          url: 'https://example.org/debian-13.iso',
          filename: 'debian-13.iso',
        },
      ],
      ['storage_volume', { ...S, action: 'create', pool: 'default', volume: 'data.qcow2', size: '20G' }],
      ['network_leases', { ...S, network: 'default' }],
      ['guest_log', { ...G, lines: 100 }],
      ['server_choices', S],
    ];
    for (const [name, args] of calls) expect(schema(name).safeParse(args).success, name).toBe(true);
    expect(schema('guest_rename').safeParse({ ...G, name: 'a b' }).success).toBe(false);
    // What asks on Incus asks on QEMU/KVM too; libvirt_overview only reads.
    expect(
      sensitiveReason(servers(), 'storage_volume', { ...S, action: 'delete', pool: 'default', volume: 'x' }),
    ).not.toBeNull();
    expect(
      sensitiveReason(servers(), 'guest_backup', { ...G, action: 'restore', backup: 'b' }),
    ).not.toBeNull();
    expect(sensitiveReason(servers(), 'libvirt_overview', S)).toBeNull();
  });
});
