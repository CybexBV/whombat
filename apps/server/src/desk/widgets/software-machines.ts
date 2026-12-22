/**
 * The machines on the Software page: servers Whombat watches that the software is made on, how busy each is now and
 * over the last hour, and what of the page is at work on it.
 *
 * Which ones, at most two: the widget's own choice (`opts.machines`, server ids), else the servers the build feed's
 * jobs name by their labels and the server T3 Code runs on (the one with its connection's address). A page remembers
 * the order it first showed them in, and a machine the feed named keeps its card for an hour, so cards don't swap
 * places or come and go between reads.
 *
 * The reads stay cheap: the fleet at most once per ten seconds per burrow, a server's last hour once a minute, a
 * server's addresses and T3 Code's host name every ten minutes. A read that is late leaves the page with what was read
 * before and goes on in the background.
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import {
  DESK_FLOW_MACHINE_POINTS,
  DESK_FLOW_MACHINES_MAX,
  type DeskFlowJob,
  type DeskFlowMachine,
  type DeskFlowMachineWork,
  type DeskFlowShip,
  type HostServer,
} from '@whombat/core';
import { HOSTS_API, seg } from '../../hosts/client';
import { arr, obj, toHostSeries } from '../../hosts/map';
import { hostsFor, WHOMBAT_ACTOR } from '../../hosts/service';
import type { Services } from '../../services';
import { withDeadline } from '../../things/kinds/read';
import { DESK_HOSTS_WAIT_MS, type DeskFleet, screenText, within } from '../glance';
import { downsample } from '../server-page';
import type { DeskServer } from '../shapes';

/** The fleet is read at most this often per burrow: as often as the page. */
export const FLEET_EVERY_MS = 10_000;
/** A server's last hour is read again this often. */
export const LINE_EVERY_MS = 60_000;
/** A line not read again for this long (its server didn't answer) isn't drawn any more. */
export const LINE_STALE_MS = 5 * 60_000;
/** A server's addresses and T3 Code's host name change rarely. */
export const ADDRESS_EVERY_MS = 10 * 60_000;
/** After a read of them failed, they are tried again this much later. */
export const ADDRESS_RETRY_MS = 60_000;
/** A machine the build feed named keeps its card this long after the feed last named it. */
export const MACHINE_KEEP_MS = 60 * 60_000;
/** How long the page waits for a server's addresses or its line before it goes on with what it has. */
export const MACHINE_WAIT_MS = 3_000;
/** A machine this busy (%) with nothing of the page at work on it says what else keeps it busy. */
export const BUSY_PCT = 20;
/** A container or a VM that uses at least this many of the server's processor threads counts as keeping it busy. */
const GUEST_BUSY_THREADS = 0.5;
/** The most servers whose addresses are read to find the one T3 Code runs on. */
const ADDRESS_SERVERS_MAX = 16;
/** The pages whose order of machines is remembered; past it the oldest is forgotten. */
const ORDERS_MAX = 100;
/** The limit of a sensor when the hub has none. */
const HOT_C = 85;

/* Names ----------------------------------------------------------------------------------------------------------- */

const wordsOf = (name: string) => {
  const words = name
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  return words[0] === 'the' && words.length > 1 ? words.slice(1) : words;
};

/**
 * A name as a build feed's label and a server's id or name may both say it: lower case, only letters and digits, without
 * a leading “the”. “The Dragon”, `the-dragon` and “thedragon” are all `dragon`.
 */
export function machineKey(name: string): string {
  const key = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  return key.startsWith('the') && key.length > 3 ? key.slice(3) : key;
}

/** Whether a label is a server's own name or id, and says nothing more. */
export function isMachineName(label: string, server: { id: string; name: string }): boolean {
  const key = machineKey(label);
  return !!key && (key === machineKey(server.id) || key === machineKey(server.name));
}

/**
 * Whether a build feed's label names this server: its id or its name, alone or as the label's first words (“The Beast ·
 * nightly full suite”).
 */
export function labelNames(label: string, server: { id: string; name: string }): boolean {
  if (isMachineName(label, server)) return true;
  const said = wordsOf(label);
  return [server.id, server.name].some((name) => {
    const words = wordsOf(name);
    return words.length > 0 && words.length < said.length && words.every((w, i) => said[i] === w);
  });
}

/* The build feed's jobs ------------------------------------------------------------------------------------------- */

