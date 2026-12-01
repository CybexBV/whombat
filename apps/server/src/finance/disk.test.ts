import { describe, expect, it } from 'vitest';
import { deviceEncrypted, mountFor } from './disk';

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
});
