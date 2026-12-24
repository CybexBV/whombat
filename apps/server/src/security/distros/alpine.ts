/** Alpine's own list (secdb): which version of a package fixed which problems, per release and repository. */
import type { Services } from '../../services';
import { getChanged } from './fetch';
import { DistroError, type DistroFix, type DistroRead } from './types';
import { compareApk } from './versions';

const REPOSITORIES = ['main', 'community'] as const;

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

export function alpineFixes(release: string, raw: unknown): DistroFix[] {
  const packages = obj(raw).packages;
  if (!Array.isArray(packages)) throw new DistroError('Alpine’s list has no packages');
  const out: DistroFix[] = [];
  for (const item of packages) {
    const pkg = obj(obj(item).pkg);
    if (typeof pkg.name !== 'string') continue;
    for (const [fixed, names] of Object.entries(obj(pkg.secfixes))) {
      // “0” lists the problems that were never in this package.
      if (fixed === '0' || compareApk(fixed, fixed) === null || !Array.isArray(names)) continue;
      // One entry can hold several names for the same problem: “CVE-2026-1234 GHSA-…”.
      const words = names.flatMap((n) => (typeof n === 'string' ? n.split(/\s+/) : [])).filter(Boolean);
      const cves = [...new Set(words.filter((w) => /^CVE-\d{4}-\d{4,}$/.test(w)))];
      const other = words.find((w) => /^[A-Z][A-Za-z0-9-]*\d/.test(w) && !w.startsWith('CVE-'));
      if (!cves.length && !other) continue;
      out.push({ release, source: pkg.name, fixed, cves, ...(cves.length ? {} : { advisory: other }) });
    }
  }
  return out;
}

export async function readAlpine(
  services: Services,
  release: string,
  before: DistroRead | null,
): Promise<DistroRead> {
  const urls = REPOSITORIES.map(
    (r) => `https://secdb.alpinelinux.org/v${release.slice(release.indexOf(':') + 1)}/${r}.json`,
  );
  const read = async (cursor: Record<string, string>) =>
    Promise.all(urls.map((url) => getChanged(services, url, cursor)));
  let got = await read(before?.cursor ?? {});
  if (got.every((g) => !g)) return before as DistroRead;
  // The kept fixes don't say which repository they came from: when one changed, both are read again.
  if (got.some((g) => !g)) got = await read({});
  const fixes: DistroFix[] = [];
  const cursor: Record<string, string> = {};
  for (const g of got) {
    if (!g) throw new DistroError('Alpine’s list did not come');
    fixes.push(...alpineFixes(release, JSON.parse(g.body.toString('utf8'))));
    Object.assign(cursor, g.cursor);
  }
  if (!fixes.length) throw new DistroError('Alpine’s list has no fixes');
  return { release, fixes, cursor };
}
