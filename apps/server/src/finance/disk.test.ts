import { describe, expect, it } from 'vitest';
import { deviceEncrypted, type MountFacts, mountEncrypted, mountFor } from './disk';

const MOUNTINFO = [
  '22 1 259:2 / / rw,relatime shared:1 - ext4 /dev/nvme0n1p2 rw',
  '30 22 254:1 / /var/lib rw,relatime shared:5 - ext4 /dev/mapper/vg-data rw',
  '31 22 0:40 / /var/lib/with\\040space rw shared:6 - btrfs /dev/sdb rw',
  '32 22 0:25 / /proc rw - proc proc rw',
].join('\n');

/** A fake `/sys`: files by path, folders by path. */
function sys(files: Record<string, string>, dirs: Record<string, string[]>) {
  return {
    read: async (path: string) => files[path] ?? null,
    list: async (path: string) => dirs[path] ?? [],
  };
}

describe('the disk under the archive', () => {
  it('finds the mount that holds a folder', () => {
    expect(mountFor(MOUNTINFO, '/var/lib/whombat/finance')).toMatchObject({
      device: '254:1',
      mountPoint: '/var/lib',
    });
    expect(mountFor(MOUNTINFO, '/home/someone')).toMatchObject({ device: '259:2', mountPoint: '/' });
    expect(mountFor(MOUNTINFO, '/var/lib/with space/x')).toMatchObject({ device: '0:40', fsType: 'btrfs' });
    expect(mountFor(MOUNTINFO, '/var/library')).toMatchObject({ mountPoint: '/' });
  });

  it('says encrypted for dm-crypt, also underneath LVM', async () => {
    const s = sys(
      {
        '/sys/dev/block/254:1/dm/uuid': 'LVM-abc\n',
        '/sys/class/block/dm-0/dm/uuid': 'CRYPT-LUKS2-abc-root\n',
      },
      { '/sys/dev/block/254:1/slaves': ['dm-0'], '/sys/class/block/dm-0/slaves': ['nvme0n1p3'] },
    );
    expect(await deviceEncrypted('254:1', s.read, s.list)).toBe(true);
  });

  it('says not encrypted for a plain partition, and can’t tell without one device', async () => {
    const s = sys({ '/sys/dev/block/259:2/dev': '259:2\n' }, {});
    expect(await deviceEncrypted('259:2', s.read, s.list)).toBe(false);
    expect(await deviceEncrypted('0:40', s.read, s.list)).toBeNull();
    expect(await deviceEncrypted('8:1', s.read, s.list)).toBeNull();
  });

  it('says not encrypted for a volume on a LUKS device and a plain one', async () => {
    const s = sys(
      {
        '/sys/dev/block/254:2/dm/uuid': 'LVM-abc\n',
        '/sys/class/block/dm-0/dm/uuid': 'CRYPT-LUKS2-abc-root\n',
        '/sys/class/block/sdb1/dev': '8:17\n',
      },
      { '/sys/dev/block/254:2/slaves': ['dm-0', 'sdb1'], '/sys/class/block/dm-0/slaves': ['sda2'] },
    );
    expect(await deviceEncrypted('254:2', s.read, s.list)).toBe(false);
  });
});

/** A btrfs `/persist` mounted from `source`, as the server's mountinfo shows it. */
function persist(source: string): MountFacts {
  const mount = mountFor(
    `40 22 0:32 / /persist rw,relatime shared:9 - btrfs ${source} rw,compress=zstd`,
    '/persist/x',
  );
  if (!mount) throw new Error('no mount');
  return mount;
}

/**
 * `/sys` for a btrfs volume on device-mapper devices `dm-0`, `dm-1`, … (`254:n`), each LUKS unless named plain, and the
 * kernel's member list beside it (`devinfo/<n + 1>`). An absent member has no block device: the kernel lists it only in
 * `devinfo/`, as missing.
 */
