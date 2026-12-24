/** The version orders of the three package managers. What can't be read is null, never “the same”. Pure. */
import { compareDeb } from '../versions';

const EVR = /^(?:(\d+):)?([^\s:-]+)(?:-([^\s:-]+))?$/;

/** RPM's order of one part of a version (`rpmvercmp`). */
function comparePart(a: string, b: string): number {
  const x = a.match(/\d+|[A-Za-z]+|[~^]/g) ?? [];
  const y = b.match(/\d+|[A-Za-z]+|[~^]/g) ?? [];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const p = x[i];
    const q = y[i];
    if (p === q) continue;
    // `~` sorts before the end, `^` after it but before anything else.
    if (p === '~' || q === '~') return p === '~' ? -1 : 1;
    if (p === undefined || q === undefined) return p === undefined ? -1 : 1;
    if (p === '^' || q === '^') return p === '^' ? -1 : 1;
    const m = /^\d/.test(p);
    if (m !== /^\d/.test(q)) return m ? 1 : -1;
    if (!m) return p < q ? -1 : 1;
    const d = BigInt(p) - BigInt(q);
    if (d) return d < 0n ? -1 : 1;
  }
  return 0;
}

export function compareRpm(a: string, b: string): number | null {
  const x = EVR.exec(a.trim());
  const y = EVR.exec(b.trim());
  if (!x || !y) return null;
  return (
    Math.sign(Number(x[1] ?? 0) - Number(y[1] ?? 0)) ||
    comparePart(x[2] as string, y[2] as string) ||
    comparePart(x[3] ?? '', y[3] ?? '')
  );
}

const APK =
  /^(\d+(?:\.\d+)*)([a-z]?)((?:_(?:alpha|beta|pre|rc|cvs|svn|git|hg|p)\d*)*)(?:~[0-9a-f]+)?(?:-r(\d+))?$/;
const SUFFIXES = ['alpha', 'beta', 'pre', 'rc', '', 'cvs', 'svn', 'git', 'hg', 'p'];

export function compareApk(a: string, b: string): number | null {
  const x = APK.exec(a.trim());
  const y = APK.exec(b.trim());
  if (!x || !y) return null;
  const nums = (m: RegExpExecArray) => (m[1] as string).split('.');
  const p = nums(x);
  const q = nums(y);
  for (let i = 0; i < Math.max(p.length, q.length); i++) {
    const s = p[i];
    const t = q[i];
    if (s === undefined || t === undefined) return s === undefined ? -1 : 1;
    // After the first, a number with a zero in front counts as decimals: 1.05 comes before 1.1.
    if (i > 0 && (s.startsWith('0') || t.startsWith('0'))) {
      if (s !== t) return s < t ? -1 : 1;
      continue;
    }
    const d = BigInt(s) - BigInt(t);
    if (d) return d < 0n ? -1 : 1;
  }
  if (x[2] !== y[2]) return (x[2] as string) < (y[2] as string) ? -1 : 1;
  const suffixes = (m: RegExpExecArray) => [...(m[3] as string).matchAll(/_([a-z]+)(\d*)/g)];
  const u = suffixes(x);
  const v = suffixes(y);
  for (let i = 0; i < Math.max(u.length, v.length); i++) {
    const d =
      SUFFIXES.indexOf(u[i]?.[1] ?? '') - SUFFIXES.indexOf(v[i]?.[1] ?? '') ||
      Number(u[i]?.[2] ?? 0) - Number(v[i]?.[2] ?? 0);
    if (d) return Math.sign(d);
  }
  return Math.sign(Number(x[4] ?? -1) - Number(y[4] ?? -1));
}

const DEB = /^(?:\d+:)?\d[A-Za-z0-9.+~:-]*$/;

/** The order of two package versions on a release (`a` against `b`), or null when one can't be read. */
export function compareDistro(release: string, a: string, b: string): number | null {
  if (release.startsWith('ubuntu:') || release.startsWith('debian:'))
    return DEB.test(a) && DEB.test(b) ? compareDeb(a, b) : null;
  if (release.startsWith('alpine:')) return compareApk(a, b);
  if (release.startsWith('rhel:')) return compareRpm(a, b);
  return null;
}
