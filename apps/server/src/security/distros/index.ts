/**
 * The security advisories of Ubuntu, Alpine and Red Hat Enterprise Linux, from their own whole public lists: the same
 * request for everyone who runs that release, so nobody who serves one learns what is installed here.
 */
import type { Services } from '../../services';
import { readAlpine } from './alpine';
import { readRedhat } from './redhat';
import { DistroError, type DistroFix, type DistroRead } from './types';
import { readUbuntu } from './ubuntu';

export { type NeededFix, neededFixes } from './needed';
export { DistroError, type DistroFix, type DistroRead } from './types';
export { compareDistro } from './versions';

/** The Ubuntu releases Canonical still makes fixes for; the older ones only with Ubuntu Pro. */
const UBUNTU: Record<string, string> = {
  '16.04': 'xenial',
  '18.04': 'bionic',
  '20.04': 'focal',
  '22.04': 'jammy',
  '24.04': 'noble',
  '26.04': 'resolute',
  '26.10': 'stonking',
};
/** Alpine 3.21 stopped getting fixes on 1 November 2026: its list would only look complete. */
const ALPINE_OLDEST = 22;
const RHEL = new Set(['8', '9', '10']);

/** The release a system's advisories are listed under, or null when there is no list for it. */
export function distroRelease(osName: string, osVersion: string): string | null {
  const name = osName.trim().toLowerCase();
  const version = osVersion.trim();
  if (name === 'ubuntu') {
    const codename = UBUNTU[/^(\d+\.\d+)(?:\.\d+)?(?:\s+LTS)?$/i.exec(version)?.[1] ?? ''];
    return codename ? `ubuntu:${codename}` : null;
  }
  if (name === 'alpine linux' || name === 'alpine') {
    const minor = /^3\.(\d+)(?:\.\d+)?$/.exec(version)?.[1];
    return minor && Number(minor) >= ALPINE_OLDEST && Number(minor) <= 25 && String(Number(minor)) === minor
      ? `alpine:3.${minor}`
      : null;
  }
  if (name === 'red hat enterprise linux') {
    const major = /^(\d+)(?:\.\d+)?$/.exec(version)?.[1];
    return major && RHEL.has(major) ? `rhel:${major}` : null;
  }
  return null;
}

const READERS = { ubuntu: readUbuntu, alpine: readAlpine, rhel: readRedhat };

/**
 * Reads a release's list again. With what the last read gave, an unchanged list isn't sent again (the same object
 * comes back) and RHEL 10's only since then. Throws when it can't be read whole; `before` is never changed.
 */
export async function refreshDistro(
  services: Services,
  release: string,
  before: DistroRead | null = null,
  now: Date = new Date(),
): Promise<DistroRead> {
  const known = /^(?:(ubuntu):[a-z]+|(alpine):3\.\d+|(rhel):(?:8|9|10))$/.exec(release);
  const name = (known?.[1] ?? known?.[2] ?? known?.[3]) as keyof typeof READERS | undefined;
  if (!name) throw new DistroError(`no advisory list for ${release}`);
  return READERS[name](services, release, before?.release === release ? before : null, now);
}

/** Every fix in a release's list, read whole. */
export async function readDistro(services: Services, release: string): Promise<DistroFix[]> {
  return (await refreshDistro(services, release)).fixes;
}
