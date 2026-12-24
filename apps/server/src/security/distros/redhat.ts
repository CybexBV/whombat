/**
 * Red Hat's own lists. RHEL 8 and 9: the OVAL file with every advisory for the release. RHEL 10 has no OVAL (Red Hat
 * makes none for releases after 9): its list of all advisories by date (`csaf.json`, the short form of its CSAF
 * files), of which only the packages built for RHEL 10 itself are kept. That list is about 80 MB from the start, so
 * after the first read only the last weeks are asked for, and all of it again once a month for what was corrected.
 */
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { headerOf } from '../../lib/open-data';
import type { Services } from '../../services';
import { breathe, getChanged, getList } from './fetch';
import { cvesOf, eachDefinition, severityOf } from './oval';
import { DistroError, type DistroFix, type DistroRead } from './types';

const VENDOR = 'Red Hat, Inc.';
const ovalUrl = (major: string) =>
  `https://security.access.redhat.com/data/oval/v2/RHEL${major}/rhel-${major}.oval.xml.bz2`;
const LIST_URL = 'https://access.redhat.com/hydra/rest/securitydata/csaf.json';
/** Just before RHEL 10 came out. */
const RHEL10_START = '2025-05-01';
const PAGE = 1000;
const PAGES_MAX = 100;
const PAGE_BYTES_MAX = 64 * 1024 * 1024;
const DAY = 86_400_000;
const OVERLAP_DAYS = 14;
const FULL_DAYS = 30;

const KERNEL_IMAGE = /^kernel(?:-rt)?(?:-64k|-zfcpdump)?(?:-debug)?-core$/;

/** Of a kernel's sixty packages only the kernel itself; no debugging files. */
function relevant<T extends { name: string }>(packages: T[]): T[] {
  const images = packages.filter((p) => KERNEL_IMAGE.test(p.name));
  return images.length ? images : packages.filter((p) => !/-debug(?:info|source)$|-debuginfo-/.test(p.name));
}

/** How the versions of a module's stream start: `22` for nodejs:22, empty for a stream that isn't a version. */
function seriesOf(stream: string, fixed: string): string | null {
  if (!/^\d+(\.\d+)*$/.test(stream)) return '';
  const upstream = fixed.replace(/^\d+:/, '');
  // Another package of the module, with versions of its own: which stream it is in can't be told.
  return upstream === stream || (/^[.-]/.test(upstream.slice(stream.length)) && upstream.startsWith(stream))
    ? stream
    : null;
}

/** The fixes in one advisory of the OVAL file. */
export function redhatOvalFixes(release: string, xml: string): DistroFix[] {
  if (!/\bclass="patch"/.test(xml)) return [];
  const advisory = /<title>(RH[SBE]A-\d{4}:\d+)/.exec(xml)?.[1];
  const cves = cvesOf(xml);
  if (!advisory || !cves.length) return [];
  const severity = severityOf(/<severity>([^<]*)/.exec(xml)?.[1]);
  const found: { name: string; fixed: string; stream: string | null }[] = [];
  let stream: string | null = null;
  for (const m of xml.matchAll(
    /comment="(?:Module [^\s:"]+:(\S+) is enabled|([^\s"]+) is earlier than ([^\s"]+))"/g,
  )) {
    if (m[1]) stream = m[1];
    else found.push({ name: m[2] as string, fixed: (m[3] as string).replace(/^0:/, ''), stream });
  }
  return relevant(found).flatMap((p) => {
    let module: string | undefined;
    if (p.fixed.includes('.module+')) {
      const series = p.stream === null ? null : seriesOf(p.stream, p.fixed);
      if (series === null) return [];
      module = series;
    }
    return [
      {
        release,
        source: p.name,
        fixed: p.fixed,
        cves,
        binary: true,
        ...severity,
        vendor: VENDOR,
        advisory,
        ...(module === undefined ? {} : { module }),
      },
    ];
  });
}

