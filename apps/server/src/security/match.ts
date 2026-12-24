/**
 * Comparing what runs here with the public lists (docs/decisions/security-watch.md), pure. One match per piece of
 * software, with every known problem in it and every place it runs, since one update fixes them together:
 *
 * - services, containers, a maker's own packages and Proxmox's packages against the CVE records that name them;
 * - a Debian or Proxmox server's Debian packages against Debian's own advisories: a distribution puts a fix into the
 *   version it already ships, so the maker's version numbers say nothing there;
 * - any other Linux: the security updates its own package manager says are waiting, without saying how serious.
 */
import {
  compareSeverity,
  type HostServerPlatform,
  type SecuritySeverity,
  severityOfScore,
} from '@whombat/core';
import type { Advisory, DebianFix } from './records';
import {
  imageParts,
  packageKey,
  type Software,
  softwareName,
  softwareOfImage,
  softwareOfKind,
  softwareOfPackage,
  softwareOfPlatform,
} from './software';
import { affectedIn, compareDeb, compareLoose, looseVersion, upstreamOfDeb } from './versions';

/** One package installed on a server, as its helper lists it. */
export interface InstalledPackage {
  name: string;
  version: string;
  source?: string;
  sourceVersion?: string;
  /** Who makes it: the maintainer's mail domain, or an RPM's vendor. */
  vendor?: string;
}

/** A container as Whombat sees it. */
export interface InstalledContainer {
  id: string;
  name: string;
  image: string;
  /** Its version, when Docker Compose's app says it. */
  version?: string | null;
  /** Whombat can update it (an app Docker Compose started, not held back). */
  canUpdate?: boolean;
}

/** A server that was read in this pass. */
export interface ServerInventory {
  id: string;
  name: string;
  platform: HostServerPlatform;
  /** “Proxmox VE”, “Debian GNU/Linux” and its version. */
  osName: string;
  osVersion: string;
  containers: InstalledContainer[];
  /** What is installed; null when it couldn't be listed. */
  packages: InstalledPackage[] | null;
  /** The security updates its package manager says are waiting; null when unknown. */
  waiting: { name: string; to: string }[] | null;
}

/** A connected service that says its version. */
export interface ServiceInventory {
  id: string;
  name: string;
  catalogId: string;
  version: string;
  /** The server it runs on, when Whombat knows it. */
  serverId?: string | null;
}

export interface Inventory {
  servers: ServerInventory[];
  services: ServiceInventory[];
}

/** One place a match runs. */
export interface MatchTarget {
  /** `server:pve-02`, `connection:con_…`. */
  thing: string;
  /** “pve-02”, “immich_server on nas-01”, “Grafana”. */
  name: string;
  how: 'package' | 'container' | 'service' | 'system';
  installed?: string;
  fixed?: string;
  /** What the updating step names: the packages, or the container. */
  packages?: string[];
  container?: string;
  /** Whombat can install the fix there itself. */
  canUpdate?: boolean;
}

export interface MatchAdvisory {
  id: string;
  score: number | null;
  exploited: boolean;
}

/** One finding as a pass sees it. */
export interface Match {
  key: string;
  name: string;
  severity: SecuritySeverity;
  exploited: boolean;
  /** The version that fixes it everywhere it runs, when one does. */
  fixed: string | null;
  /** Worst first. */
  advisories: MatchAdvisory[];
  targets: MatchTarget[];
}

/** What a pass compares with. */
export interface Lists {
  known: Iterable<Advisory>;
  exploited: ReadonlySet<string>;
  debian: readonly DebianFix[];
  scoreOf(id: string): number | null;
}

/* Debian's releases --------------------------------------------------------------------------------------------------- */

const DEBIAN: Readonly<Record<string, string>> = {
  '11': 'bullseye',
  '12': 'bookworm',
  '13': 'trixie',
  '14': 'forky',
};
/** The Debian a Proxmox product is built on, by its major version. */
const PROXMOX: Readonly<Record<string, string>> = { '7': '11', '8': '12', '9': '13', '10': '14' };

/** The Debian release a server's packages come from, or null when it isn't Debian. */
export function debianRelease(s: Pick<ServerInventory, 'platform' | 'osName' | 'osVersion'>): string | null {
  const major = /^\D*(\d+)/.exec(s.osVersion)?.[1];
  if (!major) return null;
  if (s.platform === 'proxmox') return DEBIAN[PROXMOX[major] ?? ''] ?? null;
  return /debian|proxmox backup/i.test(s.osName) ? (DEBIAN[major] ?? null) : null;
}