function volume(
  members: number,
  { plain = [] as number[], unlisted = [] as number[], absent = [] as number[] } = {},
) {
  const files: Record<string, string> = {};
  const names: string[] = [];
  const ids: string[] = [];
  for (let n = 0; n < members; n++) {
    ids.push(String(n + 1));
    files[`/sys/fs/btrfs/f00d/devinfo/${n + 1}/missing`] = absent.includes(n) ? '1\n' : '0\n';
    if (absent.includes(n)) continue;
    names.push(`dm-${n}`);
    files[`/sys/class/block/dm-${n}/dm/name`] = n === 0 ? 'whombat-persist\n' : `extra-${n}\n`;
    if (!unlisted.includes(n)) files[`/sys/class/block/dm-${n}/dev`] = `254:${n}\n`;
    files[`/sys/dev/block/254:${n}/dev`] = `254:${n}\n`;
    if (!plain.includes(n)) files[`/sys/dev/block/254:${n}/dm/uuid`] = `CRYPT-LUKS2-${n}\n`;
  }
  const dirs = {
    '/sys/class/block': ['nvme0n1', 'nvme0n1p3', ...names],
    '/sys/fs/btrfs': ['features', 'f00d'],
    '/sys/fs/btrfs/f00d/devices': names,
    '/sys/fs/btrfs/f00d/devinfo': ids,
  };
  return sys(files, dirs);
}

describe('the devices under a btrfs volume', () => {
  it('finds a btrfs /persist on LUKS through /sys, without the box’s /dev', async () => {
    const s = volume(1);
    expect(await mountEncrypted(persist('/dev/mapper/whombat-persist'), s.read, s.list)).toBe(true);
    const plain = sys(
      {
        '/sys/class/block/vda3/dev': '253:3\n',
        '/sys/dev/block/253:3/dev': '253:3\n',
        '/sys/fs/btrfs/v1/devinfo/1/missing': '0\n',
      },
      { '/sys/fs/btrfs': ['v1'], '/sys/fs/btrfs/v1/devices': ['vda3'], '/sys/fs/btrfs/v1/devinfo': ['1'] },
    );
    expect(await mountEncrypted(persist('/dev/vda3'), plain.read, plain.list)).toBe(false);
  });

  it('weighs every device of a volume that spans several', async () => {
    const source = persist('/dev/mapper/whombat-persist');
    const both = volume(2);
    expect(await mountEncrypted(source, both.read, both.list)).toBe(true);
    const mixed = volume(2, { plain: [1] });
    expect(await mountEncrypted(source, mixed.read, mixed.list)).toBe(false);
  });

  it('can’t tell when not every device can be found', async () => {
    const source = persist('/dev/mapper/whombat-persist');
    const missing = volume(2, { unlisted: [1] });
    expect(await mountEncrypted(source, missing.read, missing.list)).toBeNull();
    // A degraded mirror: its encrypted member is there, the other (plain, for all the box knows) is missing.
    const degraded = volume(2, { absent: [1], plain: [1] });
    expect(await mountEncrypted(source, degraded.read, degraded.list)).toBeNull();
    // A kernel that doesn't list the members can't vouch for them.
    const unlistedMembers = volume(1);
    const bare = sys({}, {});
    expect(
      await mountEncrypted(source, unlistedMembers.read, (path) =>
        path.endsWith('/devinfo') ? bare.list(path) : unlistedMembers.list(path),
      ),
    ).toBeNull();
    const noVolumes = sys(
      { '/sys/class/block/dm-0/dm/name': 'whombat-persist\n', '/sys/class/block/dm-0/dev': '254:0\n' },
      {
        '/sys/class/block': ['dm-0'],
      },
    );
    expect(await mountEncrypted(source, noVolumes.read, noVolumes.list)).toBeNull();
    const unknownSource = volume(1);
    expect(
      await mountEncrypted(persist('/dev/disk/by-label/persist'), unknownSource.read, unknownSource.list),
    ).toBeNull();
  });
});
