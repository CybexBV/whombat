/**
 * Comparing versions with what security advisories say (docs/decisions/security-watch.md). Two orders: Debian's own
 * (`compareDeb`, dpkg's algorithm) for packages, and a loose one (`compareLoose`) for what services and images call
 * their versions. And the ways CVE records write which versions a problem is in (`affectedIn`): ranges with
 * `lessThan`, GitHub's “>= 2.0.0, < 2.3.1” in one string, single versions. Anything that can't be read says so
 * (`null`), never “safe”. Pure.
 */

/* Debian's order ---------------------------------------------------------------------------------------------------- */

/** dpkg's weight of one character: `~` before the end, the end before letters, letters before the rest. */
function weight(c: string | undefined): number {
  if (c === undefined || (c >= '0' && c <= '9')) return 0;
  if (c === '~') return -1;
  if (/[A-Za-z]/.test(c)) return c.charCodeAt(0);
  return c.charCodeAt(0) + 256;
}

const isDigit = (c: string | undefined) => c !== undefined && c >= '0' && c <= '9';

function comparePart(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    while ((i < a.length && !isDigit(a[i])) || (j < b.length && !isDigit(b[j]))) {
      const d = weight(a[i]) - weight(b[j]);
      if (d) return Math.sign(d);
      if (i < a.length && !isDigit(a[i])) i++;
      if (j < b.length && !isDigit(b[j])) j++;
    }
    let x = '';
    let y = '';
    while (isDigit(a[i])) x += a[i++];
    while (isDigit(b[j])) y += b[j++];
    x = x.replace(/^0+/, '');
    y = y.replace(/^0+/, '');
    if (x.length !== y.length) return Math.sign(x.length - y.length);
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function splitDeb(v: string): { epoch: number; upstream: string; revision: string } {
  const text = v.trim();
  const colon = text.indexOf(':');
  const epoch = colon > 0 && /^\d+$/.test(text.slice(0, colon)) ? Number(text.slice(0, colon)) : 0;
  const rest = colon > 0 && /^\d+$/.test(text.slice(0, colon)) ? text.slice(colon + 1) : text;
  const dash = rest.lastIndexOf('-');
  return dash < 0
    ? { epoch, upstream: rest, revision: '' }
    : { epoch, upstream: rest.slice(0, dash), revision: rest.slice(dash + 1) };
}

/** Debian's order of two package versions: `1:2.0-1~deb13u1`. */
export function compareDeb(a: string, b: string): number {
  const x = splitDeb(a);
  const y = splitDeb(b);
  if (x.epoch !== y.epoch) return Math.sign(x.epoch - y.epoch);
  return comparePart(x.upstream, y.upstream) || comparePart(x.revision, y.revision);
}

/** The maker's own version in a package's: `5:29.9.0-1~debian.13~trixie` → `29.9.0`. */
export function upstreamOfDeb(v: string): string {
  return splitDeb(v).upstream;
}

/* The loose order ----------------------------------------------------------------------------------------------------- */

interface Loose {
  nums: number[];
  /** What a pre-release ends with (`rc.1`), null for a release. */
  pre: string | null;
}

const PRE =
  /^[-.~_+ ]?(alpha|beta|rc|dev|pre|preview|canary|nightly|snapshot|a|b)(?=[-._\d]|$)[-._]?([\d.]*)/i;

/** A version's numbers and pre-release, or null when it has no number (“latest”, “n/a”, a commit). */
export function looseVersion(v: string): Loose | null {
  // A commit is no version: it says nothing about earlier or later.
  if (/^(?=.*[a-f])(?=.*\d)[0-9a-f]{7,40}$/i.test(v.trim())) return null;
  const text = v.trim().replace(/^[^\d]{0,24}?(?=\d)/, '');
  const m = /^(\d+(?:\.\d+)*)(.*)$/.exec(text);
  if (!m) return null;
  const nums = (m[1] as string).split('.').map(Number);
  if (nums.some((n) => !Number.isSafeInteger(n))) return null;
  let rest = m[2] as string;
  const pre = PRE.exec(rest);
  if (pre) return { nums, pre: `${(pre[1] as string).toLowerCase()}.${pre[2] ?? ''}` };
  // “7.2.1-69057-2” and “6.4.0+security-01” are later than the numbers alone.
  for (let next = /^[-+_ ](?:security-|build ?)?(\d+)(?=[-+_ ]|$)/.exec(rest); next; ) {
    nums.push(Number(next[1]));
    rest = rest.slice(next[0].length);
    next = /^[-+_ ](?:security-|build ?)?(\d+)(?=[-+_ ]|$)/.exec(rest);
  }
  return { nums, pre: null };
}

const PRE_ORDER = ['dev', 'nightly', 'snapshot', 'canary', 'a', 'alpha', 'b', 'beta', 'pre', 'preview', 'rc'];

function comparePre(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  const [aw = '', ...an] = a.split('.');
  const [bw = '', ...bn] = b.split('.');
  const d = PRE_ORDER.indexOf(aw) - PRE_ORDER.indexOf(bw);
  return d ? Math.sign(d) : compareNums(an.map(Number), bn.map(Number));
}

function compareNums(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] || 0) - (b[i] || 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

/** The order of two versions as makers write them, or null when one can't be read. */
export function compareLoose(a: string, b: string): number | null {
  const x = looseVersion(a);
  const y = looseVersion(b);
  if (!x || !y) return null;
  return compareNums(x.nums, y.nums) || comparePre(x.pre, y.pre);
}

/* What a CVE record says ---------------------------------------------------------------------------------------------- */

/** One entry of a record's `affected[].versions`. */
export interface RecordVersion {
  version?: string;
  status?: string;
  lessThan?: string;
  lessThanOrEqual?: string;
  changes?: { at?: string; status?: string }[];
}

/** Whether a version is in what a record calls affected; `fixed` the first version it calls fixed, when it says one. */
export interface AffectedAnswer {
  affected: boolean;
  fixed: string | null;
}

type Order = (a: string, b: string) => number | null;

const OPEN_START = new Set(['', '0', '*', 'n/a', 'unspecified', 'unknown', 'all', 'none', '-']);

/** “Upgrade to version 4.0.9.2244 or higher” → “4.0.9.2244”; “4.*” → “4.*”; “*” stays. */
function boundOf(text: string): string | null {
  const t = text.trim();
  if (t === '*' || t === '') return t === '*' ? '*' : null;
  if (/^[a-z]?\d/i.test(t)) return t;
  return /\d+(?:\.\d+)+\S*/.exec(t)?.[0] ?? null;
}

/** “5.*” as an exclusive end is everything of 5: before 6. */
function wildcardEnd(text: string): string | null {
  const m = /^((?:\d+\.)*)(\d+)\.[*x]$/i.exec(text);
  return m ? `${m[1]}${Number(m[2]) + 1}` : null;
}

interface Span {
  from: string | null;
  fromOpen: boolean;
  to: string | null;
  toOpen: boolean;
}

/** The spans one entry covers; null when it can't be read. */
function spansOf(e: RecordVersion): Span[] | null {
  const start = (e.version ?? '').trim();
  const end = e.lessThan ?? e.lessThanOrEqual;
  const change = e.changes?.find((c) => c.status === 'unaffected' && c.at)?.at;
  if (end !== undefined || change) {
    const bound = boundOf(change ?? end ?? '');
    if (bound === null) return null;
    let from = OPEN_START.has(start.toLowerCase()) ? null : start.replace(/\.[x*].*$/i, '');
    // Some makers write the last affected version twice: everything up to it is meant.
    if (from !== null && from === bound) from = null;
    if (from !== null && !/\d/.test(from)) from = null;
    if (bound === '*') return [{ from, fromOpen: false, to: null, toOpen: false }];
    const wild = wildcardEnd(bound);
    return [
      {
        from,
        fromOpen: false,
        to: wild ?? bound,
        toOpen: change !== undefined || e.lessThan !== undefined || wild !== null,
      },
    ];
  }
  if (OPEN_START.has(start.toLowerCase()))
    return start === '*' || start.toLowerCase() === 'all'
      ? [{ from: null, fromOpen: false, to: null, toOpen: false }]
      : null;
  // GitHub's records: “>= 2.0.0, < 2.3.1”, “<= 6.0.5”, “= 2.0.0-beta.0”.
  if (/[<>=]/.test(start)) {
    const span: Span = { from: null, fromOpen: false, to: null, toOpen: false };
    for (const part of start.split(',')) {
      const m = /^\s*(<=|>=|<|>|=)?\s*v?(\d\S*)\s*$/i.exec(part);
      if (!m) return null;
      const v = m[2] as string;
      if (m[1] === '<' || m[1] === '<=') {
        span.to = v;
        span.toOpen = m[1] === '<';
      } else if (m[1] === '>' || m[1] === '>=') {
        span.from = v;
        span.fromOpen = m[1] === '>';
      } else if (m[1] === '=') {
        span.from = v;
        span.to = v;
      } else if (span.from !== null) {
        // “>= 5.1.0, 5.21.5”: a forgotten “<”.
        span.to = v;
        span.toOpen = true;
      } else return null;
    }
    return [span];
  }
  const until = /^v?(\d\S*)\s+(?:and|or)\s+(?:earlier|prior|below|lower)/i.exec(start);
  if (until) return [{ from: null, fromOpen: false, to: until[1] as string, toOpen: false }];
  const between = /^v?(\d\S*)\s*(?:-|–|to|through)\s+v?(\d\S*)$/i.exec(start);
  if (between)
    return [{ from: between[1] as string, fromOpen: false, to: between[2] as string, toOpen: false }];
  if (!/^v?\d\S*$/i.test(start)) return null;
  return [{ from: start, fromOpen: false, to: start, toOpen: false }];
}

function within(v: string, s: Span, order: Order): boolean | null {
  if (s.from !== null) {
    const d = order(v, s.from);
    if (d === null) return null;
    if (d < 0 || (d === 0 && s.fromOpen)) return false;
  }
  if (s.to !== null) {
    const d = order(v, s.to);
    if (d === null) return null;
    if (d > 0 || (d === 0 && s.toOpen)) return false;
  }
  return true;
}

/**
 * Whether `installed` is among the versions a record calls affected. Null when the record or the version can't be
 * read: then nobody can tell from the record alone.
 */
export function affectedIn(
  versions: readonly RecordVersion[],
  installed: string,
  order: Order = compareLoose,
  defaultStatus?: string,
): AffectedAnswer | null {
  let unread = defaultStatus === 'unknown' || versions.some((v) => v.status === 'unknown');
  let hit: { to: string | null; open: boolean } | null = null;
  const bad = versions.filter((e) => e.status === 'affected' || e.status === undefined);
  const good = versions.filter((e) => e.status === 'unaffected');
  for (const e of bad) {
    const spans = spansOf(e);
    if (!spans) {
      unread = true;
      continue;
    }
    for (const s of spans) {
      const inside = within(installed, s, order);
      if (inside === null) unread = true;
      else if (inside && !hit?.to) hit = { to: s.to, open: s.toOpen };
    }
  }
  // “Everything is affected unless named”: a later version named as fixed says where it ends.
  if (!bad.length && defaultStatus === 'affected') {
    for (const e of good) {
      const start = (e.version ?? '').trim();
      const d = OPEN_START.has(start.toLowerCase()) ? null : order(installed, start);
      if (d === null) unread = true;
      else if (d >= 0) return { affected: false, fixed: null };
      else hit = { to: start, open: true };
    }
  }
  if (hit) return { affected: true, fixed: hit.open ? hit.to : null };
  return unread ? null : versions.length ? { affected: false, fixed: null } : null;
}
