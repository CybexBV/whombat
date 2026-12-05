import { describe, expect, it } from 'vitest';
import { hostOsMark, osMark } from './host-marks.js';

describe('osMark', () => {
  it.each([
    // Pairs where one name contains another, so the more specific one must win.
    ['Debian GNU/Linux 13 (trixie)', 'debian'],
    ['Raspbian GNU/Linux 12 (bookworm)', 'raspberrypi'],
    ['Ubuntu 24.04.1 LTS', 'ubuntu'],
    ['Kubuntu 24.04 LTS', 'kubuntu'],
    ['Fedora Linux 41 (Server Edition)', 'fedora'],
    ['Fedora Linux Asahi Remix 40', 'asahilinux'],
    ['openSUSE Tumbleweed', 'opensuse'],
    ['SUSE Linux Enterprise Server 15 SP5', 'suse'],
    ['Amazon Linux 2023', 'linux'],
    ['Mac OS X 10.15', 'mac'],
    ['Windows Server 2022', 'pc'],
    [null, null],
  ])('%s → %s', (os, mark) => {
    expect(osMark(os)).toBe(mark);
  });
});

describe('hostOsMark', () => {
  it('knows Proxmox and Unraid by their platform, not their os-release', () => {
    expect(hostOsMark({ platform: 'proxmox', os: 'Debian GNU/Linux 12 (bookworm)' })).toBe('proxmox');
    expect(hostOsMark({ platform: 'unraid', os: 'Slackware 15.0' })).toBe('unraid');
    expect(hostOsMark({ platform: 'macos', os: null })).toBe('mac');
    expect(hostOsMark({ platform: 'windows', os: null })).toBe('pc');
  });

  it('shows any other server’s operating system', () => {
    expect(hostOsMark({ platform: 'standard', os: 'Debian GNU/Linux 13 (trixie)' })).toBe('debian');
    expect(hostOsMark({ platform: 'incus', os: 'Ubuntu 24.04.1 LTS' })).toBe('ubuntu');
  });

  it('falls back to the platform’s mark, then to none', () => {
    expect(hostOsMark({ platform: 'incus', os: null })).toBe('linuxcontainers');
    expect(hostOsMark({ platform: 'libvirt', os: null })).toBe('qemu');
    expect(hostOsMark({ platform: 'standard', os: null })).toBeNull();
  });
});