/** The fixes for RHEL `major` in one entry of the list by date. */
export function redhatListFixes(release: string, raw: unknown): DistroFix[] {
  const entry = (raw ?? {}) as Record<string, unknown>;
  const advisory = entry.RHSA;
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
  const cves = [...new Set(strings(entry.CVEs).filter((id) => /^CVE-\d{4}-\d{4,}$/.test(id)))];
  if (typeof advisory !== 'string' || !/^RH[SBE]A-\d{4}:\d+$/.test(advisory) || !cves.length) return [];
  const nevras = strings(entry.released_packages);
  // Other products of Red Hat build for RHEL too, under tags of their own (`el10cp`, OpenShift's `rhaos4.21`), and
  // bring packages that share a name with RHEL's. An advisory with any of those isn't RHEL's.
  if (nevras.some((p) => /\.el\d+[a-z]|\.rhaos\d|\.assembly\./.test(p))) return [];
  const own = new RegExp(`\\.el${release.slice(release.indexOf(':') + 1)}(?:_\\d+)?(?:\\.|$)`);
  const packages = new Map<string, { name: string; fixed: string }>();
  for (const nevra of nevras) {
    const m = /^(\S+)-(\d+):([^\s:-]+-[^\s:-]+)\.([a-z0-9_]+)$/.exec(nevra);
    if (!m || m[4] === 'src' || !own.test(m[3] as string)) continue;
    const fixed = m[2] === '0' ? (m[3] as string) : `${m[2]}:${m[3]}`;
    packages.set(`${m[1]} ${fixed}`, { name: m[1] as string, fixed });
  }
  const severity = severityOf(typeof entry.severity === 'string' ? entry.severity : undefined);
  return relevant([...packages.values()]).map((p) => ({
    release,
    source: p.name,
    fixed: p.fixed,
    cves,
    binary: true,
    ...severity,
    vendor: VENDOR,
    advisory,
  }));
}

const unpack = promisify(gunzip);
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

async function readByDate(
  services: Services,
  release: string,
  before: DistroRead | null,
  now: Date,
): Promise<DistroRead> {
  const { full, upTo } = before?.cursor ?? {};
  const whole = !before || !full || !upTo || now.getTime() - Date.parse(full) > FULL_DAYS * DAY;
  const after = whole ? RHEL10_START : dayOf(Date.parse(upTo) - OVERLAP_DAYS * DAY);
  const read = new Map<string, DistroFix[]>();
  let newest = whole ? '' : upTo;
  for (let page = 1; ; page++) {
    if (page > PAGES_MAX) throw new DistroError('Red Hat’s list does not end');
    const res = await getList(services, `${LIST_URL}?after=${after}&per_page=${PAGE}&page=${page}`, {
      'accept-encoding': 'gzip',
    });
    if (!res) throw new DistroError('Red Hat’s list did not come');
    const body =
      headerOf(res, 'content-encoding') === 'gzip'
        ? await unpack(res.body, { maxOutputLength: PAGE_BYTES_MAX })
        : res.body;
    const entries: unknown = JSON.parse(body.toString('utf8'));
    if (!Array.isArray(entries)) throw new DistroError('Red Hat’s list can’t be read');
    for (const e of entries as Record<string, unknown>[]) {
      if (typeof e?.RHSA !== 'string') continue;
      read.set(e.RHSA, redhatListFixes(release, e));
      if (typeof e.released_on === 'string' && e.released_on > newest) newest = e.released_on;
    }
    // Newest first, so one that comes out meanwhile only repeats the end of a page on the next.
    if (entries.length < PAGE) break;
    await breathe();
  }
  const kept = whole ? [] : (before?.fixes.filter((f) => !read.has(f.advisory ?? '')) ?? []);
  const fixes = [...kept, ...[...read.values()].flat()];
  if (!fixes.length || Number.isNaN(Date.parse(newest))) throw new DistroError('Red Hat’s list has no fixes');
  return { release, fixes, cursor: { full: whole ? now.toISOString() : (full as string), upTo: newest } };
}

export async function readRedhat(
  services: Services,
  release: string,
  before: DistroRead | null,
  now: Date,
): Promise<DistroRead> {
  const major = release.slice(release.indexOf(':') + 1);
  if (Number(major) >= 10) return readByDate(services, release, before, now);
  const url = ovalUrl(major);
  const got = await getChanged(services, url, before?.cursor ?? {}, 'last-modified');
  if (!got) return before as DistroRead;
  const fixes: DistroFix[] = [];
  await eachDefinition(got.body, (xml) => fixes.push(...redhatOvalFixes(release, xml)));
  if (!fixes.length) throw new DistroError('Red Hat’s list has no fixes');
  return { release, fixes, cursor: got.cursor };
}