/* Building ------------------------------------------------------------------------------------------------------------- */

class Building {
  readonly #found = new Map<
    string,
    { name: string; advisories: Map<string, MatchAdvisory>; targets: Map<string, MatchTarget> }
  >();

  add(
    key: string,
    name: string,
    advisory: MatchAdvisory,
    target: MatchTarget,
    later: (a: string, b: string) => boolean,
  ) {
    let f = this.#found.get(key);
    if (!f) {
      f = { name, advisories: new Map(), targets: new Map() };
      this.#found.set(key, f);
    }
    f.advisories.set(advisory.id, advisory);
    const at = `${target.thing}|${target.container ?? ''}`;
    const had = f.targets.get(at);
    if (!had) f.targets.set(at, { ...target });
    else {
      // The version that fixes every problem there is the latest of them.
      if (target.fixed && (!had.fixed || later(target.fixed, had.fixed))) had.fixed = target.fixed;
      if (target.packages)
        had.packages = [...new Set([...(had.packages ?? []), ...target.packages])].slice(0, 20);
    }
  }

  matches(): Match[] {
    return [...this.#found].map(([key, f]) => {
      const advisories = [...f.advisories.values()].sort(
        (a, b) =>
          Number(b.exploited) - Number(a.exploited) ||
          (b.score ?? -1) - (a.score ?? -1) ||
          b.id.localeCompare(a.id),
      );
      const targets = [...f.targets.values()];
      const fixes = new Set(targets.map((t) => t.fixed ?? ''));
      const severity = advisories
        .map((a) => severityOfScore(a.score))
        .reduce<SecuritySeverity>((worst, s) => (compareSeverity(s, worst) < 0 ? s : worst), 'low');
      return {
        key,
        name: f.name,
        severity: advisories.every((a) => a.score === null) ? 'unknown' : severity,
        exploited: advisories.some((a) => a.exploited),
        fixed: fixes.size === 1 ? targets[0]?.fixed || null : null,
        advisories,
        targets,
      };
    });
  }
}

const laterDeb = (a: string, b: string) => compareDeb(a, b) > 0;
const laterLoose = (a: string, b: string) => (compareLoose(a, b) ?? 0) > 0;

/** A Synology's “7.2.2-72806 Update 3” as the records write it: “7.2.2-72806-3”. */
function asRecorded(version: string): string {
  return version.trim().replace(/\s+update\s+(\d+)/i, '-$1');
}

/** A named CVE lookup also reports the known products it couldn't compare. */
export type NonMatch = (description: string, unverified: boolean) => void;