/** A build step of the feed with what kind of step it is. */
export interface FeedJob {
  kind: Exclude<DeskFlowMachineWork['kind'], 'code'>;
  job: DeskFlowJob;
  platform?: 'android' | 'ios';
  version?: string;
}

/** The feed's build steps in the order the page names them: the tests, the land, CI, the candidate, the apps. */
export function feedJobs(ship: DeskFlowShip | null): FeedJob[] {
  if (!ship) return [];
  return [
    ...ship.tests.map((job): FeedJob => ({ kind: 'tests', job })),
    ...(ship.land.now ? [{ kind: 'land' as const, job: ship.land.now }] : []),
    ...ship.ci.map((job): FeedJob => ({ kind: 'ci', job })),
    ...(ship.release.candidate ? [{ kind: 'candidate' as const, job: ship.release.candidate }] : []),
    ...ship.apps.map(
      (a): FeedJob => ({
        kind: 'app',
        job: a.job,
        platform: a.platform,
        ...(a.version ? { version: a.version } : {}),
      }),
    ),
  ];
}

/* Which machines ------------------------------------------------------------------------------------------------- */

/**
 * A page's machines in the order it first showed them, when the feed or T3 Code last named each (ms), and the name the
 * feed gives a server where its label is only that (“The Beast” for `thebeast`).
 */
export interface MachineOrder {
  next: number;
  seen: Map<string, { seq: number; last: number }>;
  names: Map<string, string>;
}
export const noOrder = (): MachineOrder => ({ next: 0, seen: new Map(), names: new Map() });

