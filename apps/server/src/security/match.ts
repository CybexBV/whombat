/**
 * Comparing what runs here with the public lists (docs/decisions/security-watch.md), pure. One match per piece of
 * software, with every known problem in it and every place it runs, since one update fixes them together:
 *
 * - services, containers, a maker's own packages and Proxmox's packages against the CVE records that name them;
 * - server and Docker packages against distribution advisories: a distribution puts a fix into the
 *   version it already ships, so the maker's version numbers say nothing there;
 * - any other Linux: the security updates its own package manager says are waiting, without saying how serious.
 */
import {
  compareSeverity,
  type HostServerPlatform,
  type SecuritySeverity,
  severityOfScore,
} from '@whombat/core';
import type { SecurityAdvisoryRow, SecurityTargetRow } from '../db/schema/index';
import { compareDistro, type DistroFix, distroRelease, neededFixes } from './distros';
import { firmwareKey } from './firmware';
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
  /** Whombat can update it now (Docker Compose started it, or Unraid has its template, and there is a newer image). */
  canUpdate?: boolean;
  via?: 'unraid';
  /** The registry has nothing newer than the image it runs. */
  waits?: boolean;
  running?: boolean;
  imageId?: string;
  contents?: { release: string; packages: InstalledPackage[] };
}

/** A server that was read in this pass. */
export interface ServerInventory {
  id: string;
  name: string;
  platform: HostServerPlatform;
  /** “Proxmox VE”, “Debian GNU/Linux” and its version. */
  osName: string;
  osVersion: string;
  kernel?: string;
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
  devices?: { id: string; name: string; model: string; version: string }[];
  catalogId: string;
  version: string;
  /** Which product answers, when its kind covers more than one. */
  product?: string;
  /** The server it runs on, when Whombat knows it. */
  serverId?: string | null;
}

export interface Inventory {
  servers: ServerInventory[];
  services: ServiceInventory[];
}

/** One place a match runs. */
export type MatchTarget = SecurityTargetRow;
export type MatchAdvisory = SecurityAdvisoryRow;

export function targetId(t: Pick<MatchTarget, 'thing' | 'container' | 'device'>): string {
  return t.container || t.device ? t.thing + '|' + (t.container ?? t.device) : t.thing;
}

export function advisorySeverity(a: MatchAdvisory) {
  return a.score === null && a.rating ? a.rating : severityOfScore(a.score);
}

