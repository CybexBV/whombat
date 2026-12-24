/**
 * Reading the public lists of security problems (docs/decisions/security-watch.md), pure: a CVE record as its maker
 * published it (cve.org's version 5 format), CISA's list of problems attackers already use, and Debian's own
 * advisories. What is kept of a CVE record is only what Whombat can compare or tell: which known software in which
 * versions, how bad, and the words. All of it is strangers' words: data for the screens and the turn, never
 * instructions.
 */
import type { SecurityAdvisoryFacts } from '@whombat/core';
import { keysOf } from './software';
import type { RecordVersion } from './versions';

/* CVE records --------------------------------------------------------------------------------------------------------- */

/** One piece of known software a record names, with the versions it calls affected. */
export interface AdvisorySoftware {
  key: string;
  versions: RecordVersion[];
  defaultStatus?: string;
}

/** A CVE record that names known software. */
export interface Advisory {
  id: string;
  title: string;
  text: string;
  score: number | null;
  vector?: string;
  /** CISA saw a public proof of concept, or it being used. */
  poc?: boolean;
  active?: boolean;
  published?: string;
  updated?: string;
  software: AdvisorySoftware[];
}

/** What is kept of every record, known software or not: how bad, and its title when it is bad. */
export interface AdvisoryScore {
  id: string;
  score: number;
  title?: string;
  text?: string;
  vector?: string;
}

export interface ReadRecord {
  id: string;
  /** Withdrawn by its maker: whatever was kept of it goes. */
  rejected: boolean;
  active?: boolean;
  score: AdvisoryScore | null;
  advisory: Advisory | null;
}