/** The server ids of a widget's own choice (`opts.machines`, comma separated), each once. */
export function chosenIds(chosen: string | undefined): string[] {
  return [
    ...new Set(
      (chosen ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}

/**
 * The machines to show, at most two, by server id. The widget's own choice when it has one (ids the fleet doesn't know
 * are skipped). Otherwise the servers the feed's jobs name, in the order of first mention, with T3 Code's machine first
 * when the feed doesn't name it; while fewer than two are named now, those named within the hour keep their cards. The
 * ones shown are put in the order the page first showed them, so a card keeps its place.
 */
export function chooseMachines(input: {
  servers: readonly { id: string; name: string }[];
  chosen: string | undefined;
  ship: DeskFlowShip | null;
  t3: string | null;
  order: MachineOrder;
  now: number;
}): string[] {
  const known = new Set(input.servers.map((s) => s.id));
  const named: string[] = [];
  for (const { job } of feedJobs(input.ship)) {
    const server = input.servers.find((s) => labelNames(job.label, s));
    if (server && !named.includes(server.id)) named.push(server.id);
    // The people's own name for it, as their build feed writes it; kept while the page shows it.
    if (server && isMachineName(job.label, server))
      input.order.names.set(server.id, screenText(job.label, 60));
  }
  const own = chosenIds(input.chosen);
  if (own.length) return own.filter((id) => known.has(id)).slice(0, DESK_FLOW_MACHINES_MAX);
  const t3 = input.t3 && known.has(input.t3) ? input.t3 : null;
  const now = t3 && !named.includes(t3) ? [t3, ...named] : named;
  const { order } = input;
  for (const id of now) {
    const was = order.seen.get(id);
    if (was) was.last = input.now;
    else order.seen.set(id, { seq: order.next++, last: input.now });
  }
  for (const [id, s] of order.seen)
    if (input.now - s.last > MACHINE_KEEP_MS) {
      order.seen.delete(id);
      order.names.delete(id);
    }
  const picked = now.slice(0, DESK_FLOW_MACHINES_MAX);
  const kept = [...order.seen.entries()]
    .filter(([id]) => known.has(id) && !picked.includes(id))
    .sort((a, b) => a[1].seq - b[1].seq)
    .map(([id]) => id);
  const seq = (id: string) => order.seen.get(id)?.seq ?? Number.MAX_SAFE_INTEGER;
  return [...picked, ...kept].slice(0, DESK_FLOW_MACHINES_MAX).sort((a, b) => seq(a) - seq(b));
}

/* T3 Code's machine ------------------------------------------------------------------------------------------------ */

/** The host of a connection's address (`http://10.100.0.6:3773` → `10.100.0.6`), lower case; null when it has none. */
export function hostOf(url: string | null | undefined): string | null {
  try {
    const host = new URL(url ?? '').hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return host || null;
  } catch {
    return null;
  }
}

/** An address as two places can compare it: without a prefix length, zone, port of an IPv4 address or IPv4-in-IPv6. */
export function plainAddress(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let a = raw
    .trim()
    .toLowerCase()
    .replace(/\/[0-9]{1,3}$/, '')
    .replace(/^\[|\]$/g, '')
    .replace(/%.*$/, '');
  if (/^[0-9.]+:[0-9]+$/.test(a)) a = a.slice(0, a.lastIndexOf(':'));
  if (a.startsWith('::ffff:') && isIP(a.slice(7)) === 4) a = a.slice(7);
  return a || null;
}

/** Addresses every machine has for itself (loopback, link-local), which never say which machine it is. */
const ownOnly = (a: string) => a === 'localhost' || a === '::1' || /^127\./.test(a) || /^fe80:/.test(a);

/** A server's addresses from the hub's page of it: its own, and every one of its network's. */
export function serverAddresses(detail: unknown): string[] {
  const d = obj(detail);
  const all = [obj(d.server).address, ...arr(d.network).flatMap((n) => arr(obj(n).addresses))];
  return [...new Set(all.map(plainAddress).filter((a): a is string => a !== null && !ownOnly(a)))];
}

/** The first server one of whose addresses is the host's. */
export function t3MachineOf(
  host: readonly string[],
  servers: readonly { id: string; addresses: readonly string[] }[],
): string | null {
  const wanted = new Set(host.filter((a) => !ownOnly(a)));
  return servers.find((s) => s.addresses.some((a) => wanted.has(a)))?.id ?? null;
}

/**
 * What else keeps a server busy, from the hub's page of it: its running containers and VMs that use the most of its
 * processor, by name, at most two. The hub gives a container's use in percent of one thread, a VM's in percent of its
 * own.
 */
export function busiestGuests(detail: unknown, threads: number): string[] {
  const guests = Object.values(obj(obj(detail).workloads))
    .flatMap((w) => arr(obj(w).guests))
    .map(obj);
  return guests
    .flatMap((g) => {
      const name = typeof g.name === 'string' ? screenText(g.name, 60) : '';
      const share = (typeof g.cpu_pct === 'number' ? g.cpu_pct : 0) / 100;
      const own = typeof g.vcpu === 'number' && g.vcpu > 0 ? g.vcpu : threads;
      const used = g.platform === 'docker' ? share : share * own;
      return name && g.state === 'running' && used >= GUEST_BUSY_THREADS ? [{ name, used }] : [];
    })
    .sort((a, b) => b.used - a.used)
    .slice(0, 2)
    .map((g) => g.name);
}

/* A machine ---------------------------------------------------------------------------------------------------------- */

/** A machine's processor and memory over the last hour, whole percents, oldest first. */
export interface HourLines {
  cpu: number[];
  memory: number[];
}

const pct = (n: number) => Math.max(0, Math.min(100, Math.round(n)));
const round1 = (n: number) => Math.round(n * 10) / 10;
const finite = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n);

/** The hub's last hour of a server as its two lines, at most `DESK_FLOW_MACHINE_POINTS` points each, gaps left out. */
export function hourLines(raw: unknown, serverId: string, now: Date): HourLines {
  const series = toHostSeries(raw, serverId, null, now).series;
  const line = (points: readonly (number | null)[] | undefined) =>
    downsample(points ?? [], DESK_FLOW_MACHINE_POINTS)
      .points.filter(finite)
      .map(pct);
  return { cpu: line(series.cpu_pct), memory: line(series.mem_pct) };
}

/** A line that ends at now: its points, then the figure now, at most `DESK_FLOW_MACHINE_POINTS`; none without points. */
function endingNow(points: readonly number[] | undefined, live: number | undefined): number[] | undefined {
  if (!points?.length) return undefined;
  const line = live === undefined ? [...points] : [...points, live];
  return line.length >= 2 ? line.slice(-DESK_FLOW_MACHINE_POINTS) : undefined;
}

const MARK_RE = /^[a-z0-9][a-z0-9._-]{0,31}$/;

/**
 * A server as the page's machine card: as its server card is (name, mark, state), its processor, and its figures now
 * with its last hour, which end at the figures now. A server that is off has no figures.
 */
export function machineOf(
  card: DeskServer & { id: string },
  row: HostServer,
  lines: HourLines | undefined,
): DeskFlowMachine {
  const off = card.state === 'off';
  const model = row.cpu?.model ? screenText(row.cpu.model, 80) : '';
  const threads = row.cpu?.threads;
  const out: DeskFlowMachine = {
    id: card.id,
    name: card.name,
    ...(MARK_RE.test(card.mark) ? { mark: card.mark } : {}),
    state: card.state,
    ...(model ? { model } : {}),
    ...(threads && threads >= 1 && threads <= 100_000 ? { threads: Math.round(threads) } : {}),
  };
  if (off) return out;
  const cpu = finite(row.cpuPct) ? pct(row.cpuPct) : undefined;
  const memory = finite(row.memory.usedPct) ? pct(row.memory.usedPct) : undefined;
  const diskPct = finite(row.storage.usedPct) ? pct(row.storage.usedPct) : undefined;
  const used = row.memory.usedGb;
  const total = row.memory.totalGb;
  const temp = row.temperature?.maxC;
  const cpuLine = endingNow(lines?.cpu, cpu);
  const memoryLine = endingNow(lines?.memory, memory);
  return {
    ...out,
    ...(cpu !== undefined ? { cpu } : {}),
    ...(memory !== undefined ? { memory } : {}),
    ...(finite(used) && used >= 0 ? { memoryUsedGb: round1(used) } : {}),
    ...(finite(total) && total > 0 ? { memoryGb: round1(total) } : {}),
    ...(diskPct !== undefined ? { diskPct } : {}),
    ...(finite(temp) && temp >= -100 && temp <= 400
      ? { tempC: Math.round(temp), hot: temp >= (row.temperature?.limitC ?? HOT_C) }
      : {}),
    ...(finite(row.uptimeS) && row.uptimeS > 0 ? { upS: Math.floor(row.uptimeS) } : {}),
    ...(cpuLine ? { cpuLine } : {}),
    ...(memoryLine ? { memoryLine } : {}),
  };
}

const AT_WORK_RANK: Partial<Record<DeskFlowJob['state'], number>> = { running: 0, waiting: 1, queued: 2 };

/**
 * What of the page is at work on a machine, at most three, at work first: the T3 Code threads it runs (`code`, when
 * it is T3 Code's machine and threads are at work), then the feed's steps whose label names it that run, wait or are
 * queued. A step keeps its own label only where that says more than the machine's name.
 */
export function machineWork(
  machine: { id: string; name: string },
  ship: DeskFlowShip | null,
  code: { n: number; helpers: number } | null,
): DeskFlowMachineWork[] {
  const steps = feedJobs(ship)
    .filter((f) => AT_WORK_RANK[f.job.state] !== undefined && labelNames(f.job.label, machine))
    .sort((a, b) => (AT_WORK_RANK[a.job.state] ?? 9) - (AT_WORK_RANK[b.job.state] ?? 9))
    .map((f): DeskFlowMachineWork => {
      const what = f.kind === 'app' ? (f.version ?? f.job.what) : f.job.what;
      return {
        kind: f.kind,
        ...(isMachineName(f.job.label, machine) ? {} : { label: f.job.label }),
        ...(what ? { what } : {}),
        ...(f.job.step ? { step: f.job.step } : {}),
        state: f.job.state,
        ...(f.platform ? { platform: f.platform } : {}),
        ...(f.job.etaS !== undefined ? { etaS: f.job.etaS } : {}),
      };
    });
  const coding: DeskFlowMachineWork[] =
    code && code.n > 0
      ? [
          {
            kind: 'code',
            state: 'running',
            n: code.n,
            ...(code.helpers > 0 ? { helpers: code.helpers } : {}),
          },
        ]
      : [];
  return [...coding, ...steps].slice(0, 3);
}

/* Reading ---------------------------------------------------------------------------------------------------------- */

/** A read kept until it is due again: `every` after one that answered, `retry` after one that failed. */
export interface Held<T> {
  /** When it was last started (ms); null: never. */
  at: number | null;
  value: T | undefined;
  /** When it last answered (ms). */
  got: number | null;
  ok: boolean;
  running: Promise<void> | null;
}

/** What the page keeps between reads: the fleet per burrow, each page's order of machines, the servers' reads. */
export interface MachineCaches {
  fleets: Map<string, { at: number; read: Promise<DeskFleet | null> }>;
  orders: Map<string, MachineOrder>;
  addresses: Map<string, Held<string[]>>;
  hosts: Map<string, Held<string[]>>;
  lines: Map<string, Held<HourLines>>;
  busy: Map<string, Held<string[]>>;
}
export const machineCaches = (): MachineCaches => ({
  fleets: new Map(),
  orders: new Map(),
  addresses: new Map(),
  hosts: new Map(),
  lines: new Map(),
  busy: new Map(),
});
/** Kept while the runtime runs. */
const CACHES = machineCaches();

/**
 * The read of `key` in `map`, started again when it's due (one at a time) and waited for up to `waitMs`; a read still
 * going on after that fills it for the next time.
 */
export async function heldRead<T>(
  map: Map<string, Held<T>>,
  key: string,
  now: number,
  every: { ok: number; failed: number },
  waitMs: number,
  read: () => Promise<T>,
): Promise<Held<T>> {
  let h = map.get(key);
  if (!h) {
    h = { at: null, value: undefined, got: null, ok: false, running: null };
    map.set(key, h);
  }
  const held = h;
  const due = held.at === null || now - held.at >= (held.ok ? every.ok : every.failed);
  if (!held.running && due) {
    held.at = now;
    held.running = Promise.resolve()
      .then(read)
      .then(
        (value) => {
          held.value = value;
          held.got = now;
          held.ok = true;
        },
        () => {
          held.ok = false;
        },
      )
      .finally(() => {
        held.running = null;
      });
  }
  if (held.running) await withDeadline(held.running, waitMs, 'late').catch(() => undefined);
  return held;
}

/**
 * The fleet of a burrow, read at most once per `FLEET_EVERY_MS` for every page: a read within that time answers with
 * the same read (also one that failed). Null: the hosts service doesn't serve this burrow.
 */
export function fleetOnce(
  burrowId: string,
  now: number,
  read: () => Promise<DeskFleet | null>,
  caches: MachineCaches = CACHES,
): Promise<DeskFleet | null> {
  const was = caches.fleets.get(burrowId);
  if (was && now - was.at >= 0 && now - was.at < FLEET_EVERY_MS) return was.read;
  const fresh = Promise.resolve().then(read);
  fresh.catch(() => undefined);
  caches.fleets.set(burrowId, { at: now, read: fresh });
  return fresh;
}

/** How the page reads a server's page, its last hour, and a host name's addresses. */
export interface MachineReads {
  detail(serverId: string): Promise<unknown>;
  metrics(serverId: string): Promise<unknown>;
  lookup(host: string): Promise<string[]>;
}

/** The hosts service's reads, as Whombat, and the system's name lookup. */
export function hostsMachineReads(services: Services): MachineReads {
  const hosts = hostsFor(services);
  const ms = DESK_HOSTS_WAIT_MS;
  return {
    detail: (id) =>
      within(
        hosts.call<unknown>({ path: `${HOSTS_API}/servers/${seg(id)}`, actor: WHOMBAT_ACTOR, timeoutMs: ms }),
        ms,
      ),
    metrics: (id) =>
      within(
        hosts.call<unknown>({
          path: `${HOSTS_API}/servers/${seg(id)}/metrics`,
          query: { range: '1h', series: 'cpu_pct,mem_pct' },
          actor: WHOMBAT_ACTOR,
          timeoutMs: ms,
        }),
        ms,
      ),
    lookup: async (host) => (await lookup(host, { all: true })).map((a) => a.address),
  };
}

/** A machine on the page, before what is at work on it: its card, and whether T3 Code runs on it. */
export interface MachineRead {
  machine: DeskFlowMachine;
  t3: boolean;
}

/** The page's machines, or why it has none (`none`: nothing to show, `down`: the servers couldn't be read now). */
export interface MachinesRead {
  machines: MachineRead[];
  state?: 'none' | 'down';
}

/**
 * Reads the page's machines. `fleet` is the burrow's fleet (null: no servers here; `fleetDown`: it couldn't be read),
 * `chosen` the widget's own choice, `ship` the build feed's builds, `t3Host` the host of T3 Code's address. Finding T3
 * Code's machine reads the addresses of the chosen servers, or of every server when the page chooses itself.
 */
export async function readMachines(
  input: {
    key: string;
    fleet: DeskFleet | null;
    fleetDown: boolean;
    chosen: string | undefined;
    ship: DeskFlowShip | null;
    t3Host: string | null;
    now: Date;
  },
  reads: MachineReads,
  caches: MachineCaches = CACHES,
  waitMs = MACHINE_WAIT_MS,
): Promise<MachinesRead> {
  if (input.fleetDown) return { machines: [], state: 'down' };
  if (!input.fleet) return { machines: [], state: 'none' };
  const fleet = input.fleet;
  const now = input.now.getTime();
  const servers = fleet.cards.flatMap((card) => {
    const row = card.id ? fleet.rows.get(card.id) : undefined;
    return card.id && card.id.length <= 64 && row ? [{ id: card.id, name: card.name, card, row }] : [];
  });
  const own = chosenIds(input.chosen);
  const t3 = input.t3Host
    ? await findT3Machine(
        input.t3Host,
        own.length ? servers.filter((s) => own.includes(s.id)) : servers,
        reads,
        now,
        caches,
        waitMs,
      )
    : null;

  let order = caches.orders.get(input.key);
  if (order) caches.orders.delete(input.key);
  else order = noOrder();
  caches.orders.set(input.key, order);
  while (caches.orders.size > ORDERS_MAX) {
    const oldest = caches.orders.keys().next().value;
    if (oldest === undefined) break;
    caches.orders.delete(oldest);
  }
  const ids = chooseMachines({ servers, chosen: input.chosen, ship: input.ship, t3, order, now });
  const shown = ids.flatMap((id) => servers.filter((s) => s.id === id));
  if (!shown.length) return { machines: [], state: 'none' };

  const lines = await Promise.all(
    shown.map(async (s) => {
      if (s.card.state === 'off') return undefined;
      const held = await heldRead(
        caches.lines,
        s.id,
        now,
        { ok: LINE_EVERY_MS, failed: LINE_EVERY_MS },
        waitMs,
        async () => hourLines(await reads.metrics(s.id), s.id, input.now),
      );
      return held.got !== null && now - held.got <= LINE_STALE_MS ? held.value : undefined;
    }),
  );
  const busy = await Promise.all(
    shown.map(async (s) => {
      if (s.card.state === 'off' || (s.row.cpuPct ?? 0) < BUSY_PCT) return undefined;
      const held = await heldRead(
        caches.busy,
        s.id,
        now,
        { ok: LINE_EVERY_MS, failed: LINE_EVERY_MS },
        waitMs,
        async () => busiestGuests(await reads.detail(s.id), s.row.cpu?.threads ?? 1),
      );
      return held.got !== null && now - held.got <= LINE_STALE_MS ? held.value : undefined;
    }),
  );
  return {
    machines: shown.map((s, i) => ({
      machine: {
        ...(busy[i]?.length ? { busyWith: busy[i] } : {}),
        ...machineOf({ ...s.card, id: s.id, name: order.names.get(s.id) ?? s.card.name }, s.row, lines[i]),
      },
      t3: s.id === t3,
    })),
  };
}

/**
 * The server whose address is T3 Code's host, among `among`; null when none is or nothing could be read. A host name is
 * looked up, and each server's addresses read from its page, every ten minutes.
 */
export async function findT3Machine(
  host: string,
  among: readonly { id: string }[],
  reads: MachineReads,
  now: number,
  caches: MachineCaches = CACHES,
  waitMs = MACHINE_WAIT_MS,
): Promise<string | null> {
  const every = { ok: ADDRESS_EVERY_MS, failed: ADDRESS_RETRY_MS };
  const plain = plainAddress(host);
  if (!plain) return null;
  const looked = isIP(plain)
    ? []
    : ((await heldRead(caches.hosts, plain, now, every, waitMs, () => reads.lookup(plain))).value ?? []);
  const hostAddresses = [plain, ...looked.flatMap((a) => plainAddress(a) ?? [])];
  const found = await Promise.all(
    among.slice(0, ADDRESS_SERVERS_MAX).map(async (s) => {
      const held = await heldRead(caches.addresses, s.id, now, every, waitMs, async () =>
        serverAddresses(await reads.detail(s.id)),
      );
      return { id: s.id, addresses: held.value ?? [] };
    }),
  );
  return t3MachineOf(hostAddresses, found);
}