export function worstFirst(a: MatchAdvisory, b: MatchAdvisory) {
  return (
    Number(b.exploited) - Number(a.exploited) ||
    compareSeverity(advisorySeverity(a), advisorySeverity(b)) ||
    Number(!!b.network) - Number(!!a.network) ||
    (b.score ?? -1) - (a.score ?? -1) ||
    b.id.localeCompare(a.id)
  );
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
  distros?: readonly DistroFix[];
  detailOf?(id: string): { text?: string | null; vector?: string | null } | null;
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

  constructor(private readonly lists: Lists) {}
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
    if (!f.advisories.has(advisory.id)) {
      const detail = this.lists.detailOf?.(advisory.id);
      if (detail?.text) advisory.detail = true;
      if (/(?:^|\/)AV:N(?:\/|$)/.test(detail?.vector ?? '')) advisory.network = true;
      f.advisories.set(advisory.id, advisory);
    }
    const at = targetId(target);
    const had = f.targets.get(at);
    if (!had) f.targets.set(at, { ...target });
    else {
      // The version that fixes every problem there is the latest of them.
      if (target.fixed && (!had.fixed || later(target.fixed, had.fixed))) had.fixed = target.fixed;
      if (target.kernel === 'running') had.kernel = 'running';
      if (target.pro) {
        had.pro = true;
        delete had.canUpdate;
      }
      if (target.packages)
        had.packages = [...new Set([...(had.packages ?? []), ...target.packages])].slice(0, 20);
    }
  }

  matches(): Match[] {
    return [...this.#found].map(([key, f]) => {
      const advisories = [...f.advisories.values()].sort(worstFirst);
      const targets = [...f.targets.values()];
      const fixes = new Set(targets.map((t) => t.fixed ?? ''));
      const severity = advisories
        .map(advisorySeverity)
        .filter((s) => s !== 'unknown')
        .reduce<SecuritySeverity>((worst, s) => (compareSeverity(s, worst) < 0 ? s : worst), 'low');
      return {
        key,
        name: f.name,
        severity: advisories.every((a) => advisorySeverity(a) === 'unknown') ? 'unknown' : severity,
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
  const out = new Building(lists);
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
      if (c.contents) packageMatches(s, c.contents.release, c.contents.packages, lists, out, c);
      const sw = softwareOfImage(c.image);
      // “postgres:16” is a release line, not a version: only one with a dot can be compared.
      const version = containerVersion(c);
      if (!sw) continue;
      if (version) seen.add(`${s.id}|${sw.key}`);
      loose(sw, version ?? '', {
        thing,
        name: `${c.name} on ${s.name}`.slice(0, 160),
        how: 'container',
        ...(version ? { installed: version.slice(0, 120) } : {}),
        container: c.id,
        ...updating(c),
      });
    }
    const release = releaseOf(s);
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
    if (release && s.packages) packageMatches(s, release, s.packages, lists, out);
    if (
      (!release || (!release.startsWith('debian:') && !lists.distros?.some((f) => f.release === release))) &&
      s.waiting?.length
    )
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
    for (const device of c.devices ?? []) {
      const key = firmwareKey(device.model);
      if (key)
        againstRecords(
          key,
          device.version,
          {
            thing: `connection:${c.id}`,
            device: device.id,
            how: 'service',
            name: device.name || softwareName(key),
            installed: device.version,
          },
          compareLoose,
          laterLoose,
        );
    }
    const sw = softwareOfKind(c.catalogId, c.version, c.product);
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

/** How a container gets its update: by Whombat, and in which way, or not before its maker has a newer image. */
function updating(c: InstalledContainer): Pick<MatchTarget, 'canUpdate' | 'via' | 'waits'> {
  if (c.waits) return { waits: true };
  return c.canUpdate ? { canUpdate: true, ...(c.via ? { via: c.via } : {}) } : {};
}

export function containerVersion(c: InstalledContainer) {
  return [c.version, imageParts(c.image).tag].find((v) => v && /^v?\d+\.\d+/.test(v) && looseVersion(v));
}

export function releaseOf(s: Pick<ServerInventory, 'platform' | 'osName' | 'osVersion'>) {
  const debian = debianRelease(s);
  return debian ? 'debian:' + debian : distroRelease(s.osName, s.osVersion);
}

export function releasesOf(inventory: Inventory) {
  const releases = new Set<string>();
  for (const s of inventory.servers) {
    const os = releaseOf(s);
    if (os && s.packages) releases.add(os);
    for (const c of s.containers) if (c.contents) releases.add(c.contents.release);
  }
  return releases;
}

const image = (p: InstalledPackage) =>
  /^linux-image-(?:unsigned-)?\d/.test(p.name) || /^kernel(?:-core|-modules(?:-core|-extra)?)?$/.test(p.name);

export function runsKernel(p: InstalledPackage, kernel: string) {
  return (
    image(p) &&
    (p.name === `linux-image-${kernel}` ||
      p.name === `linux-image-unsigned-${kernel}` ||
      p.name === `linux-image-${kernel}-unsigned` ||
      (p.name.startsWith('kernel') && kernel.startsWith(p.version.replace(/^\d+:/, '') + '.')))
  );
}

/** Compare the distribution's own package versions, including fixes backported to an older branch. */
function packageMatches(
  s: ServerInventory,
  release: string,
  packages: InstalledPackage[],
  lists: Lists,
  out: Building,
  container?: InstalledContainer,
) {
  const debian = release.startsWith('debian:');
  const fixes: readonly DistroFix[] = debian
    ? lists.debian
        .filter((f) => release === 'debian:' + f.release)
        .map((f) => ({ ...f, release, kernel: f.source === 'linux' }))
    : (lists.distros ?? []);
  const running = container || !s.kernel ? [] : packages.filter((p) => runsKernel(p, s.kernel ?? ''));
  const check =
    container || running.length ? packages.filter((p) => !image(p) || running.includes(p)) : packages;
  const later = (a: string, b: string) => (compareDistro(release, a, b) ?? 0) > 0;
  for (const { fix, packages: affected, installed } of neededFixes(release, check, fixes)) {
    const ids = fix.cves.length ? fix.cves : fix.advisory ? [fix.advisory] : [];
    const kernel = affected.find(image);
    const restart =
      kernel &&
      running.includes(kernel) &&
      packages.some(
        (p) =>
          image(p) &&
          !running.includes(p) &&
          p.vendor === kernel.vendor &&
          (kernel.name.startsWith('kernel')
            ? p.name === kernel.name
            : p.source === kernel.source && p.name.split('-').at(-1) === kernel.name.split('-').at(-1)) &&
          (compareDistro(release, p.sourceVersion || p.version, fix.fixed) ?? -1) >= 0,
      );
    const target: MatchTarget = {
      thing: 'server:' + s.id,
      name: container ? `${container.name} on ${s.name}`.slice(0, 160) : s.name,
      how: container ? 'container' : 'package',
      installed,
      fixed: fix.fixed,
      packages: affected.slice(0, 20).map((p) => p.name),
      ...(container ? { container: container.id } : {}),
      ...(kernel ? { kernel: restart ? 'restart' : running.includes(kernel) ? 'running' : 'unknown' } : {}),
      ...(fix.pro ? { pro: true } : {}),
      ...(fix.pro || kernel ? {} : container ? updating(container) : { canUpdate: true }),
    };
    const key = (container ? 'container:' : '') + (debian ? 'debian' : release) + ':' + fix.source;
    for (const id of ids) {
      if (
        !/^(?:CVE-\d{4}-\d{4,7}|D[SL]A-\d+(?:-\d+)?|USN-\d+-\d+|GHSA-[a-z0-9-]+)$/.test(id) ||
        id.length > 40
      )
        continue;
      const score = lists.scoreOf(id);
      out.add(
        key,
        fix.source,
        {
          id,
          score,
          exploited: lists.exploited.has(id),
          ...(score === null && fix.severity ? { rating: fix.severity } : {}),
        },
        target,
        later,
      );
    }
  }
}

/* What is worth the assistant's look ----------------------------------------------------------------------------------- */

/** Serious enough to be judged now; the rest waits on the page for the next regular update. */
export function isSerious(m: Pick<Match, 'severity' | 'exploited'>): boolean {
  return m.exploited || m.severity === 'critical' || m.severity === 'high';
}