/** Everything that matches, in no particular order. */
export function matchInventory(inventory: Inventory, lists: Lists, onMiss?: NonMatch): Match[] {
  const out = new Building();
  const bySoftware = new Map<string, Advisory[]>();
  for (const a of lists.known)
    for (const s of a.software) {
      const had = bySoftware.get(s.key);
      if (had) {
        if (had.at(-1) !== a) had.push(a);
      } else bySoftware.set(s.key, [a]);
    }

  const againstRecords = (
    key: string,
    version: string,
    target: Omit<MatchTarget, 'fixed'>,
    order: (a: string, b: string) => number | null,
    later: (a: string, b: string) => boolean,
  ) => {
    const records = bySoftware.get(key);
    if (!records) return;
    const describe = () =>
      `${target.name} (${softwareName(key)} ${target.installed || 'of an unknown version'})`;
    if (!version || (order === compareLoose && !looseVersion(version))) {
      onMiss?.(describe(), true);
      return;
    }
    for (const a of records) {
      let hit: { fixed: string | null } | null = null;
      let unread = false;
      for (const s of a.software) {
        if (s.key !== key) continue;
        const answer = affectedIn(s.versions, version, order, s.defaultStatus);
        if (!answer) unread = true;
        if (answer?.affected && !hit?.fixed) hit = { fixed: answer.fixed };
      }
      if (!hit) {
        onMiss?.(describe(), unread);
        continue;
      }
      out.add(
        key,
        softwareName(key),
        { id: a.id, score: a.score, exploited: a.active === true || lists.exploited.has(a.id) },
        { ...target, ...(hit.fixed ? { fixed: hit.fixed } : {}) },
        later,
      );
    }
  };
  const loose = (sw: Software, version: string, target: Omit<MatchTarget, 'fixed'>) =>
    againstRecords(sw.key, asRecorded(version), target, compareLoose, laterLoose);

  /** Software a server runs in a container or by itself: a connection to the same one says nothing new. */
  const seen = new Set<string>();
  for (const s of inventory.servers) {
    const thing = `server:${s.id}`;
    const system = softwareOfPlatform(s.platform);
    if (system) {
      if (s.osVersion) seen.add(`${s.id}|${system.key}`);
      loose(system, s.osVersion, { thing, name: s.name, how: 'system', installed: s.osVersion });
    }
    for (const c of s.containers) {
      const sw = softwareOfImage(c.image);
      // “postgres:16” is a release line, not a version: only one with a dot can be compared.
      const version = [c.version, imageParts(c.image).tag].find((v) => v && /^v?\d+\.\d+/.test(v));
      if (!sw) continue;
      if (version) seen.add(`${s.id}|${sw.key}`);
      loose(sw, version ?? '', {
        thing,
        name: `${c.name} on ${s.name}`.slice(0, 160),
        how: 'container',
        ...(version ? { installed: version.slice(0, 120) } : {}),
        container: c.id,
        ...(c.canUpdate ? { canUpdate: true } : {}),
      });
    }
    const release = debianRelease(s);
    for (const p of s.packages ?? []) {
      const base = { thing, name: s.name, how: 'package' as const, packages: [p.name], canUpdate: true };
      if (p.vendor === 'proxmox.com') {
        againstRecords(
          packageKey(p.name),
          p.version,
          { ...base, installed: p.version },
          compareDeb,
          laterDeb,
        );
        continue;
      }
      const sw = softwareOfPackage(p.name, p.vendor);
      if (sw) {
        seen.add(`${s.id}|${sw.key}`);
        loose(sw, upstreamOfDeb(p.version), { ...base, installed: upstreamOfDeb(p.version) });
      }
    }
    if (release && s.packages) debianMatches(s, release, lists, out);
    else if (!release && s.waiting?.length)
      out.add(
        `updates:${s.id}`,
        s.name,
        { id: 'updates', score: null, exploited: false },
        {
          thing,
          name: s.name,
          how: 'package',
          packages: s.waiting.map((w) => w.name).slice(0, 20),
          canUpdate: true,
        },
        () => false,
      );
  }
  for (const c of inventory.services) {
    const sw = softwareOfKind(c.catalogId, c.version);
    if (!sw || (c.serverId && seen.has(`${c.serverId}|${sw.key}`))) continue;
    loose(sw, c.version, {
      thing: `connection:${c.id}`,
      name: c.name,
      how: 'service',
      installed: c.version,
    });
  }
  return out.matches();
}

/** A server's packages against Debian's advisories for its release, by source package. */
function debianMatches(s: ServerInventory, release: string, lists: Lists, out: Building): void {
  const sources = new Map<string, { version: string; name: string }[]>();
  for (const p of s.packages ?? []) {
    if (p.vendor === 'proxmox.com') continue;
    const source = p.source ?? p.name;
    const version = p.sourceVersion || p.version;
    const had = sources.get(source) ?? [];
    if (source === 'linux') {
      // Old kernels stay beside the new one. Headers and other libraries don't say which image is installed.
      if (!p.name.startsWith('linux-image')) continue;
      if (had[0] && laterDeb(had[0].version, version)) continue;
      if (had[0] && laterDeb(version, had[0].version)) had.length = 0;
    }
    had.push({ version, name: p.name });
    sources.set(source, had);
  }
  for (const f of lists.debian) {
    if (f.release !== release) continue;
    const affected = sources.get(f.source)?.filter((p) => compareDeb(p.version, f.fixed) < 0);
    if (!affected?.length) continue;
    const oldest = affected.reduce((a, b) => (laterDeb(a.version, b.version) ? b : a));
    const scored = f.cves.map((id) => ({ id, score: lists.scoreOf(id), exploited: lists.exploited.has(id) }));
    const ids = scored.length ? scored : [{ id: f.advisory, score: null, exploited: false }];
    for (const a of ids)
      out.add(
        `debian:${f.source}`,
        f.source,
        a,
        {
          thing: `server:${s.id}`,
          name: s.name,
          how: 'package',
          installed: oldest.version,
          fixed: f.fixed,
          packages: affected.slice(0, 20).map((p) => p.name),
          canUpdate: true,
        },
        laterDeb,
      );
  }
}

/* What is worth the assistant's look ----------------------------------------------------------------------------------- */

/** Serious enough to be judged now; the rest waits on the page for the next regular update. */
export function isSerious(m: Pick<Match, 'severity' | 'exploited'>): boolean {
  return m.exploited || m.severity === 'critical' || m.severity === 'high';
}