type J = Record<string, unknown>;
const obj = (v: unknown): J => (v && typeof v === 'object' && !Array.isArray(v) ? (v as J) : {});
const arr = (v: unknown): J[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** One line of at most `max` characters, control characters out. */
export function line(text: string | undefined, max: number): string {
  const one = (text ?? '').replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
}

const timestamp = (v: unknown): string | undefined => {
  const at = Date.parse(str(v) ?? '');
  return Number.isNaN(at) ? undefined : new Date(at).toISOString();
};

/** The CVSS score of a record: the newest version any container gives, the maker's first. */
function scoreOf(containers: readonly J[]): { score: number; vector?: string } | null {
  for (const key of ['cvssV4_0', 'cvssV3_1', 'cvssV3_0', 'cvssV2_0'])
    for (const c of containers)
      for (const m of arr(c.metrics)) {
        const cvss = obj(m[key]);
        const score = cvss.baseScore;
        if (typeof score === 'number' && score >= 0 && score <= 10) {
          const vector = str(cvss.vectorString);
          return { score, ...(vector ? { vector: vector.slice(0, 200) } : {}) };
        }
      }
  return null;
}

/** CISA's assessment of whether it is used: `poc`, `active`, or neither. */
function exploitationOf(containers: readonly J[]): 'poc' | 'active' | null {
  let poc = false;
  for (const c of containers)
    for (const m of arr(c.metrics)) {
      const other = obj(m.other);
      if (other.type !== 'ssvc') continue;
      for (const o of arr(obj(other.content).options)) {
        const v = str(o.Exploitation)?.toLowerCase();
        if (v === 'active') return v;
        if (v === 'poc') poc = true;
      }
    }
  return poc ? 'poc' : null;
}

/** The versions of an `affected` entry, only the parts Whombat compares, at most 60. */
function versionsOf(entry: J): RecordVersion[] {
  return arr(entry.versions)
    .slice(0, 60)
    .map((v) => {
      const out: RecordVersion = {};
      for (const k of ['version', 'status', 'lessThan', 'lessThanOrEqual'] as const) {
        const value = str(v[k]);
        if (value) out[k] = value.slice(0, 120);
      }
      const changes = arr(v.changes)
        .slice(0, 6)
        .flatMap((c) => {
          const at = str(c.at);
          const status = str(c.status);
          return at && status ? [{ at: at.slice(0, 120), status }] : [];
        });
      return changes.length ? { ...out, changes } : out;
    });
}

/** What Whombat keeps of one CVE record; null when it isn't one. */
export function readCveRecord(raw: unknown): ReadRecord | null {
  const r = obj(raw);
  const meta = obj(r.cveMetadata);
  const id = str(meta.cveId);
  if (!id || !/^CVE-\d{4}-\d{4,7}$/.test(id)) return null;
  if (meta.state === 'REJECTED') return { id, rejected: true, score: null, advisory: null };
  if (meta.state !== 'PUBLISHED') return null;
  const cna = obj(obj(r.containers).cna);
  const adp = arr(obj(r.containers).adp);
  const all = [cna, ...adp];
  const text = line(
    str(arr(cna.descriptions).find((d) => str(d.lang)?.toLowerCase().startsWith('en'))?.value) ??
      str(arr(cna.descriptions)[0]?.value),
    1200,
  );
  const title = line(str(cna.title) ?? text, 200);
  const scored = scoreOf(all);
  const software: AdvisorySoftware[] = [];
  for (const entry of arr(cna.affected).slice(0, 200)) {
    const keys = keysOf(
      {
        vendor: str(entry.vendor) ?? '',
        product: str(entry.product) ?? '',
        ...(str(entry.packageURL) ? { packageURL: str(entry.packageURL) as string } : {}),
      },
      `${title} ${text}`,
    );
    if (!keys.length) continue;
    const versions = versionsOf(entry);
    const defaultStatus = str(entry.defaultStatus);
    for (const key of keys) software.push({ key, versions, ...(defaultStatus ? { defaultStatus } : {}) });
  }
  const used = exploitationOf(all);
  const published = timestamp(meta.datePublished);
  const updated = timestamp(meta.dateUpdated);
  return {
    id,
    rejected: false,
    ...(used === 'active' ? { active: true } : {}),
    score: scored
      ? {
          id,
          score: scored.score,
          ...(scored.score >= 7 || used === 'active'
            ? {
                title: line(title, 160),
                text: line(text, 480),
                ...(scored.vector ? { vector: scored.vector } : {}),
              }
            : {}),
        }
      : null,
    advisory: software.length
      ? {
          id,
          title: title || id,
          text,
          score: scored?.score ?? null,
          ...(scored?.vector ? { vector: scored.vector } : {}),
          ...(used ? { poc: true } : {}),
          ...(used === 'active' ? { active: true } : {}),
          ...(published ? { published } : {}),
          ...(updated ? { updated } : {}),
          software,
        }
      : null,
  };
}

/** An advisory as a turn reads it. */
export function advisoryFacts(a: Advisory, exploited: boolean): SecurityAdvisoryFacts {
  return {
    id: a.id,
    title: a.title,
    text: a.text,
    score: a.score,
    ...(a.vector ? { vector: a.vector } : {}),
    exploited,
    ...(a.poc ? { poc: true } : {}),
    ...(a.published ? { published: a.published } : {}),
  };
}

/* CISA's list of problems attackers use ------------------------------------------------------------------------------- */

/** The ids on CISA's list; null when it isn't the list. */
export function readExploited(raw: unknown): Set<string> | null {
  const list = obj(raw).vulnerabilities;
  if (!Array.isArray(list) || !list.length) return null;
  return new Set(arr(list).flatMap((v) => (str(v.cveID) ? [str(v.cveID) as string] : [])));
}

/* Debian's advisories -------------------------------------------------------------------------------------------------- */

/** One package's fix in one release of Debian, from one advisory (`DSA-6723-1`, `DLA-4501-1`). */
export interface DebianFix {
  advisory: string;
  date: string;
  /** The source package. */
  source: string;
  /** The release's name: `trixie`. */
  release: string;
  fixed: string;
  cves: string[];
}

/**
 * Debian's advisories (the security tracker's `DSA/list` and `DLA/list`): an unindented head per advisory, its CVEs
 * between braces, and one line per release with the version that fixes it.
 *
 *     [22 Dec 2026] DSA-6729-1 mediawiki - security update
 *     	{CVE-2026-151259 CVE-2026-151261}
 *     	[trixie] - mediawiki 1:1.43.14+dfsg-1~deb13u1
 */
export function readDebianList(text: string, releases: ReadonlySet<string>): DebianFix[] {
  const out: DebianFix[] = [];
  let head: { advisory: string; date: string } | null = null;
  let cves: string[] = [];
  for (const row of text.split('\n')) {
    const h = /^\[(\d{2} [A-Z][a-z]{2} \d{4})\] (D[SL]A-\d+(?:-\d+)?) /.exec(row);
    if (h) {
      head = { advisory: h[2] as string, date: h[1] as string };
      cves = [];
      continue;
    }
    if (!head) continue;
    const c = /^\s+\{([^}]*)\}/.exec(row);
    if (c) {
      cves = (c[1] as string).split(/\s+/).filter((id) => /^CVE-\d{4}-\d+$/.test(id));
      continue;
    }
    const f = /^\s+\[([a-z]+)\] - (\S+) ([^\s<]\S*)/.exec(row);
    if (f && releases.has(f[1] as string))
      out.push({ ...head, release: f[1] as string, source: f[2] as string, fixed: f[3] as string, cves });
  }
  return out;
}
