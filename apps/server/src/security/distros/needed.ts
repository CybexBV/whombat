/** Which of a server's packages still need which of its distribution's fixes. By rule; what can't be read is no match. Pure. */
import type { InstalledPackage } from '../match';
import type { DistroFix } from './types';
import { compareDistro } from './versions';

export interface NeededFix {
  fix: DistroFix;
  /** The packages that need it, and the oldest version among them (the source package's, unless `fix.binary`). */
  packages: InstalledPackage[];
  installed: string;
}

/** Built by this maker? A fix without one (Alpine's packages name nobody) takes any. */
function madeBy(vendor: string | undefined, fix: DistroFix): boolean {
  if (!fix.vendor) return true;
  if (!vendor) return false;
  if (fix.vendor !== 'ubuntu.com') return vendor === fix.vendor;
  return /(^|\.)(ubuntu|canonical)\.com$/i.test(vendor);
}

interface Candidate {
  pkg: InstalledPackage;
  version: string;
}

/** Ubuntu's kernel images are built twice; the signed one's source is called `linux-signed…`. */
const ubuntuSource = (p: InstalledPackage) => (p.source ?? p.name).replace(/^linux-signed(?=-|$)/, 'linux');

/** The packages by the name a fix uses, with old kernels that stay beside the newest left out. */
function candidates(release: string, packages: readonly InstalledPackage[]): Map<string, Candidate[]> {
  const out = new Map<string, Candidate[]>();
  const add = (key: string, c: Candidate) => {
    const had = out.get(key);
    if (had) had.push(c);
    else out.set(key, [c]);
  };
  const newest = new Map<string, { key: string; found: Candidate }>();
  const keepNewest = (kind: string, key: string, found: Candidate) => {
    const had = newest.get(kind);
    if (!had || (compareDistro(release, found.version, had.found.version) ?? 0) > 0)
      newest.set(kind, { key, found });
  };
  const debian = release.startsWith('debian:');
  const ubuntu = release.startsWith('ubuntu:');
  for (const pkg of packages) {
    const own = { pkg, version: pkg.version };
    const built = { pkg, version: pkg.sourceVersion || pkg.version };
    if (debian && pkg.vendor === 'proxmox.com') continue;
    const source =
      debian && /^linux-signed-/.test(pkg.source ?? '')
        ? 'linux'
        : ubuntu
          ? ubuntuSource(pkg)
          : (pkg.source ?? pkg.name);
    // The caller supplies the running image when known. Otherwise only the newest installed image counts.
    if ((ubuntu || debian) && /^linux-image-(?:unsigned-)?\d/.test(pkg.name))
      keepNewest('linux', `kernel ${source}`, built);
    if (release.startsWith('rhel:') && /^kernel(-|$)/.test(pkg.name)) {
      keepNewest(pkg.name, `binary ${pkg.name}`, own);
      continue;
    }
    add(`binary ${pkg.name}`, own);
    add(`source ${source}`, built);
  }
  for (const { key, found } of newest.values()) add(key, found);
  return out;
}

function behind(fix: DistroFix, c: Candidate): boolean {
  if (!madeBy(c.pkg.vendor, fix)) return false;
  // A module's packages and the ordinary ones of the same name are separate lines, each with its own fixes.
  if (c.version.includes('.module+') !== (fix.module !== undefined)) return false;
  if (fix.module) {
    const upstream = c.version.replace(/^\d+:/, '');
    if (!upstream.startsWith(fix.module) || !/^[.-]/.test(upstream.slice(fix.module.length))) return false;
  }
  return (compareDistro(fix.release, c.version, fix.fixed) ?? 0) < 0;
}

export function neededFixes(
  release: string,
  packages: readonly InstalledPackage[],
  fixes: readonly DistroFix[],
): NeededFix[] {
  const have = candidates(release, packages);
  return fixes.flatMap((fix) => {
    if (fix.release !== release) return [];
    const kind = fix.kernel ? 'kernel' : fix.binary ? 'binary' : 'source';
    const found = have.get(`${kind} ${fix.source}`)?.filter((c) => behind(fix, c));
    if (!found?.length) return [];
    const oldest = found.reduce((a, b) => ((compareDistro(release, b.version, a.version) ?? 0) < 0 ? b : a));
    return [{ fix, packages: found.map((c) => c.pkg), installed: oldest.version }];
  });
}
